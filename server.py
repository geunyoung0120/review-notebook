"""Serve the local study review site with the Python standard library."""

import argparse
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from threading import Lock
from urllib.parse import parse_qs, urlencode, urlsplit


ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 8737
ADDRESS = f"{HOST}:{PORT}"
ORIGIN = f"http://{ADDRESS}"
MAX_BODY = 64 * 1024
MAX_ANSWER_BYTES = 32 * 1024
FOCUS_NOTES = (
    ("soc", "사회사상 공부 노트"),
    ("psy", "심리학 2주 집중 노트"),
    ("phil", "철학의 역사 노트"),
    ("econ", "경제 공부 노트"),
)
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/error": ("error.html", "text/html; charset=utf-8"),
}
JSON_TYPE = "application/json; charset=utf-8"
# 공부일은 한국 시간 기준이다(Vercel 서버는 UTC로 돈다).
KST = timezone(timedelta(hours=9), "KST")
DATABASE_URL = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or ""
HOSTED = bool(DATABASE_URL)
STORAGE_ERRORS = (OSError, ValueError, TypeError, KeyError)
if HOSTED:
    import psycopg
    from psycopg.types.json import Jsonb
    STORAGE_ERRORS += (psycopg.Error,)


def now_kst():
    return datetime.now(KST).replace(tzinfo=None)


def check_progress(data):
    if data is None:
        return {"completions": [], "reviews": {}}
    if not isinstance(data, dict):
        raise ValueError("progress must be an object")
    data.setdefault("completions", [])
    data.setdefault("reviews", {})
    if not isinstance(data["reviews"], dict) or not isinstance(data["completions"], list):
        raise ValueError("invalid progress fields")
    return data


def web_url(value):
    if not isinstance(value, str):
        return ""
    try:
        parsed = urlsplit(value)
        return value if parsed.scheme in ("http", "https") and parsed.hostname else ""
    except ValueError:
        return ""


def parse_links(path):
    links = []
    in_table = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.lstrip().startswith("|"):
            in_table = False
            continue
        cells = re.split(r"(?<!\\)\|", line.strip().strip("|"))
        if len(cells) < 2:
            continue
        title, link_cell = (cell.strip() for cell in cells[:2])
        if (title, link_cell) in (("노트", "링크"), ("노트 이름", "링크")):
            in_table = True
            continue
        if not in_table:
            continue
        link = re.search(r"https?://[^\s<>\])]+", link_cell)
        url = web_url(link[0] if link else "")
        if title and url:
            links.append({"title": title.replace(r"\|", "|"), "url": url})
    return links


class RequestError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def text(value):
    return value if isinstance(value, str) else ""


def normalized_blocks(raw, note_id):
    if not isinstance(raw, list):
        raise ValueError("blocks must be a list")
    blocks = []
    ids = set()
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("each block must be an object")
        block_id = text(item.get("id"))
        if not block_id.startswith(note_id + "-") or block_id in ids:
            raise ValueError("each block must have a unique, note-prefixed id")
        ids.add(block_id)
        summary = item.get("summary", [])
        recalls = item.get("recalls", [])
        if not isinstance(summary, list) or not isinstance(recalls, list):
            raise ValueError("summary and recalls must be lists")
        order = item.get("order")
        blocks.append({
            "id": block_id,
            "order": order if type(order) is int else len(blocks),
            "title": text(item.get("title")) or block_id,
            "q": text(item.get("q")),
            "summary": [line for line in summary if isinstance(line, str)],
            "recalls": [{"q": text(question.get("q")), "a": text(question.get("a"))}
                        for question in recalls if isinstance(question, dict)],
            "url_first": web_url(item.get("url_first")),
            "url_end": web_url(item.get("url_end")),
        })
    return sorted(blocks, key=lambda block: block["order"])


