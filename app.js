import { CONFIG } from "./config.js";
import { UNITS as ALL_UNITS, PROBLEMS as ALL_PROBLEMS } from "./problems.js";
import { TRACKS, COURSES, LESSONS, PROGRAMS, programOfJoinCode, courseById, lessonById, trackById, coursesOf, courseOfUnit, lessonPath, sectionsOf } from "./content/index.js";
import { conceptName } from "./content/concepts.js";
import { ADDED_LESSONS } from "./content/added.js";
import { VIDEOS, videoById, VIDEO_STATUS } from "./content/videos.js";
import { render as renderMd } from "./md.js";
import { api, ApiError, DEMO_ADMIN_PASSWORD, resetDemo } from "./api.js";
import { runCode, gradeCode, preload, onRunnerState } from "./runner.js";
import { MEDALS, CATEGORIES, TIERS, COLOR_HEX, medalById, medalSvg, medalContext, qualifiedMedals } from "./medals.js";
import { sqlProgram, parseSqlOutput, sqlResultHtml, sqlResultText, sameSqlResult, sqlOrdered } from "./sql.js";

// 커리큘럼: 트랙 > 코스 > 레슨 + 연습문제 (content/index.js). 코스는 unit 번호로 문제와 이어진다.
// 진도는 트랙 레슨 · 연습문제 기준 하나로 본다. (예전 '회차 과제' · '오늘의 과제'는 2026-11-10에 없앴고, problems.js 의 SESSIONS 데이터는 기록용으로만 남아 있다.)
const unitNote = (unitId) => ALL_UNITS.find((u) => u.id === unitId);

// ── 작은 도우미 ───────────────────────────────────────────
const $app = document.getElementById("app");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const byId = Object.fromEntries(ALL_PROBLEMS.map((p) => [p.id, p]));
const TYPE_LABEL = { io: "입출력형", function: "함수형", steps: "단계 실습형", quiz: "개념 퀴즈" };

// 과정: 가입 코드로만 정한다. QAQC8 → QAQC 과정(제조 문제), 그 외 → 기본 데이터 과정(일반 문제). 화면에는 따로 표시하지 않는다.
const domainOf = (p) => p.domain || "mfg";
const program = () => programOfJoinCode(state.session?.student?.org);
// 코스의 연습문제: 개념 퀴즈 먼저, 그다음 문제 순서대로. 과정의 소재(domain)에 맞는 문제만,
// 아직 그 소재의 문제가 없는 코스는 제조 문제를 대신 보여준다 (표시 없이).
function allCourseProblems(c, prog = program()) {
  if (!c?.unit) return [];
  const all = ALL_PROBLEMS.filter((p) => p.unit === c.unit);
  const quiz = all.filter((p) => p.type === "quiz");
  let rest = all.filter((p) => p.type !== "quiz" && domainOf(p) === prog.domain);
  if (!rest.length) rest = all.filter((p) => p.type !== "quiz" && domainOf(p) === "mfg");
  return [...quiz, ...rest];
}
// tip 코스(가볍게 읽고 넘어가는 참고 코스)는 코스 화면 · 진도에 연습문제를 보여 주지 않는다.
// 유닛 문제 데이터와 제출 기록은 그대로 남아 있다.
const courseProblems = (c, prog = program()) => (c?.tip ? [] : allCourseProblems(c, prog));
const courseOf = (p) => courseOfUnit(p.unit);
// 이 문제를 보여주는 과정 (문제 소재와 다른 과정에서 열어도 코스 맥락은 유지)
const problemList = (p) => { const c = courseOf(p); const list = allCourseProblems(c); return list.includes(p) ? list : allCourseProblems(c, PROGRAMS.find((x) => x.domain === domainOf(p)) || program()); };
// 코스 안 번호: Q(개념 퀴즈), 1, 2, …
const cno = (p) => { const i = problemList(p).filter((x) => x.type !== "quiz").indexOf(p); return p.type === "quiz" ? "Q" : String(i + 1); };
const isReady = (c) => c.status !== "planned";
// 트랙 안 몇 번째 날인지(화면 표시용). 코스 id · 진도 기록과는 무관하다.
const dayNo = (c) => coursesOf(c.track).indexOf(c) + 1;
// 코스 페이지 없이 바로 레슨으로 들어간다. 레슨이 여러 개면 아직 안 끝낸 첫 레슨, 레슨이 없는 코스만 코스 페이지.
const courseEntry = (c) => { const l = coreLessons(c).find((x) => !lessonDone(x.id)) || c.lessons[0]; return l && lessonById[l.id]; };
const courseHref = (c) => { const l = courseEntry(c); return l ? `#/l/${l.id}` : `#/c/${c.id}`; };
const lessonDone = (lid) => state.lessons[lid]?.status === "passed";
// 진도 계산과 추천에 쓰는 필수 레슨 (optional: 고르는 레슨은 뺀다)
// 나중에 붙인 레슨(content/added.js)은, 붙이기 전에 그 코스의 원래 레슨을 모두 끝낸 학생에게는 선택(보강) 레슨으로 둔다.
const passedBefore = (lid, at) => { const r = state.lessons[lid]; const t = r?.passed_at || r?.updated_at; return r?.status === "passed" && !!t && new Date(t) < new Date(at); };
const isBonusLesson = (c, l) => {
  const at = ADDED_LESSONS[l.id];
  if (!at || lessonDone(l.id)) return false;
  const original = c.lessons.filter((x) => !x.optional && !ADDED_LESSONS[x.id]);
  return original.length > 0 && original.every((x) => passedBefore(x.id, at));
};
const coreLessons = (c) => c.lessons.filter((l) => !l.optional && !isBonusLesson(c, l));
const solved = (pid) => !!state.progress[pid]?.solved;
const TRACK_COLOR = { violet: "var(--track)", cyan: "var(--cyan)", lime: "var(--accent)", amber: "var(--warn)", green: "var(--pass)", orange: "var(--orange)", rose: "var(--rose)", blue: "var(--blue)" };
const trackStyle = (t) => `style="--tc:${TRACK_COLOR[t.color] || "var(--track)"}"`;

const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  },
  set(key, value) {
    try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch {}
  },
};
const SESSION_KEY = "qaqc-session";
const ADMIN_KEY = "qaqc-admin";
const draftKey = (sid, pid) => `qaqc-draft:${sid}:${pid}`;

// 코드 편집기 글자 크기
const FONT_STEPS = [0.9, 1, 1.15, 1.3, 1.5];
let fontScale = FONT_STEPS.includes(store.get("rb-font")) ? store.get("rb-font") : 1;
function applyFontScale() {
  document.documentElement.style.setProperty("--fs", fontScale);
  document.querySelectorAll("[data-font-label]").forEach((el) => (el.textContent = Math.round(fontScale * 100) + "%"));
  editor?.refresh();
}
function changeFont(dir) {
  const i = FONT_STEPS.indexOf(fontScale) + dir;
  if (i < 0 || i >= FONT_STEPS.length) return;
  fontScale = FONT_STEPS[i];
  store.set("rb-font", fontScale);
  applyFontScale();
}

let toastTimer;
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pyRepr(v) {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string") return "'" + v.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  if (typeof v === "object") return "{" + Object.entries(v).map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(", ") + "}";
  return String(v);
}

function levelDots(n) {
  return `<span class="level" title="난이도 ${n}">${[1, 2, 3].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span>`;
}

function errorMessage(err) {
  const code = err instanceof ApiError ? err.code : "unknown";
  return (
    {
      invalid: "이름 또는 비밀번호가 맞지 않습니다.",
      pin_format: "비밀번호를 확인하세요.",
      password_format: "비밀번호는 6자 이상으로 정하세요.",
      name_format: "이름은 1~40자로 입력하세요.",
      name_taken: "이미 가입된 이름입니다. 본인이면 로그인하고, 동명이인이면 이름 뒤에 숫자를 붙여 주세요 (예: 김민수2).",
      join_code: "가입 코드가 맞지 않습니다. 강사님이 알려 준 코드를 확인하거나, 코드가 없다면 칸을 비워 두세요.",
      code_format: "그룹 코드는 영문·숫자 30자 이내, 이름은 60자 이내로 입력하세요.",
      group_in_use: "이 그룹에 수강생이 있어 삭제할 수 없습니다. 수강생을 먼저 삭제하세요.",
      not_found: "대상을 찾을 수 없습니다. 새로고침 후 다시 시도하세요.",
      locked: "여러 번 틀려서 잠시 잠겼습니다. 잠시 뒤에 다시 시도하거나 강사님께 비밀번호 재발급을 요청하세요.",
      same_password: "지금 비밀번호와 다른 비밀번호로 정하세요.",
      session: "로그인이 만료되었습니다. 다시 로그인해 주세요.",
      google_auth: "구글 인증을 확인하지 못했습니다. 구글로 다시 로그인해 주세요.",
      already_linked: "이 구글 계정이나 학생 계정은 이미 다른 계정과 연결되어 있습니다. 구글로 다시 로그인하거나 강사님께 문의하세요.",
      network: "서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요.",
      server: "서버 오류가 발생했습니다. 잠시 후 다시 시도하세요.",
    }[code] || "알 수 없는 오류가 발생했습니다."
  );
}

// ── 상태 ─────────────────────────────────────────────────
const state = {
  session: store.get(SESSION_KEY), // {token, student:{id,name}}
  adminToken: store.get(ADMIN_KEY),
  progress: {},
  lessons: {}, // {lessonId: {status, quiz_score, updated_at, passed_at}}
  activity: {}, // {"YYYY-MM-DD": 학습 횟수} 한국 시간 기준
  progressLoaded: false,
  adminGroup: store.get("rb-admin-group") ?? "", // "" 전체, "-" 그룹 없음, 그 외 그룹 코드
  adminHideTest: store.get("rb-admin-hide-test") ?? true, // 순위 제외(테스트) 계정을 어드민 집계에서 뺀다
  groups: [],
  runner: "idle",
  medals: {}, // {medalId: earned_at}
  medalsOn: false, // 메달 테이블을 불러왔을 때만 켠다 (마이그레이션 전이면 기능을 숨김)
};
let editor = null;
let cleanupView = null;

onRunnerState((s) => {
  state.runner = s;
  const el = document.querySelector(".engine");
  if (el) renderEngine(el);
});

function renderEngine(el) {
  const label = { idle: "파이썬 준비 전", loading: "파이썬 불러오는 중… (처음 한 번만)", ready: "파이썬 준비됨", error: "파이썬을 불러오지 못했습니다. 새로고침해 주세요." }[state.runner];
  el.className = "engine " + (state.runner === "ready" ? "ready" : state.runner === "error" ? "error" : "");
  el.innerHTML = `<span class="dot"></span>${label}`;
}

async function loadProgress() {
  if (!state.session) return;
  try {
    const res = await api.me(state.session.token);
    state.progress = res.progress || {};
    state.lessons = res.lessons || {};
    state.activity = res.activity || {};
    if (res.student) {
      state.session.student = res.student;
      store.set(SESSION_KEY, state.session);
    }
    try { state.medals = (await api.medals(state.session.token)).medals || {}; state.medalsOn = true; } catch { state.medals = {}; state.medalsOn = false; }
    state.progressLoaded = true;
    awardMedals({ silent: true });
  } catch (err) {
    if (err.code === "session") logout(true);
    else toast(errorMessage(err));
  }
}

function logout(expired) {
  state.session = null;
  state.progress = {};
  state.lessons = {};
  state.activity = {};
  state.medals = {};
  state.medalsOn = false;
  state.progressLoaded = false;
  store.set(SESSION_KEY, null);
  if (expired) toast("로그인이 만료되었습니다. 다시 로그인해 주세요.");
  location.hash = "#/";
  route();
}

// ── 공통 레이아웃 ─────────────────────────────────────────
function topbar({ admin = false } = {}) {
  const demo = api.mode === "demo" ? `<span class="mode-chip" title="이 브라우저에만 저장됩니다">데모 모드</span>` : "";
  const right = admin
    ? `<a class="btn ghost small" href="#/">수강생 화면</a><button class="btn small" data-act="admin-logout">어드민 로그아웃</button>`
    : state.session
      ? `${state.medalsOn ? `<a class="btn small medal-link" href="#/medals" aria-label="내 메달함 (메달 ${Object.keys(state.medals).length}개)">${MEDAL_ICON}메달 <b>${Object.keys(state.medals).length}</b></a>` : ""}<a class="btn ghost small" href="#/guide">사용 방법</a><span class="who"><b>${esc(state.session.student.name)}</b> 님</span><button class="btn ghost small" data-act="logout">로그아웃</button>`
      : `<a class="btn ghost small" href="#/guide">사용 방법</a><button class="btn small" data-act="login">로그인</button><a class="btn small primary" href="#/signup">회원가입</a>`;
  return `<header class="topbar"><div class="topbar-inner">
    <div class="brand-block">
      <a class="brand" href="${admin ? "#/admin" : "#/"}"><img class="brand-mark" src="assets/dl-logo.png" alt="Data Learners" width="40" height="35">
        <span><span class="brand-name">DATA LEARNERS${admin ? " · ADMIN" : ""}</span><br>${brandSub(admin)}</span></a>
    </div>
    ${demo}<span class="spacer"></span>${right}
  </div></header>`;
}

// 가입 코드별 표시: QAQC8 코드로 가입한 수강생은 로고 아래 줄이 기관·기수로 바뀐다
const GROUP_LOGOS = { QAQC8: "assets/sparta.png" };
function brandSub(admin) {
  const st = admin ? null : state.session?.student;
  if (!st?.org_label) return `<span class="brand-course">Learners Build-up · Learning Tracks</span>`;
  const logo = GROUP_LOGOS[st.org] ? `<img src="${GROUP_LOGOS[st.org]}" alt="" width="14" height="14">` : "";
  return `<span class="brand-course org">${logo}${esc(st.org_label)}</span>`;
}

function bindTopbar() {
  $app.querySelectorAll("[data-font]").forEach((b) => b.addEventListener("click", () => changeFont(Number(b.dataset.font))));
  $app.querySelector('[data-act="logout"]')?.addEventListener("click", () => logout(false));
  $app.querySelector('[data-act="login"]')?.addEventListener("click", () => loginModal());
  $app.querySelector('[data-act="admin-logout"]')?.addEventListener("click", () => {
    state.adminToken = null;
    store.set(ADMIN_KEY, null);
    location.hash = "#/admin";
  });
}

// ── 라우팅 ───────────────────────────────────────────────
// 로그인 없이도 홈·트랙·레슨(코드 실행 포함)은 볼 수 있다. 문제 풀이(#/p/…)만 로그인 창을 띄운다.
let shownHash = null; // 지금 화면에 그려져 있는 주소
async function route() {
  const pm = (location.hash || "").match(/^#\/p\/([\w-]+)/);
  if (!state.session && pm && byId[pm[1]]) return askLoginFor(byId[pm[1]]);
  if (cleanupView) { cleanupView(); cleanupView = null; }
  window.confetti?.reset?.();
  // 만족도를 아직 고르지 않은 DAY 완료 팝업(data-lock)은 뒤로 가기 등 주소 변경으로도 닫히지 않는다
  document.querySelectorAll(".overlay:not([data-lock]), .drawer").forEach((el) => el.remove());
  editor = null;
  const hash = location.hash || "#/";
  window.scrollTo(0, 0);
  if (hash.startsWith("#/admin")) return routeAdmin(hash);
  if (hash.startsWith("#/guide")) return viewGuide();
  shownHash = hash;
  if (hash.startsWith("#/google")) {
    if (state.session) { location.hash = "#/"; return; }
    return viewGoogleSignup();
  }
  if (hash.startsWith("#/signup") || hash.startsWith("#/login")) {
    if (state.session) { location.hash = "#/"; return; }
    return hash.startsWith("#/signup") ? viewSignup() : viewLogin();
  }
  if (state.session && !state.progressLoaded) {
    await loadProgress();
    if (!state.session) return; // 로그인 만료: logout()이 다시 그렸다
  }
  const m = hash.match(/^#\/p\/([\w-]+)/);
  if (m && byId[m[1]]) return byId[m[1]].type === "quiz" ? viewQuiz(byId[m[1]]) : viewProblem(byId[m[1]]);
  const l = hash.match(/^#\/l\/([\w-]+)/);
  if (l && lessonById[l[1]]) return viewLesson(lessonById[l[1]]);
  const c = hash.match(/^#\/c\/([\w-]+)/);
  if (c && courseById[c[1]]) {
    const cl = courseEntry(courseById[c[1]]);
    if (cl) { history.replaceState(null, "", `#/l/${cl.id}`); return viewLesson(cl); } // 예전 코스 주소는 레슨으로
    return viewCourse(courseById[c[1]]);
  }
  const t = hash.match(/^#\/t\/([\w-]+)/);
  if (t && trackById[t[1]]) return viewTrack(trackById[t[1]]);
  if (hash.startsWith("#/videos")) return viewVideos();
  if (hash.startsWith("#/medals")) return state.session && state.medalsOn ? viewMedals() : (location.hash = "#/");
  if (/^#\/u\/\d+/.test(hash)) { history.replaceState(null, "", "#/"); } // 예전 회차 과제 주소는 홈으로
  return viewHome();
}
window.addEventListener("hashchange", route);

// ── 로그인 ───────────────────────────────────────────────
function viewLogin() {
  const demo = api.mode === "demo"
    ? `<div class="demo-note"><b>데모 모드</b>입니다. 기록은 이 브라우저에만 저장됩니다. 이름 <code>체험학생</code>, 비밀번호 <code>1234</code>로 들어가 보세요.</div>`
    : "";
  $app.innerHTML = `<main class="login-wrap"><form class="login panel lime" id="login-form" novalidate>
    ${authHead("login")}
    ${demo}
    ${googleBlock()}
    ${loginFields()}
    <div class="login-foot"><span>비밀번호를 잊었다면 강사님께 재발급을 요청하세요.</span><a href="#/admin">강사 로그인</a></div>
  </form></main>`;
  bindLoginForm($app.querySelector("#login-form"), () => goAfterLogin("#/"));
  bindGoogle($app.querySelector("#login-form"));
}

const loginFields = () => `<div class="field"><label for="login-name">이름</label><input id="login-name" autocomplete="username" required maxlength="40"></div>
    <div class="field"><label for="login-pin">비밀번호</label><input id="login-pin" type="password" maxlength="72" autocomplete="current-password" required></div>
    <p class="form-error" id="login-error"></p>
    <button class="btn primary block" type="submit" id="login-btn">들어가기</button>`;

// 로그인 페이지와 로그인 창이 같이 쓰는 폼 동작
function bindLoginForm(form, onSuccess) {
  const pinInput = form.querySelector("#login-pin");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = form.querySelector("#login-name").value.trim();
    const pin = pinInput.value;
    const errEl = form.querySelector("#login-error");
    if (!name) return (errEl.textContent = "이름을 입력하세요.");
    if (!pin) return (errEl.textContent = "비밀번호를 입력하세요.");
    const btn = form.querySelector("#login-btn");
    btn.disabled = true;
    errEl.textContent = "";
    try {
      const res = await api.login(name, pin);
      state.session = { token: res.token, student: res.student };
      store.set(SESSION_KEY, state.session);
      state.progressLoaded = false;
      preload();
      onSuccess();
      if (res.must_change) passwordChangeModal(pin);
    } catch (err) {
      errEl.textContent = errorMessage(err);
      btn.disabled = false;
    }
  });
  form.querySelector("#login-name").focus();
}

// 로그인(또는 가입) 뒤에 갈 곳: 로그인 창을 띄운 문제가 있으면 그 문제로
let afterLogin = null;
function goAfterLogin(fallback) {
  const to = afterLogin || fallback;
  afterLogin = null;
  if (location.hash === to) route(); else location.hash = to;
}

// 로그인 없이 문제를 열면: 보던 화면은 그대로 두고 로그인 창을 띄운다.
// 주소로 바로 들어온 경우에는 그 문제가 있는 레슨을 먼저 그린다.
function askLoginFor(p) {
  const target = `#/p/${p.id}`;
  if (shownHash && !shownHash.startsWith("#/p/") && !shownHash.startsWith("#/login") && !shownHash.startsWith("#/signup")) {
    history.replaceState(null, "", shownHash);
  } else {
    const c = courseOf(p);
    const l = c && c.lessons.length ? lessonById[c.lessons[c.lessons.length - 1].id] : null;
    history.replaceState(null, "", l ? `#/l/${l.id}` : "#/");
    route();
  }
  loginModal({ target, title: p.title });
}

function loginModal({ target = null, title = "" } = {}) {
  document.querySelector(".overlay")?.remove();
  afterLogin = target || location.hash || "#/";
  const wrap = document.createElement("div");
  wrap.className = "overlay";
  wrap.innerHTML = `<form class="login login-modal panel lime" id="login-form" role="dialog" aria-modal="true" aria-labelledby="lm-title" novalidate>
    <button type="button" class="lm-close" data-close aria-label="닫기">×</button>
    <div><div class="eyebrow">Login</div><h2 id="lm-title">${target ? "문제 풀이는 로그인이 필요합니다" : "로그인"}</h2>
      <p class="lead">${target ? `<b>${esc(title)}</b> 문제를 풀고 기록을 남기려면 로그인해 주세요. 레슨과 예제 실행은 로그인 없이도 볼 수 있습니다.` : "로그인하면 레슨 진도와 문제 풀이 기록이 저장됩니다."}</p></div>
    ${api.mode === "demo" ? `<div class="demo-note"><b>데모 모드</b>입니다. 이름 <code>체험학생</code>, 비밀번호 <code>1234</code>로 들어가 보세요.</div>` : ""}
    ${googleBlock()}
    ${loginFields()}
    <div class="login-foot"><span>아직 계정이 없나요? <a href="#/signup" data-signup><b>회원가입</b></a></span><span>비밀번호를 잊었다면 강사님께 문의하세요.</span></div>
  </form>`;
  document.body.appendChild(wrap);
  const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey); };
  function onKey(e) { if (e.key === "Escape") { close(); afterLogin = null; } }
  document.addEventListener("keydown", onKey);
  wrap.addEventListener("click", (e) => {
    if (e.target === wrap || e.target.closest("[data-close]")) { close(); afterLogin = null; }
    else if (e.target.closest("[data-signup]")) close(); // 가입 뒤에도 같은 곳으로 간다
  });
  bindLoginForm(wrap.querySelector("form"), () => { close(); goAfterLogin("#/"); });
  bindGoogle(wrap.querySelector("form"));
}

// 예전 4자리 번호로 로그인하면 바로 새 비밀번호를 정하게 한다 (짧은 번호는 무차별 대입에 약하다)
function passwordChangeModal(oldPw) {
  document.querySelector(".overlay[data-pwchange]")?.remove();
  const wrap = document.createElement("div");
  wrap.className = "overlay";
  wrap.dataset.lock = "";
  wrap.dataset.pwchange = "";
  wrap.innerHTML = `<form class="login login-modal panel lime" role="dialog" aria-modal="true" aria-labelledby="pw-title" novalidate>
    <div><div class="eyebrow">Security</div><h2 id="pw-title">새 비밀번호를 정해 주세요</h2>
      <p class="lead">4자리 번호는 쉽게 추측될 수 있어요. 6자 이상 새 비밀번호로 바꾸면 다음부터 그 비밀번호로 로그인합니다.</p></div>
    <div class="field"><label for="pw-new">새 비밀번호 (6자 이상)</label><input id="pw-new" type="password" minlength="6" maxlength="72" autocomplete="new-password" required></div>
    <div class="field"><label for="pw-new2">새 비밀번호 확인</label><input id="pw-new2" type="password" minlength="6" maxlength="72" autocomplete="new-password" required></div>
    <p class="form-error" id="pw-error"></p>
    <button class="btn primary block" type="submit" id="pw-btn">비밀번호 바꾸기</button>
  </form>`;
  document.body.appendChild(wrap);
  const form = wrap.querySelector("form");
  const errEl = wrap.querySelector("#pw-error");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const p1 = wrap.querySelector("#pw-new").value;
    const p2 = wrap.querySelector("#pw-new2").value;
    if (p1.length < 6) return (errEl.textContent = "비밀번호는 6자 이상으로 정하세요.");
    if (p1 !== p2) return (errEl.textContent = "두 비밀번호가 같지 않습니다.");
    const btn = wrap.querySelector("#pw-btn");
    btn.disabled = true;
    errEl.textContent = "";
    try {
      await api.changePassword(state.session?.token, oldPw, p1);
      wrap.remove();
      toast("비밀번호를 바꿨습니다. 다음부터 새 비밀번호로 로그인하세요.");
    } catch (err) {
      if (err instanceof ApiError && err.code === "session") wrap.remove();
      errEl.textContent = errorMessage(err);
      btn.disabled = false;
    }
  });
  wrap.querySelector("#pw-new").focus();
}

function authHead(active) {
  return `<div><img src="assets/dl-logo.png" alt="Data Learners" width="56" height="49" class="auth-mark"><div class="eyebrow">Data Learners · Python Track</div><h1>러너즈빌드업</h1>
    <p class="lead">개념을 읽고, 영상으로 보고, 바로 풀어 보는 데이터 학습 트랙.</p></div>
    <nav class="login-switch" aria-label="로그인 또는 회원가입">
      <a href="#/login" ${active === "login" ? 'aria-current="page"' : ""}>로그인</a>
      <a href="#/signup" ${active === "signup" ? 'aria-current="page"' : ""}>회원가입</a>
    </nav>`;
}

