"""Photo -> text using Tesseract (free, runs on the server; no per-photo cost).

Phone photos of laminated permits are hard for OCR (glare, angle). We therefore
pre-process (grey, contrast, upscale) and ALWAYS send the result to human review.
A paid vision model can be plugged in later behind the same function signature.
"""
from __future__ import annotations

import io
import shutil
import subprocess
import tempfile
from pathlib import Path

MAX_BYTES = 8 * 1024 * 1024


class OcrUnavailable(RuntimeError):
    pass


class BadImage(ValueError):
    pass


def image_bytes_to_text(data: bytes, timeout_s: int = 40) -> str:
    if len(data) > MAX_BYTES:
        raise BadImage("Image is larger than 8 MB.")
    if shutil.which("tesseract") is None:
        raise OcrUnavailable("Tesseract is not installed on this server.")
    from PIL import Image, ImageOps, UnidentifiedImageError
    try:
        img = Image.open(io.BytesIO(data))
        img.verify()                                   # rejects files that are not real images
        img = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, OSError) as e:
        raise BadImage("That file is not a readable image.") from e
    img = ImageOps.exif_transpose(img).convert("L")
    img = ImageOps.autocontrast(img)
    if img.width < 1800:
        scale = 1800 / img.width
        img = img.resize((1800, int(img.height * scale)))
    with tempfile.TemporaryDirectory() as tmp:         # image never outlives this block
        path = Path(tmp) / "permit.png"
        img.save(path)
        res = subprocess.run(["tesseract", str(path), "stdout", "-l", "eng", "--psm", "6"],
                             capture_output=True, text=True, timeout=timeout_s)
    if res.returncode != 0:
        raise OcrUnavailable("OCR failed: " + res.stderr.strip()[:200])
    return res.stdout
