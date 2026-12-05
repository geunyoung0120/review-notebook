"use strict";

const main = document.querySelector("#main");
const notice = document.querySelector("#notice");
const validRoutes = new Set(["today", "review", "history", "links"]);
const openSubject = { today: null, history: null };
const dayLabel = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long", timeZone: "UTC" });
const fullDayLabel = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "long", timeZone: "UTC" });
const draftStorageKey = "review-notebook-unsaved";
const pending = new Map();
let state;
let studyDate;
let reviewDate;
let noticeTimer;
let savingCompletion = false;
let finishingReview = false;
let refreshVersion = 0;
let saveTimer;
let saveFailed = false;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function link(label, href, className) {
  const node = element("a", className, label);
  node.href = href;
  return node;
}

function externalLink(label, href, className) {
  if (!href || !/^https?:\/\//i.test(href)) return null;
  const node = link(label, href, className);
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  node.append(element("span", "arrow", "↗"));
  node.lastChild.setAttribute("aria-hidden", "true");
  return node;
}

function button(label, className) {
  const node = element("button", className, label);
  node.type = "button";
  return node;
}

function add(parent, ...children) {
  parent.append(...children.filter(Boolean));
  return parent;
}

function formatDay(day, includeYear = false) {
  return (includeYear ? fullDayLabel : dayLabel).format(new Date(day + "T00:00:00Z"));
}

function timeElement(day, includeYear = false, className) {
  const node = element("time", className, formatDay(day, includeYear));
  node.dateTime = day;
  return node;
}

function showNotice(message, persistent = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  if (!persistent) noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}

async function request(path, data) {
  const options = data ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    keepalive: path === "/api/answer",
  } : {};
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "기록을 저장하지 못했어요.");
  return payload;
}

function entriesOn(day) {
  return state.completions.filter(entry => entry.date === day);
}

function blockList() {
  return state.notes.flatMap(note => note.blocks.map(block => ({ ...block, note })));
}

function blocksOn(day) {
  const ids = new Set(entriesOn(day).map(entry => entry.id));
  return blockList().filter(block => ids.has(block.id));
}

function studyDays() {
  return [...new Set(state.completions.map(entry => entry.date))].sort().reverse();
}

function defaultReviewDate() {
  if (entriesOn(state.yesterday).length) return state.yesterday;
  return studyDays().find(day => day < state.today) || state.yesterday;
}

function datePicker(id, label, day, onChange) {
  const wrapper = element("label", "date-picker");
  wrapper.htmlFor = id;
  const input = element("input");
  input.id = id;
  input.type = "date";
  input.value = day;
  input.max = state.today;
  input.addEventListener("change", () => {
    if (!input.value || !input.validity.valid) {
      input.value = day;
      return;
    }
    onChange(input.value);
    document.getElementById(id)?.focus({ preventScroll: true });
  });
  return add(wrapper, element("span", "", label), input);
}

function heading(id, title, description, control) {
  const titleNode = element("h1", "", title);
  titleNode.id = id;
  titleNode.tabIndex = -1;
  return add(element("div", "screen-heading"),
    add(element("div"), titleNode, description),
    control);
}