// ── 구글 로그인 ──────────────────────────────────────────
// 구글 인증은 Supabase Auth(PKCE)로 받고, 바로 google_login 함수로 넘겨 이름+번호 로그인과
// 같은 세션 토큰을 받는다. 처음 온 구글 계정은 #/google 화면에서 이름 · 가입 코드를 정한다.
const GOOGLE_RETURN_KEY = "rb-google-return";
const GOOGLE_PENDING_KEY = "rb-google-pending";
let googleOnPromise = null;
// 켜짐 여부를 4초 안에 못 받으면 꺼진 것으로 본다 (가입 화면이 비어 있지 않도록 이름+비밀번호 폼을 보여 준다)
const googleOn = () => (googleOnPromise ||= Promise.race([api.googleEnabled(), new Promise((r) => setTimeout(r, 4000, false))]));
// 구글은 카카오톡 · 인스타그램 같은 앱 안 브라우저에서 로그인을 막는다. 그때는 다른 브라우저로 열도록 안내한다
const inAppBrowser = () => /KAKAOTALK|Instagram|FBAN|FBAV|\bLine\/|NAVER\(inapp|DaumApps|; wv\)/i.test(navigator.userAgent);
const inAppNote = () => inAppBrowser()
  ? `<p class="inapp-note">앱 안에서 연 화면이라 구글 로그인이 막힐 수 있어요. 메뉴에서 <b>다른 브라우저로 열기</b>를 누르거나 Chrome · Safari에서 이 주소를 열어 주세요.</p>` : "";
const GOOGLE_G = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

function googleBlock() {
  return `<div class="google-block" data-google-block hidden>
    ${inAppNote()}
    <button type="button" class="btn block google-btn" data-google>${GOOGLE_G}<span>Google로 계속하기</span></button>
    <div class="or-line"><span>또는 이름 + 비밀번호로 로그인</span></div>
  </div>`;
}

function bindGoogle(root) {
  const block = root.querySelector("[data-google-block]");
  if (!block) return;
  googleOn().then((on) => { block.hidden = !on; });
  const btn = block.querySelector("[data-google]");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    // 돌아온 뒤 갈 화면: 로그인 창을 띄운 문제가 있으면 그 문제, 아니면 보던 화면
    let back = afterLogin || location.hash || "#/";
    if (/^#\/(login|signup|google)/.test(back)) back = "#/";
    try { localStorage.setItem(GOOGLE_RETURN_KEY, back); } catch {}
    try { await api.googleStart(location.origin + location.pathname); }
    catch { btn.disabled = false; toast("구글 로그인을 시작하지 못했습니다. 새로고침 후 다시 시도하세요."); }
  });
}

// 구글 화면에서 뒤로 가기로 돌아오면 브라우저가 버튼을 눌린 상태로 되살린다. 다시 누를 수 있게 푼다
window.addEventListener("pageshow", (e) => {
  if (e.persisted) document.querySelectorAll("[data-google]").forEach((b) => { b.disabled = false; });
});

function startSession(res) {
  state.session = { token: res.token, student: res.student };
  store.set(SESSION_KEY, state.session);
  state.progressLoaded = false;
  preload();
}

// 구글에서 돌아왔을 때 (?code=… 또는 ?error=…): 첫 화면을 그리기 전에 한 번 처리한다
async function handleGoogleReturn() {
  const q = new URLSearchParams(location.search);
  const hq = new URLSearchParams((location.hash || "").replace(/^#/, ""));
  const code = q.get("code");
  const error = q.get("error_description") || q.get("error") || hq.get("error_description") || (hq.get("error") ? hq.get("error") : null);
  if (!code && !error) return;
  let back = "#/";
  try { back = localStorage.getItem(GOOGLE_RETURN_KEY) || "#/"; localStorage.removeItem(GOOGLE_RETURN_KEY); } catch {}
  history.replaceState(null, "", location.pathname + back); // 주소창에서 code 를 지운다
  if (error) return toast("구글 로그인이 취소되었거나 실패했습니다. " + error.replace(/\+/g, " "));
  try {
    const accessToken = await api.googleExchange(code);
    try {
      const res = await api.googleLogin(accessToken);
      startSession(res);
      toast(`${res.student.name} 님, 환영합니다.`);
    } catch (err) {
      if (err.code !== "need_signup") throw err;
      try {
        sessionStorage.setItem(GOOGLE_PENDING_KEY, JSON.stringify({
          token: accessToken, email: err.email || "", name: err.name || "", needCode: err.join_code_required !== false, back,
        }));
      } catch {}
      history.replaceState(null, "", location.pathname + "#/google");
    }
  } catch (err) {
    toast(errorMessage(err));
  }
}

function viewGoogleSignup() {
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(GOOGLE_PENDING_KEY)); } catch {}
  if (!pending?.token) { location.hash = "#/login"; return; }
  $app.innerHTML = `<main class="login-wrap"><div class="login panel lime">
    <div><img src="assets/dl-logo.png" alt="Data Learners" width="56" height="49" class="auth-mark"><div class="eyebrow">Google · 처음 오셨네요</div><h1>가입 마무리</h1>
      <p class="lead"><b>${esc(pending.email || "구글 계정")}</b>(으)로 처음 들어오셨습니다. 이름만 정하면 바로 시작합니다.</p></div>
    <form id="gs-form" novalidate style="display:grid;gap:14px">
      <div class="field"><label for="gs-name">이름</label><input id="gs-name" autocomplete="name" required maxlength="40" placeholder="실명으로 입력하세요" value="${esc(pending.name || "")}">
        <p class="hint-text">강사님이 제출 현황을 이 이름으로 확인합니다. 구글 계정 이름이 실명이 아니면 실명으로 고쳐 주세요.</p></div>
      <div class="field" ${pending.needCode ? "" : "hidden"}><label for="gs-code">가입 코드 <span class="opt">(선택)</span></label><input id="gs-code" autocomplete="off" maxlength="30" placeholder="예: QAQC8">
        <p class="hint-text">수업에서 받은 코드가 있을 때만 입력하세요. 비워 두면 기본 데이터 과정으로 시작합니다.</p></div>
      <p class="form-error" id="gs-error"></p>
      <button class="btn primary block" type="submit" id="gs-btn">가입하고 시작하기</button>
    </form>
    <details class="google-link">
      <summary>이미 이름 + 비밀번호로 가입했나요? 기존 계정에 구글 연결하기</summary>
      <form id="gl-form" novalidate style="display:grid;gap:14px;margin-top:12px">
        <p class="hint-text" style="margin:0">한 번 연결하면 다음부터는 구글 버튼만 눌러도 기존 기록 그대로 들어옵니다.</p>
        <div class="field"><label for="gl-name">이름</label><input id="gl-name" autocomplete="username" required maxlength="40"></div>
        <div class="field"><label for="gl-pin">비밀번호</label><input id="gl-pin" type="password" maxlength="72" autocomplete="current-password" required></div>
        <p class="form-error" id="gl-error"></p>
        <button class="btn block" type="submit" id="gl-btn">연결하고 들어가기</button>
      </form>
    </details>
    <div class="login-foot"><a href="#/" data-cancel>취소하고 둘러보기</a><a href="#/guide/start">시작 가이드</a></div>
  </div></main>`;
  const done = (res, msg) => {
    try { sessionStorage.removeItem(GOOGLE_PENDING_KEY); } catch {}
    startSession(res);
    toast(msg);
    location.hash = pending.back && !/^#\/(login|signup|google)/.test(pending.back) ? pending.back : "#/";
  };
  // 구글 access token 은 1시간 뒤 만료된다. 만료(401)면 처음부터 다시
  const fail = (errEl, btn, err) => {
    if (err.status === 401 || err.code === "google_auth") {
      try { sessionStorage.removeItem(GOOGLE_PENDING_KEY); } catch {}
      errEl.textContent = "구글 인증 시간이 지났습니다. 로그인 화면에서 Google 버튼을 다시 눌러 주세요.";
      return;
    }
    errEl.textContent = errorMessage(err);
    btn.disabled = false;
  };
  $app.querySelector("[data-cancel]").addEventListener("click", () => { try { sessionStorage.removeItem(GOOGLE_PENDING_KEY); } catch {} });

  const gs = $app.querySelector("#gs-form");
  gs.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = gs.querySelector("#gs-error"), btn = gs.querySelector("#gs-btn");
    const name = gs.querySelector("#gs-name").value.trim();
    const code = gs.querySelector("#gs-code").value.trim();
    if (!name) return (errEl.textContent = "이름을 입력하세요.");
    btn.disabled = true; errEl.textContent = "";
    try { const res = await api.googleSignup(pending.token, name, code); done(res, `${res.student.name} 님, 가입을 환영합니다.`); }
    catch (err) {
      fail(errEl, btn, err);
      // 이미 이름 + 비밀번호로 가입한 학생이 새로 가입하려던 경우: 기존 계정 연결 칸을 열어 준다
      if (err.code === "name_taken") {
        errEl.textContent = "이미 가입된 이름입니다. 본인이면 아래에서 기존 계정에 연결하고, 동명이인이면 이름 뒤에 숫자를 붙여 주세요 (예: 김민수2).";
        $app.querySelector(".google-link").open = true;
        $app.querySelector("#gl-name").value = name;
      }
    }
  });

  const gl = $app.querySelector("#gl-form");
  const pinInput = gl.querySelector("#gl-pin");
  gl.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = gl.querySelector("#gl-error"), btn = gl.querySelector("#gl-btn");
    const name = gl.querySelector("#gl-name").value.trim();
    if (!name) return (errEl.textContent = "이름을 입력하세요.");
    if (!pinInput.value) return (errEl.textContent = "비밀번호를 입력하세요.");
    btn.disabled = true; errEl.textContent = "";
    try { const res = await api.googleLink(pending.token, name, pinInput.value); done(res, `${res.student.name} 님 계정에 구글을 연결했습니다.`); }
    catch (err) { fail(errEl, btn, err); }
  });
  gs.querySelector("#gs-name").focus();
}

