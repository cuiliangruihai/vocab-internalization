from __future__ import annotations

import hashlib
import html
import json
import os
import re
import shutil
import subprocess
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen
from uuid import uuid4

from api import deps
SOURCE_ROOT = "https://english-exam.lazynote.cn"
SOURCE_USER_AGENT = "learn-English-local-exam-audio/1.0"
CET_CATEGORIES = {"cet4", "cet6"}
AUDIO_READY = "ready"
AUDIO_PENDING = "pending"
AUDIO_SYNCING = "syncing"
AUDIO_FAILED = "failed"
AUDIO_NOT_REQUIRED = "not_required"


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _json(value: Any, fallback: Any) -> Any:
    if value in (None, ""):
        return fallback
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return fallback


def _owner_name(user_id: str | None) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", user_id or "local")


def audio_cache_dir() -> Path:
    return deps.EXAM_AUDIO_DIR / "cache"


def import_local_audio(paper_id: str, user_id: str | None, name: str, payload: bytes, duration_ms: int) -> dict[str, Any]:
    suffix = Path(name).suffix.lower()
    formats = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".mp4": "audio/mp4"}
    valid = (
        suffix == ".wav" and payload[:4] == b"RIFF" and payload[8:12] == b"WAVE"
        or suffix == ".mp3" and (payload.startswith(b"ID3") or len(payload) > 1 and payload[0] == 0xff and payload[1] & 0xe0 == 0xe0)
        or suffix in {".m4a", ".mp4"} and payload[4:8] == b"ftyp"
    )
    if not valid or not 0 < duration_ms <= 18_000_000:
        raise ValueError("无法读取音频，请选择可播放的 MP3、M4A 或 WAV 文件")
    if len(payload) > 50 * 1024 * 1024:
        raise ValueError("音频文件不能超过 50 MB")
    with deps.connect() as conn:
        paper = conn.execute("SELECT exam_category FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        if paper["exam_category"] not in CET_CATEGORIES:
            raise ValueError("这份试卷不需要四、六级听力录音")
    asset_id = str(uuid4())
    directory = audio_cache_dir()
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"local-{asset_id}{suffix}"
    try:
        target.write_bytes(payload)
        with deps.connect() as conn:
            conn.execute(
                """INSERT INTO exam_audio_assets
                   (id,paper_id,source_url,original_name,file_path,mime_type,format,duration_ms,file_size,checksum,transcript,segments_json,status)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (asset_id, paper_id, f"local:{asset_id}", Path(name).name, str(target), formats[suffix], suffix[1:], duration_ms,
                 len(payload), hashlib.sha256(payload).hexdigest(), "[]", "[]", AUDIO_READY),
            )
            refresh_audio_status(conn, paper_id)
            return audio_summary(conn, paper_id)
    except Exception:
        target.unlink(missing_ok=True)
        raise


def _request_bytes(url: str, timeout: int = 30) -> bytes:
    request = Request(url, headers={"User-Agent": SOURCE_USER_AGENT})
    with urlopen(request, timeout=timeout) as response:
        return response.read()


def _source_slug(paper: Any) -> str | None:
    category = str(paper["exam_category"] or "").lower()
    if category not in CET_CATEGORIES or paper["exam_year"] is None:
        return None
    year = int(paper["exam_year"])
    original_name = str(paper["original_name"] or "")
    title = str(paper["title"] or "")
    haystack = f"{original_name} {title}"
    match = re.search(r"(?:cet[46][_-]?)?(20\d{2})[_-](0?[1-9]|1[0-2])[_-](\d+)", haystack, re.I)
    if match:
        return f"{int(match.group(1))}-{int(match.group(2)):02d}-{int(match.group(3))}"
    chinese_match = re.search(r"(20\d{2})\s*年\s*(0?[1-9]|1[0-2])\s*月[\s\S]{0,12}?第?\s*(\d+)\s*套", haystack, re.I)
    if chinese_match:
        return f"{int(chinese_match.group(1))}-{int(chinese_match.group(2)):02d}-{int(chinese_match.group(3))}"
    variant = str(paper["exam_variant"] or "")
    variant_match = re.search(r"(\d+)", variant)
    if variant_match:
        return f"{year}-{int(re.search(r'\b(\d{1,2})\b', haystack).group(1)):02d}-{int(variant_match.group(1))}" if re.search(r"\b(\d{1,2})\b", haystack) else None
    return None


def source_page_url(paper: Any) -> str | None:
    slug = _source_slug(paper)
    category = str(paper["exam_category"] or "").lower()
    return f"{SOURCE_ROOT}/{category}/paper/{slug}/" if slug and category in CET_CATEGORIES else None


def listening_source_page_url(paper: Any) -> str | None:
    slug = _source_slug(paper)
    category = str(paper["exam_category"] or "").lower()
    return f"{SOURCE_ROOT}/{category}/sections/listening/{slug}/" if slug and category in CET_CATEGORIES else None


def _audio_island_props(page: str) -> tuple[str | None, list[dict[str, Any]]]:
    source_url: str | None = None
    pieces: list[dict[str, Any]] = []
    for tag in re.findall(r"<astro-island\b[^>]*>", page, flags=re.I | re.S):
        if "ListeningAudioBar" not in tag:
            continue
        props_match = re.search(r'\bprops="([^"]+)"', tag, flags=re.I | re.S)
        if not props_match:
            continue
        props = html.unescape(props_match.group(1))
        src_match = re.search(r'"src"\s*:\s*\[0\s*,\s*"([^"]+?\.m3u8)"\]', props)
        if src_match:
            source_url = src_match.group(1)
        for match in re.finditer(
            r'"label"\s*:\s*\[0\s*,\s*"([^"]+)"\].{0,320}?"start"\s*:\s*\[0\s*,\s*([0-9.]+)\].{0,120}?"end"\s*:\s*\[0\s*,\s*([0-9.]+)\]',
            props,
            flags=re.S,
        ):
            label, start, end = match.groups()
            section_match = re.search(r"Section\s+([ABC])", label, flags=re.I)
            question_match = re.search(r"(\d+)\s*[–—-]\s*(\d+)\s*题", label)
            pieces.append(
                {
                    "key": f"piece-{len(pieces) + 1}",
                    "label": label,
                    "section": section_match.group(1).upper() if section_match else None,
                    "start_ms": round(float(start) * 1000),
                    "end_ms": round(float(end) * 1000),
                    "question_start": int(question_match.group(1)) if question_match else None,
                    "question_end": int(question_match.group(2)) if question_match else None,
                }
            )
        break
    return source_url, pieces


class _TranscriptParser(HTMLParser):
    """Extract only the original English/Chinese paragraphs from listening pages."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.current_piece: dict[str, Any] | None = None
        self.current_piece_id: str | None = None
        self.current_lang: str | None = None
        self.current_parts: list[str] = []
        self.skip_pno = 0
        self.piece_div_depth = 0
        self.paragraphs: list[dict[str, Any]] = []

    @staticmethod
    def _classes(attrs: list[tuple[str, str | None]]) -> set[str]:
        value = dict(attrs).get("class") or ""
        return set(value.split())

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attrs_dict = dict(attrs)
        classes = self._classes(attrs)
        if tag == "div" and "lt-piece" in classes and re.fullmatch(r"lt-\d+", attrs_dict.get("id") or ""):
            if self.current_piece is not None:
                self._flush_piece()
            self.current_piece_id = attrs_dict["id"]
            self.current_piece = {"piece_key": self.current_piece_id, "english": [], "chinese": []}
            self.piece_div_depth = 1
        elif tag == "div" and self.current_piece is not None:
            self.piece_div_depth += 1
        if tag == "p" and self.current_piece is not None:
            if "lt-en" in classes:
                self.current_lang = "english"
            elif "lt-zh" in classes:
                self.current_lang = "chinese"
            else:
                self.current_lang = None
            self.current_parts = []
        if tag == "span" and "exam-pno" in classes and self.current_lang == "english":
            self.skip_pno += 1

    def handle_endtag(self, tag: str) -> None:
        if tag == "span" and self.skip_pno:
            self.skip_pno -= 1
        if tag == "p" and self.current_piece is not None and self.current_lang:
            text = re.sub(r"\s+", " ", "".join(self.current_parts)).strip()
            if text:
                self.current_piece[self.current_lang].append(text)
            self.current_lang = None
            self.current_parts = []
        if tag == "div" and self.current_piece is not None and self.current_piece_id:
            # The source page closes each transcript piece after its answer
            # analysis. Nested divs do not carry the lt-piece class, so a
            # closing tag is the only reliable boundary available here.
            self.piece_div_depth = max(0, self.piece_div_depth - 1)
            if self.piece_div_depth == 0:
                self._flush_piece()

    def handle_data(self, data: str) -> None:
        if self.current_lang and not self.skip_pno:
            self.current_parts.append(data)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        del tag, attrs

    def close(self) -> None:
        super().close()
        if self.current_piece is not None and self.current_piece_id:
            self._flush_piece()

    def _flush_piece(self) -> None:
        if not self.current_piece or not self.current_piece_id:
            return
        english = self.current_piece.get("english") or []
        chinese = self.current_piece.get("chinese") or []
        if english or chinese:
            self.paragraphs.append(
                {
                    "piece_key": self.current_piece_id,
                    "english": english,
                    "chinese": chinese,
                }
            )
        self.current_piece = None
        self.current_piece_id = None
        self.piece_div_depth = 0

    def handle_comment(self, data: str) -> None:
        del data


def _parse_transcript(page: str) -> list[dict[str, Any]]:
    parser = _TranscriptParser()
    parser.feed(page)
    parser.close()
    return parser.paragraphs


def fetch_source_metadata(paper: Any) -> dict[str, Any]:
    page_url = source_page_url(paper)
    if not page_url:
        raise ValueError("这份 CET 试卷缺少可匹配的年份/套数，无法自动定位真题音频")
    page = _request_bytes(page_url).decode("utf-8", "ignore")
    source_url, pieces = _audio_island_props(page)
    if not source_url:
        raise ValueError("真题详情页没有找到真实听力音频地址")
    transcript: list[dict[str, Any]] = []
    transcript_url = listening_source_page_url(paper)
    if transcript_url:
        try:
            transcript_page = _request_bytes(transcript_url).decode("utf-8", "ignore")
            transcript = _parse_transcript(transcript_page)
        except Exception:
            # Transcript is an enhancement. A verified audio file is still usable
            # when the explanatory source page is temporarily unavailable.
            transcript = []
    return {
        "source_url": source_url,
        "source_page_url": page_url,
        "transcript_url": transcript_url,
        "pieces": pieces,
        "transcript": transcript,
    }


def _cache_path(source_url: str) -> Path:
    digest = hashlib.sha256(source_url.encode("utf-8")).hexdigest()[:32]
    return audio_cache_dir() / f"{digest}.m4a"


def _run_ffprobe(path: Path) -> tuple[int, str]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        import av

        with av.open(str(path)) as container:
            stream = next(iter(container.streams.audio), None)
            duration = float(container.duration or 0) / av.time_base
            codec = stream.codec_context.name if stream is not None else ""
        if duration <= 0 or path.stat().st_size <= 1024 or codec not in {"aac", "mp3", "alac", "opus", "vorbis"}:
            raise RuntimeError("音频文件校验失败")
        return round(duration * 1000), codec
    result = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration:stream=codec_name", "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        check=True,
        capture_output=True,
        text=True,
        timeout=60,
    )
    values = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    durations = [float(value) for value in values if re.fullmatch(r"\d+(?:\.\d+)?", value)]
    if not durations or max(durations) <= 0 or path.stat().st_size <= 1024:
        raise RuntimeError("音频文件校验失败：没有有效时长或文件过小")
    codec = next((value for value in values if re.fullmatch(r"[A-Za-z0-9_]+", value) and not re.fullmatch(r"\d+(?:\.\d+)?", value)), "")
    if codec and codec.lower() not in {"aac", "mp3", "alac", "opus", "vorbis"}:
        raise RuntimeError(f"音频编码不受支持：{codec}")
    return round(max(durations) * 1000), codec or "aac"


def _download_audio(source_url: str, target: Path) -> tuple[int, str, str]:
    ffmpeg = os.environ.get("VOCAB_FFMPEG") or shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("找不到 ffmpeg，无法下载 CET4/CET6 真题听力")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".part.m4a")
    temporary.unlink(missing_ok=True)
    try:
        subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-protocol_whitelist",
                "file,http,https,tcp,tls",
                "-i",
                source_url,
                "-vn",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-movflags",
                "+faststart",
                str(temporary),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=600,
        )
        duration_ms, codec = _run_ffprobe(temporary)
        temporary.replace(target)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        return duration_ms, codec, digest
    except subprocess.CalledProcessError as exc:
        detail = (exc.stderr or exc.stdout or "").strip()
        raise RuntimeError(f"ffmpeg 下载失败{f'：{detail[-500:]}' if detail else ''}") from exc
    finally:
        temporary.unlink(missing_ok=True)