class Store:
    def __init__(self, data_dir):
        self.blocks_dir = data_dir / "blocks"
        self.progress_path = data_dir / "progress.json"
        self.lock = Lock()

    def catalog(self):
        warnings = []
        # 로컬에서는 상위 폴더 README.md, 배포본에서는 저장소의 links.md를 읽는다.
        for source in (ROOT.parent / "README.md", ROOT / "links.md"):
            try:
                links = parse_links(source)
                break
            except (OSError, UnicodeError):
                continue
        else:
            links = []
            warnings.append("공부자료 링크 표(README.md 또는 links.md)를 읽지 못했어요.")
        notes = []
        for note_id, title in FOCUS_NOTES:
            link = next((link for link in links if link["title"] == title
                         or link["title"].startswith(title + " (")), None)
            note = {"id": note_id, "title": title, "url": link["url"] if link else "", "blocks": []}
            try:
                raw = json.loads((self.blocks_dir / f"{note_id}.json").read_text(encoding="utf-8"))
                if not isinstance(raw, dict) or raw.get("note") != note_id:
                    raise ValueError("unexpected note")
                note["blocks"] = normalized_blocks(raw["blocks"], note_id)
                note["url"] = web_url(raw.get("url")) or note["url"]
                note["title"] = text(raw.get("title")) or title
            except FileNotFoundError:
                pass
            except (OSError, ValueError, KeyError):
                warnings.append(f"{title}의 블럭 자료를 읽지 못했어요. 잠시 뒤 새로고침해 주세요.")
            if link:
                link["note"] = note_id
            notes.append(note)
        return notes, links, warnings

    def read_progress(self):
        try:
            data = json.loads(self.progress_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            data = None
        return check_progress(data)

    @contextmanager
    def mutate(self):
        """기록을 읽어 넘기고, 블록이 예외 없이 끝나면 저장한다."""
        with self.lock:
            progress = self.read_progress()
            yield progress
            self.write_progress(progress)

    def write_progress(self, progress):
        folder = self.progress_path.parent
        folder.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=folder, delete=False) as stream:
                temporary = Path(stream.name)
                json.dump(progress, stream, ensure_ascii=False, indent=2)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.progress_path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    def state(self, today):
        notes, links, warnings = self.catalog()
        progress = self.read_progress()
        return {
            "today": today.isoformat(), "yesterday": (today - timedelta(days=1)).isoformat(),
            "notes": notes, "links": links, "warnings": warnings,
            "completions": progress["completions"], "reviews": progress["reviews"],
        }

    def get_block(self, block_id):
        notes, _, _ = self.catalog()
        for note in notes:
            for block in note["blocks"]:
                if block["id"] == block_id:
                    return block
        raise RequestError("블럭을 찾지 못했어요.", 404)

    def set_completion(self, block_id, day, now, source=None):
        if source:
            self.get_block(block_id)
        with self.mutate() as progress:
            completions = progress["completions"]
            matches = [entry for entry in completions if entry["id"] == block_id and entry["date"] == day]
            if source and not matches:
                completions.append({"id": block_id, "date": day, "at": now.strftime("%H:%M"), "src": source})
            elif not source and matches:
                progress["completions"] = [entry for entry in completions if entry not in matches]
            return progress["completions"]

    def save_review(self, day, now, answer=None):
        with self.mutate() as progress:
            completed = {entry["id"] for entry in progress["completions"] if entry["date"] == day}
            if not completed or (answer and answer[0] not in completed):
                raise RequestError("선택한 날짜의 블럭 완료 기록을 확인해 주세요.", 409)
            review = progress["reviews"].setdefault(day, {"answers": {}})
            if answer is None:
                review.setdefault("finished_on", now.date().isoformat())
                review.setdefault("finished_at", now.strftime("%H:%M"))
            else:
                block_id, question, value = answer
                review.setdefault("answers", {}).setdefault(block_id, {})[str(question)] = value
                review["last_answered_on"] = now.date().isoformat()
            return review


class PgStore(Store):
    """Neon(Postgres)에 기록 문서 하나(JSONB)를 두고 행 잠금으로 고친다."""

    def __init__(self, data_dir, url):
        super().__init__(data_dir)
        self.url = url
        self.ready = False

    def connect(self):
        conn = psycopg.connect(self.url, connect_timeout=10)
        if not self.ready:
            conn.execute("""CREATE TABLE IF NOT EXISTS review_progress (
                id smallint PRIMARY KEY,
                data jsonb NOT NULL,
                updated_at timestamptz NOT NULL DEFAULT now())""")
            conn.execute("INSERT INTO review_progress (id, data) VALUES (1, %s) ON CONFLICT (id) DO NOTHING",
                         (Jsonb({"completions": [], "reviews": {}}),))
            conn.commit()
            self.ready = True
        return conn

    def read_progress(self):
        with self.connect() as conn:
            row = conn.execute("SELECT data FROM review_progress WHERE id = 1").fetchone()
        return check_progress(row[0] if row else None)

    @contextmanager
    def mutate(self):
        # with 블록이 정상 종료하면 커밋, 예외면 롤백한다.
        with self.connect() as conn:
            row = conn.execute("SELECT data FROM review_progress WHERE id = 1 FOR UPDATE").fetchone()
            progress = check_progress(row[0] if row else None)
            yield progress
            conn.execute("UPDATE review_progress SET data = %s, updated_at = now() WHERE id = 1",
                         (Jsonb(progress),))


def make_store(data_dir=ROOT / "data"):
    return PgStore(data_dir, DATABASE_URL) if HOSTED else Store(data_dir)


def request_date(value, today):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise RequestError("날짜를 YYYY-MM-DD 형식으로 골라 주세요.")
    try:
        day = date.fromisoformat(value)
    except ValueError:
        raise RequestError("달력에 있는 날짜를 골라 주세요.") from None
    if day > today:
        raise RequestError("오늘이나 지난 날짜를 골라 주세요.")
    return day.isoformat()