// ── 사용 방법 · 코드 작성법 ───────────────────────────────
const codeBlock = (code) => `<pre class="guide-code"><code>${esc(code)}</code></pre>`;
function viewGuide() {
  const back = `<a class="btn small" href="#/">홈으로</a>`;
  $app.innerHTML = `${topbar()}<main class="page guide">
    <div class="hero"><div><div class="eyebrow">Guide</div><h1>사용 방법과 코드 작성법</h1>
      <p>처음이라면 <b>시작하기</b>부터 읽어 보세요. 가입부터 첫 레슨, 첫 문제 제출까지 순서대로 안내합니다.</p></div>${back}</div>

    <nav class="guide-toc panel flat" aria-label="목차">
      <a href="#/guide/start" data-jump="g-start">시작하기</a>
      <a href="#/guide" data-jump="g-use">사이트 사용법</a>
      <a href="#/guide" data-jump="g-io">입출력형</a>
      <a href="#/guide" data-jump="g-fn">함수형</a>
      <a href="#/guide" data-jump="g-steps">단계 실습형</a>
      <a href="#/guide" data-jump="g-mistakes">자주 하는 실수</a>
    </nav>

    <section class="panel lime guide-sec" id="g-start"><div class="eyebrow">00 · Start</div><h2>시작하기: 회원가입부터 첫 문제까지</h2>
      <p>레슨 읽기와 예제 실행은 로그인 없이도 됩니다. <b>진도 저장, 연습문제 제출</b>은 가입하고 로그인해야 열립니다.</p>
      <ol class="guide-steps">
        <li><h3>회원가입</h3>
          <ul><li>오른쪽 위 <b>회원가입</b>을 누릅니다.</li>
          <li data-g="on" hidden><b>Google로 가입하기</b>를 누르고 쓰는 구글 계정을 고릅니다. 비밀번호는 따로 만들지 않습니다.</li>
          <li><b>이름</b>: 실명으로 적으세요. 강사님이 제출 현황을 이 이름으로 확인합니다.</li>
          <li data-g="off"><b>비밀번호</b>: 로그인할 때 씁니다. 6자 이상으로 직접 정하고, 확인 칸에 한 번 더 적습니다.</li>
          <li><b>가입 코드</b>: 수업 시간에 강사님이 알려 준 코드가 있으면 그대로 적습니다. 없으면 비워 두세요. 대소문자는 구분하지 않습니다.</li>
          <li><b>가입하고 시작하기</b>를 누르면 바로 로그인된 상태로 홈으로 갑니다.</li></ul></li>
        <li><h3>다음부터는 로그인</h3>
          <ul><li data-g="on" hidden>오른쪽 위 <b>로그인</b>에서 <b>Google로 계속하기</b>를 누릅니다.</li>
          <li data-g="on" hidden>이름과 비밀번호로 가입했던 분은 그대로 이름과 비밀번호를 넣으면 됩니다.</li>
          <li data-g="off">오른쪽 위 <b>로그인</b>에서 가입한 이름과 비밀번호를 넣습니다.</li>
          <li>로그인은 이 브라우저에 유지됩니다. 다른 컴퓨터나 휴대폰에서도 같은 계정으로 들어오면 진도가 그대로 이어집니다.</li>
          <li>공용 컴퓨터라면 끝날 때 <b>로그아웃</b>을 눌러 주세요.</li></ul></li>
        <li><h3>홈에서 오늘 할 일 고르기</h3>
          <ul><li><b>내 트랙</b>: 최근 공부한 트랙의 진행률입니다. <b>이어서 달리기</b>를 누르면 멈춘 레슨으로 갑니다.</li>
          <li><b>트랙별 진행률</b>: 열린 트랙의 진행률을 한눈에 봅니다. 트랙을 누르면 왼쪽 카드가 그 트랙으로 바뀝니다.</li>
          <li>처음이라면 <b>파이썬 기초</b> 트랙의 Day 1부터 시작하세요.</li></ul></li>
        <li><h3>레슨 한 개를 끝내는 순서</h3>
          <ul><li>본문을 읽고, 예제 코드 칸의 <b>실행</b>을 눌러 결과를 직접 확인합니다. 코드를 고쳐서 다시 실행해도 됩니다.</li>
          <li>영상이 있는 레슨은 본문 중간에서 바로 재생됩니다.</li>
          <li>맨 아래 <b>체크 퀴즈</b>를 모두 맞히면 레슨이 완료(✓)됩니다.</li>
          <li>코스의 마지막 레슨을 마치면 <b>연습문제 풀기</b>로 넘어갑니다.</li></ul></li>
        <li><h3>연습문제 풀고 제출하기</h3>
          <ul><li>코드를 쓰고 <b>실행</b>으로 확인한 뒤 <b>제출</b>을 누르면 채점됩니다.</li>
          <li>처음 맞히면 몇 번째로 맞혔는지 알려 줍니다. 틀려도 몇 번이든 다시 제출할 수 있습니다.</li>
          <li>문제 유형별 답 내는 법은 아래 <a href="#/guide" data-jump="g-io">입출력형</a>, <a href="#/guide" data-jump="g-fn">함수형</a>, <a href="#/guide" data-jump="g-steps">단계 실습형</a>을 참고하세요.</li></ul></li>
      </ol>
      <div class="table-scroll"><table class="ex-table guide-table"><thead><tr><th>가입 · 로그인할 때 이런 메시지가 뜨면</th><th>이렇게 하세요</th></tr></thead><tbody>
        <tr><td>이미 가입된 이름입니다</td><td>본인이면 <b>로그인</b>으로 들어가세요. 동명이인이면 이름 뒤에 숫자를 붙여 가입합니다 (예: 김민수2).</td></tr>
        <tr><td>가입 코드가 맞지 않습니다</td><td>강사님이 알려 준 코드를 다시 확인하세요. 앞뒤 공백은 신경 쓰지 않아도 됩니다.</td></tr>
        <tr data-g="on" hidden><td>구글 화면에서 액세스가 차단되었다고 나옵니다</td><td>카카오톡 같은 앱 안에서 연 화면일 수 있습니다. Chrome이나 Safari에서 주소를 다시 열어 주세요.</td></tr>
        <tr><td>이름 또는 비밀번호가 맞지 않습니다</td><td>가입할 때 쓴 이름을 띄어쓰기까지 똑같이 적었는지 확인하세요.</td></tr>
        <tr><td>5번 틀려서 잠시 잠겼습니다</td><td>5분 뒤에 다시 시도하세요. 비밀번호가 기억나지 않으면 강사님께 재발급을 요청합니다.</td></tr>
        <tr><td>로그인이 만료되었습니다</td><td>다시 로그인하면 됩니다. 저장된 진도는 사라지지 않습니다.</td></tr>
      </tbody></table></div>
    </section>

    <section class="panel guide-sec" id="g-use"><div class="eyebrow">01 · Basics</div><h2>사이트 사용법</h2>
      <div class="guide-grid">
        <div><h3>실행과 제출의 차이</h3>
          <ul><li><b>실행</b>: 코드를 돌려 출력만 보여 줍니다. 채점도 기록도 하지 않습니다.</li>
          <li><b>제출</b>: 공개 예시와 숨은 테스트로 채점하고, 결과가 강사님 화면에 기록됩니다.</li>
          <li>제출은 몇 번을 해도 괜찮습니다. 처음 정답을 맞힌 시각으로 순위가 정해집니다.</li></ul></div>
        <div><h3>입력값 넣어 보기</h3>
          <ul><li>입출력형은 편집기 아래 <b>실행할 때 넣을 입력값</b> 칸에 값을 적고 실행하면 <code>input()</code>이 그 값을 읽습니다.</li>
          <li><code>input()</code>을 여러 번 쓰면 한 줄에 하나씩 적으세요.</li></ul></div>
        <div><h3>단축키</h3>
          <ul><li><kbd>Ctrl</kbd> + <kbd>Enter</kbd> 실행</li><li><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Enter</kbd> 제출</li>
          <li>Mac은 <kbd>Ctrl</kbd> 대신 <kbd>Cmd</kbd>도 됩니다.</li></ul></div>
        <div><h3>작성 중인 코드</h3>
          <ul><li>코드는 이 브라우저에 자동 저장됩니다. 다른 컴퓨터에서는 처음 코드로 보입니다.</li>
          <li><b>초기화</b>를 두 번 누르면 처음 코드로 돌아갑니다.</li></ul></div>
      </div>
    </section>

    <section class="panel guide-sec" id="g-io"><div class="eyebrow">02 · Input / Output</div><h2>입출력형: <code>input()</code>으로 읽고 <code>print()</code>로 출력</h2>
      <p>채점기가 입력값을 넣어 주고, 내 코드가 <b>화면에 출력한 글자</b>를 정답과 비교합니다.</p>
      <div class="guide-grid">
        <div><h3>정답 예시</h3>${codeBlock(`lot = int(input("로트 번호: "))   # 문자열 → 정수

if lot % 2 == 0:
    print("A라인 배정")
else:
    print("B라인 배정")`)}</div>
        <div><h3>꼭 지킬 것</h3>
          <ul><li><code>input()</code>은 항상 <b>문자열</b>을 돌려줍니다. 숫자로 계산하려면 <code>int()</code>나 <code>float()</code>로 바꾸세요.</li>
          <li>출력 문구는 문제의 <b>출력 형식과 글자 하나까지 같아야</b> 합니다. 띄어쓰기, 단위, 마침표를 확인하세요.</li>
          <li><code>input("안내 문구")</code>의 안내 문구는 채점에 포함되지 않으니 자유롭게 써도 됩니다.</li>
          <li>한 줄에 값이 여러 개면 <code>input().split()</code>으로 나눕니다.</li></ul>
          ${codeBlock(`a, b = map(int, input().split())   # "3 5" → 3, 5`)}</div>
      </div>
    </section>

    <section class="panel guide-sec" id="g-fn"><div class="eyebrow">03 · Function</div><h2>함수형: <code>solution</code> 함수가 답을 <code>return</code></h2>
      <p>프로그래머스와 같은 방식입니다. 채점기가 <code>solution(...)</code>을 여러 값으로 호출하고 <b>돌려준 값(return)</b>을 정답과 비교합니다.</p>
      <div class="guide-grid">
        <div><h3>정답 예시</h3>${codeBlock(`def solution(codes):
    # codes 예: ["OK", "NG", "OK"]
    count = 0
    for c in codes:
        if c == "NG":
            count += 1
    return count          # print가 아니라 return`)}</div>
        <div><h3>꼭 지킬 것</h3>
          <ul><li>함수 이름 <code>solution</code>과 매개변수는 <b>바꾸지 마세요</b>.</li>
          <li><code>print()</code>는 확인용일 뿐 채점되지 않습니다. 답은 반드시 <code>return</code>하세요.</li>
          <li><code>input()</code>은 쓰지 않습니다. 값은 매개변수로 들어옵니다.</li>
          <li>돌려주는 <b>자료형</b>도 맞아야 합니다. 리스트를 원하면 리스트로, 정수를 원하면 정수로 돌려주세요. 실수는 아주 작은 오차까지 허용합니다.</li>
          <li><b>실행</b>을 누르면 공개 예시 값으로 <code>solution</code>을 호출해 돌려준 값을 보여 줍니다.</li></ul></div>
      </div>
    </section>

    <section class="panel guide-sec" id="g-steps"><div class="eyebrow">04 · Steps</div><h2>단계 실습형: 정해진 <b>변수</b>에 값을 담기</h2>
      <p>NumPy 실습 문제입니다. 코드가 끝난 뒤 채점기가 <b>변수 이름으로 값을 꺼내</b> 단계별로 확인합니다. 출력 모양은 채점하지 않습니다.</p>
      <div class="guide-grid">
        <div><h3>정답 예시</h3>${codeBlock(`import numpy as np

defects = np.array([12, 8, 15, 10, 5])
production = np.array([1000, 1050, 980, 1020, 950])

total_defects = np.sum(defects)            # 1단계
daily_defect_rate = np.round(
    defects / production * 100, 2)         # 3단계`)}</div>
        <div><h3>꼭 지킬 것</h3>
          <ul><li>문제에 적힌 <b>변수 이름을 그대로</b> 쓰세요. <code>total_defect</code>처럼 한 글자만 달라도 오답입니다.</li>
          <li>처음 코드의 <code>변수 = </code> 오른쪽 빈자리에 계산식을 채우면 됩니다. 비워 둔 채 실행하면 SyntaxError가 납니다.</li>
          <li>단계마다 따로 채점되니, 맞힌 단계와 틀린 단계를 결과에서 확인하세요.</li>
          <li>NumPy는 처음 실행할 때 불러오느라 10초 정도 걸릴 수 있습니다.</li></ul></div>
      </div>
    </section>

    <section class="panel guide-sec" id="g-mistakes"><div class="eyebrow">05 · Troubleshooting</div><h2>자주 하는 실수</h2>
      <div class="table-scroll"><table class="ex-table guide-table"><thead><tr><th>오류 · 증상</th><th>원인</th><th>고치는 법</th></tr></thead><tbody>
        <tr><td><code>TypeError</code> ... str and int</td><td>input()으로 받은 문자열을 바로 계산</td><td><code>int(input())</code>로 변환</td></tr>
        <tr><td><code>ValueError</code> invalid literal</td><td><code>int("10.5")</code>처럼 소수를 정수로 변환</td><td><code>float()</code> 사용</td></tr>
        <tr><td><code>IndentationError</code></td><td>들여쓰기 칸 수가 맞지 않음</td><td><code>if</code>, <code>for</code>, <code>def</code> 아래는 스페이스 4칸</td></tr>
        <tr><td><code>EOFError</code></td><td>입력값보다 <code>input()</code>을 더 많이 호출</td><td>실행 입력값 칸에 줄 수를 맞추기</td></tr>
        <tr><td>출력은 맞는데 오답</td><td>띄어쓰기·단위·문장부호 차이</td><td>결과의 기대값과 내 출력을 한 글자씩 비교</td></tr>
        <tr><td>함수형인데 결과가 <code>None</code></td><td><code>return</code> 없이 <code>print</code>만 함</td><td>마지막에 <code>return 답</code></td></tr>
        <tr><td>6초가 지나 중단됨</td><td>반복문이 끝나지 않음</td><td><code>while</code> 조건이 언젠가 거짓이 되는지 확인</td></tr>
      </tbody></table></div>
    </section>
  </main>`;
  // 가입 · 로그인 안내는 구글 로그인이 켜져 있는지에 맞춰 보여 준다
  const guide = $app.querySelector(".guide");
  googleOn().then((on) => guide.querySelectorAll("[data-g]").forEach((el) => { el.hidden = (el.dataset.g === "on") !== on; }));
  bindTopbar();
  $app.querySelectorAll("[data-jump]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
    })
  );
  // #/guide/start 처럼 들어오면 그 절로 바로 이동 (수강생에게 링크로 안내할 때)
  const jump = { start: "g-start" }[(location.hash.match(/^#\/guide\/(\w+)/) || [])[1]];
  if (jump) requestAnimationFrame(() => document.getElementById(jump)?.scrollIntoView({ block: "start" }));
}

// ── 회원가입 ─────────────────────────────────────────────
// 새 가입은 구글로 받는다. 이름 · 가입 코드는 구글 인증 뒤 #/google 화면에서 정한다.
// 구글 로그인이 꺼져 있거나 켜짐 여부를 못 받으면 이름 + 비밀번호 폼으로 받는다 (가입이 막히지 않도록).
const signupFoot = () => `<div class="login-foot"><span>이미 가입했다면 <a href="#/login"><b>로그인</b></a>으로 들어가세요. 처음이라면 <a href="#/guide/start">시작 가이드</a></span><a href="#/admin">강사 로그인</a></div>`;
async function viewSignup() {
  $app.innerHTML = `<main class="login-wrap"><div class="login panel lime" id="signup-google">
    ${authHead("signup")}
    <div class="google-block" data-google-block hidden>
      ${inAppNote()}
      <button type="button" class="btn block google-btn" data-google>${GOOGLE_G}<span>Google로 가입하기</span></button>
      <p class="signup-hint">비밀번호를 따로 만들지 않습니다. 구글 계정을 고른 다음 이름을 확인하면 바로 시작합니다. 수업에서 받은 가입 코드가 있으면 그때 입력하세요.</p>
    </div>
    <p class="signup-hint" data-signup-wait role="status">가입 화면을 준비하고 있습니다.</p>
    ${signupFoot()}
  </div></main>`;
  const root = $app.querySelector("#signup-google");
  bindGoogle(root);
  const on = await googleOn();
  if (!root.isConnected) return; // 기다리는 사이 다른 화면으로 옮겼다
  if (!on) return viewSignupForm();
  root.querySelector("[data-signup-wait]").remove();
}

function viewSignupForm() {
  $app.innerHTML = `<main class="login-wrap"><form class="login panel lime" id="signup-form" novalidate>
    ${authHead("signup")}
    <div class="field"><label for="su-name">이름</label><input id="su-name" autocomplete="name" required maxlength="40" placeholder="실명으로 입력하세요">
      <p class="hint-text">강사님이 제출 현황을 이 이름으로 확인합니다.</p></div>
    <div class="field"><label for="su-pin">비밀번호</label><input id="su-pin" type="password" maxlength="72" autocomplete="new-password" required>
      <p class="hint-text">6자 이상. 영문 · 숫자 · 기호 모두 쓸 수 있습니다.</p></div>
    <div class="field"><label for="su-pin2">비밀번호 확인</label><input id="su-pin2" type="password" maxlength="72" autocomplete="new-password" required></div>
    <div class="field" id="su-code-field" hidden><label for="su-code">가입 코드 <span class="opt">(선택)</span></label><input id="su-code" autocomplete="off" maxlength="30" placeholder="예: QAQC8">
      <p class="hint-text">수업에서 받은 코드가 있을 때만 입력하세요. 비워 두면 기본 데이터 과정으로 시작합니다.</p>
      ${api.mode === "demo" ? '<p class="hint-text">데모 모드의 가입 코드는 <code>QAQC8</code>입니다.</p>' : ""}</div>
    <p class="form-error" id="su-error"></p>
    <button class="btn primary block" type="submit" id="su-btn">가입하고 시작하기</button>
    ${signupFoot()}
  </form></main>`;
  const form = $app.querySelector("#signup-form");
  const pins = [form.querySelector("#su-pin"), form.querySelector("#su-pin2")];
  form.querySelector("#su-name").focus();
  let needCode = true;
  api.signupInfo().then((res) => {
    needCode = !!res.join_code_required;
    form.querySelector("#su-code-field").hidden = !needCode;
  }).catch(() => (form.querySelector("#su-code-field").hidden = false));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = form.querySelector("#su-error");
    const name = form.querySelector("#su-name").value.trim();
    const [pin, pin2] = pins.map((el) => el.value);
    const code = form.querySelector("#su-code").value.trim();
    if (!name) return (errEl.textContent = "이름을 입력하세요.");
    if (pin.length < 6) return (errEl.textContent = "비밀번호는 6자 이상으로 정하세요.");
    if (pin !== pin2) return (errEl.textContent = "비밀번호 확인이 일치하지 않습니다.");
    const btn = form.querySelector("#su-btn");
    btn.disabled = true;
    errEl.textContent = "";
    try {
      const res = await api.signup(name, pin, code);
      state.session = { token: res.token, student: res.student };
      store.set(SESSION_KEY, state.session);
      state.progressLoaded = false;
      preload();
      toast(`${res.student.name} 님, 가입을 환영합니다.`);
      goAfterLogin("#/");
    } catch (err) {
      errEl.textContent = errorMessage(err);
      btn.disabled = false;
    }
  });
}

// ── 홈 · 트랙 · 코스 · 레슨 · 영상 ─────────────────────────
// 상태는 아이콘 하나로: ✓ 정답, • 시도함, ○ 아직
function statusIcon(pid) {
  const p = state.progress[pid];
  if (p?.solved) return `<span class="st st-solved" title="정답">✓</span>`;
  if (p) return `<span class="st st-tried" title="시도 ${p.attempts}회">•</span>`;
  return `<span class="st st-none" title="미제출">○</span>`;
}
function lessonIcon(lid) {
  const s = state.lessons[lid]?.status;
  if (s === "passed") return `<span class="st st-solved" title="완료">✓</span>`;
  if (s === "viewed") return `<span class="st st-tried" title="읽는 중">•</span>`;
  return `<span class="st st-none" title="아직">○</span>`;
}
const firstUnsolved = (list) => list.find((p) => !solved(p.id));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const pmark = (p) => p.type === "quiz" ? '<span class="pmark quiz" title="개념 퀴즈">퀴즈</span>' : p.challenge ? '<span class="pmark challenge" title="도전 문제">도전</span>' : "";
const domainMark = () => ""; // 과정 구분은 화면에 표시하지 않는다

function courseStats(c) {
  const ls = coreLessons(c), ps = courseProblems(c);
  return { lessons: ls.length, lessonsDone: ls.filter((l) => lessonDone(l.id)).length, problems: ps.length, solved: ps.filter((p) => solved(p.id)).length };
}
function trackStats(t) {
  const sum = { lessons: 0, lessonsDone: 0, problems: 0, solved: 0, courses: 0, ready: 0 };
  for (const c of coursesOf(t.id)) {
    sum.courses++;
    if (!isReady(c)) continue;
    sum.ready++;
    const s = courseStats(c);
    for (const k of ["lessons", "lessonsDone", "problems", "solved"]) sum[k] += s[k];
  }
  return sum;
}

// ── 일일 학습: 오늘의 학습 플랜 ──────────────────────────────────────
// 날짜는 한국 시간 기준 "YYYY-MM-DD". 서버의 activity(날짜별 학습 횟수)에 이 브라우저에서 한 학습을 더한다.
const dayKey = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(d);
function bumpActivity() { const k = dayKey(); state.activity[k] = (state.activity[k] || 0) + 1; }

// 오늘의 학습: 레슨 1개 + 연습문제로 3단계. 하루 동안은 같은 목록을 유지한다 (이 브라우저에 저장).
// 홈 카드는 없앴고(2026-11-10), '오늘 할 일 끝' 메달(daily-clear) 판정에만 쓴다.
const PLAN_SIZE = 3;
function pickPlan() {
  const items = [];
  const ready = TRACKS.flatMap((t) => coursesOf(t.id).filter(isReady));
  const recent = Object.entries(state.lessons)
    .filter(([id, v]) => lessonById[id] && !lessonById[id].optional && v.status !== "passed")
    .sort((a, b) => String(b[1].updated_at || "").localeCompare(String(a[1].updated_at || "")))[0];
  let lesson = recent ? lessonById[recent[0]] : null;
  if (!lesson) for (const c of ready) { const l = coreLessons(c).find((x) => !lessonDone(x.id)); if (l) { lesson = lessonById[l.id]; break; } }
  if (lesson) items.push({ kind: "lesson", id: lesson.id });
  const start = Math.max(0, lesson ? ready.indexOf(courseById[lesson.course]) : 0);
  for (const c of [...ready.slice(start), ...ready.slice(0, start)]) {
    for (const p of courseProblems(c)) {
      if (items.length >= PLAN_SIZE) return items;
      if (!solved(p.id)) items.push({ kind: "problem", id: p.id });
    }
  }
  return items;
}
const planValid = (it) => (it.kind === "lesson" ? lessonById[it.id] : byId[it.id]);
function todayPlan() {
  if (!state.session) return [];
  const key = `rb-plan:${state.session.student.id}`;
  const today = dayKey();
  const saved = store.get(key);
  if (saved?.date === today && Array.isArray(saved.items) && saved.items.every(planValid)) return saved.items;
  const items = pickPlan();
  store.set(key, { date: today, items });
  return items;
}
const planDone = (it) => (it.kind === "lesson" ? lessonDone(it.id) : solved(it.id));
// 로그인 전 홈: 둘러보기 안내
function guestCard() {
  return `<section class="panel lime daily" aria-label="둘러보기 안내"><div class="daily-head"><div><span class="eyebrow">Welcome</span><h2>로그인 없이 둘러보는 중</h2>
    <p class="muted">트랙과 레슨, 예제 코드 실행은 자유롭게 해 보세요. 연습문제 풀이와 진도 저장은 로그인 뒤에 열립니다.</p></div></div>
    <div class="daily-foot"><button class="btn primary small" data-act="login">로그인</button><a class="btn small" href="#/signup">회원가입</a></div></section>`;
}

// ── 내 트랙 진행률: 최근 학습한 트랙의 진행 바 위를 러너가 달린다 ─────────
// 진행률 = (완료 레슨 + 푼 문제) / (열린 코스의 레슨 + 문제). 트랙 카드와 같은 기준.
function trackLastAt(t) {
  let last = "";
  for (const c of coursesOf(t.id)) {
    for (const l of c.lessons) { const v = state.lessons[l.id]?.updated_at; if (v && v > last) last = v; }
    for (const p of courseProblems(c)) { const v = state.progress[p.id]?.solved_at; if (v && v > last) last = v; }
  }
  return last;
}
function trackRun(t) {
  const s = trackStats(t);
  const total = s.lessons + s.problems, done = s.lessonsDone + s.solved;
  const all = coursesOf(t.id);
  const ready = all.filter(isReady);
  // 코스 경계 눈금(누적 비율)과 지금 달리는 코스
  let acc = 0, current = null, finished = 0;
  const ticks = [];
  ready.forEach((c, i) => {
    const cs = courseStats(c), n = cs.lessons + cs.problems;
    const complete = n > 0 && cs.lessonsDone === cs.lessons && cs.solved === cs.problems;
    if (complete) finished++;
    else if (!current) current = c;
    acc += n;
    if (i < ready.length - 1 && total) ticks.push((acc / total) * 100);
  });
  const nextLesson = current?.lessons.find((l) => !lessonDone(l.id));
  const href = current ? (nextLesson ? `#/l/${nextLesson.id}` : courseHref(current)) : `#/t/${t.id}`;
  return { t, s, total, done, p: pct(done, total), ticks, current, day: current ? all.indexOf(current) + 1 : 0, finished, courses: ready.length, href, last: trackLastAt(t) };
}
const RUNNER_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="15.2" cy="4.2" r="2.3" fill="currentColor" stroke="none"/><path d="M13.6 7.6 11 13.2M13 9.2l3.6 1 2.4-2.4M13 9.2l-3.8-.4-2.4 2.6M11 13.2l4 1.8.2 5.2M11 13.2l-2.2 4-4.2.8"/></svg>`;
const FLAG_SVG = `<svg viewBox="0 0 16 20" aria-hidden="true"><path d="M2 19V2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M2.8 2.5h11l-2.6 3.6 2.6 3.6h-11z" fill="currentColor"/></svg>`;

// 오른쪽 '트랙별 진행률' 줄을 누르면 왼쪽 카드가 그 트랙으로 바뀐다. 기본은 가장 최근에 학습한 트랙.
let runPick = null;
function runData() {
  const runs = TRACKS.filter((t) => t.ready).map(trackRun).filter((r) => r.courses > 0);
  // 진행 중 = 하나라도 끝낸 것이 있거나 최근 기록이 있는 트랙 (최근 학습 순)
  const active = runs.filter((r) => r.done > 0 || r.last).sort((a, b) => String(b.last).localeCompare(String(a.last)) || b.p - a.p);
  // 목록: 커리큘럼 순서(TRACKS 순서) 그대로, 진행률이 0%보다 큰 트랙만. 최근 학습 트랙은 왼쪽 카드의 기본값으로만 쓴다.
  const rows = runs.filter((r) => r.p > 0);
  const main = runs.find((r) => r.t.id === runPick) || active[0] || runs[0];
  return { runs, active, rows, main };
}
function runCard(d = runData()) {
  const { active, main } = d;
  if (!main) return "";
  const recent = main === active[0];
  const { t, s, p } = main;
  const msg = p >= 100 ? "완주했어요! 다른 트랙에서 다음 레이스를 시작해 보세요."
    : main.done === 0 ? "출발선에 섰어요. 첫 레슨부터 가볍게 달려 볼까요?"
    : `DAY ${String(main.day).padStart(2, "0")} · ${esc(main.current.title)} 구간을 달리는 중`;
  return `<section class="panel run-card${p >= 100 ? " complete" : ""}" ${trackStyle(t)} aria-label="내 트랙 진행률">
    <div class="run-top">
      <div><span class="eyebrow">My Track${active.length ? (recent ? " · 최근 학습" : " · 선택한 트랙") : ""}</span><h2><a href="#/t/${t.id}">${esc(t.label)}</a></h2><p class="muted">${msg}</p></div>
      <div class="run-pct"><b>${p}</b>%</div>
    </div>
    <div class="run-lane" role="progressbar" aria-label="${esc(t.label)} 진행률" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}">
      <div class="lane"><span class="lane-fill" style="width:${p}%"></span>${main.ticks.map((x) => `<i class="lane-tick${x <= p ? " passed" : ""}" style="left:${x.toFixed(2)}%"></i>`).join("")}</div>
      <span class="runner${p >= 100 ? " done" : ""}" style="left:${p}%">${RUNNER_SVG}</span>
      <span class="finish">${FLAG_SVG}</span>
    </div>
    <div class="run-meta"><span class="run-end">Start</span><span>코스 <b>${main.finished}</b>/${main.courses} 완주 · 레슨 ${s.lessonsDone}/${s.lessons} · 문제 ${s.solved}/${s.problems}</span><span class="run-end">Finish</span></div>
    <div class="run-foot"><a class="btn small${p >= 100 ? " ghost" : ""}" href="${main.href}">${p >= 100 ? "트랙 돌아보기" : main.done ? "이어서 달리기" : "출발하기"} →</a></div>
  </section>`;
}
// 트랙별 진행률 목록 (로그인 후 홈 오른쪽 카드)
function runListCard(d = runData()) {
  const { rows, main } = d;
  if (!rows.length) return "";
  return `<section class="panel run-list" aria-label="트랙별 진행률">
    <div class="run-list-head"><span class="eyebrow">All Tracks</span><h2>트랙별 진행률</h2><p class="muted">트랙을 누르면 왼쪽 카드가 그 트랙으로 바뀝니다.</p></div>
    <ul class="run-others">${rows.map((r) => `<li ${trackStyle(r.t)}><button type="button" class="ro-row${r === main ? " on" : ""}" data-run="${r.t.id}" aria-pressed="${r === main}"><span class="ro-name">${esc(r.t.label)}</span><span class="ro-lane"><span style="width:${r.p}%"></span><i style="left:${r.p}%"></i></span><b>${r.p}%</b></button></li>`).join("")}</ul>
  </section>`;
}
function homeCards() {
  if (!state.session) return `${guestCard()}${runCard()}`;
  const d = runData();
  const list = runListCard(d);
  return list ? `${runCard(d)}${list}` : runCard(d);
}

function trackCard(t) {
  const s = trackStats(t);
  const open = t.ready && s.ready > 0;
  return `<a class="tcard panel${open ? "" : " soon"}" href="#/t/${t.id}" ${trackStyle(t)}>
    <div class="tcard-head"><span class="tcard-en">${esc(t.en)}</span>${open ? `<span class="tcard-open">${s.ready} / ${s.courses} 코스 열림</span>` : '<span class="soon">준비 중</span>'}</div>
    <h3>${esc(t.label)}</h3>
    <p class="muted">${esc(t.blurb)}</p>
    ${open ? `<div class="tcard-meter"><span class="ucard-bar"><span style="width:${pct(s.lessonsDone + s.solved, s.lessons + s.problems)}%"></span></span><span class="ucard-count">레슨 ${s.lessonsDone}/${s.lessons} · 문제 ${s.solved}/${s.problems}</span></div>` : `<div class="tcard-meter"><span class="ucard-count">${s.courses}개 코스 예정</span></div>`}
  </a>`;
}

// 홈 '학습 트랙'을 카테고리별로 묶어 보여준다. 여기 없는 트랙은 '기타' 묶음으로 뒤에 붙는다.
const TRACK_GROUPS = [
  { id: "code", label: "프로그래밍 기초", en: "Programming", blurb: "데이터를 코드로 읽고 다루는 기본기", tracks: ["python-basic", "sql"] },
  { id: "analytics", label: "분석 · 시각화", en: "Analytics", blurb: "데이터를 정리하고, 그려서 읽는 힘", tracks: ["python-da", "python-viz"] },
  { id: "ml", label: "통계 · 머신러닝", en: "Statistics · ML", blurb: "데이터로 판단하고 예측하는 모델", tracks: ["stats", "ml"] },
  { id: "tsdl", label: "시계열 · 딥러닝", en: "Time Series · DL", blurb: "시간의 흐름과 신경망으로 넓히는 예측", tracks: ["ts", "dl"] },
];

function trackGroupsHtml() {
  const grouped = new Set(TRACK_GROUPS.flatMap((g) => g.tracks));
  const rest = TRACKS.filter((t) => !grouped.has(t.id));
  const groups = [...TRACK_GROUPS, ...(rest.length ? [{ id: "etc", label: "기타", en: "More", blurb: "", tracks: rest.map((t) => t.id) }] : [])];
  return groups.map((g) => {
    const list = g.tracks.map((id) => trackById[id]).filter(Boolean);
    if (!list.length) return "";
    return `<div class="tgroup">
      <header class="tgroup-head"><span class="tgroup-en">${esc(g.en)}</span><h3>${esc(g.label)}</h3>${g.blurb ? `<p class="muted">${esc(g.blurb)}</p>` : ""}</header>
      <div class="tcards" style="--n:${Math.max(2, list.length)}">${list.map(trackCard).join("")}</div>
    </div>`;
  }).join("");
}

function viewHome() {
  const totals = TRACKS.map(trackStats).reduce((a, s) => ({ lessons: a.lessons + s.lessons, lessonsDone: a.lessonsDone + s.lessonsDone, problems: a.problems + s.problems, solved: a.solved + s.solved }), { lessons: 0, lessonsDone: 0, problems: 0, solved: 0 });
  $app.innerHTML = `${topbar()}<main class="page home">
    <div class="home-head">
      <div><h1>${state.session ? `${esc(state.session.student.name)}님, 오늘의 빌드업을 시작해 볼까요?` : "개념을 읽고, 바로 실행해 보는 데이터 학습 트랙"}</h1>
        <div class="home-progress"><span>레슨 <b>${totals.lessonsDone} / ${totals.lessons}</b></span><span>문제 <b>${totals.solved} / ${totals.problems}</b></span><span class="meter-bar"><span style="width:${pct(totals.lessonsDone + totals.solved, totals.lessons + totals.problems)}%"></span></span></div></div>
    </div>
    <div class="daily-grid${state.session && !runData().rows.length ? " solo" : ""}">${homeCards()}</div>
    <section class="part"><h2 class="part-title">학습 트랙</h2>
      <div class="tgroups">${trackGroupsHtml()}</div></section>
  </main>`;
  bindTopbar();
  $app.querySelectorAll('main [data-act="login"]').forEach((b) => b.addEventListener("click", () => loginModal()));
  const grid = $app.querySelector(".daily-grid");
  grid?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-run]");
    if (!btn) return;
    runPick = btn.dataset.run;
    grid.innerHTML = homeCards();
    grid.querySelector(`[data-run="${runPick}"]`)?.focus();
  });
  preload();
}

function courseRow(c, i) {
  const s = courseStats(c);
  const ready = isReady(c);
  const next = ready ? courseHref(c) : null;
  const done = ready && s.lessonsDone === s.lessons && s.solved === s.problems && s.lessons + s.problems > 0;
  return `<li class="crow${ready ? "" : " planned"}${done ? " complete" : ""}">
    <span class="cno"><small>DAY</small>${String(dayNo(c)).padStart(2, "0")}</span>
    <div class="crow-main">${ready ? `<a href="${next}"><b>${esc(c.title)}</b></a>` : `<b>${esc(c.title)}</b>`}<span class="muted">${esc(c.summary)}</span>
      <div class="crow-meta"><span class="lvl">${esc(c.level)}</span>${ready ? `<span>레슨 ${s.lessonsDone}/${s.lessons}</span><span>문제 ${s.solved}/${s.problems}</span>` : '<span class="soon">준비 중</span>'}</div></div>
    ${ready ? `<a class="btn small${done ? " ghost" : ""}" href="${next}">${done ? "복습" : s.lessonsDone || s.solved ? "이어서" : "시작"} →</a>` : ""}
  </li>`;
}

// 트랙 페이지의 구역 하나: 머리글(번호 · 이름 · DAY 범위 · 진도) + 그 구역의 DAY 목록
function sectionBlock(g, i, all) {
  const rows = `<ol class="clist panel">${g.courses.map(courseRow).join("")}</ol>`;
  if (!g.section || all.length < 2) return `<section class="csec">${rows}</section>`;
  const days = g.courses.map(dayNo);
  const range = days.length > 1 ? `DAY ${dd2(days[0])}–${dd2(days[days.length - 1])}` : `DAY ${dd2(days[0])}`;
  const st = g.courses.map(courseStats).reduce((a, s) => ({ done: a.done + s.lessonsDone + s.solved, all: a.all + s.lessons + s.problems }), { done: 0, all: 0 });
  const sec = g.section;
  return `<section class="csec" id="sec-${esc(sec.id)}">
    <header class="csec-head">
      <span class="csec-no">PART ${i + 1}</span>
      <div class="csec-title"><h2>${esc(sec.label)}</h2>${sec.blurb ? `<p class="muted">${esc(sec.blurb)}</p>` : ""}</div>
      <div class="csec-meta"><span>${range}</span><span class="meter-bar"><span style="width:${pct(st.done, st.all)}%"></span></span></div>
    </header>
    ${rows}
  </section>`;
}
const dd2 = (n) => String(n).padStart(2, "0");

function viewTrack(t) {
  const s = trackStats(t);
  $app.innerHTML = `${topbar()}<main class="page track-page" ${trackStyle(t)}>
    <nav class="crumb"><a href="#/">홈</a><span class="sep">/</span><span class="muted">${esc(t.label)}</span></nav>
    <header class="unit-hero"><span class="tcard-en">${esc(t.en)}</span><h1>${esc(t.label)}</h1><p class="muted">${esc(t.blurb)}</p>
      <div class="unit-actions"><span class="ucard-count">${s.ready} / ${s.courses} 코스 열림 · 레슨 ${s.lessonsDone}/${s.lessons} · 문제 ${s.solved}/${s.problems}</span></div></header>
    ${t.ready ? "" : `<div class="panel soon-panel"><h2>이 트랙은 준비 중입니다</h2><p class="muted">아래는 예정된 코스 순서입니다. 레슨과 문제가 준비되는 대로 하나씩 열립니다.</p></div>`}
    <div class="csecs">${sectionsOf(t.id).map(sectionBlock).join("")}</div>
  </main>`;
  bindTopbar();
}

function videoRow(v) {
  const ready = youtubeId(v);
  const lessons = LESSONS.filter((l) => l.concepts.some((c) => v.concepts.includes(c)));
  return `<li class="vrow${ready ? "" : " pending"}"><span class="vno mono">${String(v.ep).padStart(2, "0")}</span>
    <div class="vrow-main"><b>${esc(v.title)}</b><span class="muted">${esc(v.brief)}</span>
      <div class="crow-meta"><span>${esc(v.length)}</span><span class="${ready ? "ok" : "soon"}">${VIDEO_STATUS[v.status]}</span>${v.concepts.map((c) => `<span class="concept">${esc(conceptName(c))}</span>`).join("")}</div></div>
    ${ready ? `<a class="btn small" href="https://www.youtube.com/watch?v=${esc(ready)}" target="_blank" rel="noopener">보기</a>` : lessons[0] ? `<a class="btn small ghost" href="#/l/${lessons[0].id}">레슨</a>` : ""}</li>`;
}

// ── 업적 · 메달 ──────────────────────────────────────────
// 조건은 medals.js 가 진도 기록으로 계산하고, 새로 채운 메달만 서버에 저장한 뒤 배너로 알린다.
// 정답 · DAY 완료 팝업(컨페티)이 떠 있으면 배너는 팝업이 닫힌 뒤 차례로 나온다.
const MEDAL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5h3.2l1.6 6M16 2.5h-3.2"/><circle cx="12" cy="15" r="6.5"/><path d="m12 11.8 1 2 2.2.3-1.6 1.5.4 2.2-2-1-2 1 .4-2.2-1.6-1.5 2.2-.3z" fill="currentColor" stroke="none"/></svg>`;
const medalHelpers = () => ({ TRACKS, coursesOf, isReady, coreLessons, courseProblems, lessonDone, solved, byId, lessonById, courseById });
const medalColor = (m) => (m.track ? COLOR_HEX[trackById[m.track]?.color] || TIERS[m.tier].ink : TIERS[m.tier].ink);
const medalArt = (m, opts = {}) => medalSvg(m, { trackColor: m.track ? medalColor(m) : null, ...opts });
const medalDate = (iso, time = false) => {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", ...(time ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}) }).formatToParts(d);
  const v = Object.fromEntries(f.map((x) => [x.type, x.value]));
  return `${v.year}.${v.month}.${v.day}${time ? ` ${v.hour}:${v.minute}` : ""}`;
};

