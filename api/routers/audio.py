from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from api import deps
from api.utils import row_to_dict

router = APIRouter()


@router.get("/api/audio/{filename}")
def serve_audio(filename: str) -> FileResponse:
    if not re.fullmatch(r"[0-9a-f-]{36}\.wav", filename):
        raise HTTPException(status_code=404, detail="音频不存在")
    asset_id = filename.removesuffix(".wav")
    with deps.connect() as conn:
        asset = row_to_dict(conn.execute("SELECT * FROM audio_assets WHERE id = ?", (asset_id,)).fetchone())
        if not asset:
            asset = row_to_dict(conn.execute("SELECT * FROM word_book_audio_assets WHERE id = ?", (asset_id,)).fetchone())
        if not asset:
            raise HTTPException(status_code=404, detail="音频不存在")
        stored = Path(asset["file_path"])
        file_path = stored if stored.is_absolute() and stored.exists() else deps.AUDIO_DIR / stored.name
        if not file_path.exists() or file_path.parent.resolve() != deps.AUDIO_DIR.resolve():
            raise HTTPException(status_code=404, detail="音频不存在")
        return FileResponse(
            file_path,
            media_type="audio/wav",
            filename=filename,
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )
