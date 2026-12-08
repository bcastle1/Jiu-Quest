"""Private, single-attempt ComfyUI API adapter.

Only an operator-owned, SHA256-pinned API export is accepted by ``load_workflow``.
This validates the request boundary; installed Python/custom nodes still require an
OS/container network boundary to enforce a truly offline render environment.
"""
from __future__ import annotations

import copy
import hashlib
import ipaddress
import json
import math
import os
import re
import uuid
from pathlib import Path, PurePosixPath
from typing import Any
from urllib import error, parse, request

MAX_GRAPH_BYTES = 4 * 1024 * 1024
MAX_JSON_BYTES = 8 * 1024 * 1024
MAX_ERROR_BYTES = 8192
MAX_PROMPT_LENGTH = 4000
MAX_FRAMES = 121
MAX_WIDTH = 854
MAX_HEIGHT = 480
_NODE_ID = re.compile(r"^[A-Za-z0-9_.-]{1,100}$")
_NETWORK_NODE = re.compile(r"http|download|upload|cloud|openai|replicate|huggingface|falai|apinode|api[_ -]|remote|webhook", re.I)
_MODEL_INPUT = re.compile(r"(?:ckpt|checkpoint|vae|unet|lora|clip|model|text_encoder)(?:_name|_file|_filename)[0-9]*$", re.I)
_FRAME_INPUTS = {"length", "frames", "num_frames", "frame_count", "video_length"}


class ComfyError(RuntimeError):
    """A definite request rejection or invalid local workflow."""

    def __init__(self, message: str, *, status: int | None = None, details: str = ""):
        super().__init__(message)
        self.status = status
        self.details = details[:MAX_ERROR_BYTES]


class SubmissionUnknown(ComfyError):
    """The server may have accepted this POST. Never replay it automatically."""


class _NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _graph(graph: Any) -> dict:
    if not isinstance(graph, dict) or not graph or len(graph) > 1000:
        raise ComfyError("Workflow must be a nonempty ComfyUI API node map")
    if "nodes" in graph or "links" in graph:
        raise ComfyError("Use an API workflow export, not a UI nodes/links export")
    for node_id, node in graph.items():
        if not isinstance(node_id, str) or not _NODE_ID.fullmatch(node_id):
            raise ComfyError("Invalid workflow node ID")
        if not isinstance(node, dict) or not isinstance(node.get("class_type"), str):
            raise ComfyError("Each workflow node needs a class_type")
        if not isinstance(node.get("inputs"), dict):
            raise ComfyError("Each workflow node needs an inputs object")
    return graph