let medalBusy = Promise.resolve();
// ev: { silent } 로그인 직후 동기화(배너 대신 한 줄 안내) / { rank } 방금 처음 맞힌 문제의 순위
function awardMedals(ev = {}) {
  medalBusy = medalBusy.then(() => awardMedalsNow(ev)).catch(() => {});
  return medalBusy;
}
async function awardMedalsNow(ev) {
  if (!state.session || !state.medalsOn) return;
  const ids = qualifiedMedals(medalContext(state, medalHelpers()));
  if (ev.rank === 1) ids.push("first-runner");
  const plan = todayPlan();
  if (plan.length && plan.every(planDone)) ids.push("daily-clear");
  const fresh = [...new Set(ids)].filter((id) => !state.medals[id]);
  if (!fresh.length) return;
  const res = await api.awardMedals(state.session.token, fresh);
  state.medals = res.medals || state.medals;
  refreshMedalLink();
  if (ev.silent) {
    toast(`지금까지의 학습으로 메달 ${fresh.length}개를 받았어요. 상단 '메달'에서 확인해 보세요.`);
    return;
  }
  // 낮은 티어부터, 트랙 완주는 마지막에
  const order = { bronze: 0, silver: 1, gold: 2, special: 3 };
  fresh.map((id) => medalById[id]).sort((a, b) => order[a.tier] - order[b.tier]).forEach(queueMedalBanner);
}
function refreshMedalLink() {
  const n = Object.keys(state.medals).length;
  const a = document.querySelector(".medal-link");
  if (a) { a.querySelector("b").textContent = n; a.setAttribute("aria-label", `내 메달함 (메달 ${n}개)`); }
}

const medalQueue = [];
let medalTimer = null;
function queueMedalBanner(m) {
  medalQueue.push(m);
  if (!medalTimer) medalTimer = setInterval(pumpMedalBanners, 400);
  pumpMedalBanners();
}
function pumpMedalBanners() {
  if (document.querySelector(".overlay")) return; // 정답 · DAY 완료 팝업을 닫을 때까지 기다린다
  let stack = document.querySelector(".ach-stack");
  if (!stack) { stack = document.createElement("div"); stack.className = "ach-stack"; stack.setAttribute("role", "status"); document.body.appendChild(stack); }
  while (medalQueue.length && stack.children.length < 3) {
    const m = medalQueue.shift();
    const kicker = m.cat === "track" && m.track ? "Track Complete" : m.hidden ? "Secret Unlocked" : "Achievement Unlocked";
    const el = document.createElement("div");
    el.className = "ach";
    el.style.setProperty("--mc", medalColor(m));
    el.innerHTML = `${medalArt(m, { size: 52 })}<div class="ach-body"><span class="ach-kicker">${kicker} · ${TIERS[m.tier].label}</span><span class="ach-name">${esc(m.name)}</span><span class="ach-desc">${esc(m.desc)}</span></div><a href="#/medals">메달함 →</a>`;
    stack.appendChild(el);
    const out = () => { el.classList.add("out"); setTimeout(() => el.remove(), 320); };
    const delay = 4500 + stack.children.length * 600;
    setTimeout(out, delay);
    el.querySelector("a").addEventListener("click", out);
  }
  if (!medalQueue.length) { clearInterval(medalTimer); medalTimer = null; }
}

function medalProgress(m, ctx) {
  if (!m.stat || !m.goal) return null;
  const v = Math.min(m.stat(ctx), m.goal);
  return { v, goal: m.goal, p: pct(v, m.goal), label: `${v}${m.unit || ""}/${m.goal}${m.unit || ""}` };
}
function medalCard(m, ctx, seen) {
  const at = state.medals[m.id];
  const hid = m.hidden && !at;
  const pr = !at && !hid && m.goal > 1 ? medalProgress(m, ctx) : null;
  return `<button type="button" class="mcard ${at ? "earned" : "locked"}" data-medal="${m.id}" style="--mc:${medalColor(m)}" aria-label="${esc(hid ? "숨은 업적" : m.name)}${at ? " 획득" : " 미획득"}">${at && at > seen ? '<span class="mnew">NEW</span>' : ""}
    ${medalArt(m, { locked: !at, size: 72 })}
    <span class="mname">${hid ? "???" : esc(m.name)}</span>
    <span class="mhow">${hid ? "숨은 업적" : esc(m.how)}</span>
    ${at ? `<span class="mdate">${medalDate(at)} 획득</span>` : pr ? `<span class="mprog"><span class="bar"><span style="width:${pr.p}%"></span></span>${pr.label}</span>` : ""}
  </button>`;
}

function viewMedals() {
  const ctx = medalContext(state, medalHelpers());
  const seenKey = `rb-medals-seen:${state.session.student.id}`;
  const seen = store.get(seenKey) || "";
  store.set(seenKey, new Date().toISOString());
  const n = Object.keys(state.medals).filter((id) => medalById[id]).length;
  const tierN = (t) => MEDALS.filter((m) => m.tier === t && state.medals[m.id]).length;
  const next = MEDALS.filter((m) => !state.medals[m.id] && !m.hidden && !m.event && m.stat)
    .map((m) => ({ m, pr: medalProgress(m, ctx) }))
    .filter((x) => x.pr.v > 0)
    .sort((a, b) => b.pr.p - a.pr.p || a.pr.goal - b.pr.goal)
    .slice(0, 3);
  $app.innerHTML = `${topbar()}<main class="page medals">
    <div class="mhead"><div><span class="eyebrow">Achievements</span><h1>내 메달함</h1><p class="muted" style="margin:6px 0 0">학습을 이어 가며 메달을 모아 보세요. 숨은 업적은 받기 전까지 조건이 가려져 있어요.</p></div>
      <div class="msum"><div class="mcount">${n}<small> / ${MEDALS.length}</small></div>
        <div class="mtiers">${["gold", "silver", "bronze", "special"].map((t) => `<span><i style="background:${TIERS[t].ink}"></i>${TIERS[t].label} <b>${tierN(t)}</b></span>`).join("")}</div>
        <div class="mtotal-bar"><span style="width:${pct(n, MEDALS.length)}%"></span></div></div></div>
    ${next.length ? `<section class="panel lime mnext"><div class="mnext-title"><span class="eyebrow">Next</span><b>곧 받을 수 있는 메달</b></div>
      <div class="mnext-list">${next.map(({ m, pr }) => `<button type="button" class="mnext-item" data-medal="${m.id}">${medalArt(m, { locked: true, size: 44 })}<span class="mi-body"><b>${esc(m.name)}</b><span class="muted">${esc(m.how)}</span><span class="mprog"><span class="bar"><span style="width:${pr.p}%;background:var(--accent)"></span></span>${pr.label}</span></span></button>`).join("")}</div></section>` : ""}
    ${CATEGORIES.map((c) => {
      const ms = MEDALS.filter((m) => m.cat === c.id);
      return `<section class="mcat"><div class="mcat-head"><h2>${esc(c.label)}</h2><span class="en">${esc(c.en)}</span><span class="n">${ms.filter((m) => state.medals[m.id]).length} / ${ms.length}</span></div>
        <div class="mgrid">${ms.map((m) => medalCard(m, ctx, seen)).join("")}</div></section>`;
    }).join("")}
  </main>`;
  bindTopbar();
  $app.querySelector("main").addEventListener("click", (e) => {
    const b = e.target.closest("[data-medal]");
    if (b) medalDetail(medalById[b.dataset.medal], ctx);
  });
}

function medalDetail(m, ctx) {
  const at = state.medals[m.id];
  const hid = m.hidden && !at;
  const pr = !at && !hid ? medalProgress(m, ctx) : null;
  const cat = CATEGORIES.find((c) => c.id === m.cat);
  const wrap = document.createElement("div");
  wrap.className = "overlay";
  wrap.innerHTML = `<div class="mdetail" role="dialog" aria-modal="true" aria-labelledby="md-title" style="--mc:${medalColor(m)}">
    ${medalArt(m, { locked: !at, size: 96 })}
    <span class="mtier"${at ? "" : ' style="color:var(--muted)"'}>${TIERS[m.tier].label} · ${esc(cat?.label || "")}${at ? "" : " · 미획득"}</span>
    <h2 id="md-title">${hid ? "숨은 업적" : esc(m.name)}</h2>
    <p>${hid ? "조건을 채우면 이름과 설명이 공개돼요. 평소와 다른 방식으로 학습해 보세요." : esc(m.desc)}</p>
    ${hid ? "" : `<div class="mcond"><span>달성 조건 <b>${esc(m.how)}</b></span>${at ? `<span>획득 <b>${medalDate(at, true)}</b></span>` : pr ? `<span class="mprog"><span class="bar"><span style="width:${pr.p}%;background:var(--accent)"></span></span>${pr.label}</span>` : ""}</div>`}
    <div class="btns"><button type="button" class="btn small" data-close>닫기</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey); };
  function onKey(e) { if (e.key === "Escape") close(); }
  document.addEventListener("keydown", onKey);
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
  wrap.querySelector("[data-close]").focus();
}

function viewVideos() {
  $app.innerHTML = `${topbar()}<main class="page track-page">
    <nav class="crumb"><a href="#/">홈</a><span class="sep">/</span><span class="muted">영상</span></nav>
    <header class="unit-hero"><span class="tcard-en">Data Learners</span><h1>개념 모션 영상</h1>
      <p class="muted">글로는 어려운 개념만 1~3분 모션그래픽으로 만듭니다. 제작되는 순서대로 레슨 안에 들어갑니다.</p></header>
    ${TRACKS.map((t) => { const vids = VIDEOS.filter((v) => v.track === t.id && youtubeId(v)); return vids.length ? `<section class="part" ${trackStyle(t)}><h2 class="part-title">${esc(t.label)}</h2><ul class="vlist panel">${vids.map(videoRow).join("")}</ul></section>` : ""; }).join("")}
  </main>`;
  bindTopbar();
}

function viewCourse(c) {
  const t = trackById[c.track];
  const list = coursesOf(c.track);
  const i = list.indexOf(c);
  const prevC = list.slice(0, i).reverse().find(isReady);
  const nextC = list.slice(i + 1).find(isReady);
  const probs = courseProblems(c);
  const s = courseStats(c);
  const firstLesson = coreLessons(c).find((l) => !lessonDone(l.id)) || c.lessons[0];
  const nextP = firstUnsolved(probs);
  $app.innerHTML = `${topbar()}<main class="page unit-page" ${trackStyle(t)}>
    <nav class="crumb"><a href="#/">홈</a><span class="sep">/</span><a href="#/t/${t.id}">${esc(t.label)}</a><span class="sep">/</span><span class="muted">${esc(c.title)}</span></nav>
    <header class="unit-hero">
      <span class="tchip">${esc(t.label)} · Day ${String(dayNo(c)).padStart(2, "0")} · ${esc(c.level)}</span>
      <h1>${esc(c.title)}</h1>
      <p class="muted">${esc(c.summary)}</p>
      <div class="concepts">${(c.concepts || []).map((k) => `<span class="concept">${esc(conceptName(k))}</span>`).join("")}</div>
      <div class="unit-actions"><span class="ucard-count">레슨 ${s.lessonsDone}/${s.lessons} · 문제 ${s.solved}/${s.problems}</span>
        ${firstLesson && s.lessonsDone < s.lessons ? `<a class="btn primary" href="#/l/${firstLesson.id}">${s.lessonsDone ? "레슨 이어서" : "레슨 시작"} →</a>` : nextP ? `<a class="btn primary" href="#/p/${nextP.id}">문제 풀기 →</a>` : ""}</div>
    </header>
    <section class="part"><h2 class="part-title">레슨</h2>
      ${c.lessons.length ? `<ol class="plist simple panel">${c.lessons.map((l, k) => `<li><a class="srow" href="#/l/${l.id}">${lessonIcon(l.id)}<span class="pid">${k + 1}</span><span class="ptitle">${esc(l.title)}</span>${l.optional ? '<span class="pmark" title="셋 중 하나만 골라 보면 됩니다">선택</span>' : ""}${isBonusLesson(c, l) ? '<span class="pmark" title="코스를 끝낸 뒤 새로 추가된 레슨입니다. 진도율에는 들어가지 않아요.">새 레슨</span>' : ""}<span class="muted" style="font-size:13px">${l.minutes}분</span></a></li>`).join("")}</ol>` : `<div class="panel empty-state">레슨을 준비하고 있습니다.</div>`}</section>
    ${(c.intro || c.tip) && !probs.length ? "" : `<section class="part"><h2 class="part-title">연습문제</h2>
      ${probs.length ? `<ol class="plist simple panel">${probs.map((p) => `<li><a class="srow" href="#/p/${p.id}">${statusIcon(p.id)}<span class="pid">${cno(p)}</span><span class="ptitle">${esc(p.title)}</span>${pmark(p)}${domainMark(p)}</a></li>`).join("")}</ol>` : `<div class="panel empty-state">연습문제를 준비하고 있습니다.</div>`}</section>`}
    <nav class="unit-nav">${prevC ? `<a class="btn small ghost" href="${courseHref(prevC)}">← ${esc(prevC.title)}</a>` : "<span></span>"}${nextC ? `<a class="btn small ghost" href="${courseHref(nextC)}">${esc(nextC.title)} →</a>` : ""}</nav>
  </main>`;
  bindTopbar();
  preload();
}

// ── 레슨 뷰어 ────────────────────────────────────────────
const lessonCache = {};
async function loadLesson(l) {
  if (lessonCache[l.id] != null) return lessonCache[l.id];
  const res = await fetch(lessonPath(l));
  if (!res.ok) throw new Error(`레슨 파일을 찾을 수 없습니다 (${res.status})`);
  return (lessonCache[l.id] = await res.text());
}

function videoBlock(attrs) {
  const v = videoById[attrs.ref];
  if (!v) return `<div class="video-block pending"><b>영상 참조 오류</b><span class="muted">${esc(attrs.ref)}</span></div>`;
  const yt = youtubeId(v);
  if (!yt) return ""; // 제작 전 영상은 수강생 화면에 표시하지 않는다
  const q = new URLSearchParams({ rel: "0", modestbranding: "1" });
  if (attrs.start) q.set("start", attrs.start);
  if (attrs.end) q.set("end", attrs.end);
  // 토글 없이 유튜브 플레이어를 바로 보여 준다(제목·채널은 플레이어가 표시).
  return `<div class="video-block video-embed"><div class="video-frame"><iframe loading="lazy" src="https://www.youtube-nocookie.com/embed/${esc(yt)}?${q}" title="${esc(v.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div></div>`;
}
// youtube_id가 없어도 release_url(유튜브 주소)만 채우면 재생된다.
function youtubeId(v) {
  if (v.youtube_id) return v.youtube_id;
  const m = String(v.release_url || "").match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/);
  return m ? m[1] : null;
}

// 레슨 본문: 설명 → 실행 셀 → 설명 → 실행 셀 순서로, 셀은 마크다운에 놓인 자리에 그대로 들어간다.
function runCellHtml(code, i, lang = "python", topic = "", note = "") {
  const sql = lang === "sql";
  return `<div class="run-cell${sql ? " sql" : ""}" id="run-${i}" data-cell="${i}" data-lang="${lang}">
    <div class="run-head"><span class="run-lang">${sql ? "SQL" : "PYTHON"}</span><span class="run-title">예제 ${i + 1}${topic ? ` · ${esc(topic)}` : ""}</span><span class="run-tip muted">값을 바꿔 돌려 보세요</span><span class="spacer"></span>
      <span class="run-key" title="코드 안에서 Ctrl+Enter 로도 실행됩니다">Ctrl ↵</span><button class="btn ghost small" data-reset="${i}">원래대로</button><button class="btn small run-btn" data-run="${i}">▶ 실행</button></div>
    ${note ? `<p class="run-note">${note}</p>` : ""}<textarea data-code="${i}">${esc(code)}</textarea>
    ${sql ? `<div class="console run-out sql-out" data-out="${i}" hidden></div>` : `<pre class="console run-out" data-out="${i}" hidden></pre>`}</div>`;
}