def _paper_audio_status(conn, paper_id: str) -> str:
    paper = conn.execute("SELECT exam_category,status,audio_status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
    if not paper:
        raise LookupError(paper_id)
    if paper["exam_category"] not in CET_CATEGORIES:
        status = AUDIO_NOT_REQUIRED
    else:
        rows = conn.execute("SELECT status,file_path FROM exam_audio_assets WHERE paper_id=?", (paper_id,)).fetchall()
        ready = any(row["status"] == AUDIO_READY and row["file_path"] and Path(row["file_path"]).exists() for row in rows)
        failed = any(row["status"] == AUDIO_FAILED for row in rows)
        status = AUDIO_READY if ready else AUDIO_FAILED if failed else AUDIO_SYNCING if paper["audio_status"] == AUDIO_SYNCING else AUDIO_PENDING
    conn.execute("UPDATE exam_papers SET audio_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (status, paper_id))
    current_status = paper["status"]
    if paper["exam_category"] in CET_CATEGORIES and current_status in {"ready", "needs_audio"}:
        next_status = "ready" if status == AUDIO_READY else "needs_audio"
        conn.execute("UPDATE exam_papers SET status=? WHERE id=?", (next_status, paper_id))
    elif paper["exam_category"] not in CET_CATEGORIES and current_status == "needs_audio":
        conn.execute("UPDATE exam_papers SET status='ready' WHERE id=?", (paper_id,))
    return status


def refresh_audio_status(conn, paper_id: str) -> str:
    """Reconcile the paper gate with the actual on-disk audio asset."""

    return _paper_audio_status(conn, paper_id)


def mark_audio_syncing(conn, paper_id: str) -> None:
    paper = conn.execute("SELECT exam_category,status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
    if not paper or paper["exam_category"] not in CET_CATEGORIES:
        return
    conn.execute("UPDATE exam_papers SET audio_status='syncing',status=CASE WHEN status='ready' THEN 'needs_audio' ELSE status END,updated_at=CURRENT_TIMESTAMP WHERE id=?", (paper_id,))


def _listening_section_id(conn, paper_id: str) -> str | None:
    row = conn.execute(
        "SELECT id FROM exam_sections WHERE paper_id=? AND (lower(title) LIKE '%listening%' OR title LIKE '%听力%') ORDER BY position LIMIT 1",
        (paper_id,),
    ).fetchone()
    if row:
        return row["id"]
    row = conn.execute("SELECT id FROM exam_sections WHERE paper_id=? ORDER BY position LIMIT 1", (paper_id,)).fetchone()
    return row["id"] if row else None


def _audio_asset_row(conn, paper_id: str, source_url: str):
    return conn.execute("SELECT * FROM exam_audio_assets WHERE paper_id=? AND source_url=?", (paper_id, source_url)).fetchone()


def sync_paper_audio(paper_id: str, user_id: str | None = None, *, refresh: bool = False) -> dict[str, Any]:
    """Download and verify the real listening audio for one CET paper."""

    with deps.connect() as conn:
        paper = conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        if paper["exam_category"] not in CET_CATEGORIES:
            return {"paper_id": paper_id, "status": AUDIO_NOT_REQUIRED, "assets": []}
        mark_audio_syncing(conn, paper_id)

    try:
        metadata = fetch_source_metadata(paper)
    except Exception:
        with deps.connect() as conn:
            conn.execute("UPDATE exam_papers SET audio_status='failed',status=CASE WHEN status IN ('ready','needs_audio') THEN 'needs_audio' ELSE status END,updated_at=CURRENT_TIMESTAMP WHERE id=?", (paper_id,))
        raise
    source_url = metadata["source_url"]
    target = _cache_path(source_url)
    section_id: str | None
    with deps.connect() as conn:
        section_id = _listening_section_id(conn, paper_id)
        # A source page can be corrected or remapped later. Keep only the
        # currently matched asset so an obsolete ready asset cannot open the
        # paper when the new source is broken.
        conn.execute(
            "DELETE FROM exam_audio_assets WHERE paper_id=? AND source_url != ?",
            (paper_id, source_url),
        )
        existing = _audio_asset_row(conn, paper_id, source_url)
        asset_id = existing["id"] if existing else str(uuid4())
        conn.execute(
            """
            INSERT INTO exam_audio_assets
              (id,paper_id,section_id,source_url,source_page_url,original_name,file_path,mime_type,format,transcript,segments_json,status,error)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(paper_id,source_url) DO UPDATE SET
              section_id=excluded.section_id,
              source_page_url=excluded.source_page_url,
              original_name=excluded.original_name,
              file_path=excluded.file_path,
              mime_type=excluded.mime_type,
              format=excluded.format,
              transcript=excluded.transcript,
              segments_json=excluded.segments_json,
              status=CASE WHEN exam_audio_assets.status='ready' AND exam_audio_assets.file_path=excluded.file_path THEN 'ready' ELSE 'downloading' END,
              error=NULL,
              updated_at=CURRENT_TIMESTAMP
            """,
            (
                asset_id,
                paper_id,
                section_id,
                source_url,
                metadata["source_page_url"],
                f"{paper['exam_category']}_{_source_slug(paper) or paper_id}.m4a",
                str(target),
                "audio/mp4",
                "m4a",
                _dump(metadata.get("transcript", [])),
                _dump(metadata.get("pieces", [])),
                "pending" if target.exists() and not refresh else "downloading",
                None,
            ),
        )

    try:
        if target.exists() and not refresh:
            duration_ms, codec = _run_ffprobe(target)
            digest = hashlib.sha256(target.read_bytes()).hexdigest()
        else:
            duration_ms, codec, digest = _download_audio(source_url, target)
        with deps.connect() as conn:
            conn.execute(
                "UPDATE exam_audio_assets SET duration_ms=?,file_size=?,checksum=?,status='ready',error=NULL,updated_at=CURRENT_TIMESTAMP WHERE paper_id=? AND source_url=?",
                (duration_ms, target.stat().st_size, digest, paper_id, source_url),
            )
            status = refresh_audio_status(conn, paper_id)
            rows = conn.execute("SELECT * FROM exam_audio_assets WHERE paper_id=? ORDER BY created_at", (paper_id,)).fetchall()
        return {"paper_id": paper_id, "status": status, "assets": [dict(row) for row in rows], "codec": codec}
    except Exception as exc:
        with deps.connect() as conn:
            conn.execute("UPDATE exam_audio_assets SET status='failed',error=?,updated_at=CURRENT_TIMESTAMP WHERE paper_id=? AND source_url=?", (str(exc), paper_id, source_url))
            refresh_audio_status(conn, paper_id)
        raise


def serialize_audio_asset(row: Any, paper_id: str) -> dict[str, Any]:
    return {
        "id": row["id"],
        "paper_id": paper_id,
        "section_id": row["section_id"],
        "status": row["status"],
        "source_url": row["source_url"],
        "source_page_url": row["source_page_url"],
        "audio_url": f"/api/exams/{paper_id}/audio/{row['id']}",
        "original_name": row["original_name"],
        "mime_type": row["mime_type"] or "audio/mp4",
        "format": row["format"] or "m4a",
        "duration_ms": int(row["duration_ms"] or 0),
        "file_size": int(row["file_size"] or 0),
        "segments": _json(row["segments_json"], []),
        "transcript": _json(row["transcript"], []),
        "error": row["error"],
    }


def audio_summary(conn, paper_id: str) -> dict[str, Any]:
    paper = conn.execute("SELECT exam_category,audio_status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
    if not paper:
        raise LookupError(paper_id)
    rows = conn.execute("SELECT * FROM exam_audio_assets WHERE paper_id=? ORDER BY created_at,rowid", (paper_id,)).fetchall()
    required = 1 if paper["exam_category"] in CET_CATEGORIES else 0
    ready = sum(1 for row in rows if row["status"] == AUDIO_READY and row["file_path"] and Path(row["file_path"]).exists())
    status = paper["audio_status"] or (AUDIO_READY if required and ready >= required else AUDIO_NOT_REQUIRED if not required else AUDIO_PENDING)
    return {
        "required": bool(required),
        "status": status,
        "required_count": required,
        "ready_count": ready,
        "assets": [serialize_audio_asset(row, paper_id) for row in rows],
    }


def audio_asset_path(paper_id: str, asset_id: str, user_id: str | None = None) -> tuple[Path, str]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        row = conn.execute("SELECT * FROM exam_audio_assets WHERE id=? AND paper_id=?", (asset_id, paper_id)).fetchone()
    if not paper or not row or row["status"] != AUDIO_READY:
        raise LookupError(asset_id)
    candidate = Path(row["file_path"]).resolve()
    allowed_root = deps.EXAM_AUDIO_DIR.resolve()
    try:
        candidate.relative_to(allowed_root)
    except ValueError as exc:
        raise LookupError(asset_id) from exc
    if not candidate.is_file():
        raise LookupError(asset_id)
    return candidate, row["mime_type"] or "audio/mp4"


def required_audio_statuses(conn, paper_ids: list[str]) -> dict[str, dict[str, int | str]]:
    if not paper_ids:
        return {}
    placeholders = ",".join("?" for _ in paper_ids)
    rows = conn.execute(
        f"SELECT paper_id,status,file_path FROM exam_audio_assets WHERE paper_id IN ({placeholders})",
        paper_ids,
    ).fetchall()
    grouped: dict[str, list[Any]] = {paper_id: [] for paper_id in paper_ids}
    for row in rows:
        grouped.setdefault(row["paper_id"], []).append(row)
    papers = {
        row["id"]: row
        for row in conn.execute(f"SELECT id,exam_category,audio_status FROM exam_papers WHERE id IN ({placeholders})", paper_ids).fetchall()
    }
    result: dict[str, dict[str, int | str]] = {}
    for paper_id in paper_ids:
        paper = papers[paper_id]
        required = 1 if paper["exam_category"] in CET_CATEGORIES else 0
        ready = sum(1 for row in grouped.get(paper_id, []) if row["status"] == AUDIO_READY and row["file_path"] and Path(row["file_path"]).exists())
        result[paper_id] = {
            "status": paper["audio_status"] or (AUDIO_READY if required and ready >= required else AUDIO_NOT_REQUIRED if not required else AUDIO_PENDING),
            "required_count": required,
            "ready_count": ready,
        }
    return result
