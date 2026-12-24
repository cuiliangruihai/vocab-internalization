"""Operator-only, offline import of a trusted desktop backup into the registered owner's workspace."""
from __future__ import annotations

import argparse
import fcntl
import os
import re
import shutil
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path

from desktop import data as desktop


def import_owner(root: Path, email: str, source: Path, apply: bool = False):
    if not root.is_dir() or not source.is_file():
        raise ValueError('找不到托管卷或桌面备份副本')
    with (root / 'site.lock').open('a+b') as lock:
        try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: raise ValueError('请先停止托管服务再导入') from None
        with closing(sqlite3.connect((root/'accounts.sqlite3').resolve().as_uri()+'?mode=ro',uri=True)) as auth:
            row=auth.execute('SELECT id FROM learners WHERE email=? AND owner=1',(email.strip().lower(),)).fetchone()
        if not row or not re.fullmatch('[a-f0-9]{32}',row[0]): raise ValueError('指定邮箱不是已注册的站主')
        profile=root/'learners'/row[0]; profile.mkdir(parents=True,exist_ok=True,mode=0o700)
        desktop.recover_pending(profile)
        with zipfile.ZipFile(source) as z:
            entries=z.infolist(); total=sum(i.file_size for i in entries)
            if len(entries)>250000 or total>32*1024**3 or total+256*1024**2 > shutil.disk_usage(profile).free:
                raise ValueError('资料超过导入上限或卷空间不足')
        with tempfile.TemporaryDirectory(prefix='.import-',dir=profile) as staging:
            staged=Path(staging)/'work';staged.mkdir(mode=0o700)
            desktop._extract_backup(source, staged)
            database=staged/desktop.DATABASE
            dest=(profile/'work').resolve()
            with closing(sqlite3.connect(database)) as db, db:
                db.execute('PRAGMA trusted_schema=OFF')
                tables=[r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
                if 'users' in tables and db.execute('SELECT 1 FROM users LIMIT 1').fetchone():
                    raise ValueError('此备份含其他登录身份；仅支持桌面单人离线资料')
                for t in tables:
                    if not re.fullmatch('[a-zA-Z0-9_]+',t): raise ValueError('不支持的资料表')
                    columns={r[1] for r in db.execute(f'PRAGMA table_info("{t}")')}
                    if t in {'sync_changes','learning_sync_inbox','learning_sync_outbox','learning_sync_local_state'}:
                        # The server's invite accounts do not use desktop cloud identities or pending uploads.
                        db.execute(f'DELETE FROM "{t}"'); continue
                    for col in ('user_id','user_scope','owner_scope'):
                        if col not in columns: continue
                        condition = 'IS NOT NULL' if col=='user_id' else "NOT IN ('anonymous','global','local')"
                        if db.execute(f'SELECT 1 FROM "{t}" WHERE "{col}" {condition} LIMIT 1').fetchone():
                            raise ValueError('备份含非本机学习者的记录，不自动归并')
                counts=dict(items=db.execute('SELECT count(*) FROM learning_items').fetchone()[0],
                            results=db.execute('SELECT count(*) FROM practice_results').fetchone()[0])
            desktop._rewrite_paths(database,None,dest)
            with closing(sqlite3.connect(database)) as db:
                for table, column in [('audio_assets','file_path'),('word_book_audio_assets','file_path'),('pronunciation_audio_assets','file_path'),('reading_articles','audio_path'),('exam_audio_assets','file_path'),('exam_papers','original_path'),('exam_content_blocks','image_path'),('exam_answer_sources','file_path')]:
                    if column not in {r[1] for r in db.execute(f'PRAGMA table_info("{table}")')}: continue
                    for (value,) in db.execute(f'SELECT "{column}" FROM "{table}" WHERE "{column}" IS NOT NULL'):
                        p=Path(value)
                        if '..' in p.parts or (p.is_absolute() and not p.is_relative_to(dest)):
                            raise ValueError('备份引用了未包含在学习资料目录中的文件；未更改线上数据')
            desktop._check_database(database)
            if apply:
                saved=desktop._install(staged,profile)
                return {**counts,'applied':True,'previousBackup':saved['recoveryPath']}
            return {**counts,'applied':False}


def main():
    parser=argparse.ArgumentParser(description='仅离线核对或迁入站主的桌面备份副本，默认仅预检')
    parser.add_argument('--email',required=True);parser.add_argument('backup',type=Path)
    parser.add_argument('--apply',action='store_true',help='替换站主的托管学习资料；如已有资料先保存可恢复备份')
    args=parser.parse_args()
    try: print(import_owner(Path(os.environ['VOCAB_HOST_ROOT']),args.email,args.backup,args.apply))
    except (KeyError,ValueError,sqlite3.Error,OSError,zipfile.BadZipFile) as e: parser.exit(1,str(e)+'\n')

if __name__=='__main__': main()