async function viewLesson(l) {
  const c = courseById[l.course];
  const t = trackById[c.track];
  const idx = c.lessons.findIndex((x) => x.id === l.id);
  // 이전 · 다음은 필수 레슨끼리만 잇는다. 선택 레슨(설치 가이드 등)은 본문 링크로 들어가고,
  // 선택 레슨에서는 앞의 필수 레슨으로 돌아가거나 다음 필수 레슨 · 다음 코스로 넘어간다.
  const prev = c.lessons.slice(0, idx).reverse().find((x) => !x.optional);
  const next = c.lessons.slice(idx + 1).find((x) => !x.optional);
  const probs = courseProblems(c);
  const tl = coursesOf(c.track);
  const nextC = tl.slice(tl.indexOf(c) + 1).find(isReady);
  const nextCLesson = nextC?.lessons[0];
  const prevC = tl.slice(0, tl.indexOf(c)).reverse().find(isReady);
  const prevCLesson = prevC && (coreLessons(prevC).at(-1) || prevC.lessons.at(-1));
  const cs = courseStats(c);
  const multi = c.lessons.length > 1;
  const sid = state.session?.student.id || "guest";
  $app.innerHTML = `${topbar()}<main class="page lesson-page" ${trackStyle(t)}>
    <nav class="crumb"><a href="#/">홈</a><span class="sep">/</span><a href="#/t/${t.id}">${esc(t.label)}</a><span class="sep">/</span>${multi ? `<span>${esc(c.title)}</span><span class="sep">/</span><span class="muted">레슨 ${idx + 1}</span>` : `<span class="muted">${esc(c.title)}</span>`}
      <span class="nav">${prev ? `<a class="btn small" href="#/l/${prev.id}">← 이전</a>` : ""}${next ? `<a class="btn small" href="#/l/${next.id}">다음 →</a>` : ""}</span></nav>
    <header class="lesson-head"><div class="meta-line"><span class="tchip">${esc(t.label)} · Day ${String(dayNo(c)).padStart(2, "0")} · ${esc(c.level)}</span>${multi ? `<span class="tag">레슨 ${idx + 1} / ${c.lessons.length}</span>` : ""}<span class="muted" style="font-size:13px">약 ${l.minutes}분 · 레슨 ${cs.lessonsDone}/${cs.lessons} · 문제 ${cs.solved}/${cs.problems}</span>${lessonDone(l.id) ? '<span class="status solved">완료</span>' : ""}<span class="engine"></span></div>
      <h1>${esc(l.title)}</h1>
      <div class="concepts">${l.concepts.map((k) => `<span class="concept">${esc(conceptName(k))}</span>`).join("")}</div></header>
    <article class="lesson-body panel" id="lesson-body"><p class="muted">불러오는 중…</p></article>
    <section class="lesson-quiz panel" id="lesson-quiz"></section>
    ${!next && probs.length ? `<section class="part" id="lesson-problems"><h2 class="part-title">연습문제 <span class="muted">${cs.solved} / ${cs.problems}</span></h2>
      <ol class="plist simple panel">${probs.map((p) => `<li><a class="srow" href="#/p/${p.id}">${statusIcon(p.id)}<span class="pid">${cno(p)}</span><span class="ptitle">${esc(p.title)}</span>${pmark(p)}${domainMark(p)}</a></li>`).join("")}</ol></section>` : ""}
    <nav class="unit-nav">${prev ? `<a class="btn small ghost" href="#/l/${prev.id}">← ${esc(prev.title)}</a>` : prevCLesson ? `<a class="btn small ghost" href="#/l/${prevCLesson.id}">← 이전 코스: ${esc(prevC.title)}</a>` : "<span></span>"}${next ? `<a class="btn small ghost" href="#/l/${next.id}">${esc(next.title)} →</a>` : nextCLesson ? `<a class="btn small ghost" href="#/l/${nextCLesson.id}">다음 코스: ${esc(nextC.title)} →</a>` : ""}</nav>
  </main>`;
  bindTopbar();
  renderEngine($app.querySelector(".engine"));
  const body = $app.querySelector("#lesson-body");
  let md;
  try { md = await loadLesson(l); } catch (err) { body.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; return; }
  if (location.hash !== `#/l/${l.id}`) return; // 그사이 다른 화면으로 이동
  body.innerHTML = renderMd(md, { run: (code, i, lang) => runCellHtml(code, i, lang), video: videoBlock });
  // 각 예제가 놓인 소제목을 셀 제목에 붙인다
  const topicOf = (el) => { for (let n = el.previousElementSibling; n; n = n.previousElementSibling) if (/^H[234]$/.test(n.tagName)) return n.textContent.trim(); const tip = el.parentElement?.closest(".md-tip"); return tip ? tip.querySelector(".md-tip-head").textContent.trim().replace(/^알아 두면 좋아요\s*·\s*/, "") : ""; };
  body.querySelectorAll(".run-cell").forEach((cell) => { const t = topicOf(cell); if (t) cell.querySelector(".run-title").textContent += ` · ${t}`; });
  const practice = body;

  // 실행 셀
  const cells = [];
  practice.querySelectorAll("textarea[data-code]").forEach((ta) => {
    const i = Number(ta.dataset.code);
    const starter = ta.value;
    const lang = ta.closest(".run-cell").dataset.lang;
    const cm = window.CodeMirror.fromTextArea(ta, { mode: lang === "sql" ? "text/x-sqlite" : "python", lineNumbers: true, indentUnit: 4, tabSize: 4, indentWithTabs: false, matchBrackets: true, viewportMargin: Infinity,
      extraKeys: { Tab: (x) => x.replaceSelection("    ", "end"), "Ctrl-Enter": () => run(i), "Cmd-Enter": () => run(i) } });
    cells[i] = { cm, starter, lang };
  });
  async function run(i) {
    const btn = practice.querySelector(`[data-run="${i}"]`);
    const out = practice.querySelector(`[data-out="${i}"]`);
    // 실행 중에 다시 누르면(Ctrl+Enter 포함) 버리지 않고, 끝난 뒤 최신 코드로 한 번 더 돌린다
    if (btn.disabled) { cells[i].again = true; return; }
    btn.disabled = true;
    cells[i].again = false;
    out.hidden = false;
    out.className = "console run-out";
    showImages(out, []);
    out.textContent = state.runner === "ready" ? "실행 중…" : `${cells[i].lang === "sql" ? "SQL 엔진(브라우저 SQLite)" : "파이썬"}을 불러오는 중입니다. 처음 한 번은 몇 초 걸립니다…`;
    if (cells[i].lang === "sql") return runSql(i, btn, out).finally(() => rerun(i));
    try {
      const res = await runCode({ type: "io", tests: [] }, cells[i].cm.getValue(), "");
      if (res.timeout) { out.className += " err"; out.textContent = "실행이 너무 오래 걸려 멈췄습니다. 반복문이 끝나는지 확인하세요."; }
      else if (res.error) { out.className += " err"; out.textContent = (res.stdout ? res.stdout + "\n" : "") + `${res.error.type}: ${res.error.message}` + (res.error.hint ? `\n${res.error.hint}` : ""); }
      else out.textContent = res.stdout || (res.images?.length ? "(그래프만 그렸습니다)" : "(출력 없음 — print()로 값을 확인해 보세요)");
      showImages(out, res.images);
    } catch (err) { out.className += " err"; out.textContent = "실행하지 못했습니다: " + err.message; }
    finally { btn.disabled = false; rerun(i); }
  }
  const rerun = (i) => { if (cells[i].again) { cells[i].again = false; run(i); } };
  // SQL 셀: 결과를 표로 보여 준다
  async function runSql(i, btn, out) {
    try {
      const res = await runCode({ type: "io", tests: [] }, sqlProgram(cells[i].cm.getValue()), "");
      const parsed = res.timeout ? null : parseSqlOutput(res.stdout);
      if (res.timeout) { out.className += " err"; out.textContent = "실행이 너무 오래 걸려 멈췄습니다."; }
      else if (!parsed) { out.className += " err"; out.textContent = res.error ? `${res.error.type}: ${res.error.message}` : "결과를 읽지 못했습니다."; }
      else { if (parsed.error) out.className += " has-err"; out.innerHTML = sqlResultHtml(parsed); }
    } catch (err) { out.className += " err"; out.textContent = "실행하지 못했습니다: " + err.message; }
    finally { btn.disabled = false; }
  }
  practice.querySelectorAll("[data-run]").forEach((b) => b.addEventListener("click", () => run(Number(b.dataset.run))));
  practice.querySelectorAll("[data-reset]").forEach((b) => b.addEventListener("click", () => { const i = Number(b.dataset.reset); cells[i].cm.setValue(cells[i].starter); }));
  if (cells.length) preload();

  const lc = courseById[l.course];
  // 읽기 시작 기록
  if (!state.lessons[l.id]) {
    state.lessons[l.id] = { status: "viewed", updated_at: new Date().toISOString() };
    bumpActivity();
    if (state.session) api.lessonSet(state.session.token, l.id, "viewed").catch(() => {});
  }

  // 체크 퀴즈
  const quizEl = $app.querySelector("#lesson-quiz");
  const qs = l.quiz || [];
  const finishHtml = () => `<div class="lesson-done"><b>레슨 완료</b><span class="muted">다음 단계로 이어 가세요.</span>
    <div class="btns">${next ? `<a class="btn primary" href="#/l/${next.id}">다음 레슨: ${esc(next.title)} →</a>` : ""}${probs.length ? `<a class="btn${next ? "" : " primary"}" href="#/p/${(firstUnsolved(probs) || probs[0]).id}">연습문제 풀기</a>` : ""}${!next && nextCLesson ? `<a class="btn${probs.length ? " ghost" : " primary"}" href="#/l/${nextCLesson.id}">다음 코스: ${esc(nextC.title)} →</a>` : ""}</div></div>`;
  // 퀴즈 없는 읽기 레슨: 다 읽었다고 누르면 완료
  if (!qs.length) {
    const doneRead = () => { quizEl.innerHTML = finishHtml(); };
    if (lessonDone(l.id)) return doneRead();
    quizEl.innerHTML = `<div class="quiz-actions"><span class="muted">퀴즈 없이 읽고 넘어가는 레슨입니다.</span><span class="spacer"></span><button class="btn primary" id="lq-read">다 읽었어요 · 레슨 완료</button></div>`;
    quizEl.querySelector("#lq-read").addEventListener("click", async () => {
      const now = new Date().toISOString();
      const dayWas = courseDone(lc);
      state.lessons[l.id] = { status: "passed", quiz_score: null, updated_at: now, passed_at: state.lessons[l.id]?.passed_at || now };
      bumpActivity();
      doneRead();
      if (!state.session) return toast("레슨을 끝냈어요. 로그인하면 진도가 저장됩니다.");
      try { await api.lessonSet(state.session.token, l.id, "passed"); if (!dayWas && courseDone(lc)) dayComplete(lc); else toast("레슨을 완료했습니다."); awardMedals(); }
      catch (err) { if (err.code === "session") return logout(true); toast("진도를 저장하지 못했습니다. " + errorMessage(err)); }
    });
    return;
  }
  if (qs.some((q) => q.kind === "write")) preload();
  const key = `rb-lq:${sid}:${l.id}`;
  let answers = {}, graded = false;
  const render = () => {
    quizEl.innerHTML = `<div class="quiz-head"><div class="meta-line"><span class="tag">체크 퀴즈</span><span class="muted" style="font-size:13px">${qs.length}문항 · 모두 맞히면 레슨 완료</span></div></div>
      <ol class="quiz-list">${qs.map((q, i) => questionHtml(q, i, answers[i], graded)).join("")}</ol>
      <div class="quiz-actions"><span id="lq-progress" class="muted"></span><span class="spacer"></span>
        ${graded ? `<button class="btn" id="lq-reset">다시 풀기</button>` : `<button class="btn primary" id="lq-submit">확인</button>`}</div>
      ${graded && qs.every((q, i) => quizCorrect(q, answers[i])) ? finishHtml() : ""}`;
    bindQuestionInputs(quizEl, answers, () => {});
    quizEl.querySelector("#lq-submit")?.addEventListener("click", submit);
    quizEl.querySelector("#lq-reset")?.addEventListener("click", () => { answers = keepWrites(qs, answers); graded = false; render(); });
    if (graded) {
      const ok = qs.filter((q, i) => quizCorrect(q, answers[i])).length;
      quizEl.querySelector("#lq-progress").innerHTML = `<span class="verdict ${ok === qs.length ? "pass" : "fail"}">${ok === qs.length ? "통과" : "다시 확인"}</span> <b>${ok} / ${qs.length}</b> 맞힘`;
    }
  };
  async function submit() {
    const sb = quizEl.querySelector("#lq-submit");
    if (qs.some((q) => q.kind === "write")) { sb.disabled = true; sb.textContent = "코드 실행 중…"; await gradeWrites(qs, answers); }
    graded = true;
    const ok = qs.filter((q, i) => quizCorrect(q, answers[i])).length;
    render();
    if (ok === qs.length) {
      const was = lessonDone(l.id);
      const dayWas = courseDone(lc);
      const now = new Date().toISOString();
      state.lessons[l.id] = { status: "passed", quiz_score: ok, updated_at: now, passed_at: state.lessons[l.id]?.passed_at || now };
      bumpActivity();
      if (!state.session) return toast("레슨을 끝냈어요. 로그인하면 진도가 저장됩니다.");
      try { await api.lessonSet(state.session.token, l.id, "passed", ok); if (!dayWas && courseDone(lc)) dayComplete(lc); else if (!was) toast("레슨을 완료했습니다."); awardMedals(); }
      catch (err) { if (err.code === "session") return logout(true); toast("진도를 저장하지 못했습니다. " + errorMessage(err)); }
    } else {
      if (state.session) api.lessonSet(state.session.token, l.id, "viewed", ok).catch(() => {});
      quizEl.querySelector(".quiz-q.no")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
  if (lessonDone(l.id)) { quizEl.innerHTML = `<div class="quiz-head"><div class="meta-line"><span class="tag">체크 퀴즈</span><span class="status solved">통과</span></div></div>${finishHtml()}<p class="muted" style="font-size:13px;margin:0"><a href="#" id="lq-again">퀴즈 다시 풀기</a></p>`; quizEl.querySelector("#lq-again").addEventListener("click", (e) => { e.preventDefault(); render(); }); }
  else render();
}

// 개념 퀴즈 문항 (레슨 체크 퀴즈와 개념 퀴즈 문제가 같이 쓴다)
function questionHtml(q, i, a, graded) {
  const ok = graded ? quizCorrect(q, a) : null;
  let input;
  if (q.kind === "ox") {
    input = `<div class="ox" role="radiogroup">${[[true, "O"], [false, "X"]].map(([v, l]) =>
      `<button type="button" class="ox-btn" role="radio" aria-checked="${a === v}" data-i="${i}" data-v="${v}" ${graded ? "disabled" : ""}>${l}</button>`).join("")}</div>`;
  } else if (q.kind === "choice") {
    input = `<div class="choices">${q.options.map((o, k) =>
      `<label class="choice${graded && k === q.answer ? " right" : ""}${graded && a === k && k !== q.answer ? " wrong" : ""}"><input type="radio" name="q${i}" value="${k}" data-i="${i}" ${a === k ? "checked" : ""} ${graded ? "disabled" : ""}><span class="choice-no">${k + 1}</span><span>${esc(o)}</span></label>`).join("")}</div>`;
  } else if (q.kind === "write") {
    const code = a ?? writeStarter(q);
    const sql = q.lang === "sql";
    const r = graded ? writeCache.get(writeKey(q, code)) : null;
    input = `<div class="wq"><textarea class="wq-code" data-i="${i}" data-lang="${sql ? "sql" : "python"}" rows="${Math.max(3, code.split("\n").length + 1)}" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="${sql ? "SELECT ..." : "print(...)"}" ${graded ? "disabled" : ""}>${esc(code)}</textarea>
      <div class="wq-bar">${graded ? "" : `<button type="button" class="btn small run-btn" data-wrun="${i}" data-lang="${sql ? "sql" : "python"}">▶ 실행</button><span class="run-key">Ctrl ↵</span>`}<span class="muted">${graded ? "" : sql ? "실행해서 결과 표를 확인한 뒤 채점하세요." : "실행해서 출력을 확인한 뒤 채점하세요."}</span></div>
      ${sql ? `<div class="console run-out sql-out${r?.error ? " err" : ""}" data-wout="${i}" ${r ? "" : "hidden"}>${r ? writeOutHtml(q, r) : ""}</div>`
        : `<pre class="console run-out${r?.error ? " err" : ""}" data-wout="${i}" ${r ? "" : "hidden"}>${r ? esc(r.error || r.stdout || "(출력 없음)") : ""}</pre>`}</div>`;
  } else {
    input = `<input class="short" type="text" data-i="${i}" value="${esc(a ?? "")}" placeholder="답을 입력하세요 (공백 차이는 무시)" autocomplete="off" spellcheck="false" ${graded ? "disabled" : ""}>`;
  }
  const answerText = q.kind === "ox" ? (q.answer ? "O" : "X") : q.kind === "choice" ? `${q.answer + 1}. ${q.options[q.answer]}` : q.kind === "write" ? "" : (Array.isArray(q.answer) ? q.answer[0] : q.answer);
  const feedback = !graded ? "" : q.kind === "write"
    ? `<div class="quiz-feedback ${ok ? "ok" : "no"}"><b>${ok ? "✓ 정답" : `✗ ${esc(writeWhy(q, a ?? writeStarter(q)))}`}</b><span>${esc(q.explain)}</span>
        <span class="muted" style="font-size:13px">예시 답안</span><pre class="guide-code" data-lang="${q.lang === "sql" ? "sql" : "python"}"><code>${esc(q.solution)}</code></pre></div>`
    : `<div class="quiz-feedback ${ok ? "ok" : "no"}"><b>${ok ? "✓ 정답" : `✗ 정답: ${esc(answerText)}`}</b><span>${esc(q.explain)}</span></div>`;
  return `<li class="quiz-q panel${graded ? (ok ? " ok" : " no") : ""}">
    <div class="quiz-q-head"><span class="quiz-no">Q${i + 1}</span><span class="tag">${{ ox: "OX", choice: "객관식", short: q.code ? "출력 예측" : "단답", write: "코드 작성" }[q.kind]}</span></div>
    <p class="quiz-text">${esc(q.q)}</p>
    ${q.code ? `<pre class="guide-code" data-lang="${q.lang === "sql" ? "sql" : "python"}"><code>${esc(q.code)}</code></pre>` : ""}
    ${input}${feedback}</li>`;
}
function bindQuestionInputs(root, answers, onChange, onEnter) {
  root.querySelectorAll(".ox-btn").forEach((b) => b.addEventListener("click", () => {
    answers[b.dataset.i] = b.dataset.v === "true";
    root.querySelectorAll(`.ox-btn[data-i="${b.dataset.i}"]`).forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    onChange();
  }));
  root.querySelectorAll('input[type="radio"]').forEach((r) => r.addEventListener("change", () => { answers[r.dataset.i] = Number(r.value); onChange(); }));
  // 문항 코드·예시 답안에도 같은 문법 색을 입힌다
  if (window.CodeMirror?.runMode) root.querySelectorAll("pre.guide-code[data-lang]").forEach((pre) => {
    const el = pre.querySelector("code");
    pre.classList.add("cm-s-default");
    window.CodeMirror.runMode(el.textContent, pre.dataset.lang === "sql" ? "text/x-sqlite" : "python", el);
  });
  // 코드 작성 칸: 레슨 실행 셀과 같은 CodeMirror 편집기로 바꿔 문법 색을 입힌다
  const editors = {}, runs = {};
  root.querySelectorAll("textarea.wq-code").forEach((t) => {
    const i = t.dataset.i;
    const run = () => runs[i]?.();
    if (!window.CodeMirror) {
      editors[i] = { getValue: () => t.value };
      t.addEventListener("input", () => { answers[i] = t.value; t.rows = Math.max(3, t.value.split("\n").length + 1); onChange(); });
      t.addEventListener("keydown", (e) => {
        if (e.key === "Tab") { e.preventDefault(); t.setRangeText("    ", t.selectionStart, t.selectionEnd, "end"); t.dispatchEvent(new Event("input")); }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); }
      });
      return;
    }
    const cm = window.CodeMirror.fromTextArea(t, { mode: t.dataset.lang === "sql" ? "text/x-sqlite" : "python", indentUnit: 4, tabSize: 4, indentWithTabs: false,
      matchBrackets: true, viewportMargin: Infinity, readOnly: t.disabled ? "nocursor" : false, placeholder: t.placeholder,
      extraKeys: { Tab: (x) => x.replaceSelection("    ", "end"), "Ctrl-Enter": run, "Cmd-Enter": run } });
    cm.getWrapperElement().classList.add("wq-cm");
    if (t.disabled) cm.getWrapperElement().classList.add("is-disabled");
    cm.on("change", () => { answers[i] = cm.getValue(); onChange(); });
    editors[i] = cm;
  });
  root.querySelectorAll("[data-wrun]").forEach((b) => {
    const i = b.dataset.wrun;
    const out = root.querySelector(`[data-wout="${i}"]`);
    const lang = b.dataset.lang || "python";
    const base = "console run-out" + (lang === "sql" ? " sql-out" : "");
    let busy = false, again = false;
    // 실행 중에 다시 누르면(파이썬을 처음 불러오는 몇 초 동안 Ctrl+Enter 등) 버리지 않고,
    // 끝난 뒤 최신 코드로 다시 돌린다. 예전에는 이 입력이 무시되어 옛 코드의 결과("출력 없음")가 남았다.
    runs[i] = async () => {
      if (busy) { again = true; return; }
      busy = true; b.disabled = true; out.hidden = false; out.className = base;
      let r;
      do {
        again = false;
        out.textContent = state.runner === "ready" ? "실행 중…" : "파이썬을 불러오는 중입니다. 처음 한 번은 몇 초 걸립니다…";
        r = await runWrite(editors[i].getValue(), lang);
      } while (again);
      out.className = base + (r.error ? " err" : "");
      if (lang === "sql") out.innerHTML = writeOutHtml({ lang }, r);
      else out.textContent = r.error ? (r.stdout ? r.stdout + "\n" : "") + r.error : r.stdout || "(출력 없음 — print()로 값을 출력하세요)";
      busy = false; b.disabled = false;
    };
    b.addEventListener("click", runs[i]);
  });
  root.querySelectorAll("input.short").forEach((t) => {
    t.addEventListener("input", () => { answers[t.dataset.i] = t.value; onChange(); });
    t.addEventListener("keydown", (e) => { if (e.key === "Enter") onEnter?.(); });
  });
}

