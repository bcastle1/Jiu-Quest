"""Pack registered gi and belt illumination into one lossless image per animation pose."""
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile

import cv2 as cv
import numpy as np
from PIL import Image


def painted_area(public, subject, roles):
    if not subject:
        return None

    def alpha(url):
        with Image.open(public / url.lstrip("/")) as photo:
            return np.array(photo.convert("RGBA").getchannel("A"))

    visible = alpha(subject)
    for url, box in roles:
        x, y, width, height = box
        region = visible[y:y + height, x:x + width]
        np.maximum(region, alpha(url), out=region)
    return visible


def patches(pixels):
    """Separate distant lit regions so empty room pixels consume no decoded texture."""
    tile = 32
    height, width = pixels.shape[:2]
    rows, columns = (height + tile - 1) // tile, (width + tile - 1) // tile
    mask = np.zeros((rows * tile, columns * tile), np.uint8)
    mask[:height, :width] = np.any(pixels, axis=2)
    tiles = mask.reshape(rows, tile, columns, tile).any(axis=(1, 3)).astype(np.uint8)
    _, labels, bounds, _ = cv.connectedComponentsWithStats(tiles, connectivity=8)

    for label, (col, row, wide, tall, _) in enumerate(bounds[1:], 1):
        x, y = int(col) * tile, int(row) * tile
        crop = pixels[y:y + int(tall) * tile, x:x + int(wide) * tile].copy()
        # Component boxes can overlap when one light surrounds another one.
        # Assign each tile to exactly one patch before additive tinting.
        own_tiles = labels[row:row + tall, col:col + wide] == label
        owned = own_tiles.repeat(tile, axis=0).repeat(tile, axis=1)
        crop[~owned[:crop.shape[0], :crop.shape[1]]] = 0
        ys, xs = np.nonzero(np.any(crop, axis=2))
        left, top = int(xs.min()), int(ys.min())
        right, bottom = int(xs.max()) + 1, int(ys.max()) + 1
        yield x + left, y + top, Image.fromarray(crop[top:bottom, left:right])


@lru_cache(maxsize=80)
def encode(public, layers, subject, roles):
    visible = painted_area(public, subject, roles)
    pieces = []
    parts = {name: [] for name, _ in layers}
    for name, url in layers:
        with Image.open(public / url.lstrip("/")) as source:
            pixels = np.array(source.convert("RGB"))
        if visible is not None:
            # The cutout and both isolated body fits remove these pixels
            # before presentation. Keep all values that can reach either actor.
            pixels[visible == 0] = 0
        pieces.extend((name, x, y, photo) for x, y, photo in patches(pixels))

    shelves, placed = [], []
    # Pack taller patches first. Coordinates are integers so browser tinting
    # samples the exact original RGB texels from each separated material.
    for name, x, y, photo in sorted(pieces, key=lambda p: (-p[3].height, -p[3].width, *p[:3])):
        shelf = next((s for s in shelves if photo.height <= s[1] and s[2] + photo.width <= 1024), None)
        if shelf is None:
            shelf = [sum(s[1] for s in shelves), photo.height, 0]
            shelves.append(shelf)
        top, _, left = shelf
        placed.append((photo, left, top))
        parts[name].append([left, top, x, y, photo.width, photo.height])
        shelf[2] += photo.width

    width = max((s[2] for s in shelves), default=1)
    height = max(1, sum(s[1] for s in shelves))
    atlas = Image.new("RGB", (width, height))
    for photo, left, top in placed:
        atlas.paste(photo, (left, top))
    data = BytesIO()
    atlas.save(data, format="WEBP", lossless=True, method=2)
    payload = data.getvalue()
    name = "wardrobe-garments-" + sha256(payload).hexdigest()[:12] + ".webp"
    output = public / "assets" / "stance-motion" / name
    if not output.exists() or output.read_bytes() != payload:
        with NamedTemporaryFile(dir=output.parent, delete=False) as pending:
            pending.write(payload)
        temporary = Path(pending.name)
        try:
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    return {"url": "/assets/stance-motion/" + name, "parts": parts}


def garment_atlas(public, wardrobe):
    roles = tuple((role["url"], tuple(role["box"])) for role in wardrobe["bodyRoles"].values())
    layers = tuple(sorted(wardrobe["layers"].items()))
    return encode(Path(public), layers, wardrobe.get("subjectMatte"), roles)