class Handler(BaseHTTPRequestHandler):
    @property
    def store(self):
        return self.server.store

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        pass

    def respond(self, status, content=b"", mime="text/plain; charset=utf-8", headers=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def reply_json(self, status, data):
        self.respond(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), JSON_TYPE)

    def static(self, route, status=200):
        filename, mime = STATIC[route]
        self.respond(status, (ROOT / "web" / filename).read_bytes(), mime)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.check_host()
            route = urlsplit(self.path)
            if route.path == "/health":
                self.respond(200, b"review-site")
            elif route.path in STATIC:
                self.static(route.path)
            elif route.path == "/favicon.ico":
                self.respond(204)
            elif route.path == "/api/state":
                self.reply_json(200, self.store.state(now_kst().date()))
            elif route.path == "/done" and self.command == "GET":
                self.button_done(route.query)
            else:
                self.static("/error", 404)
        except RequestError as error:
            if self.path.split("?", 1)[0] == "/done" and error.status == 404:
                self.static("/error", 404)
            else:
                self.reply_json(error.status, {"error": str(error)})
        except STORAGE_ERRORS as error:
            self.storage_error(error)

    def button_done(self, query):
        mode = self.headers.get("Sec-Fetch-Mode")
        if mode and mode != "navigate":
            raise RequestError("새 탭에서 블럭 완료 링크를 열어 주세요.", 403)
        block_id = parse_qs(query).get("b", [""])[0]
        now = now_kst()
        self.store.set_completion(block_id, now.date().isoformat(), now, "button")
        self.respond(302, headers={"Location": "/?" + urlencode({"done": block_id})})

    def origin(self):
        if HOSTED:
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
            return "https://" + host
        return ORIGIN

    def check_host(self):
        if HOSTED:
            return
        if self.headers.get("Host") != ADDRESS:
            raise RequestError(f"{ORIGIN}에서 복습 사이트를 열어 주세요.", 403)

    def read_json(self):
        if self.headers.get("Origin") not in (None, self.origin()):
            raise RequestError("복습 사이트 화면에서 기록해 주세요.", 403)
        if self.headers.get_content_type() != "application/json":
            raise RequestError("JSON 요청이 필요해요.", 415)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 1 <= length <= MAX_BODY:
                raise RequestError("요청 내용이 비어 있거나 너무 길어요.", 413)
            payload = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            raise RequestError("요청 내용을 읽지 못했어요.") from None
        if not isinstance(payload, dict):
            raise RequestError("요청 내용을 확인해 주세요.")
        return payload

    def do_POST(self):
        try:
            self.check_host()
            route = urlsplit(self.path).path
            if route not in ("/api/done", "/api/undone", "/api/answer", "/api/review-finished"):
                raise RequestError("페이지를 찾지 못했어요.", 404)
            payload = self.read_json()
            now = now_kst()
            day = request_date(payload.get("date", now.date().isoformat()), now.date())
            store = self.store
            if route == "/api/review-finished":
                result = {"review": store.save_review(day, now)}
            else:
                block_id = text(payload.get("id"))
                if not block_id:
                    raise RequestError("블럭을 골라 주세요.")
                if route == "/api/answer":
                    question, value = payload.get("question"), payload.get("text")
                    block = store.get_block(block_id)
                    if type(question) is not int or not 0 <= question <= len(block["recalls"]):
                        raise RequestError("질문 번호를 확인해 주세요.")
                    if not isinstance(value, str) or len(value.encode("utf-8")) > MAX_ANSWER_BYTES:
                        raise RequestError("답이 너무 길어요. 답을 조금 줄여 주세요.")
                    result = {"review": store.save_review(day, now, (block_id, question, value))}
                else:
                    source = "manual" if route == "/api/done" else None
                    result = {"completions": store.set_completion(block_id, day, now, source)}
            self.reply_json(200, result)
        except RequestError as error:
            self.reply_json(error.status, {"error": str(error)})
        except STORAGE_ERRORS as error:
            self.storage_error(error)

    def storage_error(self, error):
        if isinstance(error, (BrokenPipeError, ConnectionResetError)):
            return
        print(f"Storage error: {type(error).__name__}: {error}", file=sys.stderr)
        where = "데이터베이스 연결" if HOSTED else "data/progress.json"
        self.reply_json(500, {"error": f"자료나 기록을 읽고 쓰는 중 문제가 생겼어요. {where}을 확인해 주세요."})


def main():
    global PORT, ADDRESS, ORIGIN
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data", help="블럭 JSON과 기록이 있는 폴더")
    parser.add_argument("--port", type=int, default=PORT, help="시험용 포트(기본 8737)")
    args = parser.parse_args()
    PORT = args.port
    ADDRESS = f"{HOST}:{PORT}"
    ORIGIN = f"http://{ADDRESS}"
    with ThreadingHTTPServer((HOST, PORT), Handler) as server:
        server.store = make_store(args.data_dir.resolve())
        print(f"복습 사이트 · {ORIGIN}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