// ── 개념 퀴즈 ────────────────────────────────────────────
const quizKey = (sid, pid) => `rb-quiz:${sid}:${pid}`;
// 단답형은 앞뒤 따옴표와 공백 차이를 무시하고 비교한다
const normAnswer = (v) => String(v ?? "").trim().replace(/^(['"])(.*)\1$/s, "$2").replace(/\s+/g, "");
// 코드 작성형: 학생 코드를 실행한 출력이 기대값과 같고, 요구한 문법(must)을 썼으면 정답
const writeStarter = (q) => (q.given ? q.given + "\n" : "");
const writeCache = new Map();
// SQL 문항(lang: "sql")은 SQL 실행 셀과 같은 방식으로 돌리고, 결과 표를 예시 답안의 결과 표와 비교한다
const writeKey = (q, code) => (q.lang === "sql" ? "sql:" : "") + code;
async function runWrite(code, lang = "python") {
  const key = (lang === "sql" ? "sql:" : "") + code;
  if (writeCache.has(key)) return writeCache.get(key);
  let r;
  try {
    const res = await runCode({ type: "io", tests: [] }, lang === "sql" ? sqlProgram(code) : code, "");
    r = res.timeout ? { stdout: res.stdout || "", error: "실행이 너무 오래 걸려 멈췄습니다." }
      : res.error ? { stdout: res.stdout || "", error: `${res.error.type}: ${res.error.message}` }
      : { stdout: res.stdout || "" };
    if (lang === "sql" && !r.error) {
      r.result = parseSqlOutput(r.stdout);
      r.stdout = sqlResultText(r.result);
      if (!r.result) r.error = "결과를 읽지 못했습니다.";
      else if (r.result.error) r.error = r.result.error.message;
    }
  } catch (err) { return { stdout: "", error: "실행하지 못했습니다: " + err.message }; }
  writeCache.set(key, r);
  return r;
}
const writeOutHtml = (q, r) => (r.result ? sqlResultHtml(r.result) : esc(r.error || "(결과 없음)"));
// 다시 풀 때 작성한 코드는 남겨 둔다
const keepWrites = (qs, answers) => Object.fromEntries(qs.map((q, i) => [i, answers[i]]).filter(([i, v]) => qs[i].kind === "write" && v !== undefined));
const gradeWrites = (qs, answers) => Promise.all(qs.flatMap((q, i) => (q.kind !== "write" ? [] : q.lang === "sql"
  ? [runWrite(answers[i] ?? writeStarter(q), "sql"), runWrite(q.solution, "sql")] : [runWrite(answers[i] ?? writeStarter(q))])));
const writeMissing = (q, code) => (q.must || []).filter((re) => !new RegExp(re, q.lang === "sql" ? "i" : "").test(code));
function writeWhy(q, code) {
  const r = writeCache.get(writeKey(q, code));
  if (!r) return "아직 실행하지 않았습니다.";
  if (r.error) return "실행 중 오류가 났습니다.";
  if (q.lang === "sql") {
    const want = writeCache.get(writeKey(q, q.solution));
    if (!want?.result) return "예시 답안을 실행하지 못했습니다. 다시 확인을 눌러 주세요.";
    if (!sameSqlResult(r.result, want.result, sqlOrdered(q.solution))) {
      const a = [...r.result.sets].reverse().find((s) => s.columns), b = [...want.result.sets].reverse().find((s) => s.columns);
      return !a ? "결과 표가 없습니다. SELECT 문으로 끝나야 합니다." : a.total !== b.total ? `결과 행 수가 다릅니다 (내 결과 ${a.total}행, 기대 ${b.total}행).`
        : a.columns.length !== b.columns.length ? `열 개수가 다릅니다 (내 결과 ${a.columns.length}열, 기대 ${b.columns.length}열).` : "결과 값이나 순서가 예시 답안과 다릅니다.";
    }
    if (writeMissing(q, code).length) return "결과는 맞지만 문제에서 요구한 방법을 쓰지 않았습니다.";
    return "";
  }
  const expects = Array.isArray(q.expect) ? q.expect : [q.expect];
  if (!expects.some((x) => normAnswer(x) === normAnswer(r.stdout))) return `출력이 다릅니다. 기대한 출력: ${expects[0]}`;
  if (writeMissing(q, code).length) return "출력은 맞지만 문제에서 요구한 방법을 쓰지 않았습니다.";
  return "";
}
function quizCorrect(q, a) {
  if (q.kind === "write") { const code = a ?? writeStarter(q); return writeCache.has(writeKey(q, code)) && writeWhy(q, code) === ""; }
  if (a === undefined || a === null || a === "") return false;
  if (q.kind === "ox") return a === q.answer;
  if (q.kind === "choice") return a === q.answer;
  const ok = Array.isArray(q.answer) ? q.answer : [q.answer];
  return ok.some((x) => normAnswer(x) === normAnswer(a));
}

// 문제 화면 공통: 코스 맥락 (트랙 / 코스 / 이전·다음)
function problemCrumb(p) {
  const c = courseOf(p);
  const list = problemList(p);
  const idx = list.indexOf(p);
  const prev = list[idx - 1], next = list[idx + 1];
  const t = c ? trackById[c.track] : null;
  const back = c ? `<a href="#/t/${t.id}">${esc(t.label)}</a><span class="sep">/</span><a href="${courseHref(c)}">${esc(c.title)}</a>` : `<a href="#/">홈</a>`;
  const navBtn = (q, dir) => q ? `<a class="btn small" href="#/p/${q.id}">${dir < 0 ? `← ${cno(q)}` : `${cno(q)} →`}</a>` : "";
  return `<nav class="crumb">${back}<span class="sep">/</span><span class="muted">${p.type === "quiz" ? "개념 퀴즈" : `문제 ${cno(p)}`}</span>
    <span class="nav">${navBtn(prev, -1)}${navBtn(next, 1)}</span></nav>`;
}
const nextProblem = (p) => { const list = problemList(p); return list[list.indexOf(p) + 1]; };
// 개념 노트 탭: 관련 레슨 · 영상 + 유닛 노트
function noteTabHtml(p) {
  const u = unitNote(p.unit);
  const c = courseOf(p);
  const lessons = c?.lessons || [];
  const concepts = new Set(lessons.flatMap((l) => l.concepts));
  const related = lessons.length ? `<div class="related"><h4>함께 보기</h4><ul class="related-list">
    ${lessons.map((l) => `<li><a href="#/l/${l.id}">${lessonIcon(l.id)} 레슨 · ${esc(l.title)}</a></li>`).join("")}
  </ul></div>` : "";
  return `<div class="eyebrow">개념 노트</div><h1>${esc(u?.title || "")}</h1>${related}<div class="note">${u?.note || ""}</div>`;
}

// 퀴즈 머리말: 실제 문항 형식으로 표시 (교안 출처는 유지)
const QKIND = { ox: "OX", choice: "객관식", short: "단답", write: "코드 작성" };
const quizOrigin = (p) => [...(/교안/.test(p.origin || "") ? ["교안 퀴즈"] : []), ...new Set(p.questions.map((q) => QKIND[q.kind]))].join(" · ");
function viewQuiz(p) {
  const c = courseOf(p);
  const t = c ? trackById[c.track] : null;
  const sid = state.session.student.id;
  let answers = store.get(quizKey(sid, p.id)) || {};
  let graded = false;

  $app.innerHTML = `${topbar()}<main class="page quiz-page" ${t ? trackStyle(t) : ""}>
    ${problemCrumb(p)}
    <header class="quiz-head">
      <div class="meta-line"><span class="tag">개념 퀴즈</span><span class="muted" style="font-size:13px">${esc(quizOrigin(p))}</span>${state.progress[p.id]?.solved ? '<span class="status solved">정답</span>' : ""}</div>
      <h1>${esc(p.title)}</h1>
      <p class="muted">코드를 짜기 전에 개념을 확인합니다. 모두 맞히면 정답으로 기록되고, 틀린 문항은 해설을 보고 다시 풀 수 있습니다.</p>
      ${c?.lessons?.length ? `<p class="muted" style="font-size:13px">헷갈리면 레슨을 먼저 읽어 보세요: ${c.lessons.map((l) => `<a href="#/l/${l.id}">${esc(l.title)}</a>`).join(", ")}</p>` : ""}
      <details class="hint"><summary>개념 노트 보기</summary><div class="note">${unitNote(p.unit)?.note || ""}</div></details>
    </header>
    <ol class="quiz-list" id="quiz-list"></ol>
    <div class="quiz-actions panel"><span id="quiz-progress" class="muted"></span><span class="spacer"></span>
      <button class="btn" id="quiz-reset">다시 풀기</button><button class="btn primary" id="quiz-submit">채점하기</button></div>
  </main>`;
  bindTopbar();
  const listEl = $app.querySelector("#quiz-list");
  if (p.questions.some((q) => q.kind === "write")) preload();
  const progressEl = $app.querySelector("#quiz-progress");
  const submitBtn = $app.querySelector("#quiz-submit");

  const save = () => store.set(quizKey(sid, p.id), answers);
  const answered = () => p.questions.filter((_, i) => answers[i] !== undefined && answers[i] !== "").length;
  const updateProgress = () => {
    if (graded) return;
    progressEl.textContent = `${answered()} / ${p.questions.length} 문항 답함`;
  };

  function render() {
    listEl.innerHTML = p.questions.map((q, i) => questionHtml(q, i, answers[i], graded)).join("");
    bindQuestionInputs(listEl, answers, () => { save(); updateProgress(); }, () => submitBtn.click());
    updateProgress();
  }

  submitBtn.addEventListener("click", async () => {
    if (graded || submitBtn.disabled) return;
    const left = p.questions.length - answered();
    if (left && !submitBtn.dataset.confirm) {
      submitBtn.dataset.confirm = "1";
      submitBtn.textContent = `${left}문항이 비었어요. 그래도 채점`;
      return;
    }
    if (p.questions.some((q) => q.kind === "write")) { submitBtn.disabled = true; submitBtn.textContent = "코드 실행 중…"; await gradeWrites(p.questions, answers); }
    graded = true;
    const cases = p.questions.map((q, i) => ({ hidden: false, input: `Q${i + 1}. ${q.q}`, passed: quizCorrect(q, answers[i]) }));
    const passedCount = cases.filter((c) => c.passed).length;
    const result = { passed: passedCount === cases.length, passed_count: passedCount, total_count: cases.length, cases };
    render();
    progressEl.innerHTML = `<span class="verdict ${result.passed ? "pass" : "fail"}">${result.passed ? "모두 정답" : "다시 도전"}</span> <b>${passedCount} / ${cases.length}</b> 맞힘`;
    submitBtn.disabled = true;
    submitBtn.textContent = "채점 완료";
    listEl.querySelector(".quiz-q.no")?.scrollIntoView({ behavior: "smooth", block: "center" });
    try {
      const saved = await api.submit(state.session.token, p.id, JSON.stringify(answers), result);
      const dayWas = courseDone(courseOf(p));
      const prog = (state.progress[p.id] ||= { attempts: 0, solved: false });
      prog.attempts++;
      if (result.passed && !prog.solved_at) prog.solved_at = new Date().toISOString();
      prog.solved ||= result.passed;
      bumpActivity();
      if (saved.first_solve) !dayWas && courseDone(courseOf(p)) ? dayComplete(courseOf(p), saved) : celebrate(p, saved);
      else if (result.passed) toast("모두 맞혔습니다. 이미 맞힌 퀴즈라 순위는 그대로입니다.");
      if (saved.first_solve) awardMedals({ rank: saved.rank });
    } catch (err) {
      if (err.code === "session") return logout(true);
      toast("채점은 됐지만 기록을 저장하지 못했습니다. " + errorMessage(err));
    }
  });
  $app.querySelector("#quiz-reset").addEventListener("click", () => {
    graded = false;
    answers = keepWrites(p.questions, answers);
    save();
    submitBtn.disabled = false;
    delete submitBtn.dataset.confirm;
    submitBtn.textContent = "채점하기";
    render();
    window.scrollTo({ top: 0 });
  });
  render();
}

// ── 문제 풀이 ────────────────────────────────────────────
function examplesHtml(p) {
  const pub = (p.tests || []).filter((t) => !t.hidden);
  if (p.type === "io") {
    return `<div class="table-scroll"><table class="ex-table"><thead><tr><th>입력</th><th>출력</th></tr></thead><tbody>
      ${pub.map((t) => `<tr><td><pre>${esc(t.stdin) || '<span class="muted">(없음)</span>'}</pre></td><td><pre>${esc(t.expected) || '<span class="muted">(출력 없음)</span>'}</pre></td></tr>`).join("")}
      </tbody></table></div>`;
  }
  if (p.type === "function") {
    return `<div class="table-scroll"><table class="ex-table"><thead><tr><th>호출</th><th>반환값</th></tr></thead><tbody>
      ${pub.map((t) => `<tr><td><pre>solution(${esc(t.args.map(pyRepr).join(", "))})</pre></td><td><pre>${esc(pyRepr(t.expected))}</pre></td></tr>`).join("")}
      </tbody></table></div>`;
  }
  return `<div class="table-scroll"><table class="ex-table"><thead><tr><th>채점 단계</th></tr></thead><tbody>
    ${p.checks.map((c) => `<tr><td>${esc(c.label)}</td></tr>`).join("")}</tbody></table></div>`;
}

function problemTab(p) {
  const hidden = (p.tests || []).filter((t) => t.hidden).length;
  const solved = state.progress[p.id]?.solved;
  const hints = p.hints
    .map((h, i) => `<details class="hint"><summary>힌트 ${i + 1}</summary>${esc(h)}</details>`)
    .join("");
  const answer = solved
    ? `<details class="hint"><summary>모범 답안</summary><pre>${esc(p.solution)}</pre></details>`
    : `<div class="locked-answer">모범 답안은 정답을 맞히면 열립니다.</div>`;
  return `<div class="meta-line">${p.challenge ? '<span class="tag challenge-tag">도전 문제</span>' : ""}<span class="tag">${TYPE_LABEL[p.type]}</span>${levelDots(p.level)}<span class="muted" style="font-size:13px">원본: ${esc(p.origin)}</span>${domainMark(p)}</div>
    <h1>${cno(p)}. ${esc(p.title)}</h1>
    <div class="note">${p.desc}</div>
    ${p.uses?.length ? `<div class="uses"><h4>이 문제에서 쓰는 함수 · 문법</h4><dl>${p.uses.map(([k, v]) => `<div><dt><code>${esc(k)}</code></dt><dd>${esc(v)}</dd></div>`).join("")}</dl></div>` : ""}
    ${p.files ? `<div class="note files-box"><h4>제공 파일</h4><p class="muted" style="font-size:13px">코드를 실행하면 아래 파일이 같은 폴더에 준비됩니다. 비공개 테스트에서는 내용이 다른 파일로 채점합니다.</p>${Object.entries(p.files).map(([name, text]) => `<div class="file-card"><div class="file-name mono">${esc(name)}</div><pre>${esc(text)}</pre></div>`).join("")}</div>` : ""}
    <div class="note"><h4>${p.type === "steps" ? "채점 방식" : "입출력 예"}</h4>${examplesHtml(p)}
    ${hidden ? `<p class="muted" style="font-size:13px">제출하면 비공개 테스트 ${hidden}개가 더 채점됩니다.</p>` : ""}
    ${p.type === "io" ? `<p class="muted" style="font-size:13px">input()의 안내 문구는 채점에 영향을 주지 않습니다.</p>` : ""}</div>
    ${hints}${answer}`;
}

async function historyTab(p, body) {
  body.innerHTML = `<p class="muted">불러오는 중…</p>`;
  try {
    const res = await api.history(state.session.token, p.id);
    if (!res.items.length) {
      body.innerHTML = `<div class="empty-state">아직 제출 기록이 없습니다.<br>코드를 작성하고 제출하면 여기에 쌓입니다.</div>`;
      return;
    }
    body.innerHTML = res.items
      .map(
        (s, i) => `<div class="sub"><div class="sub-head">
          <span class="verdict ${s.passed ? "pass" : "fail"}">${s.passed ? "정답" : "오답"}</span>
          <span class="score">${s.passed_count}/${s.total_count}</span>
          <button class="btn ghost small" data-load="${i}">에디터로 불러오기</button>
          <span class="when">${fmtTime(s.created_at)}</span></div>
          <pre>${esc(s.code)}</pre></div>`
      )
      .join("");
    body.querySelectorAll("[data-load]").forEach((b) =>
      b.addEventListener("click", () => {
        editor?.setValue(res.items[+b.dataset.load].code);
        toast("에디터에 불러왔습니다.");
      })
    );
  } catch (err) {
    body.innerHTML = `<p class="form-error">${esc(errorMessage(err))}</p>`;
    if (err.code === "session") logout(true);
  }
}

function errorBox(e) {
  if (!e) return "";
  return `<div class="err-box"><div><span class="err-type">${esc(e.type)}</span>${e.line ? ` <span class="muted">· ${e.line}번째 줄</span>` : ""}</div>
    <div class="mono" style="font-size:13px">${esc(e.message)}</div>${e.hint ? `<div>${esc(e.hint)}</div>` : ""}</div>`;
}

// matplotlib 그림(PNG base64)을 실행 결과 아래에 붙인다
const imagesHtml = (images) => (images || []).map((b64, k) => `<img class="run-img" alt="그래프 ${k + 1}" src="data:image/png;base64,${b64}">`).join("");
function showImages(out, images) {
  let box = out.nextElementSibling;
  if (!box || !box.classList.contains("run-imgs")) { box = document.createElement("div"); box.className = "run-imgs"; out.after(box); }
  box.innerHTML = imagesHtml(images);
  box.hidden = !images?.length;
}
function renderRun(res) {
  if (res.timeout) return timeoutHtml();
  const calls = (res.calls || [])
    .map((c) => `${c.call} → ${c.error ? c.error.type + ": " + c.error.message : c.result}`)
    .join("\n");
  const out = res.stdout || "";
  return `<div class="result-head"><h3>실행 결과</h3><span class="muted" style="font-size:13px">채점 없이 실행만 했습니다</span></div>
    <div class="result-body">
      <pre class="console ${out ? "" : "empty"}">${out ? esc(out) : res.images?.length ? "(그래프만 그렸습니다)" : "(출력 없음)"}</pre>
      ${res.images?.length ? `<div class="run-imgs">${imagesHtml(res.images)}</div>` : ""}
      ${calls ? `<div><div class="eyebrow" style="margin-bottom:4px">공개 예시로 solution 호출</div><pre class="console">${esc(calls)}</pre></div>` : ""}
      ${errorBox(res.error)}
    </div>`;
}

function timeoutHtml() {
  return `<div class="result-head"><h3>시간 초과</h3></div><div class="result-body"><div class="err-box">
    <div class="err-type">TimeoutError</div><div>실행이 너무 오래 걸려 멈췄습니다. 반복문이 끝나는 조건(break, range 범위)을 확인하세요.</div></div></div>`;
}

function renderGrade(res, p) {
  if (res.timeout) return timeoutHtml();
  const isStep = p.type === "steps";
  const cases = res.cases
    .map((c, i) => {
      const title = c.hidden ? `비공개 테스트 ${i + 1}` : `테스트 ${i + 1}`;
      let detail = "";
      if (!c.hidden && !isStep) {
        detail = `<div class="io-grid">
          <div><div class="k">입력</div><pre>${esc(c.input) || "(없음)"}</pre></div>
          <div><div class="k">기대 결과</div><pre>${esc(c.expected) || "(출력 없음)"}</pre></div>
          <div><div class="k">내 결과</div><pre>${esc(c.actual) || "(출력 없음)"}</pre></div></div>`;
      }
      const label = isStep ? esc(c.input) : title;
      return `<div class="case ${c.passed ? "ok" : "no"}"><div class="case-head"><span class="mark">${c.passed ? "✓" : "✗"}</span><span>${label}</span></div>
        ${!c.passed ? `<div class="case-body">${detail}${errorBox(c.error)}${c.note ? `<div class="case-note">${esc(c.note)}</div>` : ""}${c.hidden && !c.passed && !c.error && !c.note ? `<div class="muted">입력과 기대값은 공개되지 않습니다. 경계값(0, 같은 값, 빈 입력)을 생각해 보세요.</div>` : ""}</div>` : ""}
      </div>`;
    })
    .join("");
  const out = res.stdout ? `<details class="hint"><summary>출력 보기</summary><pre class="console">${esc(res.stdout)}</pre></details>` : "";
  return `<div class="result-head"><h3>채점 결과</h3><span class="verdict ${res.passed ? "pass" : "fail"}">${res.passed ? "정답" : "오답"}</span>
    <span class="score">${res.passed_count} / ${res.total_count} 통과</span></div>
    <div class="result-body">${errorBox(res.error)}<div class="cases">${cases}</div>${out}</div>`;
}

// DAY(코스)의 필수 레슨과 연습문제를 모두 끝냈는지
const courseDone = (c) => { if (!c) return false; const s = courseStats(c); return s.lessons + s.problems > 0 && s.lessonsDone === s.lessons && s.solved === s.problems; };
const nextDay = (c) => { const list = coursesOf(c.track); return list.slice(list.indexOf(c) + 1).find(isReady) || null; };
const dd = (c) => String(dayNo(c)).padStart(2, "0");

function fireConfetti(big) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || typeof window.confetti !== "function") return;
  const colors = ["#c8ff3d", "#a896ff", "#66dbff", "#61db9c", "#ffcf4a", "#f5f7f2"];
  const fire = (ratio, opts) => window.confetti({ origin: { y: 0.65 }, zIndex: 70, colors, particleCount: Math.floor(220 * ratio), ...opts });
  fire(0.25, { spread: 26, startVelocity: 55 });
  fire(0.2, { spread: 60 });
  fire(0.35, { spread: 100, decay: 0.91, scalar: 0.9 });
  if (big) {
    const end = Date.now() + 1400;
    (function frame() {
      window.confetti({ particleCount: 4, angle: 60, spread: 60, origin: { x: 0 }, zIndex: 70, colors });
      window.confetti({ particleCount: 4, angle: 120, spread: 60, origin: { x: 1 }, zIndex: 70, colors });
      if (Date.now() < end) requestAnimationFrame(frame);
    })();
  }
}

// DAY 완료 팝업 + 만족도 조사 (1~2점이면 아쉬운 점을 묻는다)
const RATE_WORDS = ["별로예요", "아쉬워요", "보통이에요", "좋아요", "최고예요"];
const FEEDBACK_REASONS = ["설명이 어려워요", "분량이 많아요", "문제가 너무 어려워요", "예제가 와닿지 않아요", "오류·버그가 있어요", "기타"];
function dayComplete(c, info) {
  const s = courseStats(c);
  const nc = nextDay(c);
  const t = trackById[c.track];
  const ncLessons = nc ? coreLessons(nc) : [];
  const ncMin = ncLessons.reduce((a, l) => a + (lessonById[l.id]?.minutes || 0), 0);
  const ncProbs = nc ? courseProblems(nc).length : 0;
  const rankLine = info?.rank ? `<p class="dayend-rank">방금 푼 문제는 <b>${Math.max(info.total, info.rank)}명</b> 중 <b>${info.rank}번째</b>로 맞혔어요.</p>` : "";
  const wrap = document.createElement("div");
  wrap.className = "overlay";
  wrap.dataset.lock = "";
  wrap.innerHTML = `<div class="celebrate dayend" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="day-title">
    <div class="dayend-badge"><i>✓</i>Day ${dd(c)} Complete</div>
    <h2 id="day-title"><em>DAY ${dd(c)}</em> 학습이 끝났습니다!${nc ? "<br>다음 일자를 시도해볼까요?" : `<br>${esc(t?.label || "")} 트랙을 완주했어요.`}</h2>
    <p class="dayend-sum">${esc(c.title)} · <b>레슨 ${s.lessonsDone}/${s.lessons}</b>${s.problems ? ` · <b>문제 ${s.solved}/${s.problems}</b>` : ""}</p>
    ${rankLine}
    ${nc ? `<div class="dayend-next"><div class="d">DAY<b>${dd(nc)}</b></div><div class="t">${esc(nc.title)}<small>레슨 ${ncLessons.length}개${ncProbs ? ` · 문제 ${ncProbs}개` : ""}${ncMin ? ` · 약 ${ncMin}분` : ""}</small></div></div>` : ""}
    <hr>
    <p class="dayend-q">이번 DAY는 어땠나요? <span class="req">필수</span></p>
    <div class="rate" role="radiogroup" aria-label="만족도">${RATE_WORDS.map((w, i) => `<button type="button" role="radio" aria-checked="false" data-score="${i + 1}"><span class="n">${i + 1}</span><span class="w">${w}</span></button>`).join("")}</div>
    <div class="day-why" hidden>
      <p class="day-wq">어떤 점이 아쉬웠나요?<span>여러 개 선택 가능</span></p>
      <div class="day-chips">${FEEDBACK_REASONS.map((r) => `<button type="button" aria-pressed="false" data-reason="${esc(r)}">${esc(r)}</button>`).join("")}</div>
      <textarea maxlength="1000" placeholder="자세히 적어 주시면 다음 DAY에 반영할게요 (선택)"></textarea>
    </div>
    <p class="dayend-hint" aria-live="polite">만족도를 선택하면 다음으로 넘어갈 수 있어요.</p>
    <div class="btns">${nc ? `<a class="btn primary idle" href="${courseHref(nc)}" aria-disabled="true" data-go>DAY ${dd(nc)} 시작하기 →</a>` : `<a class="btn primary idle" href="#/t/${c.track}" aria-disabled="true" data-go>트랙으로 돌아가기 →</a>`}</div>
  </div>`;
  document.body.appendChild(wrap);
  const box = wrap.querySelector(".dayend");
  const why = box.querySelector(".day-why");
  const go = box.querySelector("[data-go]"), hint = box.querySelector(".dayend-hint");
  const goLabel = go.textContent;
  let score = 0, sentKey = "";
  const reasons = () => [...box.querySelectorAll("[data-reason][aria-pressed=true]")].map((b) => b.dataset.reason);
  const comment = () => (score <= 2 ? box.querySelector("textarea").value.trim() : "");
  const send = () => {
    if (!score || !state.session) return Promise.resolve();
    const rs = score <= 2 ? reasons() : [];
    const key = JSON.stringify([score, rs, comment()]);
    if (key === sentKey) return Promise.resolve();
    sentKey = key;
    return api.dayFeedback(state.session.token, c.id, score, rs, comment()).catch((err) => {
      sentKey = "";
      if (err.code === "session") return;
      toast("응답을 저장하지 못했습니다. " + errorMessage(err));
    });
  };
  box.querySelectorAll("[data-score]").forEach((b) => b.addEventListener("click", () => {
    score = Number(b.dataset.score);
    box.querySelectorAll("[data-score]").forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.classList.toggle("low", on && score <= 2); x.setAttribute("aria-checked", String(on)); });
    const low = score <= 2;
    why.hidden = !low;
    box.querySelector(".dayend-next")?.toggleAttribute("hidden", low);
    go.textContent = low ? (nc ? `보내고 DAY ${dd(nc)} 시작 →` : "보내고 트랙으로 →") : goLabel;
    go.classList.remove("idle");
    go.removeAttribute("aria-disabled");
    hint.hidden = true;
    delete wrap.dataset.lock;
    send();
  }));
  box.querySelectorAll("[data-reason]").forEach((b) => b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
  // 만족도를 고르기 전에는 빠져나갈 수 없다: 닫기 버튼·바깥 클릭·ESC 없음, 시작 버튼도 잠금
  const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey, true); };
  function onKey(e) { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); } }
  document.addEventListener("keydown", onKey, true);
  go.addEventListener("click", (e) => {
    if (!score) {
      e.preventDefault();
      hint.classList.remove("nudge"); void hint.offsetWidth; hint.classList.add("nudge");
      box.querySelector("[data-score]").focus();
      return;
    }
    send(); close();
  });
  box.focus();
  fireConfetti(true);
}

