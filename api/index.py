"""Vercel 서버리스 진입점: server.py의 Handler를 그대로 쓰고 기록은 Neon에 둔다."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server  # noqa: E402

STORE = server.make_store()


class handler(server.Handler):
    store = STORE