def _safe_filename(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 255:
        raise ComfyError("Invalid output filename")
    if value in {".", ".."} or any(c in value for c in "/\\:\x00\r\n"):
        raise ComfyError("Output filename must be a single safe path component")
    return value


def _model_filename(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 512:
        raise ComfyError("Invalid model filename")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or any(c in value for c in "\\:\x00\r\n"):
        raise ComfyError("Model names must be relative local filenames")
    return value


def validate_workflow(workflow: dict, manifest: dict, parameters: dict | None = None) -> dict:
    """Validate and bind an already hash-verified operator workflow.

    Use ``load_workflow`` at the trust boundary. Parameters can modify only named
    scalar inputs declared by the operator, never nodes, model paths or URLs.
    """
    graph = copy.deepcopy(_graph(workflow))
    if not isinstance(manifest, dict):
        raise ComfyError("Workflow manifest must be an object")
    allowed = manifest.get("allowed_node_types")
    if not isinstance(allowed, list) or not allowed or not all(isinstance(x, str) for x in allowed):
        raise ComfyError("Manifest must explicitly allow installed node class types")
    for node in graph.values():
        kind = node["class_type"]
        if kind not in allowed or _NETWORK_NODE.search(kind):
            raise ComfyError(f"Workflow node class is not permitted: {kind}")
    model_pins = {}
    pins = manifest.get("model_inputs", [])
    if not isinstance(pins, list):
        raise ComfyError("Manifest model_inputs must be an array")
    for pin in pins:
        if not isinstance(pin, dict) or set(pin) != {"node", "input", "filename"}:
            raise ComfyError("Invalid local model input pin")
        if not isinstance(pin["node"], str) or not isinstance(pin["input"], str):
            raise ComfyError("Model pin target must name an input")
        key = (pin["node"], pin["input"])
        if key in model_pins:
            raise ComfyError("Duplicate local model input pin")
        model_pins[key] = _model_filename(pin["filename"])
        if key[0] not in graph or graph[key[0]]["inputs"].get(key[1]) != pin["filename"]:
            raise ComfyError("Pinned model input does not match workflow")
    bindings = manifest.get("bindings", {})
    if not isinstance(bindings, dict):
        raise ComfyError("Manifest bindings must be an object")
    parameters = {} if parameters is None else parameters
    if not isinstance(parameters, dict) or set(parameters) - set(bindings):
        raise ComfyError("Only operator-declared workflow parameters are accepted")
    targets = set()
    for name, binding in bindings.items():
        if not isinstance(binding, dict) or binding.get("type") not in {"string", "integer", "number", "boolean"}:
            raise ComfyError("Every binding must declare its scalar type")
        node_id, field = binding.get("node"), binding.get("input")
        if not isinstance(node_id, str) or not isinstance(field, str) or node_id not in graph:
            raise ComfyError("Binding target is invalid")
        target = (node_id, field)
        if target in targets or field not in graph[node_id]["inputs"]:
            raise ComfyError("Binding target is missing or duplicated")
        targets.add(target)
        if target in model_pins or _MODEL_INPUT.search(field) or field.lower() in {"filename_prefix", "path", "url", "filename", "directory"}:
            raise ComfyError("Models, paths and output locations cannot be job parameters")
        value = parameters.get(name, graph[node_id]["inputs"][field])
        kind = binding["type"]
        valid = ((kind == "string" and isinstance(value, str))
                 or (kind == "integer" and type(value) is int)
                 or (kind == "number" and type(value) in {int, float})
                 or (kind == "boolean" and type(value) is bool))
        if not valid:
            raise ComfyError(f"Incorrect type for workflow parameter {name}")
        if kind == "string":
            max_length = binding.get("max_length", MAX_PROMPT_LENGTH)
            if type(max_length) is not int or not 1 <= max_length <= MAX_PROMPT_LENGTH:
                raise ComfyError("Invalid string binding length")
            if len(value) > max_length or "\x00" in value:
                raise ComfyError(f"Workflow parameter {name} is too long or contains NUL")
        if kind in {"integer", "number"}:
            # NaN/Infinity are invalid JSON and must not evade comparison bounds.
            if not math.isfinite(value) or value < binding.get("min", 0) or value > binding.get("max", 2**64 - 1):
                raise ComfyError(f"Workflow parameter {name} is outside its configured bounds")
        graph[node_id]["inputs"][field] = value
    for node_id, node in graph.items():
        for field, value in node["inputs"].items():
            lowered = field.lower()
            cap = MAX_WIDTH if lowered == "width" else MAX_HEIGHT if lowered == "height" else MAX_FRAMES if lowered in _FRAME_INPUTS else None
            if cap is not None and (type(value) is not int or not 1 <= value <= cap):
                raise ComfyError(f"Starter workflow {field} must be an integer from 1 to {cap}")
            if isinstance(value, list):
                if len(value) != 2 or value[0] not in graph or type(value[1]) is not int or value[1] < 0:
                    raise ComfyError("Invalid workflow node link")
                continue
            if value is not None and type(value) not in {str, int, float, bool}:
                raise ComfyError("Workflow inputs must be scalar values or node links")
            if type(value) in {int, float} and not math.isfinite(value):
                raise ComfyError("Workflow numbers must be finite")
            if isinstance(value, str):
                if "\x00" in value or re.search(r"(?:https?|ftp|s3|gs)://", value, re.I):
                    raise ComfyError("Network locations are not permitted in local workflows")
                if _MODEL_INPUT.search(field) or re.search(r"\.(?:safetensors|ckpt|gguf|pt|pth|bin)$", value, re.I):
                    _model_filename(value)
                    if model_pins.get((node_id, field)) != value:
                        raise ComfyError("Every local model filename must be pinned in the manifest")
    return graph


def load_workflow(workflow_path: Path, manifest_path: Path, parameters: dict | None = None) -> dict:
    raw = Path(workflow_path).read_bytes()
    if len(raw) > MAX_GRAPH_BYTES:
        raise ComfyError("Workflow export is too large")
    try:
        manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        expected = manifest.get("workflow_sha256")
        if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
            raise ComfyError("Manifest must pin the exact workflow file SHA256")
        if hashlib.sha256(raw).hexdigest() != expected:
            raise ComfyError("Workflow file does not match its pinned SHA256")
        workflow = json.loads(raw)
    except (ValueError, AttributeError) as exc:
        raise ComfyError("Invalid workflow or manifest JSON") from exc
    return validate_workflow(workflow, manifest, parameters)


class ComfyClient:
    def __init__(self, base_url: str = "http://127.0.0.1:8188", *, timeout: float = 15, max_output_bytes: int = 256 * 1024 * 1024):
        parts = parse.urlsplit(base_url)
        try:
            is_loopback = ipaddress.ip_address(parts.hostname or "").is_loopback
            port = parts.port
        except ValueError as exc:
            raise ComfyError("ComfyUI must use a literal loopback IP address") from exc
        if (not is_loopback or parts.hostname not in {"127.0.0.1", "::1"}
                or parts.scheme not in {"http", "https"} or parts.username or parts.password
                or parts.query or parts.fragment or parts.path not in {"", "/"}
                or (port is not None and not 1 <= port <= 65535)):
            raise ComfyError("ComfyUI must use a loopback HTTP(S) origin without credentials or paths")
        if not 0 < timeout <= 300 or type(max_output_bytes) is not int or not 0 < max_output_bytes <= 1024**3:
            raise ComfyError("Invalid ComfyUI timeout or output size limit")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.max_output_bytes = max_output_bytes
        self.opener = request.build_opener(request.ProxyHandler({}), _NoRedirect())

    def _open(self, path: str, payload: dict | None = None, *, submission: bool = False):
        data = json.dumps(payload, allow_nan=False).encode() if payload is not None else None
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = request.Request(self.base_url + path, data=data, headers=headers, method="POST" if data is not None else "GET")
        try:
            return self.opener.open(req, timeout=self.timeout)
        except error.HTTPError as exc:
            try:
                detail = exc.read(MAX_ERROR_BYTES).decode("utf-8", "replace")
            finally:
                exc.close()
            cls = SubmissionUnknown if submission and not 400 <= exc.code < 500 else ComfyError
            raise cls(f"ComfyUI returned HTTP {exc.code}", status=exc.code, details=detail) from exc
        except (error.URLError, TimeoutError, OSError) as exc:
            cls = SubmissionUnknown if submission else ComfyError
            raise cls("ComfyUI submission outcome is unknown" if submission else "ComfyUI request failed", details=str(exc)) from exc

    def _json(self, path: str, payload: dict | None = None, *, submission: bool = False):
        try:
            with self._open(path, payload, submission=submission) as response:
                raw = response.read(MAX_JSON_BYTES + 1)
                if len(raw) > MAX_JSON_BYTES:
                    raise ValueError("JSON response exceeds size limit")
                return json.loads(raw)
        except ComfyError:
            raise
        except (ValueError, TimeoutError, OSError) as exc:
            cls = SubmissionUnknown if submission else ComfyError
            raise cls("ComfyUI returned an unreadable response", details=str(exc)) from exc

    def preflight(self, workflow: dict) -> dict:
        graph = _graph(workflow)
        nodes = self._json("/object_info")
        if not isinstance(nodes, dict):
            raise ComfyError("ComfyUI object_info response is invalid")
        missing = sorted({node["class_type"] for node in graph.values()} - set(nodes))
        if missing:
            raise ComfyError("Required ComfyUI node classes are not installed", details=", ".join(missing))
        return {"available": True, "node_types": sorted({node["class_type"] for node in graph.values()})}

    def submit(self, workflow: dict, client_id: str | None = None) -> str:
        _graph(workflow)
        payload = {"prompt": workflow}
        if client_id is not None:
            if not isinstance(client_id, str) or not _NODE_ID.fullmatch(client_id):
                raise ComfyError("Invalid ComfyUI client ID")
            payload["client_id"] = client_id
        response = self._json("/prompt", payload, submission=True)
        prompt_id = response.get("prompt_id") if isinstance(response, dict) else None
        if not isinstance(prompt_id, str) or not _NODE_ID.fullmatch(prompt_id):
            raise SubmissionUnknown("ComfyUI did not return a valid prompt ID; reconcile its queue before retrying", details=json.dumps(response)[:MAX_ERROR_BYTES])
        return prompt_id

    def history(self, prompt_id: str) -> dict | None:
        if not isinstance(prompt_id, str) or not _NODE_ID.fullmatch(prompt_id):
            raise ComfyError("Invalid ComfyUI prompt ID")
        result = self._json("/history/" + parse.quote(prompt_id, safe=""))
        if not isinstance(result, dict):
            raise ComfyError("ComfyUI history response is invalid")
        item = result.get(prompt_id)
        if item is not None and not isinstance(item, dict):
            raise ComfyError("ComfyUI prompt history entry is invalid")
        if item is not None and "prompt" in item:
            original = item["prompt"]
            if not isinstance(original, list) or len(original) < 2 or original[1] != prompt_id:
                raise ComfyError("ComfyUI history does not belong to the requested prompt")
        return item

    @staticmethod
    def output_descriptors(history: dict) -> list[dict]:
        if not isinstance(history, dict) or not isinstance(history.get("outputs"), dict):
            raise ComfyError("ComfyUI history is missing outputs")
        status = history.get("status", {})
        if not isinstance(status, dict) or status.get("status_str") != "success" or status.get("completed") is not True:
            raise ComfyError("ComfyUI prompt did not finish successfully", details=json.dumps(status)[:MAX_ERROR_BYTES])
        found = []
        for output in history["outputs"].values():
            if not isinstance(output, dict):
                continue
            for key in ("gifs", "videos", "images"):
                descriptors = output.get(key, [])
                if not isinstance(descriptors, list):
                    continue
                for descriptor in descriptors:
                    if isinstance(descriptor, dict) and str(descriptor.get("filename", "")).lower().endswith(".mp4"):
                        ComfyClient._output_query(descriptor)
                        found.append(dict(descriptor))
        return found

    @staticmethod
    def _output_query(descriptor: dict) -> str:
        if not isinstance(descriptor, dict) or descriptor.get("type") != "output":
            raise ComfyError("Only this job's saved output files may be downloaded")
        filename = _safe_filename(descriptor.get("filename"))
        if not filename.lower().endswith(".mp4"):
            raise ComfyError("The starter media worker only accepts MP4 output")
        subfolder = descriptor.get("subfolder", "")
        if not isinstance(subfolder, str) or len(subfolder) > 512 or any(c in subfolder for c in "\\:\x00\r\n"):
            raise ComfyError("Invalid ComfyUI output subfolder")
        path = PurePosixPath(subfolder)
        if path.is_absolute() or ".." in path.parts or any(part in {".", ".."} for part in subfolder.split("/") if part):
            raise ComfyError("ComfyUI output subfolder cannot traverse directories")
        return parse.urlencode({"filename": filename, "subfolder": subfolder, "type": "output"})

    def download_output(self, descriptor: dict, destination: Path) -> Path:
        query = self._output_query(descriptor)
        destination = Path(destination)
        # The final name must never refer to an incomplete download after a crash.
        # A hard link publishes the completed sibling file atomically without
        # replacing a preexisting destination (on both POSIX and NTFS).
        temporary = destination.with_name(destination.name + ".partial-" + uuid.uuid4().hex)
        created = False
        try:
            with self._open("/view?" + query) as response:
                size = response.headers.get("Content-Length")
                if size is not None and (not size.isdigit() or int(size) > self.max_output_bytes):
                    raise ComfyError("ComfyUI output exceeds the configured size limit")
                total = 0
                with temporary.open("xb") as output:
                    created = True
                    while True:
                        chunk = response.read(min(1024 * 1024, self.max_output_bytes - total + 1))
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > self.max_output_bytes:
                            raise ComfyError("ComfyUI output exceeds the configured size limit")
                        output.write(chunk)
                    if size is not None and total != int(size):
                        raise ComfyError("ComfyUI output was truncated")
                    if total == 0:
                        raise ComfyError("ComfyUI returned an empty output")
                    output.flush()
                    os.fsync(output.fileno())
            os.link(temporary, destination)
        finally:
            if created:
                temporary.unlink(missing_ok=True)
        return destination
