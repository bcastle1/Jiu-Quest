"""Shared limits for the typed Media Studio edit contract."""

ASSET_ID_PATTERN = r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}"
ASSET_CHUNK_BYTES = 32 * 1024
MAX_ASSET_BYTES = 512 * 1024 * 1024
MAX_EDIT_INPUT_BYTES = 1024 * 1024 * 1024
MAX_EDIT_OUTPUT_BYTES = 32 * 1024 * 1024
MAX_EDIT_CLIPS = 64
MAX_EDIT_TEXT_EVENTS = 200
MAX_EDIT_SOURCE_SECONDS = 3600
MAX_EDIT_DURATION_SECONDS = 300
MIN_EDIT_CLIP_SECONDS = 0.04
OUTPUT_WIDTH = 1280
OUTPUT_HEIGHT = 720
OUTPUT_FPS = 30
OUTPUT_AUDIO_RATE = 48000

SUPPORTED_ASSET_MEDIA_TYPES = frozenset({
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-matroska",
    "video/x-msvideo",
    "video/mpeg",
    "audio/mpeg",
    "audio/mp4",
    "audio/aac",
    "audio/wav",
    "audio/x-wav",
    "audio/flac",
    "audio/ogg",
})
