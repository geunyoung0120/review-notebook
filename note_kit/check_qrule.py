"""2주 노트 문제 규칙 검사.
규칙: 내용 쪽(시작·흐름·블록 계획·평가 쪽 제외)마다 꺼내기 질문(.qh에 '꺼내기')이 정확히 1개, 쪽의 마지막 문제.
      그 밖의 모든 문제(.q)는 객관식(.q.mc + data-answer + <ol class="choices"> 보기 3~5개). 평가 쪽은 전부 객관식, 꺼내기 0개.
예외: .qh가 '쓰기'로 시작하는 문항은 내 생각을 적는 개인 쓰기 활동(예: 세 문장 초안)이라 규칙에서 뺀다. 꼭 필요한 곳에만.
사용: python3 check_qrule.py <노트.html> [쪽 id 접두어 ...]   (접두어를 주면 그 쪽들만 검사)
"""
import re, sys

SKIP = {"start", "flow", "blocks"}


def pages(h):
    for m in re.finditer(r'<section class="(page[^"]*)" id="([^"]+)"[^>]*>(.*?)</section>', h, re.S):
        yield m.group(2), "test" in m.group(1).split(), m.group(3)


def questions(body):
    # 대단원 정리(.bigend)는 문제(.q)가 아니므로 잘라 낸다
    body = body.split('<div class="bigend"', 1)[0]
    out = []
    starts = [m for m in re.finditer(r'<div class="(q(?: [^"]*)?)"([^>]*)>', body)]
    for i, m in enumerate(starts):
        chunk = body[m.end(): starts[i + 1].start() if i + 1 < len(starts) else len(body)]
        cls = m.group(1).split()
        qh = re.search(r'<p class="qh">(.*?)</p>', chunk, re.S)
        qh = re.sub(r"<[^>]+>", "", qh.group(1)) if qh else ""
        n_choices = len(re.findall(r"<li", chunk.split('<ol class="choices">', 1)[1].split("</ol>", 1)[0])) if '<ol class="choices">' in chunk else 0
        out.append({"mc": "mc" in cls, "ans": "data-answer" in m.group(2), "choices": n_choices,
                    "recall": "꺼내기" in qh, "write": qh.strip().startswith("쓰기"), "qh": qh.strip()[:40]})
    return out


def main():
    path, prefixes = sys.argv[1], sys.argv[2:]
    h = open(path, encoding="utf-8").read()
    bad, n_pages, n_mc, n_rec = [], 0, 0, 0
    for pid, is_test, body in pages(h):
        if pid in SKIP or (prefixes and not any(pid.startswith(p) for p in prefixes)):
            continue
        qs = questions(body)
        n_pages += 1
        rec = [q for q in qs if q["recall"]]
        qs = [q for q in qs if not q["write"]]   # '쓰기 · …' = 개인 쓰기 활동(세 문장 초안 등): 문제 규칙 예외
        other = [q for q in qs if not q["recall"]]
        n_rec += len(rec); n_mc += sum(q["mc"] for q in other)
        if is_test:
            if rec: bad.append(f"{pid}: 평가 쪽에 꺼내기 {len(rec)}개")
            if not other: bad.append(f"{pid}: 평가 쪽에 객관식이 없음")
        else:
            if len(rec) != 1: bad.append(f"{pid}: 꺼내기 {len(rec)}개(1개여야 함)")
            elif qs[-1] is not rec[0]: bad.append(f"{pid}: 꺼내기가 쪽의 마지막 문제가 아님")
            elif rec[0]["mc"]: bad.append(f"{pid}: 꺼내기가 객관식임(주관식이어야 함)")
        for q in other:
            if not (q["mc"] and q["ans"] and 3 <= q["choices"] <= 5):
                bad.append(f"{pid}: 객관식 아님/형식 오류 · {q['qh']} (mc={q['mc']}, 정답={q['ans']}, 보기={q['choices']})")
    print(f"쪽 {n_pages} · 객관식 {n_mc} · 꺼내기 {n_rec} · 위반 {len(bad)}")
    for b in bad[:80]:
        print("  " + b)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
