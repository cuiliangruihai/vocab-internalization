from __future__ import annotations

import os
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=True)
empty = root / "empty.txt"
empty.write_text("")
os.environ["VOCAB_DATA_DIR"] = str(root / "work")
for key in ("CET_WORD_LIST_PATH", "CET4_WORD_LIST_PATH", "CET6_WORD_LIST_PATH", "KAOYAN_WORD_LIST_PATH", "IELTS_WORD_LIST_PATH"):
    os.environ[key] = str(empty)

from api import deps
from api.init_db import init_db

init_db()
with deps.connect() as conn:
    conn.execute("INSERT INTO users(id,email,password_hash) VALUES('own-account','smoke@example.test','not-a-password')")
    for identity, term in ((None, "canvas"), ("own-account", "project")):
        conn.execute("INSERT INTO learning_items(id,user_id,text,normalized_text,item_type,meaning_zh) VALUES(?,?,?,?,?,?)", (term, identity, term, term, "word", "测试释义"))
init_db()
with deps.connect() as conn:
    # Account data can be newer than anonymous data in a real imported profile.
    conn.execute("UPDATE learning_sets SET updated_at='2099-01-01' WHERE id='personal:user:own-account'")
(root / ".env").write_text("SENSENOVA_AGENT_ENABLED=false\nSENSENOVA_API_KEYS=synthetic-smoke-key\n")
audio = root / "work/pronunciation-audio/1234567890abcdef.wav"
audio.parent.mkdir(parents=True)
audio.write_bytes(b"synthetic-local-audio")

# A synthetic text PDF, with no copyrighted source material or external tools.
lines = ["BT /F1 12 Tf 50 740 Td"]
for index in range(12):
    lines.append(f"(Practice reading local materials and retain progress offline. Line {index + 1}.) Tj 0 -20 Td")
lines.append("ET")
content = "\n".join(lines).encode("ascii")
objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
           b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
           f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream",
           b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
payload = bytearray(b"%PDF-1.4\n")
offsets = [0]
for index, value in enumerate(objects, 1):
    offsets.append(len(payload))
    payload.extend(f"{index} 0 obj\n".encode() + value + b"\nendobj\n")
xref = len(payload)
payload.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
for offset in offsets[1:]:
    payload.extend(f"{offset:010d} 00000 n \n".encode())
payload.extend(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
(root / "sample.pdf").write_bytes(payload)