function celebrate(p, info) {
  const rank = info.rank;
  const total = Math.max(info.total, rank);
  const medal = rank <= 3 ? `r${rank}` : "";
  const sub =
    rank === 1 ? "가장 먼저 풀었습니다. 현장 감각이 좋네요." :
    rank <= 3 ? "상위권으로 통과했습니다." :
    `벌써 ${rank}명이 통과했습니다. 함께 완주해요.`;
  const next = nextProblem(p);
  const wrap = document.createElement("div");
  wrap.className = "overlay";
  wrap.innerHTML = `<div class="celebrate" role="dialog" aria-modal="true" aria-labelledby="cel-title">
    <div class="medal ${medal}">${rank}</div>
    <h2 id="cel-title">정답입니다!</h2>
    <div class="rank-line"><b>${total}명</b> 중 <b>${rank}번째</b>로 맞혔어요</div>
    <p>${esc(sub)}</p>
    <div class="btns">${next ? `<a class="btn primary" href="#/p/${next.id}" data-close>${next.type === "quiz" ? "개념 퀴즈" : `다음 문제 ${cno(next)}`}</a>` : ""}<button class="btn" data-close>계속 보기</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", function onKey(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } });
  wrap.querySelector("[data-close]").focus();

  fireConfetti(rank <= 3);
}

function viewProblem(p) {
  const c = courseOf(p);
  const t = c ? trackById[c.track] : null;
  const sid = state.session.student.id;
  const draft = store.get(draftKey(sid, p.id));
  const firstStdin = p.type === "io" ? (p.tests.find((t) => !t.hidden)?.stdin ?? "") : "";

  $app.innerHTML = `${topbar()}<main class="solve" ${t ? trackStyle(t) : ""}>
    ${problemCrumb(p)}
    <div class="solve-grid">
      <section class="read panel">
        <div class="tabs" role="tablist">
          <button class="tab" role="tab" aria-selected="true" data-tab="problem">문제</button>
          <button class="tab" role="tab" aria-selected="false" data-tab="note">개념 노트</button>
          <button class="tab" role="tab" aria-selected="false" data-tab="history">내 제출</button>
        </div>
        <div class="read-body" id="read-body"></div>
      </section>
      <section class="write">
        <div class="panel editor-wrap">
          <div class="editor-head"><span class="mono">main.py</span><span class="spacer"></span>
            <span class="engine"></span>
            <div class="font-ctl" role="group" aria-label="코드 글자 크기"><button class="btn ghost small" data-font="-1" aria-label="코드 글자 작게">가−</button><span data-font-label>${Math.round(fontScale * 100)}%</span><button class="btn ghost small" data-font="1" aria-label="코드 글자 크게">가+</button></div>
            <button class="btn ghost small" id="reset-btn" title="시작 코드로 되돌리기">초기화</button></div>
          <textarea id="code"></textarea>
        </div>
        <div class="actions">
          ${p.type === "io" ? `<div class="stdin"><label for="stdin">실행할 때 넣을 입력값 (한 줄에 하나)</label><textarea id="stdin" spellcheck="false">${esc(firstStdin)}</textarea></div>` : `<div class="stdin"><span class="muted" style="font-size:13px">${p.type === "function" ? "실행하면 공개 예시로 solution을 호출해 봅니다." : "실행하면 print 출력을 확인할 수 있습니다."}</span></div>`}
          <div class="btns"><button class="btn" id="run-btn">▶ 실행</button><button class="btn primary" id="submit-btn">제출</button></div>
        </div>
        <section class="panel result" id="result"><div class="result-body"><p class="muted">실행은 결과만 보여주고 기록되지 않습니다. 제출하면 채점되고 기록이 남습니다. <span class="mono" style="font-size:12px">Ctrl+Enter</span> 실행 · <span class="mono" style="font-size:12px">Ctrl+Shift+Enter</span> 제출</p></div></section>
      </section>
    </div>
  </main>`;
  bindTopbar();
  renderEngine($app.querySelector(".engine"));

  const readBody = $app.querySelector("#read-body");
  const showTab = (name) => {
    $app.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
    if (name === "problem") readBody.innerHTML = problemTab(p);
    else if (name === "note") readBody.innerHTML = noteTabHtml(p);
    else historyTab(p, readBody);
  };
  $app.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
  showTab("problem");

  editor = window.CodeMirror.fromTextArea($app.querySelector("#code"), {
    mode: "python",
    lineNumbers: true,
    indentUnit: 4,
    tabSize: 4,
    indentWithTabs: false,
    matchBrackets: true,
    autoCloseBrackets: true,
    viewportMargin: Infinity,
    extraKeys: {
      Tab: (cm) => (cm.somethingSelected() ? cm.indentSelection("add") : cm.replaceSelection("    ", "end")),
      "Shift-Tab": (cm) => cm.indentSelection("subtract"),
      "Ctrl-Enter": () => doRun(),
      "Cmd-Enter": () => doRun(),
      "Shift-Ctrl-Enter": () => doSubmit(),
      "Shift-Cmd-Enter": () => doSubmit(),
    },
  });
  editor.setValue(draft ?? p.starter);
  editor.setCursor(editor.lineCount(), 0);
  let saveTimer;
  editor.on("change", () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => store.set(draftKey(sid, p.id), editor.getValue()), 400);
  });
  cleanupView = () => {
    clearTimeout(saveTimer);
    if (editor) store.set(draftKey(sid, p.id), editor.getValue());
  };

  const resultEl = $app.querySelector("#result");
  const runBtn = $app.querySelector("#run-btn");
  const submitBtn = $app.querySelector("#submit-btn");
  const resetBtn = $app.querySelector("#reset-btn");
  let resetArmed = false;
  resetBtn.addEventListener("click", () => {
    if (!resetArmed) {
      resetArmed = true;
      resetBtn.textContent = "정말 초기화?";
      setTimeout(() => { resetArmed = false; resetBtn.textContent = "초기화"; }, 3000);
      return;
    }
    editor.setValue(p.starter);
    resetArmed = false;
    resetBtn.textContent = "초기화";
    toast("시작 코드로 되돌렸습니다.");
  });

  const busy = (on, label) => {
    runBtn.disabled = submitBtn.disabled = on;
    if (on) resultEl.innerHTML = `<div class="result-body"><p class="muted">${label}</p></div>`;
  };

  async function doRun() {
    if (runBtn.disabled) return;
    busy(true, state.runner === "ready" ? "실행 중…" : "파이썬을 불러오는 중입니다. 처음 한 번은 몇 초 걸립니다…");
    try {
      const stdin = $app.querySelector("#stdin")?.value ?? "";
      resultEl.innerHTML = renderRun(await runCode(p, editor.getValue(), stdin));
    } catch (err) {
      resultEl.innerHTML = `<div class="result-body"><p class="form-error">실행하지 못했습니다: ${esc(err.message)}</p></div>`;
    } finally {
      busy(false);
    }
  }

  async function doSubmit() {
    if (submitBtn.disabled) return;
    busy(true, state.runner === "ready" ? "채점 중…" : "파이썬을 불러오는 중입니다. 처음 한 번은 몇 초 걸립니다…");
    const code = editor.getValue();
    try {
      const res = await gradeCode(p, code);
      resultEl.innerHTML = renderGrade(res, p);
      const result = res.timeout ? { passed: false, passed_count: 0, total_count: (p.tests || p.checks).length, cases: [] } : res;
      try {
        const saved = await api.submit(state.session.token, p.id, code, result);
        const dayWas = courseDone(courseOf(p));
        const prog = (state.progress[p.id] ||= { attempts: 0, solved: false });
        prog.attempts++;
        if (result.passed && !prog.solved_at) prog.solved_at = new Date().toISOString();
        prog.solved ||= result.passed;
        bumpActivity();
        if (saved.first_solve) {
          if (!dayWas && courseDone(courseOf(p))) dayComplete(courseOf(p), saved); else celebrate(p, saved);
          awardMedals({ rank: saved.rank });
          if ($app.querySelector('.tab[data-tab="problem"]')?.getAttribute("aria-selected") === "true") showTab("problem");
        } else if (result.passed) toast("정답입니다. 이미 맞힌 문제라 순위는 그대로입니다.");
      } catch (err) {
        if (err.code === "session") return logout(true);
        toast("채점은 됐지만 기록을 저장하지 못했습니다. " + errorMessage(err));
      }
    } catch (err) {
      resultEl.innerHTML = `<div class="result-body"><p class="form-error">채점하지 못했습니다: ${esc(err.message)}</p></div>`;
    } finally {
      busy(false);
    }
  }
  runBtn.addEventListener("click", doRun);
  submitBtn.addEventListener("click", doSubmit);
  preload();
}

// ── 어드민 ───────────────────────────────────────────────
function routeAdmin(hash) {
  clearTimeout(liveTimer);
  if (!state.adminToken) return viewAdminLogin();
  let section = hash.split("/")[2] || "live";
  if (section === "matrix") { section = "progress"; history.replaceState(null, "", "#/admin/progress"); } // 예전 회차 과제 탭 주소
  const tabs = [["live", "실시간"], ["progress", "진도율"], ["stats", "문제 통계"], ["feedback", "만족도"], ["roster", "명단 · 비밀번호"]];
  $app.innerHTML = `${topbar({ admin: true })}<main class="page wide">
    <div class="admin-bar"><nav class="admin-tabs">${tabs.map(([k, l]) => `<a href="#/admin/${k}" ${k === section ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>
      ${section === "roster" ? "" : `<label class="group-select hide-test" title="명단에서 '순위 제외'로 표시한 계정(테스트 계정)을 집계 · 표에서 뺍니다"><input type="checkbox" id="hide-test" ${state.adminHideTest ? "checked" : ""}><span>테스트 계정 제외</span></label>`}
      <label class="group-select"><span>그룹</span><select id="group-select"><option value="">전체</option></select></label></div>
    <div id="admin-body"><p class="muted">불러오는 중…</p></div></main>`;
  bindTopbar();
  const body = $app.querySelector("#admin-body");
  const fail = (err) => {
    if (err.code === "session") {
      state.adminToken = null;
      store.set(ADMIN_KEY, null);
      toast("어드민 로그인이 만료되었습니다.");
      return viewAdminLogin();
    }
    const detail = err.code === "server" ? `<p class="muted" style="font-size:12px;margin:6px 0 0">${esc([err.fn, err.status && `HTTP ${err.status}`, err.detail].filter(Boolean).join(" · "))}</p>` : "";
    body.innerHTML = `<p class="form-error">${esc(errorMessage(err))}</p>${detail}`;
  };
  const sel = $app.querySelector("#group-select");
  const run = () => {
    if (section === "roster") return adminRoster(body).catch(fail);
    if (section === "progress") return adminProgress(body).catch(fail);
    if (section === "stats") return adminStats(body).catch(fail);
    if (section === "feedback") return adminFeedback(body).catch(fail);
    return adminLive(body).catch(fail);
  };
  api.groups(state.adminToken).then((res) => {
    state.groups = res.groups || [];
    sel.innerHTML = `<option value="">전체</option>${state.groups.map((g) => `<option value="${esc(g.code)}">${esc(g.label)} (${esc(g.code)})</option>`).join("")}<option value="-">그룹 없음</option>`;
    if (state.adminGroup && ![...sel.options].some((o) => o.value === state.adminGroup)) state.adminGroup = "";
    sel.value = state.adminGroup;
    run();
  }).catch(fail);
  sel.addEventListener("change", () => {
    state.adminGroup = sel.value;
    store.set("rb-admin-group", sel.value);
    run();
  });
  $app.querySelector("#hide-test")?.addEventListener("change", (e) => {
    state.adminHideTest = e.target.checked;
    store.set("rb-admin-hide-test", e.target.checked);
    run();
  });
}

function viewAdminLogin() {
  const demo = api.mode === "demo" ? `<div class="demo-note"><b>데모 모드</b> 어드민 비밀번호는 <code>${DEMO_ADMIN_PASSWORD}</code>입니다.</div>` : "";
  $app.innerHTML = `<main class="login-wrap"><form class="login panel" id="admin-form" novalidate>
    <div><div class="eyebrow">강사 전용</div><h1>어드민 로그인</h1><p class="lead">제출 현황을 보고 수강생 비밀번호를 관리합니다.</p></div>
    ${demo}
    <div class="field"><label for="admin-pw">어드민 비밀번호</label><input id="admin-pw" type="password" autocomplete="current-password"></div>
    <p class="form-error" id="admin-error"></p>
    <button class="btn primary" type="submit" id="admin-btn">로그인</button>
    <div class="login-foot"><a href="#/">수강생 로그인으로</a></div></form></main>`;
  const form = $app.querySelector("#admin-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("#admin-btn");
    btn.disabled = true;
    try {
      const res = await api.adminLogin(form.querySelector("#admin-pw").value);
      state.adminToken = res.token;
      store.set(ADMIN_KEY, res.token);
      route();
    } catch (err) {
      form.querySelector("#admin-error").textContent = err.code === "invalid" ? "비밀번호가 맞지 않습니다." : errorMessage(err);
      btn.disabled = false;
    }
  });
  form.querySelector("#admin-pw").focus();
}

const inGroup = (s) => !state.adminGroup || (state.adminGroup === "-" ? !s.group : s.group === state.adminGroup);
// 집계 대상: 고른 그룹 + (켜져 있으면) 순위 제외 · 테스트 계정 빼기
const counted = (s) => inGroup(s) && !(state.adminHideTest && s.exclude_from_rank);
const groupLabel = (code) => state.groups.find((g) => g.code === code)?.label || code || "그룹 없음";

async function loadAdminData() {
  const [roster, matrix] = await Promise.all([api.roster(state.adminToken), api.matrix(state.adminToken)]);
  const students = roster.students.filter(counted);
  const ids = new Set(students.map((s) => s.id));
  const raw = matrix.cells.filter((c) => ids.has(c.student_id));
  const cells = {};
  for (const c of raw) cells[c.student_id + "|" + c.problem_id] = c;
  return { students, cells, raw };
}

function downloadCsv(filename, rows) {
  const csv = "﻿" + rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 진도율: 수강생별 전체 · 트랙별 진도율. 레슨(필수)은 체크 퀴즈 통과, 문제는 정답 1번이면 완료로 센다.
// 전체 진도율 = (통과한 레슨 + 맞힌 문제) ÷ (준비된 코스의 필수 레슨 + 연습문제)
async function adminProgress(body) {
  const [{ students, raw }, lessonRes] = await Promise.all([loadAdminData(), api.adminLessons(state.adminToken)]);
  if (!students.length) {
    body.innerHTML = `<div class="panel empty-state"><b>집계할 수강생이 없습니다.</b>명단 · 비밀번호 탭에서 이름을 붙여넣거나 가입 코드를 안내하세요. 그룹 선택이나 '테스트 계정 제외'도 확인하세요.</div>`;
    return;
  }
  const passed = {}, solvedSet = {}, last = {};
  const touch = (sid, at) => { if (at && (!last[sid] || Date.parse(at) > Date.parse(last[sid]))) last[sid] = at; };
  for (const r of lessonRes.rows || []) {
    touch(r.student_id, r.updated_at);
    if (r.status === "passed") (passed[r.student_id] ||= new Set()).add(r.lesson_id);
  }
  for (const c of raw) {
    touch(c.student_id, c.last_at);
    if (c.solved) (solvedSet[c.student_id] ||= new Set()).add(c.problem_id);
  }
  const tracks = TRACKS.filter((t) => coursesOf(t.id).some(isReady));
  const statOf = (s) => {
    const prog = programOfJoinCode(s.group);
    const byTrack = tracks.map((t) => {
      const courses = coursesOf(t.id).filter(isReady);
      const ls = courses.flatMap((c) => c.lessons.filter((l) => !l.optional)), ps = courses.flatMap((c) => courseProblems(c, prog));
      const r = { t, lessons: ls.length, lessonsDone: ls.filter((l) => passed[s.id]?.has(l.id)).length, problems: ps.length, solved: ps.filter((p) => solvedSet[s.id]?.has(p.id)).length };
      r.pct = pct(r.lessonsDone + r.solved, r.lessons + r.problems);
      return r;
    });
    const sum = (k) => byTrack.reduce((a, t) => a + t[k], 0);
    const r = { s, byTrack, lessons: sum("lessons"), lessonsDone: sum("lessonsDone"), problems: sum("problems"), solved: sum("solved"), last: last[s.id] };
    r.ratio = (r.lessonsDone + r.solved) / ((r.lessons + r.problems) || 1);
    return r;
  };
  let sortKey = store.get("rb-progress-sort") || "pct";
  const all = students.map(statOf);
  const sorters = {
    pct: (a, b) => b.ratio - a.ratio || a.s.name.localeCompare(b.s.name, "ko"),
    recent: (a, b) => (Date.parse(b.last) || 0) - (Date.parse(a.last) || 0) || a.s.name.localeCompare(b.s.name, "ko"),
    name: (a, b) => a.s.name.localeCompare(b.s.name, "ko"),
  };
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const weekAgo = Date.now() - 7 * 864e5;
  const recent = all.filter((r) => Date.parse(r.last) >= weekAgo).length;
  const today = all.filter((r) => Date.parse(r.last) >= t0.getTime()).length;
  const avgPct = (all.reduce((a, r) => a + r.ratio, 0) / all.length) * 100;
  // 트랙별 반 평균 (그 트랙을 한 번이라도 시작한 학생 수도 같이)
  const trackAvg = tracks.map((t, i) => ({ t, avg: all.reduce((a, r) => a + r.byTrack[i].pct, 0) / all.length, started: all.filter((r) => r.byTrack[i].lessonsDone + r.byTrack[i].solved > 0).length }));
  const fmtPct = (v) => (v > 0 && v < 1 ? v.toFixed(1) : Math.round(v)) + "%";
  const bar = (v, t) => `<div class="prog-bar" ${t ? trackStyle(t) : ""}><span style="width:${Math.min(100, v)}%"></span></div>`;
  const cell = (x) => (x.lessonsDone || x.solved
    ? `<td class="prog-cell" ${trackStyle(x.t)} title="${esc(`${x.t.label} · 레슨 ${x.lessonsDone}/${x.lessons} · 문제 ${x.solved}/${x.problems}`)}"><b>${x.pct}%</b>${bar(x.pct, x.t)}</td>`
    : `<td class="prog-cell muted">·</td>`);
  const render = () => {
    const rows = [...all].sort(sorters[sortKey]);
    body.innerHTML = `<div style="display:grid;gap:16px">
    <div class="kpis">
      <div class="panel kpi"><span class="k">수강생</span><span class="v">${all.length}<small>명</small></span></div>
      <div class="panel kpi"><span class="k">평균 전체 진도율</span><span class="v">${fmtPct(avgPct)}</span></div>
      <div class="panel kpi"><span class="k">오늘 학습</span><span class="v">${today}<small>명</small></span></div>
      <div class="panel kpi"><span class="k">최근 7일 학습</span><span class="v">${recent}<small>명</small></span></div>
    </div>
    <div class="panel card-pad"><h3>트랙별 반 평균</h3><div class="prog-tracks">${trackAvg.map((x) => `<div class="prog-track" ${trackStyle(x.t)}><div class="pt-head"><span class="live-track" ${trackStyle(x.t)}>${esc(x.t.label)}</span><b>${fmtPct(x.avg)}</b></div>${bar(x.avg, x.t)}<span class="muted">시작한 학생 ${x.started}명</span></div>`).join("")}</div></div>
    <div class="toolbar"><span class="muted" style="font-size:13px">진도율 = (통과한 레슨 + 맞힌 문제) ÷ (필수 레슨 + 연습문제). 레슨은 체크 퀴즈를 통과해야 완료입니다.</span>
      <span class="spacer"></span><label class="live-auto">정렬 <select id="prog-sort" class="mini-select"><option value="pct">진도율 높은 순</option><option value="recent">최근 학습 순</option><option value="name">이름 순</option></select></label>
      <button class="btn small" id="refresh">새로고침</button><button class="btn small" id="csv">CSV 내보내기</button></div>
    <div class="panel table-scroll"><table class="stats-table prog-table"><thead><tr><th>이름</th><th>전체 진도율</th><th class="num">레슨</th><th class="num">문제</th><th>최근 학습</th>${tracks.map((t) => `<th class="prog-cell">${esc(t.label)}</th>`).join("")}</tr></thead><tbody>
    ${rows.map((r) => `<tr><th scope="row" class="live-name">${esc(r.s.name)}</th>
      <td><div class="prog-total"><b>${fmtPct(r.ratio * 100)}</b>${bar(r.ratio * 100)}</div></td>
      <td class="num">${r.lessonsDone}<span class="muted">/${r.lessons}</span></td><td class="num">${r.solved}<span class="muted">/${r.problems}</span></td>
      <td class="muted">${r.last ? esc(fmtTime(r.last)) : "–"}</td>${r.byTrack.map(cell).join("")}</tr>`).join("")}
    </tbody></table></div></div>`;
    const sel = body.querySelector("#prog-sort");
    sel.value = sortKey;
    sel.addEventListener("change", () => { sortKey = sel.value; store.set("rb-progress-sort", sortKey); render(); });
    body.querySelector("#refresh").addEventListener("click", () => routeAdmin("#/admin/progress"));
    body.querySelector("#csv").addEventListener("click", () => {
      const head = ["이름", "그룹", "전체 진도율(%)", "레슨 완료", "레슨 전체", "문제 해결", "문제 전체", "최근 학습", ...tracks.flatMap((t) => [`${t.label} 진도율(%)`, `${t.label} 레슨`, `${t.label} 문제`])];
      const lines = rows.map((r) => [r.s.name, groupLabel(r.s.group), (r.ratio * 100).toFixed(1), r.lessonsDone, r.lessons, r.solved, r.problems, r.last ? fmtTime(r.last) : "", ...r.byTrack.flatMap((t) => [t.pct, `${t.lessonsDone}/${t.lessons}`, `${t.solved}/${t.problems}`])]);
      downloadCsv(`진도율_${new Date().toISOString().slice(0, 10)}.csv`, [head, ...lines]);
    });
  };
  render();
}

// ── 실시간: 수업 중 모니터링 ─────────────────────────────────
// 누가 지금 학습 중인지, 어디(트랙 · 코스 · 레슨/문제)에 있는지, 오늘 얼마나 했는지, 어느 문제에서 막혔는지.
// 트랙 레슨 · 문제를 모두 센다. 30초마다 다시 불러온다(탭을 보고 있을 때만).
let liveTimer = null;
const LIVE_MIN = 10; // 마지막 활동이 이 분 안이면 '학습 중'
const STUCK_TRIES = 2; // 오늘 시도했고 아직 못 맞힌 문제를 이 횟수 이상 틀렸으면 '막힘'
const agoText = (iso) => {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "방금" : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : fmtTime(iso);
};
const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const later = (a, b) => (!a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a);
function placeOf(kind, id) {
  if (kind === "lesson") {
    const l = lessonById[id], c = l && courseById[l.course];
    return { kind, id, title: l?.title || id, course: c, track: c && trackById[c.track] };
  }
  const p = byId[id], c = p && courseOf(p);
  return { kind, id, title: p?.title || id, course: c, track: c && trackById[c.track] };
}
const placeLabel = (pl) => `${pl.course ? `<span class="muted">${esc(pl.course.title)} ›</span> ` : ""}${esc(pl.title)}`;
const trackChip = (t) => (t ? `<span class="live-track" ${trackStyle(t)}>${esc(t.label)}</span>` : `<span class="live-track">기타</span>`);

async function adminLive(body) {
  clearTimeout(liveTimer);
  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  const since = t0.toISOString();
  const isToday = (iso) => !!iso && Date.parse(iso) >= t0.getTime();
  const [{ students, raw }, lessonRes, actRes] = await Promise.all([
    loadAdminData(),
    api.adminLessons(state.adminToken),
    // admin_activity 는 2026-11-10 마이그레이션 함수. 아직 실행 전이면(404) 문제별 마지막 제출로만 계산한다.
    api.adminActivity(state.adminToken, since).catch((err) => {
      if (err.code === "server" && (err.status === 404 || /PGRST202/.test(err.detail || ""))) return null;
      throw err;
    }),
  ]);
  if (!students.length) {
    body.innerHTML = `<div class="panel empty-state"><b>집계할 수강생이 없습니다.</b>그룹 선택이나 '테스트 계정 제외'를 확인하세요.</div>`;
    return;
  }
  const ids = new Set(students.map((s) => s.id));
  const lessons = (lessonRes.rows || []).filter((r) => ids.has(r.student_id));
  const hasPassedAt = lessons.some((r) => "passed_at" in r);
  const acts = actRes ? (actRes.items || []).filter((a) => ids.has(a.student_id)) : null;

  const per = new Map(students.map((s) => [s.id, { s, last: null, lastPlace: null, lessonsToday: 0, solvedToday: 0, subsToday: 0, failsToday: 0, stuck: [], passed: new Set(), solved: new Set() }]));
  const feed = [];
  const setLast = (r, at, kind, id) => { if (at && (!r.last || Date.parse(at) >= Date.parse(r.last))) { r.last = at; r.lastPlace = placeOf(kind, id); } };

  for (const l of lessons) {
    const r = per.get(l.student_id);
    setLast(r, l.updated_at, "lesson", l.lesson_id);
    if (l.status === "passed") r.passed.add(l.lesson_id);
    // passed_at 이 없으면(마이그레이션 전) 마지막으로 연 시각으로 대신 센다 → 다시 연 레슨도 '오늘'로 잡힐 수 있다.
    const passAt = l.status === "passed" ? (hasPassedAt ? l.passed_at : l.updated_at) : null;
    if (isToday(passAt)) { r.lessonsToday++; feed.push({ at: passAt, r, kind: "lesson-pass", place: placeOf("lesson", l.lesson_id) }); }
    if (isToday(l.updated_at) && (!passAt || Date.parse(l.updated_at) - Date.parse(passAt) > 60000)) feed.push({ at: l.updated_at, r, kind: "lesson-view", place: placeOf("lesson", l.lesson_id) });
  }
  const cellOf = {};
  for (const c of raw) {
    const r = per.get(c.student_id);
    cellOf[c.student_id + "|" + c.problem_id] = c;
    setLast(r, c.last_at, "problem", c.problem_id);
    if (c.solved) r.solved.add(c.problem_id);
    if (isToday(c.first_solved_at)) r.solvedToday++;
    if (!acts && isToday(c.last_at)) {
      r.subsToday++;
      feed.push({ at: c.last_at, r, kind: c.solved ? "sub-pass" : "sub-fail", place: placeOf("problem", c.problem_id), attempts: c.attempts });
    }
  }
  const lastErr = {};
  if (acts) for (const a of acts) {
    const r = per.get(a.student_id);
    r.subsToday++;
    if (!a.passed) { r.failsToday++; if (a.error) lastErr[a.student_id + "|" + a.problem_id] = a.error; }
    feed.push({ at: a.created_at, r, kind: a.passed ? "sub-pass" : "sub-fail", place: placeOf("problem", a.problem_id), score: a.total_count ? `${a.passed_count}/${a.total_count}` : "", error: a.error });
  }
  // 막힌 문제: 오늘 손댔고, 아직 한 번도 못 맞혔고, STUCK_TRIES 번 이상 틀린 문제
  for (const c of raw) {
    if (c.solved || c.attempts < STUCK_TRIES || !isToday(c.last_at)) continue;
    per.get(c.student_id).stuck.push({ c, place: placeOf("problem", c.problem_id), error: lastErr[c.student_id + "|" + c.problem_id] });
  }
  const status = (r) => (!r.last ? "none" : Date.now() - Date.parse(r.last) <= LIVE_MIN * 60000 ? "live" : isToday(r.last) ? "today" : "away");
  const order = { live: 0, today: 1, away: 2, none: 3 };
  const rows = [...per.values()].map((r) => {
    r.status = status(r);
    r.stuck.sort((a, b) => Date.parse(b.c.last_at) - Date.parse(a.c.last_at));
    // 지금 있는 트랙의 진도 (레슨 · 문제)
    const t = r.lastPlace?.track;
    if (t) {
      const prog = programOfJoinCode(r.s.group);
      const cs = coursesOf(t.id).filter(isReady);
      const ls = cs.flatMap((c) => c.lessons.filter((l) => !l.optional)), ps = cs.flatMap((c) => courseProblems(c, prog));
      r.trackProg = { t, ld: ls.filter((l) => r.passed.has(l.id)).length, lt: ls.length, pd: ps.filter((p) => r.solved.has(p.id)).length, pt: ps.length };
    }
    return r;
  }).sort((a, b) => order[a.status] - order[b.status] || b.stuck.length - a.stuck.length || (Date.parse(b.last) || 0) - (Date.parse(a.last) || 0) || a.s.name.localeCompare(b.s.name, "ko"));

  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const nLive = rows.filter((r) => r.status === "live").length;
  const nToday = rows.filter((r) => r.status === "live" || r.status === "today").length;
  const nStuck = rows.filter((r) => r.stuck.length).length;
  // 오늘 학생들이 머문 트랙 (마지막 위치 기준)
  const trackNow = {};
  for (const r of rows) if (r.status === "live" || r.status === "today") { const k = r.lastPlace?.track?.id || "-"; trackNow[k] = (trackNow[k] || 0) + 1; }
  // 반 전체에서 막힌 문제
  const stuckBy = {};
  for (const r of rows) for (const x of r.stuck) (stuckBy[x.c.problem_id] ||= { place: x.place, who: [] }).who.push({ r, c: x.c });
  const stuckTop = Object.entries(stuckBy).map(([pid, v]) => ({ pid, ...v, solvedToday: raw.filter((c) => c.problem_id === pid && isToday(c.first_solved_at)).length }))
    .sort((a, b) => b.who.length - a.who.length || b.who.reduce((s, w) => s + w.c.attempts, 0) - a.who.reduce((s, w) => s + w.c.attempts, 0)).slice(0, 8);
  feed.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const STATUS = { live: ["학습 중", `${LIVE_MIN}분 안에 활동`], today: ["쉬는 중", "오늘 학습했고 최근 활동 없음"], away: ["오늘 미접속", ""], none: ["기록 없음", ""] };
  const stuckChip = (x, r) => `<button class="live-stuck ${x.c.attempts >= 4 ? "hot" : ""}" data-s="${r.s.id}" data-p="${x.c.problem_id}" title="${esc(`${x.place.title} · ${x.c.attempts}번 제출, 아직 정답 없음 · 마지막 ${hhmm(x.c.last_at)}${x.error ? "\n" + x.error : ""}`)}">${esc(x.place.title)} <b>✗${x.c.attempts}</b></button>`;
  const progCell = (p) => (p ? `<div class="live-prog" ${trackStyle(p.t)}><div class="bar"><span style="width:${p.lt ? Math.round((p.ld / p.lt) * 100) : 0}%"></span></div>
      <span class="muted">레슨 ${p.ld}/${p.lt} · 문제 ${p.pd}/${p.pt}</span></div>` : `<span class="muted">–</span>`);
  const rowHtml = (r) => `<tr class="live-row st-${r.status}">
    <th scope="row" class="live-name"><span class="live-dot st-${r.status}" title="${esc(STATUS[r.status][1])}"></span>${esc(r.s.name)}<div class="live-status">${STATUS[r.status][0]}</div></th>
    <td class="live-where">${r.lastPlace ? `${trackChip(r.lastPlace.track)} <span class="live-kind">${r.lastPlace.kind === "lesson" ? "레슨" : "문제"}</span><div>${placeLabel(r.lastPlace)}</div>` : `<span class="muted">아직 학습 기록이 없습니다</span>`}</td>
    <td class="num">${r.last ? `<span title="${esc(fmtTime(r.last))}">${esc(agoText(r.last))}</span>` : "–"}</td>
    <td class="num">${r.lessonsToday || `<span class="muted">0</span>`}</td>
    <td class="num">${r.solvedToday}<span class="muted"> / ${r.subsToday}${acts ? "회" : "문제"}</span></td>
    <td>${r.stuck.length ? r.stuck.map((x) => stuckChip(x, r)).join("") : `<span class="muted">–</span>`}</td>
    <td>${progCell(r.trackProg)}</td></tr>`;
  const FEED = { "lesson-pass": ["✓", "레슨 통과", "pass"], "lesson-view": ["·", "레슨 열람", ""], "sub-pass": ["✓", "정답", "pass"], "sub-fail": ["✗", "오답", "fail"] };
  const feedHtml = feed.slice(0, 40).map((e) => {
    const [ic, label, cls] = FEED[e.kind];
    const extra = e.kind === "sub-fail" ? (e.score ? ` ${e.score}` : e.attempts ? ` (누적 ${e.attempts}회)` : "") : "";
    return `<li class="${cls}"><span class="t mono">${hhmm(e.at)}</span><span class="ic">${ic}</span><div><b>${esc(e.r.s.name)}</b> <span class="muted">${label}${esc(extra)}</span><div class="f-place">${placeLabel(e.place)}</div>${e.error ? `<div class="f-err mono">${esc(e.error)}</div>` : ""}</div></li>`;
  }).join("");

  const auto = store.get("rb-live-auto") ?? true;
  body.innerHTML = `<div style="display:grid;gap:16px">
    <div class="kpis">
      <div class="panel kpi"><span class="k">지금 학습 중 (${LIVE_MIN}분 이내)</span><span class="v">${nLive}<small> / ${rows.length}명</small></span></div>
      <div class="panel kpi"><span class="k">오늘 접속</span><span class="v">${nToday}<small>명</small></span></div>
      <div class="panel kpi"><span class="k">오늘 통과한 레슨</span><span class="v">${sum("lessonsToday")}<small>개</small></span></div>
      <div class="panel kpi"><span class="k">오늘 맞힌 문제 / ${acts ? "제출" : "제출한 문제"}</span><span class="v">${sum("solvedToday")}<small> / ${sum("subsToday")}</small></span></div>
      <div class="panel kpi ${nStuck ? "warn" : ""}"><span class="k">막힌 학생</span><span class="v">${nStuck}<small>명</small></span></div>
    </div>
    <div class="toolbar"><div class="live-tracks"><span class="muted">지금 있는 트랙</span>${Object.entries(trackNow).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${trackChip(trackById[k])}<b>${n}</b>`).join("") || `<span class="muted">오늘 활동 없음</span>`}</div>
      <span class="spacer"></span><label class="live-auto"><input type="checkbox" id="live-auto" ${auto ? "checked" : ""}> 30초마다 자동 새로고침</label>
      <span class="muted" style="font-size:13px">갱신 ${hhmm(new Date().toISOString())}</span><button class="btn small" id="refresh">새로고침</button><button class="btn small" id="csv">CSV 내보내기</button></div>
    ${acts ? "" : `<p class="live-note">오늘 제출 횟수 · 오류 메시지 · 제출 단위 활동 기록은 <code>supabase/migrations_2026-11-10_admin_live.sql</code>을 실행하면 보입니다. 지금은 문제마다 마지막 제출만으로 셉니다(‘제출’ 칸 = 오늘 제출한 문제 수).</p>`}
    <div class="live-grid">
      <div class="panel table-scroll"><table class="stats-table live-table"><thead><tr><th>이름</th><th>지금 하는 것</th><th class="num">마지막 활동</th><th class="num">오늘 레슨</th><th class="num">오늘 정답 / 제출</th><th>막힌 문제</th><th>현재 트랙 진도</th></tr></thead>
        <tbody>${rows.map(rowHtml).join("")}</tbody></table></div>
      <div class="live-side">
        <section class="panel card-pad"><h3>지금 막힌 문제</h3>
          ${stuckTop.length ? `<ol class="live-stucklist">${stuckTop.map((x) => `<li><div>${trackChip(x.place.track)} ${placeLabel(x.place)}</div>
            <div class="muted" style="font-size:13px">막힘 <b class="fail-ink">${x.who.length}명</b> · 오늘 맞힌 학생 ${x.solvedToday}명</div>
            <div>${x.who.map((w) => `<button class="live-stuck ${w.c.attempts >= 4 ? "hot" : ""}" data-s="${w.r.s.id}" data-p="${x.pid}">${esc(w.r.s.name)} <b>✗${w.c.attempts}</b></button>`).join("")}</div></li>`).join("")}</ol>`
            : `<p class="muted" style="margin:0;font-size:14px">오늘 ${STUCK_TRIES}번 이상 틀리고 아직 못 맞힌 문제가 없습니다.</p>`}</section>
        <section class="panel card-pad"><h3>최근 활동</h3>${feedHtml ? `<ul class="live-feed">${feedHtml}</ul>` : `<p class="muted" style="margin:0;font-size:14px">오늘 활동이 아직 없습니다.</p>`}</section>
      </div>
    </div>
    <p class="muted" style="font-size:13px;margin:0">‘학습 중’은 ${LIVE_MIN}분 안에 레슨을 열었거나 문제를 제출한 학생입니다. ‘막힌 문제’는 오늘 손댄 문제 중 ${STUCK_TRIES}번 이상 틀리고 아직 맞히지 못한 문제이고, 누르면 제출 코드와 실패한 케이스를 봅니다. 레슨 열람만으로는 진도가 오르지 않고, 체크 퀴즈를 통과해야 ‘레슨 통과’로 셉니다.</p></div>`;

  body.querySelector("#refresh").addEventListener("click", () => adminLive(body).catch(() => toast("새로고침하지 못했습니다.")));
  body.querySelector("#live-auto").addEventListener("change", (e) => { store.set("rb-live-auto", e.target.checked); adminLive(body).catch(() => {}); });
  body.querySelectorAll(".live-stuck[data-s]").forEach((b) =>
    b.addEventListener("click", () => openSubmissionDrawer(students.find((s) => s.id === b.dataset.s), byId[b.dataset.p]))
  );
  body.querySelector("#csv").addEventListener("click", () => {
    const head = ["이름", "그룹", "상태", "마지막 활동", "지금 트랙", "지금 위치", "오늘 레슨 통과", "오늘 맞힌 문제", acts ? "오늘 제출 횟수" : "오늘 제출한 문제", "막힌 문제", "트랙 레슨", "트랙 문제"];
    const lines = rows.map((r) => [r.s.name, groupLabel(r.s.group), STATUS[r.status][0], r.last ? fmtTime(r.last) : "", r.lastPlace?.track?.label || "", r.lastPlace ? `${r.lastPlace.course?.title || ""} › ${r.lastPlace.title}` : "",
      r.lessonsToday, r.solvedToday, r.subsToday, r.stuck.map((x) => `${x.place.title}(${x.c.attempts}회)`).join(" / "),
      r.trackProg ? `${r.trackProg.ld}/${r.trackProg.lt}` : "", r.trackProg ? `${r.trackProg.pd}/${r.trackProg.pt}` : ""]);
    downloadCsv(`실시간현황_${new Date().toISOString().slice(0, 10)}.csv`, [head, ...lines]);
  });
  if (auto) {
    liveTimer = setTimeout(function tick() {
      if (!document.body.contains(body) || (location.hash.split("/")[2] || "live") !== "live") return;
      if (document.hidden) { liveTimer = setTimeout(tick, 30000); return; }
      adminLive(body).catch(() => { liveTimer = setTimeout(tick, 30000); });
    }, 30000);
  }
}

async function openSubmissionDrawer(student, p) {
  document.querySelector(".drawer")?.remove();
  const el = document.createElement("aside");
  el.className = "drawer";
  el.setAttribute("aria-label", "제출 상세");
  el.innerHTML = `<div class="drawer-head"><div><div class="eyebrow">${esc(courseOf(p)?.title || "")}${courseOf(p) ? " · " : ""}${p.type === "quiz" ? "개념 퀴즈" : esc(p.title)}</div><h3>${esc(student.name)}의 제출</h3></div><span class="spacer"></span><button class="btn small" data-close>닫기</button></div>
    <div class="drawer-body"><p class="muted">불러오는 중…</p></div>`;
  document.body.appendChild(el);
  const close = () => { el.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => e.key === "Escape" && close();
  document.addEventListener("keydown", onKey);
  el.querySelector("[data-close]").addEventListener("click", close);
  el.querySelector("[data-close]").focus();
  const bodyEl = el.querySelector(".drawer-body");
  try {
    const res = await api.submissions(state.adminToken, student.id, p.id);
    bodyEl.innerHTML = res.items
      .map((s, i) => {
        const fails = (s.case_results || []).filter((c) => !c.passed);
        return `<div class="sub"><div class="sub-head"><span class="mono">#${res.items.length - i}</span>
          <span class="verdict ${s.passed ? "pass" : "fail"}">${s.passed ? "정답" : "오답"}</span><span class="score">${s.passed_count}/${s.total_count}</span>
          <span class="when">${fmtTime(s.created_at)}</span></div><pre>${esc(s.code)}</pre>
          ${fails.length ? `<div class="fails">${fails.map((c) => `<div>✗ ${esc(c.input)}${c.error ? " → " + esc(c.error) : c.note ? " → " + esc(c.note) : c.actual ? " → 실제: " + esc(c.actual) : ""}</div>`).join("")}</div>` : ""}</div>`;
      })
      .join("") || `<p class="muted">제출이 없습니다.</p>`;
  } catch (err) {
    bodyEl.innerHTML = `<p class="form-error">${esc(errorMessage(err))}</p>`;
  }
}

async function adminRoster(body) {
  const students = (await api.roster(state.adminToken)).students.filter(inGroup);
  const g = state.adminGroup;
  const groupName = g ? (g === "-" ? "그룹 없음" : groupLabel(g)) : "";
  body.innerHTML = `<div class="roster-grid"><div style="display:grid;gap:16px;align-content:start">
    <section class="panel lime card-pad"><h3>그룹 관리</h3>
      <p class="muted" style="margin:0;font-size:14px">그룹 코드가 곧 회원가입 코드입니다. 수강생이 가입할 때 넣은 코드로 그룹이 나뉘고, 로고 아래에 그룹 이름이 보입니다. 순위('n명 중 k번째')도 같은 그룹 안에서 매깁니다. 테스트 계정은 명단에서 '순위 제외'를 누르면 순위에 세지 않습니다.</p>
      <div class="table-scroll"><table class="pin-list"><thead><tr><th>코드</th><th>표시 이름</th><th class="num">수강생</th><th></th></tr></thead><tbody>
      ${state.groups.map((x) => `<tr data-code="${esc(x.code)}"><td class="pin">${esc(x.code)}</td><td>${esc(x.label)}</td><td class="num">${x.count}명</td>
        <td class="act"><button class="btn small" data-edit-group>이름 수정</button> <button class="btn small danger" data-del-group>삭제</button></td></tr>`).join("") || `<tr><td colspan="4" class="muted">그룹이 없으면 누구나 코드 없이 가입할 수 있습니다.</td></tr>`}
      </tbody></table></div>
      <div class="toolbar group-form"><div class="field"><input id="g-code" maxlength="30" autocomplete="off" placeholder="코드 (예: QAQC9)" aria-label="그룹 코드"></div>
        <div class="field" style="flex:1"><input id="g-label" maxlength="60" autocomplete="off" placeholder="표시 이름 (예: Team Sparta · QAQC 9기)" aria-label="그룹 표시 이름"></div>
        <button class="btn primary" id="g-save">그룹 추가</button></div>
    </section>
    <section class="panel card-pad"><h3>수강생 직접 등록${groupName ? ` · ${esc(groupName)}` : ""}</h3>
      <p class="muted" style="margin:0;font-size:14px">한 줄에 한 명씩 이름을 붙여넣으세요. 등록하면 4자리 숫자 임시 비밀번호가 자동으로 발급되고 ${g && g !== "-" ? "이 그룹에 들어갑니다" : "그룹 없이 등록됩니다"}. 임시 비밀번호는 이 화면에서 <b>한 번만</b> 보이니 바로 복사해 두세요.</p>
      <div class="field"><label for="names">이름 목록</label><textarea id="names" placeholder="홍길동&#10;김품질&#10;이검사"></textarea></div>
      <div><button class="btn primary" id="add-btn">등록하고 비밀번호 발급</button></div>
      <div id="new-pins"></div>
    </section></div>
    <section class="panel card-pad"><div class="toolbar"><h3>${groupName ? esc(groupName) + " · " : ""}등록된 수강생 ${students.length}명</h3></div>
      ${students.length ? `<div class="table-scroll"><table class="pin-list"><thead><tr><th>이름</th><th>그룹</th><th>등록일</th><th></th></tr></thead><tbody>
      ${students.map((s) => `<tr data-id="${s.id}"><td>${esc(s.name)}${s.locked ? '<span class="lock-chip">잠김</span>' : ""}${s.exclude_from_rank ? '<span class="lock-chip rank-off">순위 제외</span>' : ""}${s.google ? `<span class="lock-chip google-chip" title="${esc(s.email || "구글 계정 연결됨")}">Google</span>` : ""}</td><td class="muted">${esc(s.group || "–")}</td><td class="muted">${fmtTime(s.created_at)}</td>
        <td class="act"><span class="pin-slot"></span> <button class="btn small ghost" data-rankx title="켜면 이 계정은 다른 수강생의 'N명 중 M번째'에 세지 않습니다">${s.exclude_from_rank ? "순위 포함" : "순위 제외"}</button> <button class="btn small" data-reset>비밀번호 재발급</button> <button class="btn small danger" data-del>삭제</button></td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty-state">아직 없습니다. 왼쪽에 이름을 붙여넣어 등록하세요.</div>`}
      ${api.mode === "demo" ? `<div><button class="btn small ghost" id="reset-demo">데모 데이터 초기화</button></div>` : ""}
    </section></div>`;

  body.querySelector("#g-save").addEventListener("click", async (e) => {
    const code = body.querySelector("#g-code").value;
    const label = body.querySelector("#g-label").value;
    e.target.disabled = true;
    try {
      const res = await api.saveGroup(state.adminToken, code, label);
      toast(`${res.label} (${res.code}) 그룹을 저장했습니다. 가입 코드는 ${res.code}입니다.`);
      routeAdmin("#/admin/roster");
    } catch (err) {
      toast(errorMessage(err));
      e.target.disabled = false;
    }
  });
  body.querySelectorAll("tr[data-code]").forEach((tr) => {
    const code = tr.dataset.code;
    tr.querySelector("[data-edit-group]").addEventListener("click", async () => {
      const cur = state.groups.find((x) => x.code === code);
      const label = prompt(`${code} 그룹의 표시 이름`, cur?.label || "");
      if (label == null) return;
      try {
        await api.saveGroup(state.adminToken, code, label);
        toast("그룹 이름을 바꿨습니다.");
        routeAdmin("#/admin/roster");
      } catch (err) {
        toast(errorMessage(err));
      }
    });
    const del = tr.querySelector("[data-del-group]");
    let armed = false;
    del.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        del.textContent = "정말 삭제?";
        setTimeout(() => { armed = false; del.textContent = "삭제"; }, 3000);
        return;
      }
      try {
        await api.deleteGroup(state.adminToken, code);
        toast(`${code} 그룹을 삭제했습니다.`);
        routeAdmin("#/admin/roster");
      } catch (err) {
        toast(errorMessage(err));
      }
    });
  });

  body.querySelector("#add-btn").addEventListener("click", async (e) => {
    const names = body.querySelector("#names").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!names.length) return toast("이름을 한 줄에 한 명씩 입력하세요.");
    e.target.disabled = true;
    try {
      const res = await api.addStudents(state.adminToken, names, g && g !== "-" ? g : null);
      const text = res.created.map((c) => `${c.name}\t${c.pin}`).join("\n");
      body.querySelector("#names").value = "";
      body.querySelector("#new-pins").innerHTML = `<div class="new-pins"><b>${res.created.length}명 등록 완료. 비밀번호를 지금 복사해 두세요.</b>
        <table class="pin-list"><tbody>${res.created.map((c) => `<tr><td>${esc(c.name)}</td><td class="pin">${c.pin}</td></tr>`).join("")}</tbody></table>
        <div class="toolbar"><button class="btn small" id="copy-pins">이름·비밀번호 복사</button><button class="btn small" id="csv-pins">CSV로 받기</button><a class="btn small ghost" href="#/admin/roster" id="done-pins">목록 새로고침</a></div></div>`;
      body.querySelector("#copy-pins").addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(text); toast("복사했습니다. 엑셀에 붙여넣으면 두 칸으로 나뉩니다."); }
        catch { toast("복사하지 못했습니다. 표를 드래그해서 복사하세요."); }
      });
      body.querySelector("#csv-pins").addEventListener("click", () =>
        downloadCsv(`수강생번호_${new Date().toISOString().slice(0, 10)}.csv`, [["이름", "임시 비밀번호"], ...res.created.map((c) => [c.name, c.pin])])
      );
      body.querySelector("#done-pins").addEventListener("click", (ev) => { ev.preventDefault(); routeAdmin("#/admin/roster"); });
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      e.target.disabled = false;
    }
  });

  body.querySelectorAll("tr[data-id]").forEach((tr) => {
    const id = tr.dataset.id;
    tr.querySelector("[data-reset]").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        const res = await api.resetPin(state.adminToken, id);
        tr.querySelector(".pin-slot").innerHTML = `<span class="pin">${res.pin}</span>`;
        tr.querySelector(".lock-chip:not(.rank-off)")?.remove();
        toast(`${res.name} 님의 새 임시 비밀번호는 ${res.pin}입니다.`);
      } catch (err) {
        toast(errorMessage(err));
      } finally {
        e.target.disabled = false;
      }
    });
    tr.querySelector("[data-rankx]").addEventListener("click", async (e) => {
      const btn = e.target;
      const exclude = !tr.querySelector(".rank-off");
      btn.disabled = true;
      try {
        await api.setRankExclude(state.adminToken, id, exclude);
        const cell = tr.querySelector("td");
        if (exclude) cell.insertAdjacentHTML("beforeend", '<span class="lock-chip rank-off">순위 제외</span>');
        else tr.querySelector(".rank-off")?.remove();
        btn.textContent = exclude ? "순위 포함" : "순위 제외";
        toast(exclude ? "이 계정은 이제 반 순위에 세지 않습니다." : "이 계정을 다시 반 순위에 셉니다.");
      } catch (err) {
        toast(errorMessage(err));
      } finally {
        btn.disabled = false;
      }
    });
    const del = tr.querySelector("[data-del]");
    let armed = false;
    del.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        del.textContent = "제출까지 삭제됩니다. 확인";
        setTimeout(() => { armed = false; del.textContent = "삭제"; }, 4000);
        return;
      }
      try {
        await api.deleteStudent(state.adminToken, id);
        tr.remove();
        toast("삭제했습니다.");
      } catch (err) {
        toast(errorMessage(err));
      }
    });
  });

  body.querySelector("#reset-demo")?.addEventListener("click", () => {
    resetDemo();
    state.adminToken = null;
    store.set(ADMIN_KEY, null);
    toast("데모 데이터를 처음 상태로 되돌렸습니다.");
    route();
  });
}

// 만족도: DAY 완료 팝업에서 받은 응답. DAY별 요약 + 응답 목록 (1~2점은 아쉬운 점 · 의견 포함)
const SCORE_COLORS = ["var(--fail)", "var(--orange)", "var(--subtle)", "var(--pass)", "var(--accent)"];
async function adminFeedback(body) {
  const [roster, fb] = await Promise.all([api.roster(state.adminToken), api.adminDayFeedback(state.adminToken)]);
  const students = new Map(roster.students.filter(inGroup).map((s) => [s.id, s]));
  const rows = (fb.rows || []).filter((r) => students.has(r.student_id) && courseById[r.course_id]);
  if (!rows.length) {
    body.innerHTML = `<div class="panel empty-state"><b>아직 만족도 응답이 없습니다.</b>수강생이 한 DAY의 레슨과 문제를 모두 끝내면 완료 팝업에서 만족도(1~5점)를 받습니다.</div>`;
    return;
  }
  const dayLabel = (c) => `${trackById[c.track]?.label || c.track} · DAY ${String(dayNo(c)).padStart(2, "0")}`;
  const avgOf = (list) => (list.reduce((a, r) => a + r.score, 0) / list.length).toFixed(1);
  const low = rows.filter((r) => r.score <= 2);
  const byCourse = new Map();
  for (const r of rows) (byCourse.get(r.course_id) || byCourse.set(r.course_id, []).get(r.course_id)).push(r);
  const order = (id) => { const c = courseById[id]; return TRACKS.findIndex((t) => t.id === c.track) * 1000 + dayNo(c); };
  const days = [...byCourse.entries()].sort((a, b) => order(a[0]) - order(b[0]));
  const dist = (list) => `<div class="fb-dist" title="${[1, 2, 3, 4, 5].map((n) => `${n}점 ${list.filter((r) => r.score === n).length}명`).join(" · ")}">${[1, 2, 3, 4, 5].map((n) => { const k = list.filter((r) => r.score === n).length; return k ? `<span style="width:${(k / list.length) * 100}%;background:${SCORE_COLORS[n - 1]}"></span>` : ""; }).join("")}</div>`;
  const scoreChip = (n) => `<span class="fb-score ${n <= 2 ? "low" : n >= 4 ? "high" : ""}">${n}</span>`;
  let lowOnly = store.get("rb-fb-low") === true;
  const listHtml = () => {
    const list = lowOnly ? low : rows;
    return list.length ? list.map((r) => { const c = courseById[r.course_id]; return `<tr><td class="muted" style="white-space:nowrap">${esc(fmtTime(r.updated_at))}</td><td>${esc(students.get(r.student_id).name)}</td><td style="white-space:nowrap"><span class="muted">${esc(dayLabel(c))}</span> ${esc(c.title)}</td><td>${scoreChip(r.score)}</td><td>${(r.reasons || []).length ? `<div class="fb-reasons">${r.reasons.map((x) => `<span>${esc(x)}</span>`).join("")}</div>` : '<span class="muted">–</span>'}</td><td class="fb-comment">${r.comment ? esc(r.comment) : '<span class="muted">–</span>'}</td></tr>`; }).join("")
      : `<tr><td colspan="6" class="muted">1~2점 응답이 없습니다.</td></tr>`;
  };
  body.innerHTML = `<div style="display:grid;gap:16px">
    <div class="kpis">
      <div class="panel kpi"><span class="k">응답</span><span class="v">${rows.length}건</span></div>
      <div class="panel kpi"><span class="k">평균 만족도</span><span class="v">${avgOf(rows)}</span></div>
      <div class="panel kpi"><span class="k">1~2점 응답</span><span class="v" style="color:${low.length ? "var(--fail)" : "inherit"}">${low.length}건</span></div>
      <div class="panel kpi"><span class="k">응답한 수강생</span><span class="v">${new Set(rows.map((r) => r.student_id)).size}명</span></div>
    </div>
    <h2 class="part-title" style="margin:8px 0 0">DAY별 만족도</h2>
    <div class="panel table-scroll"><table class="stats-table"><thead><tr><th>DAY</th><th>코스</th><th class="num">응답</th><th class="num">평균</th><th>분포 (1→5점)</th><th class="num">1~2점</th></tr></thead><tbody>
    ${days.map(([id, list]) => { const c = courseById[id], n = list.filter((r) => r.score <= 2).length; return `<tr><td class="muted" style="white-space:nowrap">${esc(dayLabel(c))}</td><td>${esc(c.title)}</td><td class="num">${list.length}</td><td class="num"><b>${avgOf(list)}</b></td><td>${dist(list)}</td><td class="num" style="${n ? "color:var(--fail);font-weight:600" : ""}">${n || "·"}</td></tr>`; }).join("")}
    </tbody></table></div>
    <div class="toolbar"><h2 class="part-title" style="margin:8px 0 0">응답 목록</h2><span class="spacer"></span>
      <label class="muted" style="font-size:13px;display:flex;gap:6px;align-items:center"><input type="checkbox" id="fb-low" ${lowOnly ? "checked" : ""}>1~2점만 보기</label>
      <button class="btn small" id="refresh">새로고침</button><button class="btn small" id="csv">CSV 내보내기</button></div>
    <div class="panel table-scroll"><table class="stats-table"><thead><tr><th>시각</th><th>이름</th><th>DAY</th><th>점수</th><th>아쉬운 점</th><th>의견</th></tr></thead><tbody id="fb-list">${listHtml()}</tbody></table></div>
  </div>`;
  body.querySelector("#fb-low").addEventListener("change", (e) => { lowOnly = e.target.checked; store.set("rb-fb-low", lowOnly); body.querySelector("#fb-list").innerHTML = listHtml(); });
  body.querySelector("#refresh").addEventListener("click", () => routeAdmin("#/admin/feedback"));
  body.querySelector("#csv").addEventListener("click", () => {
    const head = ["시각", "이름", "그룹", "트랙", "DAY", "코스", "점수", "아쉬운 점", "의견"];
    const lines = rows.map((r) => { const c = courseById[r.course_id], s = students.get(r.student_id); return [fmtTime(r.updated_at), s.name, groupLabel(s.group), trackById[c.track]?.label || c.track, dayNo(c), c.title, r.score, (r.reasons || []).join(" / "), r.comment || ""]; });
    downloadCsv("만족도.csv", [head, ...lines]);
  });
}

async function adminStats(body) {
  const { students, raw } = await loadAdminData();
  const byP = {};
  for (const c of raw) (byP[c.problem_id] ||= []).push(c);
  const rows = Object.entries(byP).filter(([pid]) => byId[pid]).map(([pid, cs]) => {
    const p = byId[pid], c = courseOf(p);
    const solved = cs.filter((x) => x.solved);
    return {
      p, c, t: c && trackById[c.track],
      tried: cs.length,
      solved: solved.length,
      rate: solved.length / cs.length,
      avg: solved.length ? solved.reduce((a, x) => a + x.attempts, 0) / solved.length : null,
      stuck: cs.filter((x) => !x.solved).length,
    };
  }).sort((a, b) => b.stuck - a.stuck || a.rate - b.rate || b.tried - a.tried);
  body.innerHTML = `<div style="display:grid;gap:12px">
    <p class="muted" style="margin:0">수강생 ${students.length}명이 한 번이라도 제출한 문제 ${rows.length}개입니다. 막힌 학생(제출했지만 아직 못 맞힌 학생)이 많은 문제부터 보여 줍니다. 정답률은 <b>시도한 학생 중 맞힌 학생</b> 비율이고, 평균 시도는 맞힌 학생이 정답까지 제출한 횟수입니다.</p>
    ${rows.length ? `<div class="panel table-scroll"><table class="stats-table"><thead><tr><th>문제</th><th>정답률</th><th class="num">시도한 학생</th><th class="num">막힌 학생</th><th class="num">정답까지 평균 시도</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${trackChip(r.t)} ${r.c ? `<span class="muted">${esc(r.c.title)} ›</span> ` : ""}${r.p.type === "quiz" ? "개념 퀴즈" : esc(r.p.title)}</td>
      <td><div class="rate"><div class="bar"><span class="${r.rate < 0.4 ? "low" : r.rate < 0.7 ? "mid" : ""}" style="width:${Math.round(r.rate * 100)}%"></span></div><b>${Math.round(r.rate * 100)}%</b></div></td>
      <td class="num">${r.tried}명</td><td class="num">${r.stuck ? `<b class="fail-ink">${r.stuck}명</b>` : "0명"}</td><td class="num">${r.avg == null ? "–" : r.avg.toFixed(1) + "회"}</td></tr>`).join("")}
    </tbody></table></div>` : `<div class="panel empty-state">아직 제출이 없습니다.</div>`}</div>`;
}

applyFontScale();
handleGoogleReturn().finally(route);
