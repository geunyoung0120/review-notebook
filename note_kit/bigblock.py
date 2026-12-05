"""대단원(블럭) 핵심 질문·대단원 정리(꺼내기 포함)를 노트 HTML에 끼우고, 복습 사이트용 JSON을 쓴다.

노트 build.py에서 embed() 뒤, 파일을 쓰기 직전에:
    sys.path.insert(0, <공부자료>/복습 사이트/note_kit)
    import bigblock, bigblocks            # bigblocks = 노트 src/의 내용 모듈
    html = bigblock.apply(html, note="econ", note_title="경제 공부 노트",
                          url="https://claude.ai/artifact/...", blocks=bigblocks.BLOCKS)

bigblocks.BLOCKS 형식 (대단원 하나 = 원소 하나, 노트 안 순서대로):
    {"page": "e1-test",            # 그 대단원의 마지막 쪽(평가) id. 정리와 버튼은 이 쪽 맨 끝에 붙는다
     "q": "대단원 핵심 질문 한 문장",  # 대단원 첫 쪽 맨 위에도 같은 문장이 붙는다
     "summary": ["정리 문장", ...],   # 3~6개, 대단원 전체 흐름
     "recalls": [{"q": "꺼내기 질문", "a": "예시 답(2~5문장)"}, ...]}   # 3~4개
블럭 id = f"{note}-{page}". 제목은 그 쪽의 data-group에서 가져온다.
"""
import html as H, json, os, re

PORT = 8737
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(os.path.dirname(HERE), "data", "blocks")


def _e(s):
    return H.escape(s, quote=True)


def _rich(s):
    # 내용 모듈 문장은 <b>, <span class="t"> 정도의 마크업을 허용한다(작성자 = 우리)
    return s


def _plain(s):
    return H.unescape(re.sub(r"<[^>]+>", "", s)).strip()


def _sections(html):
    return [(m.start(), m.group(1), H.unescape(m.group(2)))
            for m in re.finditer(r'<section class="page[^"]*" id="([^"]+)" data-group="([^"]+)"', html)]


def apply(html, note, note_title, url, blocks):
    secs = _sections(html)
    group_of = {pid: g for _, pid, g in secs}
    first_of = {}
    for _, pid, g in secs:
        first_of.setdefault(g, pid)
    out_blocks = []
    for i, b in enumerate(blocks):
        page = b["page"]
        assert page in group_of, f"bigblock: 쪽 id 없음 {page}"
        group = group_of[page]
        bid = f"{note}-{page}"
        first = first_of[group]
        n = len(b["recalls"])
        assert 2 <= n <= 5 and b["q"] and b["summary"], f"bigblock: 내용 부족 {page}"
        # 1) 대단원 첫 쪽 맨 위: 핵심 질문
        top = (f'<div class="bigq" data-block="{bid}"><div class="bigq-h">대단원 핵심 질문 · {_e(group)}</div>'
               f'<p class="bigq-t">{_rich(b["q"])}</p>'
               f'<p class="bigq-s">이 대단원을 다 읽은 뒤, 마지막 쪽의 <b>대단원 정리</b>에서 이 질문에 다시 답합니다.</p></div>')
        m = re.search(r'<section class="page[^"]*" id="%s"[^>]*>' % re.escape(first), html)
        head_end = m.end()
        lead = re.compile(r'<p class="lead">.*?</p>', re.S).search(html, head_end)
        nxt = html.find("</section>", head_end)
        pos = lead.end() if lead and lead.start() < nxt else (re.compile(r'</h1>').search(html, head_end).end())
        html = html[:pos] + "\n" + top + html[pos:]
        # 2) 대단원 마지막 쪽 맨 끝: 대단원 정리 + 꺼내기 + 블럭 완료
        rec = "".join(
            f'<div class="bigrec"><p class="bigrec-h">대단원 꺼내기 {k+1}</p><p class="bigrec-t">{_rich(r["q"])}</p>'
            f'<textarea data-k="{bid}:{k}" rows="3" placeholder="책을 덮고 내 말로 적어 보세요 (이 브라우저에만 저장)"></textarea>'
            f'<details><summary>예시 답</summary><p>{_rich(r["a"])}</p></details></div>'
            for k, r in enumerate(b["recalls"]))
        summ = "".join(f"<li>{_rich(s)}</li>" for s in b["summary"])
        end = (f'<div class="bigend" data-block="{bid}"><h2>대단원 정리 · {_e(group)}</h2>'
               f'<div class="bigq again"><div class="bigq-h">처음에 던진 대단원 핵심 질문</div><p class="bigq-t">{_rich(b["q"])}</p></div>'
               f'<h3>흐름 한 번에 보기</h3><ol class="bigsum">{summ}</ol>'
               f'<h3>대단원 꺼내기 (책 덮고)</h3>{rec}'
               f'<p class="bigend-note">이 대단원을 마쳤으면 <b>복습 사이트</b>의 체크리스트에서 오늘 날짜로 <b>{_e(group)}</b> 블럭을 체크하세요. 다음 날 복습 문제지에 이 핵심 질문과 꺼내기 질문이 나옵니다.</p></div>')
        m = re.search(r'<section class="page[^"]*" id="%s"[^>]*>' % re.escape(page), html)
        close = html.find("</section>", m.end())
        html = html[:close] + end + "\n" + html[close:]
        out_blocks.append({
            "id": bid, "note": note, "order": i, "page": page, "first_page": first, "title": group,
            "q": _plain(b["q"]), "summary": [_plain(s) for s in b["summary"]],
            "recalls": [{"q": _plain(r["q"]), "a": _plain(r["a"])} for r in b["recalls"]],
            "url_first": f"{url}#{first}", "url_end": f"{url}#{page}"})
    css = open(os.path.join(HERE, "bigblock.css"), encoding="utf-8").read()
    js = open(os.path.join(HERE, "bigblock.js"), encoding="utf-8").read()
    # 노트 HTML에 </head>가 없을 수 있어서 스타일과 스크립트를 함께 템플릿 본 스크립트(마지막) 바로 앞에 둔다.
    # 검사 도구가 마지막 스크립트에서 GLOSS를 읽으므로 마지막 자리는 비워 둔다.
    i = html.rfind("<script")
    html = html[:i] + f"<style>{css}</style>\n<script>{js}</script>\n" + html[i:]
    os.makedirs(DATA, exist_ok=True)
    json.dump({"note": note, "title": note_title, "url": url, "blocks": out_blocks},
              open(os.path.join(DATA, f"{note}.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return html
