"""Local stdio MCP connection to the private JiuQuest media API.

Run with ``python3 -m tools.local_media.mcp``. The service URL and token are
operator configuration, never tool arguments. This module does not register
itself in PAC and never connects to a hosted media or language-model service.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import ipaddress
from http.client import HTTPException
import json
import os
import re
import sys
import uuid
from urllib import error, parse, request

from .edit_contract import (
    ASSET_CHUNK_BYTES,
    ASSET_ID_PATTERN,
    MAX_ASSET_BYTES,
    MAX_EDIT_CLIPS,
    MAX_EDIT_DURATION_SECONDS,
    MAX_EDIT_SOURCE_SECONDS,
    MAX_EDIT_TEXT_EVENTS,
    MIN_EDIT_CLIP_SECONDS,
    SUPPORTED_ASSET_MEDIA_TYPES,
)


PROTOCOL_VERSION = "2025-06-18"
MAX_MESSAGE_BYTES = 1_048_576
MAX_RESPONSE_BYTES = 2_097_152
MAX_ERROR_BYTES = 4096


class MediaAPIError(Exception):
    """A bounded, reportable failure from the configured local service."""


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _base_url(value):
    try:
        parsed = parse.urlsplit(value)
        address = ipaddress.ip_address(parsed.hostname or "")
        if (not address.is_loopback or parsed.scheme not in {"http", "https"}
                or parsed.username is not None or parsed.password is not None
                or parsed.query or parsed.fragment or parsed.path not in {"", "/"}
                or not parsed.port):
            raise ValueError
    except (ValueError, TypeError):
        raise ValueError("JIUQUEST_MEDIA_URL must be a literal loopback HTTP(S) URL with a port") from None
    return value.rstrip("/")


class MediaClient:
    def __init__(self, base_url, token, timeout=15):
        self.base_url = _base_url(base_url)
        if (not isinstance(token, str) or len(token) < 32
                or any(char.isspace() for char in token)):
            raise ValueError("JIUQUEST_MEDIA_TOKEN must contain at least 32 non-whitespace characters")
        self.token = token
        self.timeout = timeout
        self.opener = request.build_opener(request.ProxyHandler({}), NoRedirect())

    @classmethod
    def from_env(cls):
        token = os.environ.get("JIUQUEST_MEDIA_TOKEN", "")
        if not token and os.environ.get("JIUQUEST_MEDIA_TOKEN_FILE"):
            from .setup_host import read_token
            token = read_token(os.environ["JIUQUEST_MEDIA_TOKEN_FILE"])
        return cls(os.environ.get("JIUQUEST_MEDIA_URL", "http://127.0.0.1:8190"),
                   token)

    def call(self, path, body=None):
        # Only fixed paths built by call_tool reach here. POSTs are submitted once:
        # transport failure is an unknown outcome, not permission to replay.
        data = None if body is None else json.dumps(body, allow_nan=False).encode("utf-8")
        req = request.Request(self.base_url + path, data=data, headers={
            "Authorization": "Bearer " + self.token,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }, method="GET" if body is None else "POST")
        try:
            with self.opener.open(req, timeout=100 if path == "/v1/brief" else self.timeout) as response:
                raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise MediaAPIError("Local media response exceeded the size limit; inspect job status before resubmitting")
            result = json.loads(raw, parse_constant=_reject_constant)
            if not isinstance(result, dict):
                raise ValueError("expected a JSON object")
            return result
        except error.HTTPError as exc:
            detail = exc.read(MAX_ERROR_BYTES).decode("utf-8", errors="replace")
            raise MediaAPIError(f"Local media HTTP {exc.code}: {detail}") from None
        except (error.URLError, TimeoutError, OSError, HTTPException) as exc:
            action = ("Submission outcome unknown; check the same job/idempotency key before retrying. "
                      if body is not None else "Local media request failed. ")
            raise MediaAPIError(action + str(exc)[:MAX_ERROR_BYTES]) from None
        except (ValueError, UnicodeError, RecursionError) as exc:
            raise MediaAPIError("Invalid local media response; inspect status before resubmitting: "
                                + str(exc)[:MAX_ERROR_BYTES]) from None


def _reject_constant(value):
    raise ValueError("Non-finite JSON number is not allowed")


def _object(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required),
            "additionalProperties": False}


CAPTION_SCHEMA = _object({
    "start": {"type": "number", "minimum": 0, "maximum": 3600},
    "end": {"type": "number", "exclusiveMinimum": 0, "maximum": 3600},
    "text": {"type": "string", "minLength": 1, "maxLength": 500},
}, ("start", "end", "text"))
COACH_OPTIONS = _object({
    "captions": {"type": "array", "items": CAPTION_SCHEMA, "maxItems": 200},
    "masks_dir": {"type": "string", "minLength": 1, "maxLength": 1024},
    "music_path": {"type": "string", "minLength": 1, "maxLength": 1024},
    "music_volume": {"type": "number", "minimum": 0, "maximum": 1},
    "preserve_narration": {"type": "boolean"},
})
INTRO_OPTIONS = _object({
    "prompt": {"type": "string", "minLength": 1, "maxLength": 2000},
    "seed": {"type": "integer", "minimum": 0, "maximum": 2**63 - 1},
    "frames": {"type": "integer", "minimum": 1, "maximum": 121},
}, ("prompt",))
EDIT_CLIP_SCHEMA = _object({
    "source_id": {"type": "string", "pattern": "^" + ASSET_ID_PATTERN + "$"},
    "sha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
    "start_seconds": {"type": "number", "minimum": 0, "maximum": MAX_EDIT_SOURCE_SECONDS},
    "end_seconds": {"type": "number", "exclusiveMinimum": 0, "maximum": MAX_EDIT_SOURCE_SECONDS},
}, ("source_id", "sha256", "start_seconds", "end_seconds"))
EDIT_TEXT_SCHEMA = _object({
    "start_seconds": {"type": "number", "minimum": 0, "maximum": MAX_EDIT_DURATION_SECONDS},
    "end_seconds": {"type": "number", "exclusiveMinimum": 0, "maximum": MAX_EDIT_DURATION_SECONDS},
    "text": {"type": "string", "minLength": 1, "maxLength": 500},
}, ("start_seconds", "end_seconds", "text"))
EDIT_OPTIONS = _object({
    "clips": {"type": "array", "items": EDIT_CLIP_SCHEMA, "minItems": 1, "maxItems": MAX_EDIT_CLIPS},
    "captions": {"type": "array", "items": EDIT_TEXT_SCHEMA, "maxItems": MAX_EDIT_TEXT_EVENTS},
    "titles": {"type": "array", "items": EDIT_TEXT_SCHEMA, "maxItems": MAX_EDIT_TEXT_EVENTS},
    "preserve_source_audio": {"type": "boolean"},
    "music_id": {"type": "string", "pattern": "^" + ASSET_ID_PATTERN + "$"},
    "music_sha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
    "music_volume": {"type": "number", "minimum": 0, "maximum": 1},
}, ("clips",))
ASSET_PROPERTIES = {
    "asset_id": {"type": "string", "pattern": "^" + ASSET_ID_PATTERN + "$"},
    "sha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
}
ASSET_STAGE_SCHEMA = {"type": "object", "oneOf": [
    _object({"operation": {"const": "begin"}, **ASSET_PROPERTIES,
             "size_bytes": {"type": "integer", "minimum": 1, "maximum": MAX_ASSET_BYTES},
             "media_type": {"type": "string", "enum": sorted(SUPPORTED_ASSET_MEDIA_TYPES)}},
            ("operation", "asset_id", "sha256", "size_bytes", "media_type")),
    _object({"operation": {"const": "chunk"}, **ASSET_PROPERTIES,
             "offset": {"type": "integer", "minimum": 0, "maximum": MAX_ASSET_BYTES - 1},
             "content_base64": {"type": "string", "minLength": 4,
                                "maxLength": 4 * ((ASSET_CHUNK_BYTES + 2) // 3)},
             "chunk_sha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"}},
            ("operation", "asset_id", "sha256", "offset", "content_base64", "chunk_sha256")),
    _object({"operation": {"const": "status"}, **ASSET_PROPERTIES},
            ("operation", "asset_id", "sha256")),
]}
ID_PROPERTIES = {"job_id": {"type": "string", "format": "uuid"}}
TOOLS = [
    {"name": "jiuquest_media_start",
     "description": "Queue a private local media job. Acceptance means queued, not rendered or published. Reuse the idempotency key when reconciling an uncertain submission. Media edits accept only exact staged asset IDs/hashes; coach paths remain relative to the private input root. The separate coach workflow preserves recorded motion; generated intros are not verified jiu-jitsu instruction.",
     "inputSchema": {"type": "object", "oneOf": [
         _object({"idempotency_key": {"type": "string", "minLength": 1, "maxLength": 128},
                  "kind": {"const": "coach_lesson"},
                  "source": {"type": "string", "minLength": 1, "maxLength": 1024},
                  "options": COACH_OPTIONS}, ("idempotency_key", "kind", "source")),
         _object({"idempotency_key": {"type": "string", "minLength": 1, "maxLength": 128},
                  "kind": {"const": "media_edit"}, "options": EDIT_OPTIONS},
                 ("idempotency_key", "kind", "options")),
         _object({"idempotency_key": {"type": "string", "minLength": 1, "maxLength": 128},
                  "kind": {"const": "quest_intro"}, "options": INTRO_OPTIONS},
                 ("idempotency_key", "kind", "options")),
     ]},
     "annotations": {"readOnlyHint": False, "destructiveHint": False,
                     "idempotentHint": True, "openWorldHint": False}},
    {"name": "jiuquest_media_asset_stage",
     "description": "Host-only private staging of an authenticated asset version by fixed-size verified chunks. This accepts no path or URL and atomically preserves an existing version.",
     "inputSchema": ASSET_STAGE_SCHEMA,
     "annotations": {"readOnlyHint": False, "destructiveHint": False,
                     "idempotentHint": True, "openWorldHint": False}},
    {"name": "jiuquest_media_status", "description": "Read the durable state and recorded failure details of one private media job.",
     "inputSchema": _object(ID_PROPERTIES, ("job_id",)),
     "annotations": {"readOnlyHint": True, "openWorldHint": False}},
    {"name": "jiuquest_media_cancel", "description": "Request cancellation. A running render may still be in progress; use status to confirm its final state. Does not interrupt unrelated ComfyUI jobs.",
     "inputSchema": _object(ID_PROPERTIES, ("job_id",)),
     "annotations": {"readOnlyHint": False, "destructiveHint": False,
                     "idempotentHint": True, "openWorldHint": False}},
    {"name": "jiuquest_media_result", "description": "Read a completed MP4's private artifact reference, size, hash and render evidence. This does not publish the video or return base64 content.",
     "inputSchema": _object(ID_PROPERTIES, ("job_id",)),
     "annotations": {"readOnlyHint": True, "openWorldHint": False}},
    {"name": "jiuquest_media_fetch", "description": "Retrieve a completed MP4 into the operator-configured private local outbox. Verify size and SHA256 before returning its local path for local agent tools. This does not publish, attach to a cloud chat, or regenerate footage.",
     "inputSchema": _object(ID_PROPERTIES, ("job_id",)),
     "annotations": {"readOnlyHint": False, "destructiveHint": False,
                     "idempotentHint": True, "openWorldHint": False}},
    {"name": "jiuquest_media_brief", "description": "Request a shot brief from the operator-configured local model, using local Kimi if installed. If no local model is configured, report the blocker. There is no cloud fallback.",
     "inputSchema": _object({"topic": {"type": "string", "minLength": 1, "maxLength": 4000}}, ("topic",)),
     "annotations": {"readOnlyHint": True, "openWorldHint": False}},
]


def _text(value, name, maximum):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"{name} must be nonempty text of at most {maximum} characters")
    return value


def _relative(value, name):
    _text(value, name, 1024)
    if (value.startswith("/") or "\\" in value or ":" in value
            or any(part in {"", ".", ".."} for part in value.split("/"))):
        raise ValueError(f"{name} must be a relative path without traversal")
    return value


def _number(value, name, minimum, maximum):
    if (isinstance(value, bool) or not isinstance(value, (int, float))
            or not minimum <= value <= maximum):
        raise ValueError(f"{name} is outside its allowed range")


def _keys(value, allowed, required=()):
    if not isinstance(value, dict) or set(value) - set(allowed) or set(required) - set(value):
        raise ValueError("Invalid arguments: unexpected or missing fields")


ASSET_ID_RE = re.compile(r"^" + ASSET_ID_PATTERN + r"$")
HASH_RE = re.compile(r"^[a-f0-9]{64}$")


def _asset_id(value, name):
    if not isinstance(value, str) or ASSET_ID_RE.fullmatch(value) is None:
        raise ValueError(f"{name} must be a valid opaque asset ID")
    return value


def _hash(value, name):
    if not isinstance(value, str) or HASH_RE.fullmatch(value) is None:
        raise ValueError(f"{name} must be a lowercase SHA256 digest")
    return value


def _safe_text(value, name):
    _text(value, name, 500)
    if any(ord(char) < 32 and char not in "\n\t\r" for char in value):
        raise ValueError(f"{name} contains unsupported control characters")


def _edit_arguments(options):
    _keys(options, EDIT_OPTIONS["properties"], ("clips",))
    clips = options["clips"]
    if not isinstance(clips, list) or not 1 <= len(clips) <= MAX_EDIT_CLIPS:
        raise ValueError("clips must contain 1 to 64 typed rows")
    total = 0.0
    for clip in clips:
        _keys(clip, ("source_id", "sha256", "start_seconds", "end_seconds"),
              ("source_id", "sha256", "start_seconds", "end_seconds"))
        _asset_id(clip["source_id"], "source_id")
        _hash(clip["sha256"], "source sha256")
        _number(clip["start_seconds"], "clip start_seconds", 0, MAX_EDIT_SOURCE_SECONDS)
        _number(clip["end_seconds"], "clip end_seconds", 0, MAX_EDIT_SOURCE_SECONDS)
        duration = clip["end_seconds"] - clip["start_seconds"]
        if duration < MIN_EDIT_CLIP_SECONDS:
            raise ValueError("clip end_seconds must follow start_seconds by at least 0.04 seconds")
        total += duration
        if total > MAX_EDIT_DURATION_SECONDS:
            raise ValueError("media_edit exceeds 300 seconds")
    if "preserve_source_audio" in options and not isinstance(options["preserve_source_audio"], bool):
        raise ValueError("preserve_source_audio must be boolean")
    present = {"music_id", "music_sha256"} & set(options)
    if present and present != {"music_id", "music_sha256"}:
        raise ValueError("music_id and music_sha256 are required together")
    if "music_volume" in options and present != {"music_id", "music_sha256"}:
        raise ValueError("music_volume requires staged music")
    if present:
        _asset_id(options["music_id"], "music_id")
        _hash(options["music_sha256"], "music_sha256")
        if "music_volume" in options:
            _number(options["music_volume"], "music_volume", 0, 1)
    for name in ("captions", "titles"):
        rows = options.get(name, [])
        if not isinstance(rows, list) or len(rows) > MAX_EDIT_TEXT_EVENTS:
            raise ValueError(f"{name} must contain at most {MAX_EDIT_TEXT_EVENTS} rows")
        previous = -1
        for row in rows:
            _keys(row, ("start_seconds", "end_seconds", "text"),
                  ("start_seconds", "end_seconds", "text"))
            _number(row["start_seconds"], name + " start_seconds", 0, total)
            _number(row["end_seconds"], name + " end_seconds", 0, total)
            if row["end_seconds"] <= row["start_seconds"] or row["start_seconds"] < previous:
                raise ValueError(f"{name} must be ordered and have valid ranges")
            _safe_text(row["text"], name + " text")
            previous = row["start_seconds"]
    return options


def _asset_stage_arguments(arguments):
    if not isinstance(arguments, dict):
        raise ValueError("Invalid arguments: expected an object")
    operation = arguments.get("operation")
    if operation == "begin":
        _keys(arguments, ("operation", "asset_id", "sha256", "size_bytes", "media_type"),
              ("operation", "asset_id", "sha256", "size_bytes", "media_type"))
        _asset_id(arguments["asset_id"], "asset_id")
        _hash(arguments["sha256"], "sha256")
        if isinstance(arguments["size_bytes"], bool) or not isinstance(arguments["size_bytes"], int) or not 1 <= arguments["size_bytes"] <= MAX_ASSET_BYTES:
            raise ValueError("size_bytes is outside the staging limit")
        if arguments["media_type"] not in SUPPORTED_ASSET_MEDIA_TYPES:
            raise ValueError("unsupported media_type")
    elif operation == "status":
        _keys(arguments, ("operation", "asset_id", "sha256"),
              ("operation", "asset_id", "sha256"))
        _asset_id(arguments["asset_id"], "asset_id")
        _hash(arguments["sha256"], "sha256")
    elif operation == "chunk":
        _keys(arguments, ("operation", "asset_id", "sha256", "offset", "content_base64", "chunk_sha256"),
              ("operation", "asset_id", "sha256", "offset", "content_base64", "chunk_sha256"))
        _asset_id(arguments["asset_id"], "asset_id")
        _hash(arguments["sha256"], "sha256")
        _hash(arguments["chunk_sha256"], "chunk_sha256")
        offset = arguments["offset"]
        if isinstance(offset, bool) or not isinstance(offset, int) or not 0 <= offset < MAX_ASSET_BYTES or offset % ASSET_CHUNK_BYTES:
            raise ValueError("offset must be a bounded aligned integer")
        value = arguments["content_base64"]
        if not isinstance(value, str) or not value or len(value) > 4 * ((ASSET_CHUNK_BYTES + 2) // 3):
            raise ValueError("content_base64 exceeds one staging chunk")
        try:
            data = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("content_base64 is invalid") from None
        if not data or len(data) > ASSET_CHUNK_BYTES or base64.b64encode(data).decode("ascii") != value:
            raise ValueError("content_base64 is invalid")
        if hashlib.sha256(data).hexdigest() != arguments["chunk_sha256"]:
            raise ValueError("chunk_sha256 does not match content")
    else:
        raise ValueError("operation must be begin, chunk or status")
    return arguments


def _start_arguments(arguments):
    _keys(arguments, ("idempotency_key", "kind", "source", "options"), ("idempotency_key", "kind"))
    _text(arguments["idempotency_key"], "idempotency_key", 128)
    options = arguments.get("options", {})
    if arguments["kind"] == "coach_lesson":
        if "source" not in arguments:
            raise ValueError("coach_lesson requires source")
        _relative(arguments["source"], "source")
        _keys(options, COACH_OPTIONS["properties"])
        for name in ("masks_dir", "music_path"):
            if name in options:
                _relative(options[name], name)
        if "music_volume" in options:
            _number(options["music_volume"], "music_volume", 0, 1)
        if "preserve_narration" in options and not isinstance(options["preserve_narration"], bool):
            raise ValueError("preserve_narration must be boolean")
        if "captions" in options:
            captions = options["captions"]
            if not isinstance(captions, list) or len(captions) > 200:
                raise ValueError("captions must be an array of at most 200 rows")
            for caption in captions:
                _keys(caption, ("start", "end", "text"), ("start", "end", "text"))
                _number(caption["start"], "caption start", 0, 3600)
                _number(caption["end"], "caption end", 0, 3600)
                if caption["end"] <= caption["start"]:
                    raise ValueError("caption end must follow start")
                _text(caption["text"], "caption text", 500)
    elif arguments["kind"] == "media_edit":
        if "source" in arguments:
            raise ValueError("media_edit accepts only staged asset IDs")
        _edit_arguments(options)
    elif arguments["kind"] == "quest_intro":
        if "source" in arguments:
            raise ValueError("quest_intro does not accept source")
        _keys(options, INTRO_OPTIONS["properties"], ("prompt",))
        _text(options["prompt"], "prompt", 2000)
        for name, maximum in (("seed", 2**63 - 1), ("frames", 121)):
            if name in options:
                value = options[name]
                if isinstance(value, bool) or not isinstance(value, int) or not (1 if name == "frames" else 0) <= value <= maximum:
                    raise ValueError(f"{name} is outside its allowed integer range")
    else:
        raise ValueError("kind must be coach_lesson, media_edit or quest_intro")
    return arguments


def call_tool(client, name, arguments):
    if not isinstance(name, str):
        raise ValueError("Tool name must be a string")
    if name == "jiuquest_media_start":
        return client.call("/v1/jobs", _start_arguments(arguments))
    if name == "jiuquest_media_asset_stage":
        checked = _asset_stage_arguments(arguments)
        if checked["operation"] == "begin":
            return client.call("/v1/assets", {key: checked[key] for key in ("asset_id", "sha256", "size_bytes", "media_type")})
        if checked["operation"] == "chunk":
            return client.call("/v1/assets/" + checked["asset_id"] + "/chunks",
                               {key: checked[key] for key in ("sha256", "offset", "content_base64", "chunk_sha256")})
        return client.call("/v1/assets/" + checked["asset_id"] + "/" + checked["sha256"])
    if name == "jiuquest_media_brief":
        _keys(arguments, ("topic",), ("topic",))
        _text(arguments["topic"], "topic", 4000)
        return client.call("/v1/brief", arguments)
    if name not in {"jiuquest_media_status", "jiuquest_media_cancel", "jiuquest_media_result", "jiuquest_media_fetch"}:
        raise ValueError("Unknown tool")
    _keys(arguments, ("job_id",), ("job_id",))
    job_id = arguments["job_id"]
    try:
        if str(uuid.UUID(job_id)) != job_id:
            raise ValueError
    except (ValueError, AttributeError, TypeError):
        raise ValueError("job_id must be a canonical UUID") from None
    if name == "jiuquest_media_fetch":
        from .artifact import fetch_artifact
        outbox = os.environ.get("JIUQUEST_MEDIA_OUTBOX")
        if not outbox:
            raise ValueError("JIUQUEST_MEDIA_OUTBOX must be configured by the operator")
        return fetch_artifact(client, job_id, outbox)
    path = "/v1/jobs/" + job_id
    if name == "jiuquest_media_cancel":
        return client.call(path + "/cancel", {})
    if name == "jiuquest_media_result":
        return client.call(path + "/result")
    return client.call(path)


class Server:
    def __init__(self, client):
        self.client = client
        self.initialized = False
        self.ready = False

    def handle(self, message):
        if (not isinstance(message, dict) or message.get("jsonrpc") != "2.0"
                or not isinstance(message.get("method"), str)
                or ("id" in message and (isinstance(message["id"], bool)
                    or not isinstance(message["id"], (str, int))))):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}}
        method, params = message["method"], message.get("params", {})
        if "id" not in message:
            if method == "notifications/initialized" and self.initialized:
                self.ready = True
            return None
        reply = {"jsonrpc": "2.0", "id": message["id"]}
        try:
            if not isinstance(params, dict):
                raise ValueError("params must be an object")
            if method == "ping":
                result = {}
            elif method == "initialize":
                if self.initialized:
                    raise ValueError("Server is already initialized")
                if not isinstance(params.get("protocolVersion"), str):
                    raise ValueError("protocolVersion is required")
                self.initialized = True
                result = {"protocolVersion": PROTOCOL_VERSION, "capabilities": {"tools": {}},
                          "serverInfo": {"name": "jiuquest-local-media", "version": "0.2.0"},
                          "instructions": "Use only private local media services. Stage Media Studio assets only through the authenticated parent transport and verified chunks; never pass paths or URLs. A queued job is not a completed render. Poll status, preserve unknown outcomes, and require review before publication. Never upload coach footage or use cloud fallback."}
            elif not self.ready:
                reply["error"] = {"code": -32002, "message": "Server not initialized"}
                return reply
            elif method == "tools/list":
                result = {"tools": TOOLS}
            elif method == "tools/call":
                _keys(params, ("name", "arguments", "_meta"), ("name",))
                try:
                    output = call_tool(self.client, params["name"], params.get("arguments", {}))
                    result = {"content": [{"type": "text", "text": json.dumps(output, allow_nan=False)}]}
                except (ValueError, MediaAPIError, RecursionError) as exc:
                    result = {"isError": True, "content": [{"type": "text", "text": str(exc)[:MAX_ERROR_BYTES]}]}
            else:
                reply["error"] = {"code": -32601, "message": "Method not found"}
                return reply
            reply["result"] = result
        except ValueError as exc:
            reply["error"] = {"code": -32602, "message": str(exc)}
        return reply


def serve(client, incoming=None, outgoing=None):
    incoming = incoming or sys.stdin
    outgoing = outgoing or sys.stdout
    server = Server(client)
    while True:
        line = incoming.readline(MAX_MESSAGE_BYTES + 1)
        if not line:
            return
        try:
            if len(line.encode("utf-8")) > MAX_MESSAGE_BYTES:
                while line and not line.endswith("\n"):
                    line = incoming.readline(MAX_MESSAGE_BYTES + 1)
                raise ValueError("Message too large")
            message = json.loads(line, parse_constant=_reject_constant)
            reply = server.handle(message)
        except (ValueError, UnicodeError, RecursionError):
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        if reply is not None:
            outgoing.write(json.dumps(reply, allow_nan=False) + "\n")
            outgoing.flush()


def main():
    try:
        client = MediaClient.from_env()
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    serve(client)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