function todayHero() {
  const entries = entriesOn(state.today);
  const titles = new Map(blockList().map(block => [block.id, block.title]));
  const done = add(element("section", "today-card"),
    element("h2", "", "오늘 완료한 블럭"),
    add(element("p", "today-count"), element("strong", "", String(entries.length)), element("span", "", "개")));
  if (entries.length) {
    const items = entries.map(entry => element("li", "", titles.get(entry.id) || entry.id));
    done.append(add(element("ul", "today-list"), ...items));
  } else {
    done.append(element("p", "muted", "공부한 블럭을 아래에서 체크해 보세요."));
  }

  const yesterdayCount = entriesOn(state.yesterday).length;
  const target = defaultReviewDate();
  const review = add(element("section", "review-card"),
    element("h2", "", "지난 공부 복습"),
    element("p", "review-count", "대단원 핵심 질문과 꺼내기 질문"));
  if (yesterdayCount === 0 && target !== state.yesterday) {
    review.append(element("p", "review-hint", `복습 문제지는 ${formatDay(target)} 공부 기록을 열어요.`));
  }
  const action = link("", "#review", "review-action");
  action.setAttribute("aria-label", `복습하기, 어제 공부한 블럭 ${yesterdayCount}개`);
  action.addEventListener("click", () => { reviewDate = undefined; });
  const arrow = element("span", "", "→");
  arrow.setAttribute("aria-hidden", "true");
  review.append(add(action, element("span", "", "복습하기"), element("span", "review-action-count", `어제 ${yesterdayCount}개`), arrow));
  return add(element("div", "hero-grid"), done, review);
}

async function changeCompletion(input, block, day) {
  const checked = input.checked;
  const focusId = document.activeElement === input ? input.id : null;
  savingCompletion = true;
  main.querySelectorAll(".unit-row input").forEach(control => { control.disabled = true; });
  try {
    const result = await request(checked ? "/api/done" : "/api/undone", { id: block.id, date: day });
    refreshVersion++;
    state.completions = result.completions;
    showNotice(checked ? `${formatDay(day)} · ${block.title} 완료를 기록했어요.` : `${formatDay(day)} · ${block.title} 기록을 지웠어요.`);
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    savingCompletion = false;
    render();
    if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  }
}

function unitRow(block, index, checked, note, day, ctx) {
  const input = element("input");
  input.id = `unit-${ctx}-${note.id}-${index}`;
  input.type = "checkbox";
  input.checked = checked;
  input.disabled = savingCompletion;
  input.addEventListener("change", () => changeCompletion(input, block, day));
  const mark = element("span", "unit-mark");
  mark.setAttribute("aria-hidden", "true");
  return add(element("li", checked ? "unit-row is-done" : "unit-row"),
    add(element("label", "unit-check"), input, mark, element("span", "unit-title", block.title)),
    add(element("div", "unit-links"), externalLink("시작", block.url_first), externalLink("정리", block.url_end)));
}

