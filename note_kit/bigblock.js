/* 대단원 꺼내기 답 저장(이 브라우저). 블럭 완료 기록은 복습 사이트에서 손으로 체크한다. */
{
  const NS = "bigblock:" + location.pathname + ":";
  const get = k => { try { return localStorage.getItem(NS + k); } catch (e) { return null; } };
  const set = (k, v) => { try { localStorage.setItem(NS + k, v); } catch (e) {} };
  document.querySelectorAll(".bigrec textarea").forEach(t => {
    const k = "ans:" + t.dataset.k; t.value = get(k) || "";
    t.addEventListener("input", () => set(k, t.value));
  });
}