/* 과목 버튼 줄 + 펼친 과목의 단원 목록. 한 번에 한 과목만 열린다. ctx = "today" | "history" */
function subjectPicker(day, ctx) {
  const done = new Set(entriesOn(day).map(entry => entry.id));
  const notes = state.notes.filter(note => note.blocks.length);
  if (openSubject[ctx] && !notes.some(note => note.id === openSubject[ctx])) openSubject[ctx] = null;
  const bar = element("div", "subject-bar");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "과목 선택");
  const panel = element("div", "subject-panel");
  panel.id = `subject-panel-${ctx}`;
  for (const note of notes) {
    const count = note.blocks.filter(block => done.has(block.id)).length;
    const open = openSubject[ctx] === note.id;
    const btn = button("", open ? "subject-btn is-open" : "subject-btn");
    btn.setAttribute("aria-expanded", String(open));
    btn.setAttribute("aria-controls", panel.id);
    btn.append(element("span", "subject-name", note.title), element("span", count ? "subject-count has" : "subject-count", count ? `${count}개 완료` : `${note.blocks.length}단원`));
    btn.addEventListener("click", () => {
      openSubject[ctx] = open ? null : note.id;
      render();
      document.querySelector(`#${panel.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    bar.append(btn);
  }
  const current = notes.find(note => note.id === openSubject[ctx]);
  if (current) {
    panel.append(add(element("div", "subject-panel-head"),
      element("h3", "", current.title),
      externalLink("노트 열기", current.url, "subject-open")));
    panel.append(add(element("ul", "unit-list"),
      ...current.blocks.map((block, i) => unitRow(block, i, done.has(block.id), current, day, ctx))));
  } else {
    panel.append(element("p", "subject-hint", notes.length ? "과목 버튼을 누르면 그 과목의 단원(블럭)이 펼쳐져요." : "블럭 자료가 아직 없어요."));
  }
  return add(element("div", "subject-picker"), bar, panel);
}

function todayScreen() {
  const title = heading("today-title", "오늘의 공부", timeElement(state.today, true, "screen-date"));
  const check = add(element("section", "content-section"),
    add(element("div", "section-heading"),
      add(element("div"), element("h2", "", "오늘 끝낸 블럭 체크"),
        element("p", "muted", "대단원을 마치면 과목을 누르고 그 단원을 체크하세요. 지난 날짜는 기록 화면에서 고칠 수 있어요."))),
    subjectPicker(state.today, "today"));
  if (state.warnings.length) check.prepend(add(element("ul", "warnings"), ...state.warnings.map(text => element("li", "", text))));
  return [title, todayHero(), check];
}

function linksScreen() {
  const allCompleted = new Set(state.completions.map(entry => entry.id));
  const title = heading("links-title", "공부자료", element("p", "screen-date", "노트는 claude.ai에서 열려요(채팅·채점 사용 가능)"));
  const cards = state.notes.map(note => {
    const total = note.blocks.length;
    const completed = note.blocks.filter(block => allCompleted.has(block.id)).length;
    const progress = element("progress");
    progress.max = total || 1;
    progress.value = completed;
    progress.setAttribute("aria-label", `${note.title} 누적 진도`);
    return add(element("article", "note-card"),
      add(element("div", "note-top"), element("h3", "", note.title),
        add(element("span", "note-progress"), element("strong", "", completed), element("span", "", ` / ${total} 블럭`))),
      progress,
      externalLink("노트 열기", note.url, "note-open"));
  });
  const focus = add(element("section", "content-section"), element("h2", "", "2주 집중 노트"), add(element("div", "note-grid"), ...cards));
  const otherLinks = state.links.filter(item => !item.note && /^https:\/\//i.test(item.url || ""));
  const extra = add(element("section", "content-section other-section"), element("h2", "", "다른 공부자료"),
    otherLinks.length
      ? add(element("ul", "other-links"), ...otherLinks.map(item => add(element("li"), externalLink(item.title, item.url))))
      : element("p", "muted", "추가 공부자료 링크가 아직 없어요."));
  return [title, focus, extra];
}

function draftKey(payload) {
  return JSON.stringify([payload.date, payload.id, payload.question]);
}

function restoreDrafts() {
  try {
    const drafts = JSON.parse(sessionStorage.getItem(draftStorageKey) || "[]");
    for (const payload of drafts) pending.set(draftKey(payload), { payload });
  } catch {
    // The server still stores answers if session storage is unavailable.
  }
}

function preserveDrafts() {
  try {
    const drafts = [...pending.values()].map(draft => draft.payload);
    if (drafts.length) sessionStorage.setItem(draftStorageKey, JSON.stringify(drafts));
    else sessionStorage.removeItem(draftStorageKey);
  } catch {
    // Answers can still be sent when the browser blocks session storage.
  }
}

function updateSaveStatus(day, message) {
  if ((reviewDate ?? defaultReviewDate()) !== day || currentRoute() !== "review") return;
  const status = document.querySelector("#save-status");
  if (status) status.textContent = message;
  const retry = document.querySelector("#retry-save");
  if (retry) retry.hidden = !saveFailed;
}

function saveDraft(key) {
  const draft = pending.get(key);
  if (!draft) return Promise.resolve(true);
  if (draft.inFlight) return draft.inFlight;
  const payload = draft.payload;
  updateSaveStatus(payload.date, "답을 저장하는 중…");
  draft.inFlight = request("/api/answer", payload).then(({ review }) => {
    const cached = state.reviews[payload.date] ||= { answers: {} };
    const answers = cached.answers ||= {};
    const blockAnswers = answers[payload.id] ||= {};
    blockAnswers[payload.question] = payload.text;
    cached.last_answered_on = review.last_answered_on;
    draft.inFlight = null;
    if (draft.payload !== payload) return saveDraft(key);
    pending.delete(key);
    preserveDrafts();
    if (![...pending.values()].some(item => item.payload.date === payload.date)) {
      saveFailed = false;
      updateSaveStatus(payload.date, "답을 저장했어요.");
    }
    return true;
  }).catch(error => {
    draft.inFlight = null;
    saveFailed = true;
    updateSaveStatus(payload.date, "답 저장을 다시 시도해 주세요.");
    showNotice(error.message, true);
    return false;
  });
  return draft.inFlight;
}

async function flushDrafts(day) {
  clearTimeout(saveTimer);
  const keys = [...pending.keys()].filter(key => !day || pending.get(key).payload.date === day);
  // Wait between writes to keep the browser's keepalive request budget available.
  let saved = true;
  for (const key of keys) saved = await saveDraft(key) && saved;
  return saved;
}

function queueAnswer(payload) {
  const key = draftKey(payload);
  const draft = pending.get(key) || {};
  draft.payload = payload;
  pending.set(key, draft);
  preserveDrafts();
  updateSaveStatus(payload.date, "답을 저장하는 중…");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void flushDrafts(); }, 250);
}

function disclosure(label, content, className) {
  return add(element("details", className), element("summary", "", label), content);
}

function reviewQuestion(block, day, questionIndex, prompt, example, serial) {
  const key = questionIndex === 0 ? "대단원 핵심 질문" : `대단원 꺼내기 질문 ${questionIndex}`;
  const label = questionIndex === 0 ? "① 대단원 핵심 질문" : String(questionIndex) + ".";
  const wrapper = element("div", "question");
  const promptLine = element("p", "question-text", prompt || "노트에서 질문을 확인해 주세요.");
  const input = element("textarea");
  const payload = { date: day, id: block.id, question: questionIndex };
  const saved = state.reviews[day]?.answers?.[block.id]?.[questionIndex];
  input.id = `answer-${serial}-${questionIndex}`;
  promptLine.id = `prompt-${serial}-${questionIndex}`;
  input.rows = 3;
  input.maxLength = 8000;
  input.value = pending.get(draftKey(payload))?.payload.text ?? saved ?? "";
  input.setAttribute("aria-label", key + " 답");
  input.setAttribute("aria-describedby", promptLine.id);
  const printable = element("div", "print-answer", input.value);
  input.addEventListener("input", () => {
    printable.textContent = input.value;
    queueAnswer({ ...payload, text: input.value });
  });
  input.addEventListener("blur", () => { void flushDrafts(); });
  return add(wrapper,
    element(questionIndex === 0 ? "h3" : "span", "question-label", label),
    promptLine, input, printable,
    disclosure("예시 답", element("p", "", example || "이 질문의 예시 답은 아직 준비되지 않았어요."), "example"));
}

function reviewBlock(block, day, index) {
  const core = reviewQuestion(block, day, 0, block.q, "", index);
  const recalls = block.recalls.map((item, i) => reviewQuestion(block, day, i + 1, item.q, item.a, index));
  const summary = add(element("ol"), ...block.summary.map(line => element("li", "", line)));
  const footer = add(element("div", "worksheet-footer"),
    disclosure("흐름 정리", summary, "flow"),
    externalLink("노트에서 다시 보기", block.url_end));
  return add(element("article", "worksheet"),
    add(element("header", "worksheet-heading"), element("p", "", block.note.title), element("h2", "", block.title)),
    core,
    add(element("section", "recalls"), element("h3", "", "② 대단원 꺼내기 질문"), ...recalls),
    footer);
}

async function endReview(day, control) {
  finishingReview = true;
  control.disabled = true;
  try {
    if (!await flushDrafts(day)) return;
    const { review } = await request("/api/review-finished", { date: day });
    refreshVersion++;
    state.reviews[day] = review;
    showNotice("복습 완료를 기록했어요.");
    if (currentRoute() === "review" && (reviewDate ?? defaultReviewDate()) === day) {
      const finish = document.querySelector("#finish-review");
      finish.textContent = "복습 완료";
      finish.disabled = true;
      document.querySelector("#review-finished-label").textContent = `${formatDay(review.finished_on)}에 복습을 마쳤어요.`;
    }
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    finishingReview = false;
    control.disabled = Boolean(state.reviews[day]?.finished_on);
    const currentFinish = document.querySelector("#finish-review");
    if (currentRoute() === "review" && currentFinish) {
      currentFinish.disabled = Boolean(state.reviews[reviewDate ?? defaultReviewDate()]?.finished_on);
    }
  }
}

function reviewScreen() {
  const automaticDate = reviewDate === undefined;
  const day = reviewDate ?? defaultReviewDate();
  const entries = entriesOn(day);
  const blocks = blocksOn(day);
  const title = heading("review-title", "복습 문제지",
    add(element("p", "screen-date print-date"), element("span", "", "공부한 날 "), timeElement(day, true)),
    datePicker("review-date", "공부한 날짜", day, selected => {
      void flushDrafts();
      reviewDate = selected;
      render();
    }));
  const messages = [];
  if (automaticDate && day !== state.yesterday) {
    messages.push(element("p", "info", `어제 공부한 블럭이 없어 가장 최근 공부일인 ${formatDay(day)} 문제지를 열었어요.`));
  }
  if (entries.length > blocks.length) {
    messages.push(element("p", "info", "일부 블럭의 질문 자료가 아직 준비되지 않았어요."));
  }
  if (!blocks.length) {
    const empty = entries.length ? "블럭 자료가 들어오면 문제지가 열려요." : "이 날짜에 완료한 블럭이 없어요.";
    return [title, ...messages, add(element("div", "empty"), element("p", "", empty), link("오늘 화면에서 블럭 체크하기", "#today"))];
  }
  const status = element("p", "save-status", [...pending.values()].some(draft => draft.payload.date === day)
    ? "아직 저장하지 않은 답이 있어요." : "답은 자동으로 저장돼요.");
  status.id = "save-status";
  status.setAttribute("role", "status");
  const retry = button("다시 저장", "text-button");
  retry.id = "retry-save";
  retry.hidden = !saveFailed;
  retry.addEventListener("click", () => { void flushDrafts(day); });
  const print = button("인쇄", "secondary-button");
  print.addEventListener("click", () => window.print());
  const tools = add(element("div", "review-tools"), add(element("div", "save-tools"), status, retry), print);
  const finished = state.reviews[day]?.finished_on;
  const finish = button(finished ? "복습 완료" : "복습 끝", "button");
  finish.id = "finish-review";
  finish.disabled = Boolean(finished) || finishingReview;
  finish.addEventListener("click", () => { void endReview(day, finish); });
  const completion = element("p", "muted", finished ? `${formatDay(finished)}에 복습을 마쳤어요.` : "");
  completion.id = "review-finished-label";
  return [title, ...messages, tools, ...blocks.map((block, i) => reviewBlock(block, day, i)),
    add(element("div", "review-end"), finish, completion)];
}

function historyCard(day, titles) {
  const entries = entriesOn(day);
  const review = state.reviews[day];
  const status = review?.finished_on
    ? `복습 완료 · ${formatDay(review.finished_on)}`
    : "복습 전";
  const open = link("문제지 보기", "#review", "history-link");
  open.addEventListener("click", () => { reviewDate = day; });
  const items = entries.map(entry => {
    const block = titles.get(entry.id);
    return add(element("li"), element("span", "", block?.title || entry.id),
      block && element("span", "muted", block.note.title));
  });
  return add(element("article", "history-card"),
    add(element("header", "history-heading"),
      add(element("div"), add(element("h2"), timeElement(day, true)), element("p", "muted", `완료 블럭 ${entries.length}개`)),
      element("span", review?.finished_on ? "history-status is-finished" : "history-status", status)),
    items.length ? add(element("ul", "history-items"), ...items) : element("p", "muted", "이 날짜의 블럭 완료 기록이 없어요."),
    entries.length > 0 && open);
}

let historyDay;

function shiftDay(day, n) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function grassLevel(count) {
  return count >= 4 ? 4 : count;
}

function grassStats(counts) {
  const days = [...counts.keys()].filter(day => counts.get(day) > 0).sort();
  let streak = 0;
  let day = counts.get(state.today) > 0 ? state.today : shiftDay(state.today, -1);
  while (counts.get(day) > 0) { streak += 1; day = shiftDay(day, -1); }
  let best = 0, run = 0, prev;
  for (const d of days) { run = prev && shiftDay(prev, 1) === d ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  const total = days.reduce((sum, d) => sum + counts.get(d), 0);
  return [["공부한 날", `${days.length}일`], ["완료 블럭", `${total}개`], ["지금 연속", `${streak}일`], ["최장 연속", `${best}일`]];
}

function grass(counts, onPick) {
  const lastDay = state.today;
  const firstSunday = (() => {
    const start = shiftDay(lastDay, -364);
    const dow = new Date(start + "T00:00:00Z").getUTCDay();
    return shiftDay(start, -dow);
  })();
  const table = element("div", "grass");
  table.setAttribute("role", "grid");
  table.setAttribute("aria-label", "최근 1년 공부 잔디. 칸을 누르면 그날 기록이 아래에 나옵니다.");
  const months = element("div", "grass-months");
  const weeks = element("div", "grass-weeks");
  const dayNames = add(element("div", "grass-daynames"), ...["", "월", "", "수", "", "금", ""].map(t => element("span", "", t)));
  let day = firstSunday, col = 0, lastMonth = -1;
  while (day <= lastDay) {
    const week = element("div", "grass-week");
    week.setAttribute("role", "row");
    const month = Number(shiftDay(day, 6).slice(5, 7)); // 그 주에 1일이 들어 있으면 그 달 이름을 단다
    if (month !== lastMonth) {
      const label = element("span", "grass-month", `${month}월`);
      label.style.left = `calc(${col} * var(--cell-step))`;
      months.append(label);
      lastMonth = month;
    }
    for (let i = 0; i < 7; i++, day = shiftDay(day, 1)) {
      if (day > lastDay) { week.append(element("span", "grass-cell is-empty")); continue; }
      const count = counts.get(day) || 0;
      const cell = button("", `grass-cell lv${grassLevel(count)}`);
      cell.dataset.day = day;
      cell.setAttribute("role", "gridcell");
      const label = `${formatDay(day, true)} · 블럭 ${count}개`;
      cell.title = label;
      cell.setAttribute("aria-label", label);
      if (day === historyDay) cell.classList.add("is-selected");
      if (day === state.today) cell.classList.add("is-today");
      const picked = day;
      cell.addEventListener("click", () => onPick(picked));
      week.append(cell);
    }
    weeks.append(week);
    col += 1;
  }
  months.style.width = `calc(${col} * var(--cell-step) + 24px)`;
  const legend = add(element("div", "grass-legend"), element("span", "", "적음"),
    ...[0, 1, 2, 3, 4].map(lv => {
      const sw = element("span", `grass-cell lv${lv}`);
      sw.title = lv === 4 ? "4개 이상" : `${lv}개`;
      return sw;
    }), element("span", "", "많음"),
    element("span", "grass-legend-note", "칸 색 = 그날 완료한 블럭 수 (0 · 1 · 2 · 3 · 4개 이상)"));
  const scroller = add(element("div", "grass-scroll"), add(table, months, add(element("div", "grass-body"), dayNames, weeks)));
  requestAnimationFrame(() => { scroller.scrollLeft = scroller.scrollWidth; });
  return add(element("section", "grass-card"), scroller, legend);
}

function historyScreen() {
  const counts = new Map();
  for (const entry of state.completions) counts.set(entry.date, (counts.get(entry.date) || 0) + 1);
  const studied = [...counts.keys()].sort();
  if (!historyDay) historyDay = studied.length ? studied[studied.length - 1] : state.today;
  const titles = new Map(blockList().map(block => [block.id, block]));
  const title = heading("history-title", "공부 기록", element("p", "screen-date", "하루에 완료한 블럭 수만큼 칸이 진해져요"));
  const stats = add(element("dl", "grass-stats"), ...grassStats(counts).map(([k, v]) =>
    add(element("div"), element("dt", "", k), element("dd", "", v))));
  const detail = element("div", "grass-detail");
  const pick = day => {
    const scroller = main.querySelector(".grass-scroll");
    const left = scroller ? scroller.scrollLeft : null;
    historyDay = day;
    render();
    const again = main.querySelector(".grass-scroll");
    if (again && left !== null) requestAnimationFrame(() => { again.scrollLeft = left; });
    main.querySelector(`.grass-cell[data-day="${day}"]`)?.focus({ preventScroll: true });
  };
  detail.append(historyCard(historyDay, titles));
  const editor = add(element("section", "content-section history-edit"),
    add(element("div", "section-heading"), add(element("div"),
      add(element("h2"), timeElement(historyDay, true), document.createTextNode(" 기록 고치기")),
      element("p", "muted", "잔디에서 날짜를 고른 뒤, 과목을 누르고 그날 끝낸 단원을 체크하거나 해제하세요."))),
    subjectPicker(historyDay, "history"));
  return [title, stats, grass(counts, pick), detail, editor];
}

function currentRoute() {
  const route = location.hash.slice(1);
  return validRoutes.has(route) ? route : "today";
}

function render(focus = false) {
  const route = currentRoute();
  document.querySelectorAll("[data-route]").forEach(node => {
    if (node.dataset.route === route) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  });
  main.className = `layout view-${route}`;
  main.replaceChildren(...{ today: todayScreen, review: reviewScreen, history: historyScreen, links: linksScreen }[route]());
  main.setAttribute("aria-busy", "false");
  if (focus) {
    window.scrollTo(0, 0);
    main.querySelector("h1")?.focus({ preventScroll: true });
  }
}

async function refresh(focus = false) {
  const version = ++refreshVersion;
  try {
    const incoming = await request("/api/state");
    if (version !== refreshVersion) return;
    if (!studyDate || studyDate === state?.today) studyDate = incoming.today;
    state = incoming;
    render(focus);
    const query = new URLSearchParams(location.search);
    if (query.has("done")) {
      const block = blockList().find(item => item.id === query.get("done"));
      if (block) showNotice(`${block.title} 블럭 완료를 기록했어요.`);
      history.replaceState(null, "", location.pathname + location.hash);
    }
    if (pending.size) void flushDrafts();
  } catch (error) {
    if (state) {
      render(focus);
      showNotice(error.message, true);
      return;
    }
    const retry = button("다시 불러오기", "button");
    retry.addEventListener("click", () => { void refresh(); });
    main.replaceChildren(add(element("div", "empty"), element("p", "", error.message), retry));
    main.setAttribute("aria-busy", "false");
  }
}

window.addEventListener("hashchange", () => {
  void refresh(true);
});
document.querySelector(".skip").addEventListener("click", event => {
  event.preventDefault();
  main.focus();
});
window.addEventListener("pagehide", () => { void flushDrafts(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void flushDrafts();
  else if (state && currentRoute() !== "review" && !savingCompletion) void refresh();
});
restoreDrafts();
void refresh();
