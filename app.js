"use strict";
/* =====================================================================
   一問一答 外部版 — 問題データは端末側に内蔵し、学習記録は Supabase
   （無料枠プロジェクト muse-external-test）に保存する。
   記録は Supabase Auth のログインで本人確認し、本人専用テーブル
   quiz_progress（カード別進捗）/ quiz_sessions（日ごとの学習時間）/
   quiz_attempts（回答履歴）に user_id 紐づきで保存する。各テーブルは
   RLS で「自分の行しか読み書きできない」ため、公開キーが漏れても
   他人の記録は開かない。ログイン前に使われていた共有スナップショット
   （test_records の QAEXT1: 行）は、初回ログイン時に本人が選んだ場合
   だけ引き継ぎ対象として読み取る。
   ===================================================================== */
var SB_URL = "https://mzgmiqtwjjkasyzwoodj.supabase.co";
var SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im16Z21pcXR3amprYXN5endvb2RqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM4NjE5NTUsImV4cCI6MjEwOTQzNzk1NX0.U0e_CYuqTvoiCbBZGrQSr8aM3R691J4_6Ze_VcsA86A";
var SB_PREFIX = "QAEXT1:";
var ANON_HEADERS = { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY, "Content-Type": "application/json" };

var DAY_MS = 86400000;
var CHOICE_LABELS = ["ア", "イ", "ウ", "エ", "オ", "カ"];
var FORMAT_LABELS = { qa: "一問一答", ox: "○×", mcq: "選択", fill: "穴埋め", proc: "手順", mcq2: "選択2つ" };
var DECK_LABELS = { all: "すべて", kiso: "基礎", jissen: "実戦", keisan: "計算" };
var CHAPTER_TITLES = {
  "第1章": "財務会計の基礎概念", "第2章": "企業会計原則（一般原則）", "第3章": "貸借対照表・損益計算書総論",
  "第4章": "収益費用アプローチと資産負債アプローチ", "第5章": "損益会計", "第6章": "貸借対照表総論",
  "第7章": "資産会計総論", "第8章": "流動資産・固定資産", "第9章": "繰延資産", "第10章": "負債会計",
  "第11章": "資本会計（伝統論）", "第21章": "棚卸資産", "第22章": "研究開発費", "第23章": "減損会計",
  /* 第12〜20章・第25章 had no entry and rendered as bare numbers. Titles
     below are taken from each chapter's own topic coverage in the data
     (第12章=概念フレームワークの論点群、第25章=資産除去債務の定義論点群、
     第14章=セグメント情報、第20章=一株当たり当期純利益、etc.). */
  "第12章": "概念フレームワーク", "第13章": "基準設定と国際的動向", "第14章": "セグメント情報",
  "第15章": "関連当事者の開示", "第16章": "賃貸等不動産", "第17章": "役員賞与", "第18章": "時価の算定",
  "第19章": "法人税等", "第20章": "一株当たり当期純利益", "第25章": "資産除去債務",
  "計算第2回": "現金預金（計算テキスト①）", "計算第6回": "有価証券②・手形・貸倒引当金（計算テキスト②）", "計算第8回": "減損①（計算テキスト3）"
};
var CHAPTER_ORDER = ["第1章","第2章","第3章","第4章","第5章","第6章","第7章","第8章","第9章","第10章","第11章","第21章","第22章","第23章","計算第2回","計算第6回","計算第8回"];
/* The 誤答原因タグ (知識なし/混同/読み違い) picker was removed from the
   answer flow: grading now advances directly. Cause values already
   stored in past progress records (progress.cs) are left untouched. */

/* ---------------- data ---------------- */
var DATA = window.QA_DATA || null;
/* 手順 (proc) cards added for the 計算 deck (feature 32): each flow is
   taken from the matching 論点辞書 summary / existing card explanations
   for 計算第6回・第8回 only, where the correct order is unambiguous.
   Correct answers are spread across ア/イ/ウ. Choice lengths are
   balanced per card (distractors carry neutral elaboration) so the
   correct choice is never the uniquely longest one — machine-measured
   on 2026-11-06: uniquely-longest correct = 0/8. */
var EXTRA_CARDS = DATA && DATA.extraCards ? DATA.extraCards : [];
var CARDS = DATA ? DATA.cards.concat(EXTRA_CARDS) : [];
var CARDMAP = {};
CARDS.forEach(function (c) { CARDMAP[c.id] = c; });
var DICTMAP = {};
(DATA ? DATA.dict.concat(DATA.kdict) : []).forEach(function (e) { DICTMAP[e.chapter + "::" + e.topic] = e; });
var LINKS = DATA ? DATA.links : {};
var FIGS = DATA ? DATA.figs : {};

function baseTopic(t) { return String(t || "").replace(/（(穴埋め|用語判別)）$/, ""); }
function dictEntryFor(card) {
  var linked = LINKS[card.ch + "::" + card.tp] || LINKS[card.ch + "::" + baseTopic(card.tp)];
  if (linked && DICTMAP[card.ch + "::" + linked]) return DICTMAP[card.ch + "::" + linked];
  var hit = DICTMAP[card.ch + "::" + baseTopic(card.tp)] || DICTMAP[card.ch + "::" + card.tp];
  if (hit) return hit;
  /* 計算辞書 (kdict) entries are keyed by lecture round （計算第6回・
     第8回）, while 計算 cards carry the textbook chapter （計算第N章） as
     ch and the round as lr. Without this fallback every 計算 card missed
     the dictionary entirely (audit H2, 2026-12-07: hit rate 0/314). */
  if (card.lr) return DICTMAP[card.lr + "::" + baseTopic(card.tp)] || DICTMAP[card.lr + "::" + card.tp] || null;
  return null;
}
/* Topic-level lookup for the 論点 screens: chapter key first, then any
   card of the topic (which can reach a 計算辞書 entry via its lr key). */
function dictEntryForTopic(ch, tp, sampleCard) {
  var de = DICTMAP[ch + "::" + tp];
  if (de) return de;
  if (sampleCard) return dictEntryFor(sampleCard);
  return null;
}
function figureFor(card) {
  var f = FIGS[card.ch + "::" + baseTopic(card.tp)];
  if (f) return f;
  var de = dictEntryFor(card);
  if (de) { var f2 = FIGS[de.chapter + "::" + de.topic]; if (f2) return f2; }
  return null;
}
/* Stable per-card number (v50): the card's own data id (1..1776, unique,
   never reassigned). Shown small at the right end of the card header so the
   user can refer to a question as 「No. ○○」 when asking about it. */
function cardNoHtml(card) {
  return '<span class="tiny dim tnum" style="margin-left:auto">No. ' + card.id + "</span>";
}
/* Keisan rows in 章から選ぶ are titled by the textbook chapter(s) each
   計算第N回 covers (user request 2026-11-12: use the 財務会計論(計算)
   テキスト chapter titles, same format as the theory side). Mapping
   verified against the text TOC (コンパクトサマリー1 目次 + テキスト各巻の
   章見出し) and the lecture memos' 対象テキスト lines. Lectures spanning
   several chapters list them all in chapter order. 第11章 債権債務 was
   skipped wholesale in 計算第6回, so no lecture maps to it; 計算第8回's
   title stays 第16章 only (its 第17章第1節「税金」was a brief bridge,
   and 第17章 proper is 計算第9回). */
/* 計算 cards are grouped by TEXTBOOK chapter (計算第N章), not by lecture
   round (2026-11-12, user request: 授業ベースではなくテキストの章ベース).
   The lecture round each card came from is kept on the card as `lr`. */
var KEISAN_CH_TITLES = {
  "計算第1章": "現金預金",
  "計算第2章": "有形固定資産",
  "計算第3章": "無形固定資産・投資その他の資産・繰延資産",
  "計算第4章": "引当金",
  "計算第5章": "商品売買・棚卸資産",
  "計算第6章": "本支店会計",
  "計算第8章": "経過勘定",
  "計算第9章": "有価証券（金融商品会計）",
  "計算第10章": "手形取引（金融商品会計）",
  "計算第12章": "貸倒引当金（金融商品会計）",
  "計算第14章": "リース会計",
  "計算第15章": "研究開発費・ソフトウェア",
  "計算第16章": "減損会計",
  "計算第17章": "税金及び税効果会計",
  "計算第18章": "外貨建取引",
  "計算第19章": "社債",
  "計算第21章": "退職給付会計",
  "計算第22章": "資産除去債務",
  "計算第23章": "純資産",
  "計算第25章": "ストック・オプション等"
};
/* Short forms for the longest titles, used where space is tight (card
   tags, badge cells) and as the head of chapterLabel. Shortening only
   drops redundant parentheticals （金融商品会計）/（計算テキストN） and
   repeated suffixes — never a mid-word cut. */
var CHAPTER_TITLES_SHORT = {
  "第4章": "収益費用・資産負債アプローチ",
  "計算第3章": "無形・投資その他の資産・繰延資産",
  "計算第9章": "有価証券", "計算第10章": "手形取引", "計算第12章": "貸倒引当金",
  "計算第2回": "現金預金", "計算第6回": "有価証券②・手形・貸倒引当金", "計算第8回": "減損①"
};
function chapterTitle(ch) {
  return CHAPTER_TITLES_SHORT[ch] || KEISAN_CH_TITLES[ch] || CHAPTER_TITLES[ch] || null;
}
/* Title-first chapter label (2026-12-07, user request: 「計算第10章とか
   言われてもわかんないから題名にして」). The title leads; the chapter
   number stays as a suffix so the label still maps back to the textbook.
   The raw ch string remains the identifier everywhere (keys, data-*
   attributes, matching) — only this display string changed. */
function chapterLabel(ch) {
  var t = chapterTitle(ch);
  return t ? t + "（" + ch + "）" : ch;
}
function chIdx(ch) {
  var i = CHAPTER_ORDER.indexOf(ch);
  if (i >= 0) return i;
  /* Chapters outside the legacy fixed list (audit H1: 第12〜26章・計算の
     全章） sort after it, theory before 計算， each by chapter number —
     instead of all tying at 99 in arbitrary order. */
  var m = /(\d+)/.exec(ch);
  var n = m ? Number(m[1]) : 99;
  return 100 + (ch.indexOf("計算") === 0 ? 50 : 0) + n;
}

/* ---------------- dates (JST, study day starts 05:00) ---------------- */
function jstDateStr(d) {
  var p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  var g = function (t) { for (var i = 0; i < p.length; i++) if (p[i].type === t) return p[i].value; return ""; };
  return g("year") + "-" + g("month") + "-" + g("day");
}
function studyDateStr(d) { return jstDateStr(new Date(d.getTime() - 5 * 3600000)); }
function todayStr() { return studyDateStr(new Date()); }
function dateAdd(ymd, days) {
  var p = ymd.split("-").map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2]) + days * DAY_MS).toISOString().slice(0, 10);
}
function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec));
  var m = Math.floor(sec / 60), s = sec % 60;
  if (m >= 60) { var h = Math.floor(m / 60); return m % 60 ? h + "時間" + (m % 60) + "分" : h + "時間"; }
  return m > 0 ? m + "分" + (s ? s + "秒" : "") : s + "秒";
}
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  var mm = (h > 0 && m < 10 ? "0" : "") + m, ss = (s < 10 ? "0" : "") + s;
  return (h > 0 ? h + ":" : "") + mm + ":" + ss;
}
function fmtDayShort(ymd) { var p = ymd.split("-"); return Number(p[1]) + "/" + Number(p[2]); }

/* ---------------- state ---------------- */
function emptyState() {
  return { v: 1, progress: {}, days: {}, settings: { targetDate: null, dailyMinutes: 15, displayMode: "auto", memos: {}, reports: [] }, resumes: {}, savedAt: null };
}
var state = emptyState();
var syncStatus = "loading"; /* loading | online | saving | offline */
var dirty = false;
var sbLoaded = false; /* true once this session has read the user's server rows at least once */
var settingsTouched = false;
var loadInFlight = false;
var retryTimer = null;

/* ---------------- auth + device-local state ----------------
   The auth session, the settings and in-progress resumes are kept in
   localStorage: the login survives closing the tab, the browser or
   the home-screen app, until the user explicitly signs out (the study
   records themselves live server-side, per user, and are re-downloaded
   after the next login). A copy left in sessionStorage by the previous
   build is migrated on first load. */
var LOCAL_KEY = "qaext_local_v1";
var auth = { userId: null, email: null, accessToken: null, refreshToken: null, expiresAt: 0 };
var authMsg = null; /* {kind:"ok"|"bad", text, action?:"resend"} shown on the login screen */
var authDraft = { email: "", pw: "" }; /* form values kept across auth-screen re-renders */
var pwVisible = false;
var savedProgress = {}; /* card_id -> JSON of the entry last saved to quiz_progress */
var savedDays = {};     /* day -> JSON of {sec} last saved to quiz_sessions (seconds is the only synced field) */
var pendingAttempts = []; /* queued quiz_attempts rows: {card_id, correct, confidence} */
var legacyState = null; /* parsed pre-login shared snapshot, offered for import */
var legacyAvailable = false;
var legacyChecked = false;
var legacyDismissed = false;

function persistLocal() {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify({
      a: auth.userId ? { u: auth.userId, e: auth.email, at: auth.accessToken, rt: auth.refreshToken, exp: auth.expiresAt } : null,
      s: state.settings, r: state.resumes, ld: legacyDismissed ? 1 : 0
    }));
    try { sessionStorage.removeItem(LOCAL_KEY); } catch (e) {}
  } catch (e) {}
}
function loadLocal() {
  var raw = null;
  try { raw = localStorage.getItem(LOCAL_KEY); } catch (e) {}
  if (!raw) {
    /* Migrate a login left behind by the previous (sessionStorage) build. */
    try { raw = sessionStorage.getItem(LOCAL_KEY); } catch (e) {}
    if (raw) {
      try { localStorage.setItem(LOCAL_KEY, raw); } catch (e) {}
      try { sessionStorage.removeItem(LOCAL_KEY); } catch (e) {}
    }
  }
  if (!raw) return;
  try {
    var o = JSON.parse(raw);
    if (o.a && o.a.u) {
      auth.userId = o.a.u; auth.email = o.a.e || null;
      auth.accessToken = o.a.at || null; auth.refreshToken = o.a.rt || null;
      auth.expiresAt = o.a.exp || 0;
    }
    if (o.s) { state.settings = o.s; settingsTouched = true; }
    if (o.r) state.resumes = o.r;
    legacyDismissed = !!o.ld;
  } catch (e) {}
}
function authHeaders() {
  return { "apikey": SB_KEY, "Authorization": "Bearer " + (auth.accessToken || SB_KEY), "Content-Type": "application/json" };
}

function mergeStates(remote, local) {
  if (!remote) return local;
  var out = emptyState();
  out.settings = settingsTouched ? (local.settings || remote.settings) : (remote.settings || local.settings);
  var rp = remote.progress || {}, lp = local.progress || {};
  Object.keys(rp).concat(Object.keys(lp)).forEach(function (k) {
    if (out.progress[k]) return;
    var a = rp[k], b = lp[k];
    out.progress[k] = !a ? b : !b ? a : ((b.ls || 0) >= (a.ls || 0) ? b : a);
  });
  var rd = remote.days || {}, ld = local.days || {};
  Object.keys(rd).concat(Object.keys(ld)).forEach(function (k) {
    if (out.days[k]) return;
    var a = rd[k], b = ld[k];
    out.days[k] = !a ? b : !b ? a : { sec: Math.max(a.sec || 0, b.sec || 0), n: Math.max(a.n || 0, b.n || 0) };
  });
  var rr = remote.resumes || {}, lr = local.resumes || {};
  Object.keys(rr).concat(Object.keys(lr)).forEach(function (k) {
    if (out.resumes[k]) return;
    var a = rr[k], b = lr[k];
    out.resumes[k] = !a ? b : !b ? a : ((b.savedAt || "") >= (a.savedAt || "") ? b : a);
  });
  out.savedAt = new Date().toISOString();
  return out;
}

function fetchTimeout(url, opts, ms) {
  var ctrl = ("AbortController" in window) ? new AbortController() : null;
  var timer = null;
  if (ctrl) {
    var o = {};
    for (var k in opts) o[k] = opts[k];
    o.signal = ctrl.signal;
    opts = o;
    timer = setTimeout(function () { ctrl.abort(); }, ms || 10000);
  }
  return fetch(url, opts).then(function (r) { if (timer) clearTimeout(timer); return r; }, function (e) { if (timer) clearTimeout(timer); throw e; });
}
/* ---------------- Supabase Auth ---------------- */
function sbAuthCall(path, body) {
  return fetchTimeout(SB_URL + "/auth/v1/" + path, {
    method: "POST", headers: { "apikey": SB_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }, 12000).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (j) {
      if (!res.ok) { var err = new Error(j.error_description || j.msg || j.error || ("HTTP " + res.status)); err.payload = j; err.status = res.status; throw err; }
      return j;
    });
  });
}
function setSession(j) {
  if (j.user) { auth.userId = j.user.id; auth.email = j.user.email || auth.email; }
  if (j.access_token) auth.accessToken = j.access_token;
  if (j.refresh_token) auth.refreshToken = j.refresh_token;
  auth.expiresAt = Date.now() + (j.expires_in ? j.expires_in * 1000 : 3600000);
  persistLocal();
}
/* The confirmation / password-reset links in the mail land back on this
   page with the session in the URL hash (implicit flow). Consume it at
   boot: a confirmed signup goes straight in (no second manual login),
   a recovery link goes to the set-new-password screen, and an expired
   link explains itself instead of failing silently. The hash is
   stripped from the address bar as soon as it is read. */
var redirectKind = null; /* "signup" | "recovery" when booted from a mail link */
function consumeAuthRedirect() {
  var h = "";
  try { h = window.location.hash || ""; } catch (e) {}
  if (h.length < 2) return false;
  var params = {};
  h.slice(1).split("&").forEach(function (kv) {
    var i = kv.indexOf("=");
    if (i > 0) { try { params[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); } catch (e) {} }
  });
  if (!params.access_token && !params.error && !params.error_code) return false;
  try { history.replaceState(null, "", window.location.pathname + window.location.search); } catch (e) {}
  if (params.error || params.error_code) {
    authMsg = { kind: "bad", action: "resend", text: "メールのリンクが無効か、有効期限が切れています。メールアドレスを入力して、確認メールを再送してください。" };
    return false;
  }
  setSession({
    access_token: params.access_token,
    refresh_token: params.refresh_token || null,
    expires_in: params.expires_in ? parseInt(params.expires_in, 10) : 3600
  });
  redirectKind = params.type === "recovery" ? "recovery" : "signup";
  return true;
}
function fetchAuthUser() {
  return fetchTimeout(SB_URL + "/auth/v1/user", { headers: authHeaders() }, 12000)
    .then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (!res.ok || !j.id) throw new Error(j.error_description || j.msg || ("HTTP " + res.status));
        auth.userId = j.id; auth.email = j.email || auth.email;
        persistLocal();
        return true;
      });
    });
}
function sbUpdatePassword(newPw) {
  return ensureToken().then(function () {
    return fetchTimeout(SB_URL + "/auth/v1/user", {
      method: "PUT", headers: authHeaders(), body: JSON.stringify({ password: newPw })
    }, 12000).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (!res.ok) { var err = new Error(j.error_description || j.msg || j.error || ("HTTP " + res.status)); err.status = res.status; throw err; }
        return j;
      });
    });
  });
}
var refreshPromise = null;
function refreshSession() {
  if (!auth.refreshToken) return Promise.reject(new Error("no refresh token"));
  if (refreshPromise) return refreshPromise;
  refreshPromise = sbAuthCall("token?grant_type=refresh_token", { refresh_token: auth.refreshToken }).then(function (j) {
    refreshPromise = null;
    setSession(j);
    return true;
  }).catch(function (e) { refreshPromise = null; throw e; });
  return refreshPromise;
}
function ensureToken() {
  if (!auth.userId) return Promise.reject(new Error("signed out"));
  if (auth.accessToken && auth.expiresAt - Date.now() > 60000) return Promise.resolve(true);
  return refreshSession();
}
function handleAuthExpired() {
  auth = { userId: null, email: null, accessToken: null, refreshToken: null, expiresAt: 0 };
  state = emptyState();
  savedProgress = {}; savedDays = {}; pendingAttempts = [];
  sbLoaded = false; dirty = false;
  authDraft.pw = ""; pwVisible = false;
  legacyAvailable = false; legacyState = null; legacyChecked = false;
  persistLocal();
  stopAutoRetry();
  if (S) { stopTimer(); S = null; }
  authMsg = { kind: "bad", text: "ログインの有効期限が切れました。もう一度ログインしてください。" };
  view = { tab: "auth" };
  render();
}

/* ---------------- Supabase REST (per-user tables, user JWT) ---------------- */
function finishRest(res) {
  if (res.ok) {
    if (res.status === 204) return null;
    return res.json().catch(function () { return null; });
  }
  return res.json().catch(function () { return {}; }).then(function (j) {
    var err = new Error(j.message || j.error_description || j.error || ("HTTP " + res.status));
    err.payload = j; err.status = res.status;
    throw err;
  });
}
function sbRest(method, path, body, prefer) {
  return ensureToken().then(function () {
    var attempt = function () {
      var headers = authHeaders();
      if (prefer) headers["Prefer"] = prefer;
      var opts = { method: method, headers: headers };
      if (body !== undefined && body !== null) opts.body = JSON.stringify(body);
      return fetchTimeout(SB_URL + "/rest/v1/" + path, opts, 12000);
    };
    return attempt().then(function (res) {
      if (res.status === 401 && auth.refreshToken) {
        return refreshSession().then(function () {
          return attempt().then(function (res2) { return finishRest(res2); });
        }).catch(function () { handleAuthExpired(); throw new Error("auth expired"); });
      }
      return finishRest(res);
    });
  });
}
/* Read the pre-login shared snapshot (test_records). Used only to offer
   a one-time import into the signed-in account; never written to. */
function sbFetchLegacy() {
  return fetchTimeout(SB_URL + "/rest/v1/test_records?select=content,created_at&content=like." + encodeURIComponent(SB_PREFIX + "*") + "&order=created_at.desc&limit=1", { headers: ANON_HEADERS }, 10000)
    .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
    .then(function (rows) {
      if (!rows || !rows.length) return null;
      var raw = rows[0].content || "";
      if (raw.indexOf(SB_PREFIX) !== 0) return null;
      try { return JSON.parse(raw.slice(SB_PREFIX.length)); } catch (e) { return null; }
    });
}

/* Load this user's rows from quiz_progress / quiz_sessions and merge
   them into the in-memory state. Safe to call at any time: answers
   recorded while offline are kept (mergeStates prefers the newer
   entry per card), and anything the merge kept from this device is
   pushed back up by scheduleSave. Settings and resumes are
   device-local and always win over the merge. */
function loadFromSupabase() {
  if (!auth.userId) return Promise.resolve(false);
  if (loadInFlight) return Promise.resolve(false);
  loadInFlight = true;
  var uid = encodeURIComponent(auth.userId);
  return Promise.all([
    sbRest("GET", "quiz_progress?select=card_id,state&user_id=eq." + uid),
    sbRest("GET", "quiz_sessions?select=*&user_id=eq." + uid)
  ]).then(function (rs) {
    loadInFlight = false;
    if (!auth.userId) return false; /* signed out while loading */
    var remote = emptyState();
    savedProgress = {}; savedDays = {};
    (rs[0] || []).forEach(function (row) {
      if (row && row.card_id != null && row.state) {
        remote.progress[String(row.card_id)] = row.state;
        savedProgress[String(row.card_id)] = JSON.stringify(row.state);
      }
    });
    (rs[1] || []).forEach(function (row) {
      if (row && row.day) {
        /* quiz_sessions stores seconds only (there is no per-day
           question-count column), so sync round-trips {sec}; the local
           n survives because mergeStates keeps the larger value. */
        remote.days[row.day] = { sec: row.seconds || 0, n: 0 };
        savedDays[row.day] = JSON.stringify({ sec: row.seconds || 0 });
      }
    });
    var keepSettings = state.settings, keepResumes = state.resumes;
    state = mergeStates(remote, state);
    state.settings = keepSettings;
    state.resumes = keepResumes;
    sbLoaded = true;
    stopAutoRetry();
    var wasOffline = syncStatus === "offline";
    setSync("online");
    if (!legacyDismissed && !legacyChecked) {
      legacyChecked = true;
      var remoteEmpty = !Object.keys(remote.progress).length && !Object.keys(remote.days).length;
      sbFetchLegacy().then(function (leg) {
        if (!leg) return;
        if (remoteEmpty) {
          if (leg.progress && Object.keys(leg.progress).length) {
            legacyState = leg; legacyAvailable = true;
            if (view.tab === "home" || view.tab === "progress") render();
          }
          return;
        }
        /* The account already has records, so the import offer no
           longer applies. But the import that filled this account ran
           on a build whose per-day seconds never reached quiz_sessions
           (progress saved, days did not), and nothing re-offers them:
           without this, the 7-day drill-time graph stays at zero
           while the 14-day strip — drawn from answer timestamps —
           shows those same days as studied. Reconcile only the days
           from the snapshot: the merge keeps the larger sec per day,
           so anything studied since the import is never overwritten,
           and the recovered days are pushed back up by scheduleSave. */
        if (leg.days && Object.keys(leg.days).length) {
          var grew = false;
          Object.keys(leg.days).forEach(function (k) { if ((leg.days[k].sec || 0) > ((state.days[k] || {}).sec || 0)) grew = true; });
          if (grew) {
            var keepS = state.settings, keepR = state.resumes;
            state = mergeStates({ v: 1, progress: {}, days: leg.days, settings: null, resumes: {} }, state);
            state.settings = keepS; state.resumes = keepR;
            scheduleSave();
            if (view.tab !== "session" && view.tab !== "done") render();
            toast("以前の学習時間を取り込みました");
          }
        }
      }).catch(function () { legacyChecked = false; /* a failed probe must not hide the offer for the whole session */ });
    }
    if (view.tab !== "session" && view.tab !== "done") render();
    if (wasOffline) toast("再接続しました。最新の記録を読み込みました");
    if (hasUnsynced()) scheduleSave();
    return true;
  }).catch(function () {
    loadInFlight = false;
    if (!auth.userId) return false;
    setSync("offline");
    startAutoRetry();
    return false;
  });
}
function startAutoRetry() {
  if (retryTimer) return;
  retryTimer = setInterval(function () {
    if (syncStatus !== "offline" || !auth.userId) return;
    if (dirty && sbLoaded) doSave(); else loadFromSupabase();
  }, 20000);
}
function stopAutoRetry() {
  if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
}
window.addEventListener("online", function () { if (syncStatus === "offline" && auth.userId) loadFromSupabase(); });
document.addEventListener("visibilitychange", function () { if (!document.hidden && syncStatus === "offline" && auth.userId) loadFromSupabase(); });

var saveTimer = null, saving = false, saveAgain = false;
function scheduleSave() {
  dirty = true;
  persistLocal();
  if (!auth.userId) { dirty = false; return; }
  if (syncStatus !== "offline") setSync("saving");
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(doSave, 700);
}
function hasUnsynced() {
  var k;
  for (k in state.progress) if (savedProgress[k] !== JSON.stringify(state.progress[k])) return true;
  for (k in state.days) {
    if (savedDays[k] !== JSON.stringify({ sec: state.days[k].sec || 0 })) return true;
  }
  return pendingAttempts.length > 0;
}
/* Update the row if it exists, insert otherwise (and re-update if the
   insert loses a race against the unique constraint). */
function upsertRow(table, matchQuery, insertBody, patchBody) {
  return sbRest("PATCH", table + "?" + matchQuery, patchBody, "return=representation").then(function (rows) {
    if (rows && rows.length) return rows;
    return sbRest("POST", table, insertBody).catch(function (e) {
      if (e && e.status === 409) return sbRest("PATCH", table + "?" + matchQuery, patchBody, "return=representation");
      throw e;
    });
  });
}
function doSave() {
  if (!auth.userId) return;
  if (!sbLoaded) return; /* never write before this session's first successful read */
  if (saving) { saveAgain = true; return; }
  var pJobs = [];
  Object.keys(state.progress).forEach(function (k) {
    var j = JSON.stringify(state.progress[k]);
    if (savedProgress[k] !== j) pJobs.push({ id: k, json: j, entry: state.progress[k] });
  });
  var dJobs = [];
  Object.keys(state.days).forEach(function (k) {
    var v = { sec: state.days[k].sec || 0, n: state.days[k].n || 0 };
    var j = JSON.stringify({ sec: v.sec });
    if (savedDays[k] !== j) dJobs.push({ day: k, json: j, v: v });
  });
  var attempts = pendingAttempts.slice();
  if (!pJobs.length && !dJobs.length && !attempts.length) {
    dirty = false;
    if (syncStatus === "saving") setSync("online");
    return;
  }
  saving = true;
  var uid = auth.userId, enc = encodeURIComponent(uid);
  var chain = Promise.resolve();
  pJobs.forEach(function (job) {
    chain = chain.then(function () {
      var nowIso = new Date().toISOString();
      return upsertRow("quiz_progress",
        "user_id=eq." + enc + "&card_id=eq." + encodeURIComponent(job.id),
        { user_id: uid, card_id: job.id, state: job.entry, updated_at: nowIso },
        { state: job.entry, updated_at: nowIso }
      ).then(function () { savedProgress[job.id] = job.json; });
    });
  });
  dJobs.forEach(function (job) {
    chain = chain.then(function () {
      return upsertRow("quiz_sessions",
        "user_id=eq." + enc + "&day=eq." + encodeURIComponent(job.day),
        { user_id: uid, day: job.day, seconds: job.v.sec },
        { seconds: job.v.sec }
      ).then(function () { savedDays[job.day] = job.json; });
    });
  });
  if (attempts.length) {
    chain = chain.then(function () {
      return sbRest("POST", "quiz_attempts", attempts.map(function (a) {
        return { user_id: uid, card_id: a.card_id, correct: a.correct, confidence: a.confidence };
      })).then(function () { pendingAttempts.splice(0, attempts.length); },
      function () { pendingAttempts.splice(0, attempts.length); /* answer history is a best-effort log; progress above is the source of truth */ });
    });
  }
  chain.then(function () {
    saving = false;
    stopAutoRetry();
    setSync("online");
    if (saveAgain || hasUnsynced()) { saveAgain = false; scheduleSave(); }
    else dirty = false;
  }).catch(function () {
    saving = false;
    saveAgain = false;
    if (!auth.userId) return; /* signed out mid-save */
    setSync("offline");
    startAutoRetry();
  });
}
function setSync(s) {
  syncStatus = s;
  var el = document.getElementById("syncpill");
  if (el) { el.outerHTML = syncPillHtml(); bindSyncPill(); }
  refreshUnsyncedBadge();
}
function bindSyncPill() {
  var el = document.getElementById("syncpill");
  if (el && el.tagName === "BUTTON") el.addEventListener("click", function () {
    toast("再接続しています…");
    loadFromSupabase().then(function (ok) { if (!ok) toast("まだ接続できません。通信環境を確認してください"); });
  });
}
function syncPillHtml() {
  if (syncStatus === "offline") return '<button type="button" class="pill off" id="syncpill"><span class="dot"></span>未接続（タップで再接続）</button>';
  var cls = "pill", label = "読み込み中";
  if (syncStatus === "online") { cls += " on"; label = "保存済み（自分専用）"; }
  else if (syncStatus === "saving") { cls += " busy"; label = "保存中…"; }
  return '<span class="' + cls + '" id="syncpill"><span class="dot"></span>' + label + "</span>";
}

/* ---------------- feature helpers (memos / reports / theme / sync count) ----------------
   Memos, error reports and the display-mode choice ride inside
   state.settings, which persistLocal() already keeps on this device. */
function ensureExtras() {
  var s = state.settings;
  if (!s.memos) s.memos = {};
  if (!s.reports) s.reports = [];
  if (!s.displayMode) s.displayMode = "auto";
  if (!s.badges) s.badges = {};
  return s;
}
function cardMemo(id) { return ensureExtras().memos[String(id)] || ""; }
function isReported(id) {
  return ensureExtras().reports.some(function (r) { return String(r.id) === String(id); });
}
function applyDisplayMode() {
  var m = ensureExtras().displayMode;
  if (m === "dark" || m === "light") document.documentElement.setAttribute("data-theme", m);
  else document.documentElement.removeAttribute("data-theme");
  applyMasteryWash();
}
/* ---------------- progress-linked background wash ----------------
   As the overall mastered rate rises, the home wash deepens slightly
   from its faintest state toward a richer pastel — a static color
   change only (set as an inline --wash, no animation, no transition),
   staying well inside the current pastel range in both schemes. */
var WASH_DEEP = {
  light: ["#d8e6f5", "#dbd8f2", "#e6d7f1", "#d3ecdf"],
  dark: ["#2d4470", "#322b6f", "#482b78", "#1e5138"]
};
var WASH_POS = [0, 42, 70, 100];
function lerpHex(a, b, t) {
  var pa = [1, 3, 5].map(function (i) { return parseInt(a.substr(i, 2), 16); });
  var pb = [1, 3, 5].map(function (i) { return parseInt(b.substr(i, 2), 16); });
  var c = pa.map(function (v, i) { return Math.round(v + (pb[i] - v) * t); });
  return "#" + c.map(function (v) { return ("0" + v.toString(16)).slice(-2); }).join("");
}
function washBaseStops(dark) {
  /* The current (faintest) wash stops, mirrored from the CSS tokens. */
  return dark ? ["#26365a", "#262057", "#3a2260", "#17402e"] : ["#e7f0fa", "#edecf8", "#f3edf7", "#e9f4ef"];
}
function applyMasteryWash() {
  if (typeof CARDS === "undefined" || !CARDS.length) return;
  var mastered = 0;
  CARDS.forEach(function (c) { var p = prog(c.id); if (p && p.m) mastered++; });
  var rate = Math.min(1, mastered / Math.max(1, CARDS.filter(function (c) { return c.f !== "mcq2"; }).length));
  var dt = document.documentElement.getAttribute("data-theme");
  var dark = dt === "dark" || (!dt && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var base = washBaseStops(dark), deep = WASH_DEEP[dark ? "dark" : "light"];
  var parts = base.map(function (b, i) { return lerpHex(b, deep[i], rate) + " " + WASH_POS[i] + "%"; });
  document.documentElement.style.setProperty("--wash", "linear-gradient(158deg," + parts.join(",") + ")");
}
/* How many records have not reached Supabase yet: changed progress rows,
   changed day rows and queued answer-history rows. Zero hides the badge. */
function unsyncedCount() {
  var n = pendingAttempts.length, k;
  for (k in state.progress) if (savedProgress[k] !== JSON.stringify(state.progress[k])) n++;
  for (k in state.days) if (savedDays[k] !== JSON.stringify({ sec: state.days[k].sec || 0 })) n++;
  return n;
}
function unsyncedBadgeHtml() {
  var n = unsyncedCount();
  if (!n) return '<span id="unsynced-badge" hidden></span>';
  return '<span class="pill busy" id="unsynced-badge"><span class="dot"></span>未送信の記録 <strong>' + n + "件</strong></span>";
}
function refreshUnsyncedBadge() {
  var el = document.getElementById("unsynced-badge");
  if (el) { var tmp = document.createElement("div"); tmp.innerHTML = unsyncedBadgeHtml(); el.replaceWith(tmp.firstChild); }
}
/* Topics touched before but not studied for 14+ days (forgetting alert). */
function staleTopics() {
  var cutoff = Date.now() - 14 * DAY_MS, agg = {};
  CARDS.forEach(function (c) {
    var p = prog(c.id);
    if (!p || !p.ls) return;
    var key = c.ch + "::" + baseTopic(c.tp);
    if (!agg[key]) agg[key] = { ch: c.ch, tp: baseTopic(c.tp), last: 0, cards: [] };
    if (p.ls > agg[key].last) agg[key].last = p.ls;
    agg[key].cards.push(c);
  });
  return Object.keys(agg).map(function (k) { return agg[k]; })
    .filter(function (t) { return t.last <= cutoff; })
    .sort(function (a, b) { return a.last - b.last; });
}
/* Topics whose latest answer was a confident miss (危険な思い込み). */
function overconfidentTopics() {
  var agg = {};
  CARDS.forEach(function (c) {
    var p = prog(c.id);
    if (!p || p.r !== "missed" || p.cf !== "sure") return;
    var key = c.ch + "::" + baseTopic(c.tp);
    if (!agg[key]) agg[key] = { ch: c.ch, tp: baseTopic(c.tp), cards: [] };
    agg[key].cards.push(c);
  });
  return Object.keys(agg).map(function (k) { return agg[k]; })
    .sort(function (a, b) { return b.cards.length - a.cards.length || chIdx(a.ch) - chIdx(b.ch); });
}
/* This week (Monday start, study-day calendar) in one object. Answer
   counts and accuracy come from per-card progress timestamps, which are
   the figures that survive sync; seconds come from state.days. */
function weeklySummary() {
  var today = todayStr();
  var tp = today.split("-").map(Number);
  var dow = (new Date(Date.UTC(tp[0], tp[1] - 1, tp[2])).getUTCDay() + 6) % 7; /* Mon=0 */
  var mon = dateAdd(today, -dow), sun = dateAdd(mon, 6);
  var sec = 0, daysStudied = 0, answered = 0, known = 0, mastered = 0;
  for (var i = 0; i < 7; i++) {
    var d = dateAdd(mon, i);
    var rec = state.days[d];
    if (rec && rec.sec) sec += rec.sec;
    if (d <= today && studiedDates()[d]) daysStudied++;
  }
  Object.keys(state.progress).forEach(function (k) {
    var p = state.progress[k];
    if (!p || !p.ls) return;
    var d = studyDateStr(new Date(p.ls));
    if (d >= mon && d <= sun && d <= today) {
      answered++;
      if (p.r === "known") known++;
      if (p.m) mastered++;
    }
  });
  return { mon: mon, sun: sun, sec: sec, answered: answered, known: known, mastered: mastered, days: daysStudied, rate: answered ? known / answered : null };
}

/* ---------------- wake lock (drill sessions) ---------------- */
var wakeLock = null;
function requestWakeLock() {
  if (!("wakeLock" in navigator)) return; /* unsupported: silently off */
  try {
    navigator.wakeLock.request("screen").then(function (wl) {
      wakeLock = wl;
      wl.addEventListener("release", function () { if (wakeLock === wl) wakeLock = null; });
    }).catch(function () {});
  } catch (e) {}
}
function releaseWakeLock() {
  if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
}
document.addEventListener("visibilitychange", function () {
  if (!document.hidden && S && !S.done && view.tab === "session") requestWakeLock();
});

/* ---------------- progress helpers ---------------- */
function prog(id) { return state.progress[id] || null; }
function isDue(c, now) { var p = prog(c.id); return !!p && !p.m && p.nr != null && p.nr <= now; }
function isWeak(c) { var p = prog(c.id); return !!p && (p.r === "missed" || p.r === "shaky"); }
function recordAnswer(card, result, confidence, cause) {
  var prev = prog(card.id);
  var now = Date.now();
  var confidentKnown = result === "known" && confidence !== "guess";
  var streak = confidentKnown ? (prev ? prev.s : 0) + 1 : result === "known" ? (prev ? prev.s : 0) : 0;
  var mastered = streak >= 2;
  var nr = null;
  if (!mastered) {
    var days = result === "missed" ? 1 : (result === "shaky" || !confidentKnown) ? 3 : 7;
    nr = now + days * DAY_MS;
  }
  state.progress[card.id] = {
    r: result, s: streak, a: (prev ? prev.a : 0) + 1, m: mastered ? 1 : 0,
    tn: (prev && prev.tn ? prev.tn : 0) + 1, kw: (prev && prev.kw ? prev.kw : 0) + (result === "known" ? 1 : 0),
    ls: now, nr: nr,
    cf: confidence != null ? confidence : (prev ? prev.cf : null),
    cs: result === "known" ? null : (cause != null ? cause : (prev ? prev.cs : null))
  };
  var t = todayStr();
  if (!state.days[t]) state.days[t] = { sec: 0, n: 0 };
  state.days[t].n += 1;
  pendingAttempts.push({ card_id: String(card.id), correct: result === "known", confidence: confidence != null ? confidence : null });
  if (pendingAttempts.length > 300) pendingAttempts.splice(0, pendingAttempts.length - 300);
  return { mastered: mastered, nextReviewAt: nr };
}
function studiedDates() {
  var set = {};
  Object.keys(state.progress).forEach(function (k) { var p = state.progress[k]; if (p && p.ls) set[studyDateStr(new Date(p.ls))] = true; });
  Object.keys(state.days).forEach(function (d) { if (state.days[d].sec > 0 || state.days[d].n > 0) set[d] = true; });
  return set;
}
function currentStreak() {
  var set = studiedDates(), t = todayStr(), n = 0, cur = t;
  if (!set[cur]) cur = dateAdd(cur, -1);
  while (set[cur]) { n++; cur = dateAdd(cur, -1); }
  return n;
}
/* ---------------- study heatmap (home) ----------------
   GitHub-style calendar of the last 18 weeks, one cell per study day
   (05:00 boundary, same as everywhere else). Intensity comes from the
   synced per-day drill seconds in state.days; a day with answers but
   no recorded seconds still lights at the lowest level via
   studiedDates(). Rows run Monday→Sunday. */
function heatmapHtml() {
  var WEEKS = 18;
  var today = todayStr();
  var tp = today.split("-").map(Number);
  var rowToday = (new Date(Date.UTC(tp[0], tp[1] - 1, tp[2])).getUTCDay() + 6) % 7;
  var start = dateAdd(today, -((WEEKS - 1) * 7 + rowToday));
  var studied = studiedDates();
  var months = "", grid = "", totalSec = 0, activeDays = 0, prevMonth = "";
  for (var w = 0; w < WEEKS; w++) {
    var colFirst = dateAdd(start, w * 7);
    var mo = colFirst.split("-")[1];
    months += "<span>" + (mo !== prevMonth ? Number(mo) + "月" : "") + "</span>";
    prevMonth = mo;
    grid += '<div class="wk">';
    for (var r = 0; r < 7; r++) {
      var d = dateAdd(start, w * 7 + r);
      if (d > today) { grid += '<div class="cell future"></div>'; continue; }
      var rec = state.days[d] || { sec: 0, n: 0 };
      var min = (rec.sec || 0) / 60;
      var lv = min >= 45 ? 4 : min >= 25 ? 3 : min >= 10 ? 2 : (min > 0 || (rec.n || 0) > 0 || studied[d]) ? 1 : 0;
      totalSec += rec.sec || 0;
      if (lv > 0) activeDays++;
      var label = fmtDayShort(d) + " ・ " + (rec.sec ? Math.round(rec.sec / 60) + "分" : "0分") + (rec.n ? " ・ " + rec.n + "問" : "");
      grid += '<div class="cell l' + lv + (d === today ? " today" : "") + '" title="' + esc(label) + '"></div>';
    }
    grid += "</div>";
  }
  var wd = '<div class="wd"><span>月</span><span></span><span>水</span><span></span><span>金</span><span></span><span></span></div>';
  var legend = '<div class="hm-legend"><span>少ない</span><span class="cell"></span><span class="cell l1"></span><span class="cell l2"></span><span class="cell l3"></span><span class="cell l4"></span><span>多い</span>' +
    '<span class="sum">直近' + WEEKS + "週 ・ 合計 " + esc(fmtDur(totalSec)) + " ・ 勉強した日 " + activeDays + "日</span></div>";
  return '<section class="glass card"><h2 style="font-size:16.5px">学習の記録</h2>' +
    '<div class="hm-months">' + months + '</div><div class="hm">' + wd + grid + "</div>" + legend + "</section>";
}
function scopeCards(deck) { return deck === "all" ? CARDS.slice() : CARDS.filter(function (c) { return c.d === deck; }); }
function cardStats(list) {
  var now = Date.now(), s = { total: list.length, attempted: 0, mastered: 0, weak: 0, due: 0 };
  list.forEach(function (c) {
    var p = prog(c.id);
    if (p && p.a > 0) s.attempted++;
    if (p && p.m) s.mastered++;
    if (isWeak(c)) s.weak++;
    if (isDue(c, now)) s.due++;
  });
  return s;
}
function shuffleArr(a) {
  var r = a.slice();
  for (var i = r.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = r[i]; r[i] = r[j]; r[j] = t; }
  return r;
}
function interleaveByChapter(list) {
  var byCh = {}, order = [];
  list.forEach(function (c) { if (!byCh[c.ch]) { byCh[c.ch] = []; order.push(c.ch); } byCh[c.ch].push(c); });
  order.sort(function (a, b) { return chIdx(a) - chIdx(b); });
  var out = [], more = true;
  while (more) { more = false; order.forEach(function (ch) { if (byCh[ch].length) { out.push(byCh[ch].shift()); more = true; } }); }
  return out;
}
/* Cards missed (× or あやふや) on the previous study day — the most
   recent day before today (05:00 boundary) with any study activity.
   Membership is decided by each card's last-answer date, so a card
   already re-answered today drops out on its own. Deck scoping matches
   the due pool: only a keisan selection scopes them to keisan alone. */
function revengeCards(deckSel) {
  var dates = Object.keys(studiedDates()).filter(function (d) { return d < todayStr(); }).sort();
  if (!dates.length) return [];
  var prevDay = dates[dates.length - 1];
  var pool = (deckSel === "keisan" ? scopeCards("keisan") : CARDS).filter(drillable);
  return pool.filter(function (c) {
    var p = prog(c.id);
    return !!p && (p.r === "missed" || p.r === "shaky") && p.ls && studyDateStr(new Date(p.ls)) === prevDay;
  }).sort(function (a, b) { return chIdx(a.ch) - chIdx(b.ch) || a.so - b.so || a.id - b.id; });
}
/* The learner's own pace from the session records (state.days keeps
   per-day drill seconds and answer counts): average seconds per
   question across every recorded day. Too little history falls back
   to a provisional 30 seconds per question. */
function avgSecPerQuestion() {
  var sec = 0, n = 0;
  Object.keys(state.days).forEach(function (d) {
    var r = state.days[d];
    if (r && r.n > 0 && r.sec > 0) { sec += r.sec; n += r.n; }
  });
  if (n < 10 || sec <= 0) return { sec: 30, estimated: true };
  return { sec: sec / n, estimated: false };
}
/* Seeded PRNG (mulberry32) with an FNV-1a string hash: the fresh-card
   order below is shuffled with a seed taken from the study date, so
   the plan stays identical across re-renders within one day but the
   serving order rotates day to day. */
function seedHash(str) {
  var h = 2166136261;
  for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seededRng(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffleSeeded(a, rng) {
  var r = a.slice();
  for (var i = r.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)); var t = r[i]; r[i] = r[j]; r[j] = t; }
  return r;
}
/* Stratified fresh order (v46, 2026-11-25, user feedback: 今日のタスク
   の問題が偏っている). The old fresh path consumed
   interleaveByChapter(freshPool) from the head: chapters always in
   fixed CHAPTER_ORDER and cards in raw data (batch) order within a
   chapter, so the earliest chapters and the earliest topics of each
   chapter supplied nearly every fresh card until they drained, and
   the serving frontier crept forward in data order day after day.
   Fresh picks are now grouped by topic (chapter + base topic),
   shuffled inside each topic and across topics with the day-seeded
   RNG, then dealt round-robin one per topic, so a day's fresh slots
   spread across as many chapters and topics as the pool offers and
   the order rotates daily. All existing guards in take() (same-text
   once per plan, twin skip, 3-day twin cooldown) are untouched. */
function stratifiedFreshOrder(list, seedStr) {
  var rng = seededRng(seedHash(seedStr));
  var byTopic = {}, keys = [];
  list.forEach(function (c) {
    var k = c.ch + "::" + baseTopic(c.tp);
    if (!byTopic[k]) { byTopic[k] = []; keys.push(k); }
    byTopic[k].push(c);
  });
  keys = shuffleSeeded(keys, rng);
  var groups = keys.map(function (k) { return shuffleSeeded(byTopic[k], rng); });
  var out = [], more = true;
  while (more) {
    more = false;
    groups.forEach(function (g) { if (g.length) { out.push(g.shift()); more = true; } });
  }
  return out;
}
/* ---------------- 今日のタスクの問題数（端末ローカル設定） ----------------
   v53 (2026-12-01, external review: 今日のタスクが固定分量で、直前期の
   大量演習や軽い日に調整できない). The count is chosen from
   10 / 20 / 30 / 50 (default 20) on the 進捗・設定 screen and kept in
   its OWN localStorage key — the study records (LOCAL_KEY and the
   server-side rows) are not touched and their structure is unchanged.
   count       = the size the user selected.
   appliedDate / appliedCount = the study day and size the plan is
   actually being built with. The size locks per study day: the first
   plan build of a day adopts the selected count, and a change made
   after today's tasks have started (answers recorded today) does NOT
   rebuild today's plan — it applies from the next day. A change made
   before today's first answer still reflects the same day. The
   settings screen states this rule next to the selector. */
var DAILY_TASK_KEY = "qaext_daily_task_v1";
var DAILY_COUNT_CHOICES = [10, 20, 30, 50];
var DAILY_COUNT_DEFAULT = 20;
var dailyTaskCache = null; /* {count, appliedDate, appliedCount} */
function loadDailyTask() {
  if (dailyTaskCache) return dailyTaskCache;
  var o = null;
  try { o = JSON.parse(localStorage.getItem(DAILY_TASK_KEY) || "null"); } catch (e) {}
  dailyTaskCache = {
    count: (o && DAILY_COUNT_CHOICES.indexOf(o.count) >= 0) ? o.count : DAILY_COUNT_DEFAULT,
    appliedDate: (o && typeof o.appliedDate === "string") ? o.appliedDate : null,
    appliedCount: (o && DAILY_COUNT_CHOICES.indexOf(o.appliedCount) >= 0) ? o.appliedCount : null
  };
  return dailyTaskCache;
}
function saveDailyTask() {
  try { localStorage.setItem(DAILY_TASK_KEY, JSON.stringify(loadDailyTask())); } catch (e) {}
}
function answeredToday() {
  var d = state.days[todayStr()];
  return !!(d && (d.n || 0) > 0);
}
/* The size today's plan is built with (see the lock rule above). */
function dailyTargetCount() {
  var dt = loadDailyTask();
  var t = todayStr();
  if (dt.appliedDate !== t) {
    dt.appliedDate = t; dt.appliedCount = dt.count; saveDailyTask();
  } else if (dt.appliedCount !== dt.count && !answeredToday()) {
    dt.appliedCount = dt.count; saveDailyTask();
  }
  return dt.appliedCount || DAILY_COUNT_DEFAULT;
}
function setDailyCount(n) {
  if (DAILY_COUNT_CHOICES.indexOf(n) < 0) return;
  var dt = loadDailyTask();
  dt.count = n;
  if (dt.appliedDate === todayStr() && !answeredToday()) dt.appliedCount = n;
  saveDailyTask();
}
function buildTodayPlan(deckSel) {
  var now = Date.now();
  var target = dailyTargetCount();
  /* Due cards are gathered across decks (only a keisan selection scopes
     them to keisan alone), matching the internal app's plan builder:
     a deadline must not be dropped just because of the deck filter. */
  var duePool = (deckSel === "keisan" ? scopeCards("keisan") : CARDS).filter(drillable);
  var mainPool = (deckSel === "all" ? CARDS : scopeCards(deckSel)).filter(drillable);
  var picked = [], used = {};
  /* Same-question guard (2026-11-16, user feedback: 今日のタスクに同じ
     問題が多すぎる): the card set holds duplicate question texts under
     different ids (clone batches and same-stem variants from different
     sources). Within one plan, a question text may appear only once,
     and a fresh pick whose text matches an already-attempted card is
     skipped so a twin does not resurface as "new" the next day.
     Twin cooldown (2026-11-18): the same skip now applies to every
     pool when the twin (a different id with the same text) was answered
     within the last 3 days, so clones stop alternating day after day. */
  function normQ(c) { return String(c.q || "").replace(/\s+/g, ""); }
  var usedQ = {};
  var attemptedQ = {};
  var recentQ = {};
  CARDS.forEach(function (c) {
    var p = prog(c.id); if (!p || !(p.a > 0)) return;
    var q = normQ(c); attemptedQ[q] = true;
    if (!recentQ[q] || (p.ls || 0) > recentQ[q].ls) recentQ[q] = { id: c.id, ls: p.ls || 0 };
  });
  function take(list, cap, freshOnly) {
    for (var i = 0; i < list.length && picked.length < target && cap > 0; i++) {
      var c = list[i]; if (used[c.id]) continue;
      var q = normQ(c);
      if (usedQ[q]) continue;
      if (freshOnly && attemptedQ[q]) continue;
      var rq = recentQ[q];
      if (rq && rq.id !== c.id && now - rq.ls < 3 * DAY_MS) continue;
      used[c.id] = true; usedQ[q] = true; picked.push(c); cap--;
    }
  }
  function takeCount(list, cap, freshOnly) { var b = picked.length; take(list, cap, freshOnly); return picked.length - b; }
  /* Yesterday's misses lead the plan (翌朝リベンジ): cards whose last
     answer on the previous study day was × or あやふや are placed at
     the head as a plan-ordering priority only — the review-interval
     records are untouched, and answering them records as usual. */
  var revenge = revengeCards(deckSel);
  var freshAB = mainPool.filter(function (c) { var p = prog(c.id); return (!p || p.a === 0) && (c.rk === "A" || c.rk === "B"); });
  var freshC = mainPool.filter(function (c) { var p = prog(c.id); return (!p || p.a === 0) && c.rk === "C"; });
  var due = duePool.filter(function (c) { return isDue(c, now); }).sort(function (a, b) { return (prog(a.id).nr || 0) - (prog(b.id).nr || 0); });
  var weak = mainPool.filter(function (c) { return isWeak(c); });
  /* Weak cards rotate oldest-first: newest-first kept re-serving the
     cards missed most recently (already covered by revenge and due),
     while older weak cards waited at the tail forever. */
  weak.sort(function (a, b) { return (prog(a.id).ls || 0) - (prog(b.id).ls || 0); });
  var review = mainPool.filter(function (c) { var p = prog(c.id); return p && p.a > 0 && !p.m; });
  review.sort(function (a, b) { return (prog(a.id).nr || Infinity) - (prog(b.id).nr || Infinity); });
  /* Repeat budget (2026-11-18, user feedback: 今日のタスクが同じ問題
     ばっか出る). The 2026-11-12 rule — yesterday's revenge at most a
     quarter of the plan, misses + weak at most half, fresh cards
     always get in — is now enforced across ALL repeat pools (revenge
     + due + weak + review). Due and review used to sit outside the
     budget and the backfill ignored it, so on ordinary days the
     repeat pools filled the whole plan before fresh was reached and
     the plan came back all repeats. Fresh picks now claim their half
     first; repeats may pass the budget only in the final backfill,
     when nothing fresher is left to serve. */
  var half = Math.floor(target / 2);
  var nRevenge = takeCount(revenge, Math.max(1, Math.floor(target / 4)));
  var revengeItems = picked.slice();
  var nFresh = takeCount(stratifiedFreshOrder(freshAB, todayStr() + "|" + deckSel + "|AB"), Math.max(0, Math.ceil(target / 2) - picked.length), true);
  var beforeDue = picked.length;
  var nDue = takeCount(due, Math.max(0, half - nRevenge));
  var dueItems = picked.slice(beforeDue);
  var nWeak = takeCount(weak, Math.max(0, half - nRevenge - nDue));
  nFresh += takeCount(stratifiedFreshOrder(freshAB, todayStr() + "|" + deckSel + "|AB"), target, true);
  nFresh += takeCount(stratifiedFreshOrder(freshC, todayStr() + "|" + deckSel + "|C"), target, true);
  var nReview = takeCount(review, target);
  /* Backfill: fill whatever room is left with due cards first, then
     weak and revenge cards past their caps, so the plan never comes
     back short while material is still waiting. */
  var nDueTotal = nDue + takeCount(due, target);
  var nWeakTotal = nWeak + takeCount(weak, target);
  take(revenge, target);
  var headIds = {};
  revengeItems.concat(dueItems).forEach(function (c) { headIds[c.id] = true; });
  var headPart = picked.filter(function (c) { return headIds[c.id]; });
  var rest = interleaveByChapter(picked.filter(function (c) { return !headIds[c.id]; }));
  return { items: headPart.concat(rest), target: target, breakdown: { revenge: nRevenge, due: nDueTotal, weak: nWeakTotal, fresh: nFresh, review: nReview } };
}
/* ---------------- weak-topic focus drill ----------------
   Per-topic accuracy from the cumulative counters recordAnswer keeps
   (tn = graded attempts, kw = of those answered「分かった」). Cards
   graded before the counters existed fall back to their latest result
   with weight 1, so the ranking works on day one and sharpens as new
   answers accumulate. */
function topicRates(deck) {
  var agg = {};
  scopeCards(deck).forEach(function (c) {
    var key = c.ch + "::" + baseTopic(c.tp);
    var a = agg[key];
    if (!a) { a = agg[key] = { ch: c.ch, tp: baseTopic(c.tp), cards: [], att: 0, tn: 0, kw: 0, weak: 0, missedSure: 0, rate: 1 }; }
    a.cards.push(c);
    var p = prog(c.id);
    if (p && p.a > 0) {
      a.att++;
      if (p.tn) { a.tn += p.tn; a.kw += p.kw || 0; }
      else { a.tn += 1; a.kw += p.r === "known" ? 1 : 0; }
      if (isWeak(c)) a.weak++;
      if (p.r === "missed" && p.cf === "sure") a.missedSure++;
    }
  });
  return Object.keys(agg).map(function (k) {
    var a = agg[k];
    a.rate = a.tn ? a.kw / a.tn : 1;
    return a;
  });
}
/* One session (max 20) drawn from the lowest-accuracy topics: topics
   qualify when they still hold weak cards or their accuracy is under
   70%. Weak cards come first (自信ありでミス → × → あやふや), then the
   topic's other attempted-but-unmastered cards, worst topic first. */
function buildWeakFocusCards(deck) {
  var topics = topicRates(deck).filter(function (t) { return t.att > 0 && (t.weak > 0 || t.rate < 0.7); });
  topics.sort(function (a, b) { return a.rate - b.rate || b.weak - a.weak || b.missedSure - a.missedSure; });
  var picked = [], used = {};
  function push(list) {
    for (var i = 0; i < list.length && picked.length < 20; i++) {
      var c = list[i];
      if (!drillable(c)) continue;
      if (used[c.id]) continue;
      used[c.id] = true; picked.push(c);
    }
  }
  topics.forEach(function (t) {
    push(t.cards.filter(function (c) { return isWeak(c); }).sort(function (a, b) {
      var pa = prog(a.id), pb = prog(b.id);
      var wa = pa.r === "missed" ? (pa.cf === "sure" ? 0 : 1) : 2;
      var wb = pb.r === "missed" ? (pb.cf === "sure" ? 0 : 1) : 2;
      return wa - wb || (pb.ls || 0) - (pa.ls || 0);
    }));
  });
  topics.forEach(function (t) {
    push(t.cards.filter(function (c) { var p = prog(c.id); return p && p.a > 0 && !p.m; })
      .sort(function (a, b) { return (prog(b.id).ls || 0) - (prog(a.id).ls || 0); }));
  });
  return picked;
}
/* ---------------- view state ---------------- */
var view = { tab: "home" }; /* home | topics | topic | dict | progress | session | done */
var homeDeck = "all", homeOrder = "sequential", homeRank = "all";
var resumesOpen = false; /* home: with 3+ parked drills the resume list starts collapsed behind a 「中断中 N件」 toggle */
var homeDetailOpen = false;
var homeMoreOpen = false; /* home: all start paths beyond 今日のタスク live behind one 「その他の出し方」 toggle, closed by default (2026-12-07 v62) */ /* home: deck/order/rank + random/exam controls live behind a 「詳細設定」 toggle (2026-11-11 tidy-up: home had 3 seg rows + 9 mode buttons stacked in one card) */
var homeChaptersOpen = false; /* home: the chapter list starts collapsed behind a toggle (2026-11-11 tidy-up) */
var homeChapterSide = "theory"; /* home: 章から選ぶ side filter — theory | keisan (2026-11-12, user request) */
var weakTopicsOpen = false; /* home: 苦手な論点 starts collapsed behind a toggle, like 中断中 (2026-11-12, user request) */
var topicChapter = null, dictQuery = "", dictResults = null, dictDraft = "";
var topicQuery = "", topicSubject = "all"; /* 論点タブの検索キーワードと科目フィルタ。dictDraft と同じくグローバルに保持し、タブを離れて戻っても（詳細から戻っても）絞り込みが残る。 */
var dictShown = 24; /* browse mode: how many dictionary entries are in the DOM (grows via もっと表示) */
var appEl = function () { return document.getElementById("app"); };
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (m) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]; }); }
var toastTimer = null;
/* View switches slide, but never cross-fade. The old view is removed
   from the DOM the instant the new one renders, and the new view —
   opacity 1 throughout — is carried in by transform (horizontal slide)
   alone. The two views are never on screen together and nothing is
   ever translucent mid-switch, which is what rules out the reported
   ghosting (double display): that came from fading opacity over the
   translucent glass surfaces, so opacity animation on view switches
   stays banned. render() still calls armReveal() at its end; it is a
   no-op kept for the old call site. */
function armReveal() {}
/* ---------------- view slide transition (transform only) ----------------
   applyViewSlide() runs at the end of every view render. It compares
   the new view signature with the previously rendered one: a changed
   signature is a navigation (tab switch, drill-down, back, session
   start/finish, chapter switch inside 論点) and the fresh .wrap slides
   in from the side the navigation points to. An unchanged signature
   is an in-place re-render (typing in search, picking a deck on home,
   revealing an answer, a background sync) and never slides. Callers
   that know a switch is coming but keep the same signature — the next
   question in a session, a committed swipe — queue it explicitly with
   queueSlide(). prefers-reduced-motion disables the slide entirely. */
var lastViewSig = null, pendingSlide = null, slideToken = 0;
var VIEW_DEPTH = { auth: 0, newpw: 1, home: 0, topics: 0, dict: 0, progress: 0, topic: 1, random: 1, stale: 1, session: 2, done: 3, jissen: 1, jissensession: 2, jissendone: 3 };
function viewSig() { return { tab: view.tab, ch: view.chapter || "", tp: view.topic || "", tch: topicChapter || "" }; }
function sigKey(s) { return s.tab + "|" + s.ch + "|" + s.tp + "|" + s.tch; }
function slideDirBetween(prev, cur) {
  if (cur.tab === "topic" && prev.tab !== "topic") return 1;
  if (prev.tab === "topic" && cur.tab !== "topic") return -1;
  var pi = tabIndexOf(prev.tab), ci = tabIndexOf(cur.tab);
  if (pi >= 0 && ci >= 0 && pi !== ci) return ci > pi ? 1 : -1;
  if (prev.tab !== cur.tab) {
    var pd = VIEW_DEPTH[prev.tab] || 0, cd = VIEW_DEPTH[cur.tab] || 0;
    if (cd !== pd) return cd > pd ? 1 : -1;
    return 1;
  }
  if (prev.tch !== cur.tch) {
    var po = CHAPTER_ORDER.indexOf(prev.tch), co = CHAPTER_ORDER.indexOf(cur.tch);
    if (po >= 0 && co >= 0 && po !== co) return co > po ? 1 : -1;
    return cur.tch ? 1 : -1;
  }
  return 0;
}
function queueSlide(dir, fromX) { pendingSlide = { dir: dir, fromX: (fromX == null ? null : fromX) }; }
function applyViewSlide() {
  var sig = viewSig();
  var prev = lastViewSig; lastViewSig = sig;
  var queued = pendingSlide; pendingSlide = null;
  var wrap = appEl().querySelector(".wrap");
  if (!wrap) return;
  var dir = 0, fromX = null;
  if (queued && queued.dir) { dir = queued.dir; fromX = queued.fromX; }
  else if (prev && sigKey(prev) !== sigKey(sig)) dir = slideDirBetween(prev, sig);
  if (!dir || reducedMotion()) return;
  var W = window.innerWidth || 360;
  var startX = fromX != null ? fromX : dir * W;
  if (!startX) return;
  var token = ++slideToken;
  wrap.style.transition = "none";
  wrap.style.transform = "translateX(" + startX + "px)";
  void wrap.offsetWidth;
  wrap.style.transition = "transform .34s cubic-bezier(.22,1,.36,1)";
  wrap.style.transform = "translateX(0px)";
  setTimeout(function () {
    if (token !== slideToken) return;
    wrap.style.transition = ""; wrap.style.transform = "";
  }, 380);
}
function toast(msg) {
  var t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2400);
}
/* ---------------- figure viewer (tap a figure -> fullscreen, pinch zoom) ---------------- */
var figv = { scale: 1, tx: 0, ty: 0, pointers: {}, dist: 0 };
function figvApply() {
  var img = document.getElementById("figv-img");
  if (img) img.style.transform = "translate(-50%, -50%) translate(" + figv.tx + "px, " + figv.ty + "px) scale(" + figv.scale + ")";
}
function figvReset() { figv.scale = 1; figv.tx = 0; figv.ty = 0; figv.pointers = {}; figv.dist = 0; figvApply(); }
function openFigViewer(img) {
  var v = document.getElementById("figviewer");
  var vi = document.getElementById("figv-img");
  vi.src = img.getAttribute("src");
  vi.alt = img.getAttribute("alt") || "";
  var cap = "";
  var fig = img.closest ? img.closest("figure") : null;
  if (fig) { var fc = fig.querySelector("figcaption"); if (fc) cap = fc.textContent.replace("タップで拡大表示", "").trim(); }
  document.getElementById("figv-cap").textContent = cap || vi.alt || "";
  v.hidden = false;
  document.body.style.overflow = "hidden";
  figvReset();
}
function closeFigViewer() {
  document.getElementById("figviewer").hidden = true;
  /* If the figure was opened from inside the dictionary sheet, the
     sheet is still up underneath: keep the page scroll-locked for it. */
  document.body.style.overflow = dictSheetOpen ? "hidden" : "";
}
document.addEventListener("click", function (e) {
  var t = e.target;
  if (t && t.tagName === "IMG" && t.getAttribute("data-figzoom")) openFigViewer(t);
});
(function initFigViewer() {
  var v = document.getElementById("figviewer");
  if (!v) return;
  var stage = document.getElementById("figv-stage");
  document.getElementById("figv-close").addEventListener("click", closeFigViewer);
  /* Tap-to-close: a short, nearly motionless single-finger tap anywhere
     on the stage closes the viewer, so the ✕ button is not the only way
     out. A second finger (pinch), a drag / pan, or a tap while zoomed
     in never closes it. The close is deferred briefly so that the first
     tap of a double-tap (zoom) can cancel it. */
  var tapStart = null, tapCloseTimer = null;
  stage.addEventListener("pointerdown", function (e) {
    if (tapCloseTimer) { clearTimeout(tapCloseTimer); tapCloseTimer = null; }
    figv.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    tapStart = Object.keys(figv.pointers).length === 1 ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
    try { stage.setPointerCapture(e.pointerId); } catch (err) {}
    var ids = Object.keys(figv.pointers);
    if (ids.length === 2) {
      var a = figv.pointers[ids[0]], b = figv.pointers[ids[1]];
      figv.dist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  stage.addEventListener("pointermove", function (e) {
    var p = figv.pointers[e.pointerId];
    if (!p) return;
    var dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    var ids = Object.keys(figv.pointers);
    if (ids.length === 2) {
      var a = figv.pointers[ids[0]], b = figv.pointers[ids[1]];
      var d = Math.hypot(a.x - b.x, a.y - b.y);
      if (figv.dist > 0 && d > 0) figv.scale = Math.min(6, Math.max(1, figv.scale * d / figv.dist));
      figv.dist = d;
    } else if (figv.scale > 1) {
      figv.tx = Math.max(-1200, Math.min(1200, figv.tx + dx));
      figv.ty = Math.max(-1200, Math.min(1200, figv.ty + dy));
    }
    if (figv.scale <= 1) { figv.tx = 0; figv.ty = 0; }
    figvApply();
  });
  function figvEnd(e) {
    delete figv.pointers[e.pointerId];
    if (!Object.keys(figv.pointers).length) figv.dist = 0;
    if (tapStart && !Object.keys(figv.pointers).length) {
      var moved = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y);
      var dt = Date.now() - tapStart.t;
      tapStart = null;
      if (moved < 10 && dt < 500 && figv.scale <= 1) {
        /* Re-check the scale when the timer fires: if this tap turned
           out to be the second half of a double-tap, the dblclick
           handler has already zoomed in, and the viewer must stay open. */
        tapCloseTimer = setTimeout(function () { tapCloseTimer = null; if (figv.scale <= 1) closeFigViewer(); }, 280);
      }
    }
  }
  stage.addEventListener("pointerup", figvEnd);
  stage.addEventListener("pointercancel", figvEnd);
  stage.addEventListener("wheel", function (e) {
    e.preventDefault();
    figv.scale = Math.min(6, Math.max(1, figv.scale * (e.deltaY < 0 ? 1.12 : 0.89)));
    if (figv.scale <= 1) { figv.tx = 0; figv.ty = 0; }
    figvApply();
  }, { passive: false });
  stage.addEventListener("dblclick", function () {
    if (figv.scale > 1) figvReset();
    else { figv.scale = 2.8; figvApply(); }
  });
})();
/* ---------------- dictionary bottom sheet (解説の上に重ねる辞書) ----------------
   「この論点の辞書を開く」 opens the topic's dictionary entry as a
   sheet over the live session instead of navigating to the topic
   page: the session object, the rendered question and the timer are
   all left untouched underneath, so closing the sheet (✕, backdrop
   tap, swipe-down, or 問題に戻る) drops the learner straight back
   onto the same card with its answer still revealed. The session is
   never parked or treated as an exit — there is no resume step. */
var dictSheetOpen = false;
var dictSheetCloseTimer = null;
var dictSheetReturnFocus = null;
function dictSheetEls() {
  return {
    root: document.getElementById("dictsheet"),
    panel: document.getElementById("dictsheet-panel"),
    backdrop: document.getElementById("dictsheet-backdrop"),
    body: document.getElementById("dictsheet-body")
  };
}
function openDictSheet(entry, fig) {
  if (!entry) return;
  var els = dictSheetEls();
  if (!els.root) return;
  if (dictSheetCloseTimer) { clearTimeout(dictSheetCloseTimer); dictSheetCloseTimer = null; }
  if (!fig) fig = FIGS[entry.chapter + "::" + entry.topic] || null;
  document.getElementById("dictsheet-chapter").textContent = chapterLabel(entry.chapter);
  document.getElementById("dictsheet-title").textContent = entry.topic;
  els.body.innerHTML =
    '<div class="chips" style="margin-top:2px">' +
    '<span class="chip">ランク' + esc(entry.rank) + "</span>" +
    (entry.textPage ? '<span class="chip">テキスト ' + esc(entry.textPage) + "</span>" : "") + "</div>" +
    '<p class="dictsum">' + esc(entry.summary) + "</p>" +
    '<div style="margin-top:10px">' + (entry.keywords || []).map(function (k) { return '<span class="kw">' + esc(k) + "</span>"; }).join("") + "</div>" +
    figureHtml(fig, "テキストの図で確認");
  els.body.scrollTop = 0;
  dictSheetReturnFocus = document.activeElement;
  els.root.hidden = false;
  dictSheetOpen = true;
  document.body.style.overflow = "hidden";
  void els.root.offsetWidth; /* lay out at the off-screen position first, so adding .open animates the slide-up */
  els.root.classList.add("open");
  var closeBtn = document.getElementById("dictsheet-close");
  if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { closeBtn.focus(); } }
}
function closeDictSheet() {
  if (!dictSheetOpen) return;
  dictSheetOpen = false;
  var els = dictSheetEls();
  els.root.classList.remove("open");
  els.panel.style.transition = ""; els.panel.style.transform = "";
  els.backdrop.style.opacity = "";
  var finish = function () {
    dictSheetCloseTimer = null;
    els.root.hidden = true;
    var fv = document.getElementById("figviewer");
    if (!fv || fv.hidden) document.body.style.overflow = "";
  };
  if (reducedMotion()) finish();
  else dictSheetCloseTimer = setTimeout(finish, 340);
  if (dictSheetReturnFocus && document.contains(dictSheetReturnFocus)) {
    try { dictSheetReturnFocus.focus({ preventScroll: true }); } catch (e) {}
  }
  dictSheetReturnFocus = null;
}
/* Swipe-down to close: dragging the grab bar / header follows the
   finger, and a downward pull from the top of the sheet body does
   the same. Past ~90px the sheet closes; otherwise it snaps back. */
var dsDrag = null;
function dsDragApply(dy) {
  var els = dictSheetEls();
  els.panel.style.transition = "none";
  els.panel.style.transform = "translate(-50%, " + dy + "px)";
  els.backdrop.style.opacity = String(Math.max(0, 1 - dy / 420));
}
function dsDragFinish() {
  var wasEngaged = !!(dsDrag && dsDrag.engaged);
  var dy = dsDrag ? dsDrag.dy : 0;
  dsDrag = null;
  if (wasEngaged && dy > 90) { closeDictSheet(); return; }
  var els = dictSheetEls();
  els.panel.style.transition = ""; els.panel.style.transform = "";
  els.backdrop.style.opacity = "";
}
(function initDictSheet() {
  var root = document.getElementById("dictsheet");
  if (!root) return;
  var body = document.getElementById("dictsheet-body");
  document.getElementById("dictsheet-backdrop").addEventListener("click", closeDictSheet);
  document.getElementById("dictsheet-close").addEventListener("click", closeDictSheet);
  document.getElementById("dictsheet-return").addEventListener("click", closeDictSheet);
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || !dictSheetOpen) return;
    var fv = document.getElementById("figviewer");
    if (fv && !fv.hidden) return; /* the figure viewer sits above the sheet and closes first */
    closeDictSheet();
  });
  [document.getElementById("dictsheet-grab"), document.getElementById("dictsheet-head")].forEach(function (el) {
    if (!el) return;
    el.addEventListener("pointerdown", function (e) {
      if (e.target.closest && e.target.closest("button")) return;
      if (e.button != null && e.button > 0) return;
      dsDrag = { id: e.pointerId, y: e.clientY, dy: 0, engaged: true };
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
    });
    el.addEventListener("pointermove", function (e) {
      if (!dsDrag || dsDrag.id !== e.pointerId || !dsDrag.engaged) return;
      dsDrag.dy = Math.max(0, e.clientY - dsDrag.y);
      dsDragApply(dsDrag.dy);
    });
    el.addEventListener("pointerup", function (e) { if (dsDrag && dsDrag.id === e.pointerId) dsDragFinish(); });
    el.addEventListener("pointercancel", function (e) { if (dsDrag && dsDrag.id === e.pointerId) dsDragFinish(); });
  });
  body.addEventListener("touchstart", function (e) {
    if (e.touches.length !== 1) { dsDrag = null; return; }
    dsDrag = { id: null, y: e.touches[0].clientY, x: e.touches[0].clientX, dy: 0, engaged: false, fromTop: body.scrollTop <= 0 };
  }, { passive: true });
  body.addEventListener("touchmove", function (e) {
    if (!dsDrag || !dsDrag.fromTop) return;
    var t = e.touches[0];
    var dy = t.clientY - dsDrag.y, dx = t.clientX - dsDrag.x;
    if (!dsDrag.engaged) {
      if (dy > 10 && dy > Math.abs(dx) * 1.25) dsDrag.engaged = true;
      else { if (dy < -6 || Math.abs(dx) > 12) dsDrag = null; return; }
    }
    if (dsDrag.engaged) {
      e.preventDefault();
      dsDrag.dy = Math.max(0, dy);
      dsDragApply(dsDrag.dy);
    }
  }, { passive: false });
  body.addEventListener("touchend", function () { if (dsDrag) dsDragFinish(); });
  body.addEventListener("touchcancel", function () { if (dsDrag) dsDragFinish(); });
})();
/* ---------------- lecture memo sheet (解説の上に重ねる講義メモ) ----------------
   「講義メモで周辺を確認」 opens the card's lecture memo (embedded in
   MEMO_TEXTS) as a sheet over the live session, with the same manners
   as the dictionary sheet: the session underneath is left untouched,
   so closing the sheet (✕, backdrop tap, swipe-down, or 問題に戻る)
   returns to the same card with the same scroll position. When the
   link map names a section, the sheet opens scrolled to that section
   (highlighted) with the whole memo still scrollable around it. */
var memoSheetOpen = false;
var memoSheetCloseTimer = null;
var memoSheetReturnFocus = null;
function memoSheetEls() {
  return {
    root: document.getElementById("memosheet"),
    panel: document.getElementById("memosheet-panel"),
    backdrop: document.getElementById("memosheet-backdrop"),
    body: document.getElementById("memosheet-body")
  };
}
/* Section marking (v46, 2026-11-25, user feedback: 講義メモ参照で
   該当箇所をマーキングしてほしい). v45 tinted only the section
   heading, which was easy to miss in a long memo. Now the whole
   section — the heading plus every following sibling up to the next
   [data-sec] heading — is wrapped in a single .mm-secmark block, so
   the relevant range reads as one marked region and stays marked
   until the sheet closes. The body HTML is rebuilt from MEMO_TEXTS
   on every open, so the wrap never accumulates. */
function markMemoSection(head) {
  var parent = head.parentNode;
  if (!parent) return null;
  var wrap = document.createElement("div");
  wrap.className = "mm-secmark";
  parent.insertBefore(wrap, head);
  var node = head;
  while (node) {
    var next = node.nextSibling;
    if (node !== head && node.nodeType === 1 && node.hasAttribute && node.hasAttribute("data-sec")) break;
    wrap.appendChild(node);
    node = next;
  }
  return wrap;
}
function openMemoSheet(card) {
  if (!card) return;
  var e = memoLinkFor(card);
  if (!e) return;
  var text = (typeof MEMO_TEXTS !== "undefined") ? MEMO_TEXTS[e[0]] : null;
  if (text == null) return;
  var els = memoSheetEls();
  if (!els.root) return;
  if (memoSheetCloseTimer) { clearTimeout(memoSheetCloseTimer); memoSheetCloseTimer = null; }
  var sec = (e[1] && e[1] !== "メモ全体") ? e[1] : null;
  document.getElementById("memosheet-chapter").textContent = sec ? ((e[2] === 2 ? "該当節：" : "目安の節：") + sec) : "メモ全体";
  document.getElementById("memosheet-title").textContent = MEMO_LABELS[e[0]];
  els.body.innerHTML = text;
  els.body.scrollTop = 0;
  memoSheetReturnFocus = document.activeElement;
  els.root.hidden = false;
  memoSheetOpen = true;
  document.body.style.overflow = "hidden";
  void els.root.offsetWidth; /* lay out at the off-screen position first, so adding .open animates the slide-up */
  els.root.classList.add("open");
  if (sec) {
    var heads = els.body.querySelectorAll("[data-sec]");
    for (var i = 0; i < heads.length; i++) {
      if (heads[i].getAttribute("data-sec") === sec) {
        heads[i].classList.add("mm-target");
        var wrap = markMemoSection(heads[i]);
        els.body.scrollTop = Math.max(0, (wrap || heads[i]).offsetTop - 10);
        break;
      }
    }
  }
  var closeBtn = document.getElementById("memosheet-close");
  if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (err) { closeBtn.focus(); } }
}
function closeMemoSheet() {
  if (!memoSheetOpen) return;
  memoSheetOpen = false;
  var els = memoSheetEls();
  els.root.classList.remove("open");
  els.panel.style.transition = ""; els.panel.style.transform = "";
  els.backdrop.style.opacity = "";
  var finish = function () {
    memoSheetCloseTimer = null;
    els.root.hidden = true;
    var fv = document.getElementById("figviewer");
    if (!fv || fv.hidden) document.body.style.overflow = "";
  };
  if (reducedMotion()) finish();
  else memoSheetCloseTimer = setTimeout(finish, 340);
  if (memoSheetReturnFocus && document.contains(memoSheetReturnFocus)) {
    try { memoSheetReturnFocus.focus({ preventScroll: true }); } catch (e) {}
  }
  memoSheetReturnFocus = null;
}
/* Swipe-down to close: same gesture contract as the dictionary sheet. */
var msDrag = null;
function msDragApply(dy) {
  var els = memoSheetEls();
  els.panel.style.transition = "none";
  els.panel.style.transform = "translate(-50%, " + dy + "px)";
  els.backdrop.style.opacity = String(Math.max(0, 1 - dy / 420));
}
function msDragFinish() {
  var wasEngaged = !!(msDrag && msDrag.engaged);
  var dy = msDrag ? msDrag.dy : 0;
  msDrag = null;
  if (wasEngaged && dy > 90) { closeMemoSheet(); return; }
  var els = memoSheetEls();
  els.panel.style.transition = ""; els.panel.style.transform = "";
  els.backdrop.style.opacity = "";
}
(function initMemoSheet() {
  var root = document.getElementById("memosheet");
  if (!root) return;
  var body = document.getElementById("memosheet-body");
  document.getElementById("memosheet-backdrop").addEventListener("click", closeMemoSheet);
  document.getElementById("memosheet-close").addEventListener("click", closeMemoSheet);
  document.getElementById("memosheet-return").addEventListener("click", closeMemoSheet);
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || !memoSheetOpen) return;
    var fv = document.getElementById("figviewer");
    if (fv && !fv.hidden) return; /* the figure viewer sits above the sheet and closes first */
    closeMemoSheet();
  });
  [document.getElementById("memosheet-grab"), document.getElementById("memosheet-head")].forEach(function (el) {
    if (!el) return;
    el.addEventListener("pointerdown", function (e) {
      if (e.target.closest && e.target.closest("button")) return;
      if (e.button != null && e.button > 0) return;
      msDrag = { id: e.pointerId, y: e.clientY, dy: 0, engaged: true };
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
    });
    el.addEventListener("pointermove", function (e) {
      if (!msDrag || msDrag.id !== e.pointerId || !msDrag.engaged) return;
      msDrag.dy = Math.max(0, e.clientY - msDrag.y);
      msDragApply(msDrag.dy);
    });
    el.addEventListener("pointerup", function (e) { if (msDrag && msDrag.id === e.pointerId) msDragFinish(); });
    el.addEventListener("pointercancel", function (e) { if (msDrag && msDrag.id === e.pointerId) msDragFinish(); });
  });
  body.addEventListener("touchstart", function (e) {
    if (e.touches.length !== 1) { msDrag = null; return; }
    msDrag = { id: null, y: e.touches[0].clientY, x: e.touches[0].clientX, dy: 0, engaged: false, fromTop: body.scrollTop <= 0 };
  }, { passive: true });
  body.addEventListener("touchmove", function (e) {
    if (!msDrag || !msDrag.fromTop) return;
    var t = e.touches[0];
    var dy = t.clientY - msDrag.y, dx = t.clientX - msDrag.x;
    if (!msDrag.engaged) {
      if (dy > 10 && dy > Math.abs(dx) * 1.25) msDrag.engaged = true;
      else { if (dy < -6 || Math.abs(dx) > 12) msDrag = null; return; }
    }
    if (msDrag.engaged) {
      e.preventDefault();
      msDrag.dy = Math.max(0, dy);
      msDragApply(msDrag.dy);
    }
  }, { passive: false });
  body.addEventListener("touchend", function () { if (msDrag) msDragFinish(); });
  body.addEventListener("touchcancel", function () { if (msDrag) msDragFinish(); });
  /* The memo buttons are rendered inside session/result HTML strings,
     so one delegated listener covers every render path. */
  document.addEventListener("click", function (e) {
    var b = (e.target && e.target.closest) ? e.target.closest("[data-memo-card]") : null;
    if (!b) return;
    var cid = b.getAttribute("data-memo-card");
    for (var i = 0; i < CARDS.length; i++) {
      if (String(CARDS[i].id) === cid) { openMemoSheet(CARDS[i]); return; }
    }
  });
})();
/* ---------------- tab pill + swipe tab switching ----------------
   Horizontal swipe switches between the four main tabs, Muse-app
   style: the page follows the finger and the glass pill in the tab
   bar slides toward the neighbouring tab. Guards:
   - disabled outside the main tab views, so a drill session (and the
     auth / setup screens) can never be swiped away by accident;
   - touches starting within 28px of either screen edge are ignored,
     so the iOS back/forward edge swipe never collides;
   - touches starting inside a horizontally scrollable element (the
     heatmap row and friends) are left to that element;
   - touches on the tab bar itself, on form fields, or while the
     figure viewer is open never start a page swipe. */
var TAB_ORDER = ["home", "topics", "dict", "progress"];
var pillIdx = -1; /* tab index the pill was last laid out on */
function reducedMotion() { try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } }
function tabIndexOf(tab) { if (tab === "topic") return 1; return TAB_ORDER.indexOf(tab); }
function pillGeom(btn) { return { left: btn.offsetLeft, top: btn.offsetTop, width: btn.offsetWidth, height: btn.offsetHeight }; }
function pillSet(pill, g) {
  pill.style.left = g.left + "px"; pill.style.top = g.top + "px";
  pill.style.width = g.width + "px"; pill.style.height = g.height + "px";
  pill.style.opacity = "1";
}
function layoutTabPill() {
  var bar = document.querySelector(".tabbar");
  if (!bar) return;
  var pill = bar.querySelector(".tabpill");
  var sel = bar.querySelector("button.sel");
  if (!pill || !sel) return;
  var btns = bar.querySelectorAll("button");
  var idx = TAB_ORDER.indexOf(sel.getAttribute("data-tab"));
  var g = pillGeom(sel);
  var from = (pillIdx >= 0 && pillIdx !== idx && btns[pillIdx]) ? pillGeom(btns[pillIdx]) : null;
  if (from && !reducedMotion()) {
    pill.style.transition = "none"; pillSet(pill, from);
    void pill.offsetWidth;
    pill.style.transition = ""; pillSet(pill, g);
  } else {
    pill.style.transition = "none"; pillSet(pill, g);
    void pill.offsetWidth;
    pill.style.transition = "";
  }
  if (idx >= 0) pillIdx = idx;
}
function resetPill(animate) {
  var bar = document.querySelector(".tabbar");
  if (!bar) return;
  var pill = bar.querySelector(".tabpill");
  var sel = bar.querySelector("button.sel");
  if (!pill || !sel) return;
  if (!animate) pill.style.transition = "none";
  pillSet(pill, pillGeom(sel));
  if (!animate) { void pill.offsetWidth; pill.style.transition = ""; }
}
function goTab(k) {
  if (k === view.tab && k !== "topics") return;
  view = { tab: k }; render();
  window.scrollTo(0, 0);
}
var swipeState = null;
function swipeInHScroller(el) {
  var n = el;
  while (n && n !== document.body) {
    if (n.scrollWidth > n.clientWidth + 4) {
      var ox = window.getComputedStyle(n).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
    }
    n = n.parentElement;
  }
  return false;
}
function dragPill(st, eff) {
  var bar = document.querySelector(".tabbar");
  if (!bar) return;
  var pill = bar.querySelector(".tabpill");
  if (!pill) return;
  var btns = bar.querySelectorAll("button");
  var cur = btns[st.idx], nb = btns[st.idx + (eff < 0 ? 1 : -1)];
  if (!cur || !nb) return;
  var a = pillGeom(cur), b = pillGeom(nb);
  var p = Math.min(Math.abs(eff) / (window.innerWidth * 0.55), 1);
  pill.style.transition = "none";
  pillSet(pill, {
    left: a.left + (b.left - a.left) * p, top: a.top,
    width: a.width + (b.width - a.width) * p, height: a.height
  });
}
function commitSwipe(st, dir, target) {
  /* The old view is hidden the instant the new one renders — the two
     are never on screen together. The new view starts at the offset it
     would have as the dragged page's neighbour (full opacity,
     transform only) and slides the rest of the way in, so the switch
     continues the finger's motion instead of cutting. The tab pill is
     laid out by bindTabs()/layoutTabPill() during the render. */
  if (!reducedMotion()) {
    var W = window.innerWidth || 360;
    queueSlide(dir, dir * Math.max(W - Math.abs(st.dx), 0));
  }
  goTab(TAB_ORDER[target]);
}
document.addEventListener("touchstart", function (e) {
  if (e.touches.length !== 1) { swipeState = null; return; }
  var fv = document.getElementById("figviewer");
  if (fv && !fv.hidden) return;
  var idx = tabIndexOf(view.tab);
  if (idx < 0) return; /* session / done / auth / newpw / random setup: no swipe */
  var t = e.touches[0], W = window.innerWidth;
  if (t.clientX < 28 || t.clientX > W - 28) return; /* leave the iOS edge swipe alone */
  var target = e.target;
  if (!target || !target.closest) return;
  if (target.closest(".tabbar") || target.closest("input, textarea, select, [contenteditable]")) return;
  if (swipeInHScroller(target)) return;
  var wrap = appEl().querySelector(".wrap");
  if (!wrap) return;
  /* A touch takes the page over from any slide-in still in flight:
     cancel it so the drag below tracks the finger 1:1. */
  slideToken++; wrap.style.transition = ""; wrap.style.transform = "";
  swipeState = { id: t.identifier, sx: t.clientX, sy: t.clientY, dx: 0, lock: null, wrap: wrap, idx: idx };
  wrap.style.touchAction = "pan-y";
}, { passive: true });
document.addEventListener("touchmove", function (e) {
  var st = swipeState;
  if (!st) return;
  var t = null;
  for (var i = 0; i < e.changedTouches.length; i++) if (e.changedTouches[i].identifier === st.id) t = e.changedTouches[i];
  if (!t) return;
  var dx = t.clientX - st.sx, dy = t.clientY - st.sy;
  if (!st.lock) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    st.lock = Math.abs(dx) > Math.abs(dy) * 1.25 ? "h" : "v";
    if (st.lock === "v") { st.wrap.style.touchAction = ""; swipeState = null; return; }
  }
  if (st.lock === "h") {
    e.preventDefault();
    st.dx = dx;
    var hasNb = (dx < 0 && st.idx < TAB_ORDER.length - 1) || (dx > 0 && st.idx > 0);
    var eff = hasNb ? dx : dx * 0.32; /* rubber-band at the first/last tab */
    if (!reducedMotion()) {
      st.wrap.style.transform = "translateX(" + eff + "px)";
      if (hasNb) dragPill(st, eff);
    }
  }
}, { passive: false });
function swipeEnd(e) {
  var st = swipeState;
  if (!st) return;
  var found = false;
  for (var i = 0; i < e.changedTouches.length; i++) if (e.changedTouches[i].identifier === st.id) found = true;
  if (!found) return;
  swipeState = null;
  st.wrap.style.touchAction = "";
  if (st.lock !== "h") { st.wrap.style.transform = ""; return; }
  var dir = st.dx < 0 ? 1 : -1;
  var target = st.idx + dir;
  if (Math.abs(st.dx) > 72 && target >= 0 && target < TAB_ORDER.length) { commitSwipe(st, dir, target); return; }
  var w = st.wrap;
  if (reducedMotion()) { w.style.transform = ""; resetPill(false); return; }
  w.style.transition = "transform .28s cubic-bezier(.22,1,.36,1)";
  w.style.transform = "";
  resetPill(true);
  setTimeout(function () { w.style.transition = ""; }, 300);
}
document.addEventListener("touchend", swipeEnd);
document.addEventListener("touchcancel", swipeEnd);
window.addEventListener("resize", function () { if (!swipeState) resetPill(false); });

function tabbarHtml(active) {
  var tabs = [
    { k: "home", label: "ホーム", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>' },
    { k: "topics", label: "論点", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>' },
    { k: "dict", label: "辞書・検索", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>' },
    { k: "progress", label: "進捗・設定", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/></svg>' }
  ];
  return '<nav class="tabbar"><span class="tabpill" aria-hidden="true"></span>' + tabs.map(function (t) {
    return '<button type="button" data-tab="' + t.k + '" class="' + (active === t.k ? "sel" : "") + '">' + t.icon + esc(t.label) + "</button>";
  }).join("") + "</nav>";
}
function bindTabs() {
  var btns = document.querySelectorAll("[data-tab]");
  for (var i = 0; i < btns.length; i++) btns[i].addEventListener("click", function () {
    goTab(this.getAttribute("data-tab"));
  });
  layoutTabPill();
}
function resultBadge(c) {
  var p = prog(c.id);
  if (!p || !p.r) return "";
  if (p.m) return '<span class="tag good">定着</span>';
  if (p.r === "missed" && p.cf === "sure") return '<span class="tag bad">× 自信ありでミス</span>';
  if (p.r === "missed") return '<span class="tag bad">× 分からなかった</span>';
  if (p.r === "shaky") return '<span class="tag warn">あやふや</span>';
  if (p.r === "known" && p.cf === "guess") return '<span class="tag">○ たぶん正解</span>';
  if (p.r === "known") return '<span class="tag good">○ 分かった</span>';
  return "";
}
function render() {
  stopTimer();
  applyMasteryWash();
  if (!DATA) { appEl().innerHTML = '<div class="boot">問題データを読み込めませんでした。</div>'; return; }
  if (view.tab === "auth") renderAuth();
  else if (view.tab === "newpw") renderNewPassword();
  else if (view.tab === "home") renderHome();
  else if (view.tab === "topics") renderTopics();
  else if (view.tab === "topic") renderTopicDetail();
  else if (view.tab === "dict") renderDict();
  else if (view.tab === "progress") renderProgress();
  else if (view.tab === "random") renderRandomSetup();
  else if (view.tab === "stale") renderStale();
  else if (view.tab === "session") renderSession();
  else if (view.tab === "done") renderDone();
  else if (view.tab === "jissen") renderJissenSetup();
  else if (view.tab === "jissensession") renderJissenSession();
  else if (view.tab === "jissendone") renderJissenDone();
  else if (view.tab === "battle") renderBattleSetup();
  else if (view.tab === "battlesession") renderBattleSession();
  else if (view.tab === "battledone") renderBattleDone();
  armReveal();
}

/* ---------------- home ---------------- */
function renderHome() {
  var now = Date.now();
  var plan = buildTodayPlan(homeDeck);
  var scope = scopeCards(homeDeck);
  /* Stats denominators keep the pre-実践 universe: mcq2 cards are only
     ever answered inside 実践 mode (whose results stay out of progress),
     so counting them here would make the totals unreachable. */
  var scopeStats = scope.filter(function (c) { return c.f !== "mcq2"; });
  var st = cardStats(scopeStats);
  var abList = scopeStats.filter(function (c) { return c.rk === "A" || c.rk === "B"; });
  var ab = cardStats(abList);
  var streak = currentStreak();
  var today = state.days[todayStr()] || { sec: 0, n: 0 };
  var dailyGoal = (state.settings.dailyMinutes || 15) * 60;
  var goalMet = today.sec >= dailyGoal;
  var resumes = Object.keys(state.resumes).map(function (k) { return state.resumes[k]; })
    .filter(function (r) { return r && r.cardIds && r.index < r.cardIds.length; })
    .sort(function (a, b) { return (b.savedAt || "") < (a.savedAt || "") ? -1 : 1; });
  var bd = plan.breakdown;
  var planChips = "";
  if (bd.revenge) planChips += '<span class="chip hot">前回のミスのリベンジ ' + bd.revenge + "</span>";
  if (bd.due) planChips += '<span class="chip hot">復習期限 ' + bd.due + "</span>";
  if (bd.weak) planChips += '<span class="chip">苦手 ' + bd.weak + "</span>";
  if (bd.fresh) planChips += '<span class="chip">新規 ' + bd.fresh + "</span>";
  if (bd.review) planChips += '<span class="chip">定着間近 ' + bd.review + "</span>";
  if (!plan.items.length) planChips += '<span class="chip">今日の分は完了しています</span>';

  var chapters = {};
  scopeStats.forEach(function (c) { (chapters[c.ch] = chapters[c.ch] || []).push(c); });
  var chNames = Object.keys(chapters).sort(function (a, b) { return chIdx(a) - chIdx(b); });

  var topicsAgg = {};
  scopeStats.forEach(function (c) {
    var key = c.ch + "::" + baseTopic(c.tp);
    if (!topicsAgg[key]) topicsAgg[key] = { ch: c.ch, tp: baseTopic(c.tp), weak: 0, total: 0, missedSure: 0 };
    topicsAgg[key].total++;
    if (isWeak(c)) topicsAgg[key].weak++;
    var p = prog(c.id); if (p && p.r === "missed" && p.cf === "sure") topicsAgg[key].missedSure++;
  });
  var weakTopics = Object.keys(topicsAgg).map(function (k) { return topicsAgg[k]; })
    .filter(function (t) { return t.weak > 0; })
    .sort(function (a, b) { return b.weak - a.weak || b.missedSure - a.missedSure; }).slice(0, 6);

  var rankDefs = [ { k: "all", label: "全ランク" }, { k: "AB", label: "A・Bのみ" }, { k: "A", label: "Aのみ" }, { k: "B", label: "Bのみ" }, { k: "C", label: "Cのみ" } ];
  var dueCount = scope.filter(function (c) { return drillable(c) && isDue(c, now); }).length;
  var weakCount = scope.filter(function (c) { return drillable(c) && isWeak(c); }).length;
  var focusCards = buildWeakFocusCards(homeDeck);

  var html = '<div class="wrap rise">';
  html += '<div class="topbar">' + syncPillHtml();
  if (streak > 0) html += '<span class="pill"><strong>' + streak + "日</strong>連続で学習中</span>";
  html += '<span class="pill">今日のドリル <strong>' + esc(fmtDur(today.sec)) + '</strong>（' + today.n + '問）</span>';
  html += '<span class="pill">' + (goalMet ? "目標達成" : "目標 " + (state.settings.dailyMinutes || 15) + "分") + "</span></div>";

  /* Forgetting alert: the ONLY new element on home, and only a slim
     one-line banner when a started topic has gone 14+ days untouched. */
  var stale = staleTopics();
  if (stale.length) {
    html += '<button type="button" class="stalebanner" id="btn-stale"><span aria-hidden="true">⚠</span><span>14日以上触っていない論点が' + stale.length + '件あります</span><span class="chev">›</span></button>';
  }

  if (legacyAvailable && legacyState) {
    /* The offer used to say only 「以前の記録（進捗N件）」with no word
       on what the data is or where it came from, so there was no way
       to judge the tap (live-test finding 9). Spell out the origin
       (this device's browser, from before per-user login existed),
       the contents, what merging does, and what declining does. */
    var legDays = Object.keys(legacyState.days || {}).length;
    html += '<section class="glass card"><h2 style="font-size:16.5px">以前の記録が見つかりました</h2>' +
      '<p class="small dim" style="margin:6px 0 0;line-height:1.8">この端末のブラウザ内に残っていた、ログイン制になる前の学習記録です（カード別の進捗 ' + Object.keys(legacyState.progress || {}).length + '件' + (legDays ? '・学習した日 ' + legDays + '日分' : "") + '）。' +
      '引き継ぐと、このアカウントの記録とカードごとに新しい方を優先して統合されます（今の記録が消えることはありません）。' +
      '引き継がない場合、その記録は使われず、この端末ではもう表示されません。</p>' +
      '<button type="button" class="bigbtn" id="btn-claim">このアカウントに引き継ぐ</button>' +
      '<button type="button" class="bigbtn ghost" id="btn-claim-no">引き継がない</button></section>';
  }

  var pace = plan.items.length ? avgSecPerQuestion() : null;
  var estMin = pace ? Math.max(1, Math.round(plan.items.length * pace.sec / 60)) : 0;
  var heroDate = "";
  try { heroDate = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric", weekday: "short" }).format(new Date()); } catch (e) {}
  html += '<section class="glass card">' +
    (heroDate ? '<div class="tiny dim b" style="letter-spacing:.1em">' + esc(heroDate) + "</div>" : "") +
    '<h2 class="hero-title">' + (plan.items.length ? '今日のタスクは<br><span class="ha">' + plan.items.length + "問</span>です。" : "今日の分は<br>完了しています。") + "</h2>" +
    '<p class="small dim" style="margin:10px 0 0">範囲を選ばなくて大丈夫です。復習期限→苦手→新規（A・B優先で章を混ぜて出題）の順に、今日やる分を自動で組んであります。</p>' +
    '<div class="chips">' + planChips + "</div>" +
    '<button type="button" class="bigbtn" id="btn-today" ' + (plan.items.length ? "" : "disabled") + ">" +
    (plan.items.length ? "今日のタスクを始める（" + plan.items.length + "問）" : "今日のタスクは完了") + "</button>" +
    (plan.items.length ? '<p class="tiny dim" style="margin:10px 2px 0">あと約' + estMin + "分の目安です（残り" + plan.items.length + "問 × 1問約" + Math.round(pace.sec) + "秒" + (pace.estimated ? "・仮のペース" : "・あなたのペース") + "）</p>" : "") +
    /* Quick switch for the daily-task size (audit M6): this setting used
       to live only at the very bottom of the 進捗・設定 tab. Same store
       and same per-day lock rule as the settings screen (setDailyCount):
       a change after today's first answer applies from tomorrow. */
    '<div style="display:flex;align-items:center;gap:8px;margin-top:12px"><span class="tiny dim b" style="flex:none">1日の問題数</span>' +
    '<div class="seg" style="flex:1" role="group" aria-label="今日のタスクの問題数">' +
    DAILY_COUNT_CHOICES.map(function (n) {
      return '<button type="button" data-dailycount="' + n + '" class="' + (loadDailyTask().count === n ? "sel" : "") + '">' + n + "問</button>";
    }).join("") + "</div></div>" +
    (loadDailyTask().appliedDate === todayStr() && loadDailyTask().appliedCount && loadDailyTask().appliedCount !== loadDailyTask().count
      ? '<p class="tiny dim" style="margin:6px 2px 0">今日のタスクは ' + loadDailyTask().appliedCount + '問で作成済みです。変更は明日のタスクから反映されます。</p>' : "") +
    "</section>";

  /* Progress summary: the single stats line kept in the basic home
     form (v62) — A・B mastery plus the overall counts in one strip. */
  html += '<section class="glass card"><div class="abstrip"><div class="grow"><div class="small dim b">A・B論点の定着</div>' +
    '<div><span class="num tnum">' + ab.mastered + '</span> <span class="dim">/ ' + ab.total + '問</span></div></div>' +
    '<div style="flex:1.2"><div class="bar"><i class="good" style="width:' + (ab.total ? Math.round(ab.mastered / ab.total * 100) : 0) + '%"></i></div>' +
    '<div class="tiny dim" style="margin-top:5px">全体では 定着' + st.mastered + " ・ 回答済み" + st.attempted + " / " + st.total + "問</div></div></div></section>";

  /* Remaining-time estimate for today's task now lives inside the hero
     card as one small line (2026-11-11 tidy-up: it used to be a separate
     strip under the hero). pace/estMin are computed above the hero. */

  if (resumes.length) {
    /* 3+ parked drills would push the whole home down, so they collapse
       behind a 「中断中 N件」 toggle; 1–2 stay listed directly as before.
       Expanded shows every parked drill (the old slice(0, 3) silently
       hid the 4th and beyond). */
    var manyResumes = resumes.length >= 3;
    var showResumes = !manyResumes || resumesOpen;
    html += '<section class="glass card">';
    if (manyResumes) {
      html += '<button type="button" id="btn-resumes-toggle" aria-expanded="' + (showResumes ? "true" : "false") + '" style="display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:2px 0">' +
        '<span style="flex:1;min-width:0"><span class="b" style="font-size:16.5px">中断中 ' + resumes.length + '件</span>' +
        '<span class="tiny dim" style="display:block;margin-top:2px">' + (showResumes ? "タップで閉じます" : "タップで開いて、再開するドリルを選べます") + '</span></span>' +
        '<span class="chev" aria-hidden="true" style="display:inline-block;transition:transform .25s' + (showResumes ? ";transform:rotate(90deg)" : "") + '">›</span></button>';
    } else {
      html += '<h2 style="font-size:16.5px">続きから再開</h2>';
    }
    resumes.forEach(function (r, i) {
      if (!showResumes) return;
      var remain = r.cardIds.length - r.index;
      html += '<div class="resume-row"><div class="grow"><div class="b" style="font-size:14.5px">' + esc(r.label || "ドリル") + "</div>" +
        '<div class="tiny dim">残り' + remain + "問（" + r.cardIds.length + "問中" + r.index + "問済み）" +
        (r.tally && r.tally.missed ? " ・ ×" + r.tally.missed : "") + (r.tally && r.tally.shaky ? " ・ あやふや" + r.tally.shaky : "") +
        (r.elapsed ? " ・ " + esc(fmtDur(r.elapsed)) + "解いています" : "") + "</div>" +
        '<div class="bar" style="margin-top:6px"><i style="width:' + Math.round(r.index / r.cardIds.length * 100) + '%"></i></div></div>' +
        '<button type="button" class="minibtn" data-resume="' + i + '">再開</button>' +
        '<button type="button" class="minibtn grey" data-resume-del="' + i + '" aria-label="この中断データを消す">消す</button></div>';
    });
    html += "</section>";
  }

  /* v62 tidy-up (2026-12-07, user: 「ホーム画面がごちゃついてる」):
     everything beyond 今日のタスク, the one-line progress summary and
     続きから再開 now lives behind this single 「その他の出し方」 toggle,
     closed by default. Nothing was removed — the drill-start card,
     章から選ぶ, 苦手な論点, お遊びモード and the heatmap render unchanged
     inside, one tap away. */
  html += '<section class="glass card"><button type="button" id="btn-more-toggle" aria-expanded="' + (homeMoreOpen ? "true" : "false") + '" style="display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:2px 0">' +
    '<span style="flex:1;min-width:0"><span class="b" style="font-size:16.5px">その他の出し方</span>' +
    '<span class="tiny dim" style="display:block;margin-top:2px">' + (homeMoreOpen ? "タップで閉じます" : "基礎・応用・全問題・復習だけ・章から選ぶ・お遊びモードなどはこちら") + '</span></span>' +
    '<span class="chev" aria-hidden="true" style="display:inline-block;transition:transform .25s' + (homeMoreOpen ? ";transform:rotate(90deg)" : "") + '">›</span></button></section>';
  if (homeMoreOpen) {
  /* Drill-start card (2026-11-11 tidy-up): the three tiers （基礎・応用・
     実践） are the primary row, the four filters （全問題・復習だけ・苦手
     だけ・弱点集中） sit in one 2x2 grid, and the deck/order/rank
     segmented rows plus ランダム出題・本番形式 moved behind a 「詳細
     設定」 toggle — this card used to stack 3 seg rows and 9 buttons
     with overlapping purposes. The A・B strip and heatmap moved below
     this card so the start buttons sit right under the hero. */
  var detailPanelHtml = '<div style="margin-top:10px"><div class="seg" role="tablist" aria-label="デッキ切替">' +
    ["all", "kiso", "jissen", "keisan"].map(function (d) {
      return '<button type="button" data-deck="' + d + '" class="' + (homeDeck === d ? "sel" : "") + '">' + DECK_LABELS[d] + "</button>";
    }).join("") + "</div>" +
    '<p class="tiny dim" style="margin:8px 2px 0">' + (homeDeck === "keisan"
      ? "計算デッキだけを表示しています。今日のタスクも計算から組みます。"
      : homeDeck === "all" ? "基礎・実戦・計算の全" + CARDS.length + "問が対象です。"
      : DECK_LABELS[homeDeck] + "だけを表示しています。今日のタスクの復習期限分は、他の階層の期限も落とさず横断して組みます。") + "</p>" +
    '<div class="seg" style="margin-top:12px"><button type="button" data-order="sequential" class="' + (homeOrder === "sequential" ? "sel" : "") + '">順番どおり</button>' +
    '<button type="button" data-order="random" class="' + (homeOrder === "random" ? "sel" : "") + '">ランダム順</button></div>' +
    '<div class="seg ranks" style="margin-top:8px">' + rankDefs.map(function (r) {
      return '<button type="button" data-rank="' + r.k + '" class="' + (homeRank === r.k ? "sel" : "") + '">' + r.label + "</button>";
    }).join("") + "</div>" +
    '<div class="modegrid">' +
    '<button type="button" class="modebtn" id="btn-random">ランダム出題<small>問題数・形式・範囲を選んでシャッフル</small></button>' +
    '<button type="button" class="modebtn exam" id="btn-exam">一括採点（本番形式）<small>選択問題のみ・最後に一括採点</small></button>' +
    "</div></div>";

  html += '<section class="glass card"><h2 style="font-size:16.5px">ドリルを始める</h2>' +
    '<div class="modegrid tier3" style="margin-top:10px">' +
    '<button type="button" class="modebtn" id="btn-tier-kiso">基礎<small>基礎デッキを順番に</small></button>' +
    '<button type="button" class="modebtn" id="btn-tier-ouyou">応用<small>実戦デッキ・A・Bのみ</small></button>' +
    '<button type="button" class="modebtn exam" id="btn-tier-jissen">組合せ問題（実践）<small>4肢から正しい2つを選ぶ</small></button>' +
    "</div>" +
    '<div class="modegrid">' +
    '<button type="button" class="modebtn" id="btn-all">全問題<small>' + scope.filter(drillable).length + "問を順番に</small></button>" +
    '<button type="button" class="modebtn" id="btn-review" ' + (dueCount ? "" : "disabled") + ">復習だけ<small>期限が来た " + dueCount + "問</small></button>" +
    '<button type="button" class="modebtn" id="btn-weak" ' + (weakCount ? "" : "disabled") + ">苦手だけ<small>×・あやふや " + weakCount + "問</small></button>" +
    '<button type="button" class="modebtn" id="btn-focus" ' + (focusCards.length ? "" : "disabled") + ">弱点集中<small>" +
    (focusCards.length ? "正答率の低い論点から " + focusCards.length + "問を編成" : "対象の論点はまだありません") + "</small></button>" +
    "</div>" +
    '<button type="button" id="btn-detail-toggle" aria-expanded="' + (homeDetailOpen ? "true" : "false") + '" style="display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:12px 2px 2px">' +
    '<span style="flex:1;min-width:0"><span class="b" style="font-size:14.5px">詳細設定</span>' +
    '<span class="tiny dim" style="display:block;margin-top:2px">デッキ・順番・ランクの絞り込み、ランダム出題、一括採点</span></span>' +
    '<span class="chev" aria-hidden="true" style="display:inline-block;transition:transform .25s' + (homeDetailOpen ? ";transform:rotate(90deg)" : "") + '">›</span></button>' +
    (homeDetailOpen ? detailPanelHtml : "") +
    "</section>";

  /* お遊びモード entrance (2026-11-12): one slim banner under the
     drill-start card. It is a side path only — the drill card above
     and everything below keep their existing order and content. */
  html += '<button type="button" class="battlebanner" id="btn-battle"><span aria-hidden="true">⚔️</span><span>お遊びモード ― モンスターとバトル<small>正解で攻撃、まちがえるとダメージ。学習記録には残りません</small></span><span class="chev">›</span></button>';


  html += heatmapHtml();

  if (weakTopics.length) {
    html += '<section class="glass card"><button type="button" id="btn-weak-toggle" aria-expanded="' + (weakTopicsOpen ? "true" : "false") + '" style="display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:2px 0">' +
      '<span style="flex:1;min-width:0"><span class="b" style="font-size:16.5px">苦手な論点</span>' +
      '<span class="tiny dim" style="display:block;margin-top:2px">' + (weakTopicsOpen ? "タップで閉じます" : weakTopics.length + "件あります・タップで開きます") + '</span></span>' +
      '<span class="chev" aria-hidden="true" style="display:inline-block;transition:transform .25s' + (weakTopicsOpen ? ";transform:rotate(90deg)" : "") + '">›</span></button>';
    if (weakTopicsOpen) {
      weakTopics.forEach(function (t) {
        html += '<button type="button" class="rowline" data-topic="' + esc(t.ch) + "::" + esc(t.tp) + '"><span class="grow"><span class="ttl">' + esc(t.tp) + '</span>' +
          '<span class="meta" style="display:block">' + esc(chapterLabel(t.ch)) + " ・ 全" + t.total + "問中 苦手" + t.weak + "問" + (t.missedSure ? " ・ 自信ありでミス" + t.missedSure + "問" : "") + "</span></span>" +
          '<span class="tag bad">苦手' + t.weak + '</span><span class="chev">›</span></button>';
      });
    }
    html += "</section>";
  }

  html += '<section class="glass card"><button type="button" id="btn-chapters-toggle" aria-expanded="' + (homeChaptersOpen ? "true" : "false") + '" style="display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:2px 0">' +
    '<span style="flex:1;min-width:0"><span class="b" style="font-size:16.5px">章から選ぶ</span>' +
    '<span class="tiny dim" style="display:block;margin-top:2px">' + (homeChaptersOpen ? "タップで閉じます" : "全" + chNames.length + "章・タップで開きます（章ごとの学習は論点タブからもできます）") + '</span></span>' +
    '<span class="chev" aria-hidden="true" style="display:inline-block;transition:transform .25s' + (homeChaptersOpen ? ";transform:rotate(90deg)" : "") + '">›</span></button>';
  if (homeChaptersOpen) {
    /* 理論/計算 side filter (2026-11-12, user request). Both sides are
       grouped by TEXTBOOK chapter (keisan cards were re-chaptered from
       計算第N回 to 計算第N章; the round survives as each card's `lr` and
       is shown in the meta line). Chapters outside LEARNED_CHAPTERS
       render as disabled 未習 rows. Both sides sort by chapter number. */
    var theoryChs = chNames.filter(function (ch) { return chapters[ch][0].d !== "keisan"; });
    var keisanChs = chNames.filter(function (ch) { return chapters[ch][0].d === "keisan"; });
    var chNumOf = function (ch) { var mm = /(\d+)/.exec(ch); return mm ? Number(mm[1]) : 999; };
    theoryChs.sort(function (a, b) { return chNumOf(a) - chNumOf(b); });
    keisanChs.sort(function (a, b) { return chNumOf(a) - chNumOf(b); });
    if (homeChapterSide === "theory" && !theoryChs.length && keisanChs.length) homeChapterSide = "keisan";
    if (homeChapterSide === "keisan" && !keisanChs.length && theoryChs.length) homeChapterSide = "theory";
    var sideChs = homeChapterSide === "keisan" ? keisanChs : theoryChs;
    html += '<div class="seg" role="group" aria-label="理論と計算の切り替え" style="margin:4px 0 6px">' +
      '<button type="button" data-chside="theory" class="' + (homeChapterSide === "theory" ? "sel" : "") + '">理論</button>' +
      '<button type="button" data-chside="keisan" class="' + (homeChapterSide === "keisan" ? "sel" : "") + '">計算</button></div>';
    var CHP_PALETTE = ["var(--p-blue)", "var(--p-lav)", "var(--p-mint)", "var(--p-rose)", "var(--p-sand)", "var(--p-sky)"];
    sideChs.forEach(function (ch) {
      var cs = cardStats(chapters[ch]);
      var rowTitle, metaHead = "";
      if (homeChapterSide === "keisan") {
        rowTitle = chapterLabel(ch);
        var lrs = [];
        chapters[ch].forEach(function (c) { if (c.lr && lrs.indexOf(c.lr) < 0) lrs.push(c.lr); });
        lrs.sort(function (a, b) { return chNumOf(a) - chNumOf(b); });
        metaHead = "計算テキスト ・ " + lrs.join("・") + " ・ ";
      } else {
        rowTitle = chapterLabel(ch);
      }
      if (!LEARNED_CHAPTERS[ch]) {
        html += '<div class="rowline" style="opacity:.45"><span class="grow"><span class="ttl" style="white-space:normal">' + esc(rowTitle) + "</span>" +
          '<span class="meta" style="display:block">' + esc(metaHead) + cs.total + '問 ・ 未習のため無効（講義が終わると有効になります）</span></span><span class="tag">未習</span></div>';
        return;
      }
      var chpStyle = homeChapterSide === "keisan" ? ' style="--chp:' + CHP_PALETTE[chNumOf(ch) % CHP_PALETTE.length] + '"' : "";
      html += '<button type="button" class="rowline" data-chapter="' + esc(ch) + '"' + chpStyle + '><span class="grow"><span class="ttl" style="white-space:normal">' + esc(rowTitle) + "</span>" +
        '<span class="meta" style="display:block">' + esc(metaHead) + cs.total + "問 ・ 回答済み" + cs.attempted + " ・ 定着" + cs.mastered + " ・ 苦手" + cs.weak + (cs.due ? " ・ 復習期限" + cs.due : "") + "</span>" +
        '<span class="bar" style="display:block;margin-top:6px"><i class="good" style="width:' + (cs.total ? Math.round(cs.mastered / cs.total * 100) : 0) + '%"></i></span></span><span class="chev">›</span></button>';
    });
  }
  }
  html += "</section></div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();

  bindSyncPill();
  var bcl = document.getElementById("btn-claim");
  if (bcl) bcl.addEventListener("click", claimLegacy);
  var bcn = document.getElementById("btn-claim-no");
  if (bcn) bcn.addEventListener("click", function () { legacyAvailable = false; legacyDismissed = true; persistLocal(); renderHome(); });
  document.getElementById("btn-today").addEventListener("click", function () {
    startSession({ mode: "all", order: "sequential", deck: homeDeck, cardIds: plan.items.map(function (c) { return c.id; }), label: "今日のタスク", todayTask: true });
  });
  var dcq = document.querySelectorAll("[data-dailycount]");
  for (var dci = 0; dci < dcq.length; dci++) dcq[dci].addEventListener("click", function () {
    setDailyCount(Number(this.getAttribute("data-dailycount")));
    renderHome();
  });
  var bst = document.getElementById("btn-stale");
  if (bst) bst.addEventListener("click", function () { view = { tab: "stale" }; render(); window.scrollTo(0, 0); });
  var bbt = document.getElementById("btn-battle");
  if (bbt) bbt.addEventListener("click", function () { view = { tab: "battle" }; render(); window.scrollTo(0, 0); });
  var brt = document.getElementById("btn-resumes-toggle");
  if (brt) brt.addEventListener("click", function () { resumesOpen = !resumesOpen; renderHome(); });
  var bdt = document.getElementById("btn-detail-toggle");
  if (bdt) bdt.addEventListener("click", function () { homeDetailOpen = !homeDetailOpen; renderHome(); });
  var bmt = document.getElementById("btn-more-toggle");
  if (bmt) bmt.addEventListener("click", function () { homeMoreOpen = !homeMoreOpen; renderHome(); });
  var bct = document.getElementById("btn-chapters-toggle");
  if (bct) bct.addEventListener("click", function () { homeChaptersOpen = !homeChaptersOpen; renderHome(); });
  var bwt = document.getElementById("btn-weak-toggle");
  if (bwt) bwt.addEventListener("click", function () { weakTopicsOpen = !weakTopicsOpen; renderHome(); });
  var csd = document.querySelectorAll("[data-chside]");
  for (var sdi = 0; sdi < csd.length; sdi++) csd[sdi].addEventListener("click", function () { homeChapterSide = this.getAttribute("data-chside"); renderHome(); });
  var rb = document.querySelectorAll("[data-resume]");
  for (var i = 0; i < rb.length; i++) rb[i].addEventListener("click", function () {
    var r = resumes[Number(this.getAttribute("data-resume"))];
    startSession({ mode: r.mode, chapter: r.chapter, topic: r.topic, format: r.format, rank: r.rank, deck: r.deck, order: r.order, exam: r.exam, cardIds: r.cardIds, label: r.label, resumeFrom: r });
  });
  var rd = document.querySelectorAll("[data-resume-del]");
  for (var j = 0; j < rd.length; j++) rd[j].addEventListener("click", function () {
    var r = resumes[Number(this.getAttribute("data-resume-del"))];
    delete state.resumes[r.key]; scheduleSave(); renderHome(); toast("中断データを消しました");
  });
  var dk = document.querySelectorAll("[data-deck]");
  for (var a = 0; a < dk.length; a++) dk[a].addEventListener("click", function () { homeDeck = this.getAttribute("data-deck"); renderHome(); });
  var od = document.querySelectorAll("[data-order]");
  for (var b = 0; b < od.length; b++) od[b].addEventListener("click", function () { homeOrder = this.getAttribute("data-order"); renderHome(); });
  var rk = document.querySelectorAll("[data-rank]");
  for (var c2 = 0; c2 < rk.length; c2++) rk[c2].addEventListener("click", function () { homeRank = this.getAttribute("data-rank"); renderHome(); });
  var _bAll = document.getElementById("btn-all"); if (_bAll) _bAll.addEventListener("click", function () {
    startSession({ mode: "all", order: homeOrder, rank: homeRank === "all" ? null : homeRank, deck: homeDeck, label: DECK_LABELS[homeDeck] + " 全問題" });
  });
  var _bReview = document.getElementById("btn-review"); if (_bReview) _bReview.addEventListener("click", function () {
    startSession({ mode: "review", order: homeOrder, rank: homeRank === "all" ? null : homeRank, deck: homeDeck, label: "復習（期限分）" });
  });
  var _bWeak = document.getElementById("btn-weak"); if (_bWeak) _bWeak.addEventListener("click", function () {
    startSession({ mode: "weak", order: homeOrder, rank: homeRank === "all" ? null : homeRank, deck: homeDeck, label: "苦手だけ" });
  });
  var bex = document.getElementById("btn-exam");
  if (bex) bex.addEventListener("click", function () {
    startSession({ mode: "all", order: homeOrder, rank: homeRank === "all" ? null : homeRank, deck: homeDeck, exam: true, label: "一括採点（本番形式）" });
  });
  var _bFocus = document.getElementById("btn-focus"); if (_bFocus) _bFocus.addEventListener("click", function () {
    startSession({ mode: "all", order: "sequential", deck: homeDeck, cardIds: focusCards.map(function (c) { return c.id; }), label: "弱点集中ドリル" });
  });
  var brn = document.getElementById("btn-random");
  if (brn) brn.addEventListener("click", function () {
    view = { tab: "random" }; render(); window.scrollTo(0, 0);
  });
  var _bKiso = document.getElementById("btn-tier-kiso"); if (_bKiso) _bKiso.addEventListener("click", function () {
    startSession({ mode: "all", order: "sequential", deck: "kiso", label: "基礎 全問題" });
  });
  var _bOuyou = document.getElementById("btn-tier-ouyou"); if (_bOuyou) _bOuyou.addEventListener("click", function () {
    startSession({ mode: "all", order: "sequential", deck: "jissen", rank: "AB", label: "応用（実戦・A・B）" });
  });
  var _bJissen = document.getElementById("btn-tier-jissen"); if (_bJissen) _bJissen.addEventListener("click", function () {
    view = { tab: "jissen" }; render(); window.scrollTo(0, 0);
  });
  var chb = document.querySelectorAll("[data-chapter]");
  for (var d2 = 0; d2 < chb.length; d2++) chb[d2].addEventListener("click", function () {
    startSession({ mode: "chapter", chapter: this.getAttribute("data-chapter"), order: homeOrder, deck: homeDeck, label: chapterLabel(this.getAttribute("data-chapter")) + " 全体" });
  });
  var tp = document.querySelectorAll("[data-topic]");
  for (var e2 = 0; e2 < tp.length; e2++) tp[e2].addEventListener("click", function () {
    var parts = this.getAttribute("data-topic").split("::");
    view = { tab: "topic", chapter: parts[0], topic: parts.slice(1).join("::") }; render(); window.scrollTo(0, 0);
  });
}
/* ---------------- stale topics (forgetting alert list) ---------------- */
function renderStale() {
  var stale = staleTopics();
  var html = '<div class="wrap rise"><div class="sess-head"><button type="button" class="xbtn" id="btn-stale-back" aria-label="ホームに戻る">‹</button>' +
    '<h1 class="page serif" style="margin:0;font-size:22px">14日以上触っていない論点</h1></div>' +
    '<p class="sub" style="margin-top:8px">着手したのに最終学習から14日以上たった論点です。タップするとその論点の問題をまとめて解けます。</p>';
  if (!stale.length) {
    html += '<section class="glass card"><p class="dim" style="margin:0">対象の論点はありません。</p></section>';
  } else {
    html += '<section class="glass card">';
    stale.forEach(function (t, i) {
      var days = Math.floor((Date.now() - t.last) / DAY_MS);
      html += '<button type="button" class="rowline" data-stale="' + i + '"><span class="grow"><span class="ttl">' + esc(t.tp) + '</span>' +
        '<span class="meta" style="display:block">' + esc(chapterLabel(t.ch)) + " ・ 最終学習から" + days + "日 ・ " + t.cards.length + '問</span></span><span class="tag warn">' + days + '日</span><span class="chev">›</span></button>';
    });
    html += "</section>";
  }
  html += "</div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  document.getElementById("btn-stale-back").addEventListener("click", function () { view = { tab: "home" }; render(); window.scrollTo(0, 0); });
  var bs = document.querySelectorAll("[data-stale]");
  for (var i = 0; i < bs.length; i++) bs[i].addEventListener("click", function () {
    var t = stale[Number(this.getAttribute("data-stale"))];
    var cards = CARDS.filter(function (c) { return c.ch === t.ch && baseTopic(c.tp) === t.tp; });
    startSession({ mode: "all", chapter: t.ch, topic: t.tp, order: "sequential", deck: "all", cardIds: cards.map(function (c) { return c.id; }), label: chapterLabel(t.ch) + " " + t.tp });
  });
}

/* ---------------- topics ---------------- */
function topicAgg(chapter) {
  var agg = {};
  CARDS.filter(function (c) { return c.ch === chapter && c.f !== "mcq2"; }).forEach(function (c) {
    var key = baseTopic(c.tp);
    if (!agg[key]) agg[key] = { tp: key, cards: [] };
    agg[key].cards.push(c);
  });
  return Object.keys(agg).map(function (k) { return agg[k]; });
}
/* Mastery colour for the chapter topic map (feature 16): one status per
   topic — 定着 green / 苦手 red / 復習期限 orange / 学習中 blue / 未着手 gray. */
function topicStatusInfo(cards) {
  var s = cardStats(cards);
  if (s.total > 0 && s.mastered === s.total) return { key: "mastered", label: "定着", color: "var(--good)" };
  if (s.weak > 0) return { key: "weak", label: "苦手", color: "var(--accent2)" };
  if (s.due > 0) return { key: "due", label: "復習期限", color: "var(--warn)" };
  if (s.attempted > 0) return { key: "learning", label: "学習中", color: "var(--accent)" };
  return { key: "fresh", label: "未着手", color: "var(--faint)" };
}
function topicStatusHtml(cards) {
  var s = cardStats(cards);
  var parts = [];
  if (s.mastered === s.total && s.total > 0) parts.push('<span class="tag good">定着済み</span>');
  else if (s.weak > 0) parts.push('<span class="tag bad">苦手' + s.weak + "</span>");
  else if (s.due > 0) parts.push('<span class="tag warn">復習期限' + s.due + "</span>");
  else if (s.attempted > 0) parts.push('<span class="tag">回答済み' + s.attempted + "/" + s.total + "</span>");
  else parts.push('<span class="tag">未学習</span>');
  return parts.join("");
}
/* Chapter list for the 論点 tab, generated from the cards themselves
   (audit H1, 2026-12-07). The old fixed CHAPTER_ORDER list had gone
   stale: 30 data chapters （第25章・計算の全章など） were unreachable
   here, and its 計算第2回・第6回・第8回 buttons pointed at pre-rename
   names with zero cards — dead buttons that opened a 0-question chapter
   test. Theory chapters first, then 計算， each by chapter number.
   Unlearned chapters stay in the list and render disabled （未習）, the
   same presentation as the home chapter list (audit M4). */
function topicChapters() {
  var seen = {}, list = [];
  CARDS.forEach(function (c) { if (!seen[c.ch]) { seen[c.ch] = 1; list.push(c.ch); } });
  var num = function (ch) { var m = /(\d+)/.exec(ch); return m ? Number(m[1]) : 999; };
  list.sort(function (a, b) {
    var ka = a.indexOf("計算") === 0 ? 1 : 0, kb = b.indexOf("計算") === 0 ? 1 : 0;
    if (ka !== kb) return ka - kb;
    return num(a) - num(b);
  });
  return list;
}
function topicChapterLabel(ch) { return chapterLabel(ch); }
/* One topic row, shared by the chapter view and the search results.
   The row count is the drillable count — the same number the detail
   screen's この論点だけ解く shows (audit M4: the old row used the raw
   total, which also counts frozen/excluded cards, so the two screens
   disagreed). The raw total stays visible in parentheses. Search rows
   also carry their chapter in the meta line (showChapter). */
function topicRowHtml(ch, t, showChapter) {
  var de = dictEntryForTopic(ch, t.tp, t.cards[0]);
  var info = topicStatusInfo(t.cards);
  var dcount = t.cards.filter(drillable).length;
  var meta = (showChapter ? esc(topicChapterLabel(ch)) + " ・ " : "") +
    dcount + "問" + (dcount !== t.cards.length ? "（全" + t.cards.length + "問）" : "") +
    (de ? " ・ ランク" + esc(de.rank) : "") + " ・ " + info.label +
    (!LEARNED_CHAPTERS[ch] ? " ・ 未習" : "");
  return '<button type="button" class="rowline" data-opentopic="' + esc(t.tp) + '" data-opench="' + esc(ch) + '"><span class="statusdot" style="background:' + info.color + '" aria-hidden="true"></span><span class="grow"><span class="ttl">' + esc(t.tp) + "</span>" +
    '<span class="meta" style="display:block">' + meta + "</span></span>" +
    topicStatusHtml(t.cards) + '<span class="chev">›</span></button>';
}
/* Flat index of every topic in the tab, built once from the same
   topicAgg data the chapter view lists. The haystack is what the
   search matches against: topic name, chapter name + title, and the
   dictionary entry's keywords (and its topic name, which can differ
   from the card topic via LINKS / the 計算 round fallback). */
var _topicIndex = null;
function topicIndex() {
  if (_topicIndex) return _topicIndex;
  var idx = [];
  topicChapters().forEach(function (ch) {
    var label = topicChapterLabel(ch);
    topicAgg(ch).forEach(function (t) {
      var de = dictEntryForTopic(ch, t.tp, t.cards[0]);
      var hay = [t.tp, ch, label];
      if (de) {
        hay.push(de.topic);
        (de.keywords || []).forEach(function (k) { hay.push(k); });
      }
      idx.push({ ch: ch, tp: t.tp, cards: t.cards, keisan: ch.indexOf("計算") === 0, hay: hay.join("\n").toLowerCase() });
    });
  });
  _topicIndex = idx;
  return idx;
}
function topicSearching() { return topicQuery.trim() !== "" || topicSubject !== "all"; }
function topicFiltered() {
  var toks = topicQuery.trim().toLowerCase().split(/[\s　]+/).filter(function (s) { return s !== ""; });
  return topicIndex().filter(function (e) {
    if (topicSubject === "theory" && e.keisan) return false;
    if (topicSubject === "keisan" && !e.keisan) return false;
    return toks.every(function (tok) { return e.hay.indexOf(tok) >= 0; });
  });
}
var TOPIC_RESULT_CAP = 200;
function renderTopicsBody() {
  var body = document.getElementById("topics-body");
  if (!body) return;
  var html = "";
  if (!topicSearching()) {
    /* Chapter picker: a uniform two-column grid of button-shaped cells
       （題名 + 章番号・問題数), grouped under 理論 / 計算 headings. The
       old .seg.wrap chips carried no fill or border of their own, so
       unselected chapters rendered as bare centred text in uneven
       rows — they did not read as tappable (user screenshot,
       2026-12-07). Unlearned chapters keep the cell shape, muted. */
    var dcount = {};
    CARDS.forEach(function (c) { if (drillable(c)) dcount[c.ch] = (dcount[c.ch] || 0) + 1; });
    var chCell = function (ch) {
      var t = chapterTitle(ch);
      var main = esc(t || ch);
      var sub = (t ? esc(ch) + " ・ " : "");
      if (!LEARNED_CHAPTERS[ch]) {
        return '<button type="button" class="chcell unlearned" disabled title="未習（講義が終わると有効になります）"><span class="cht">' + main + '</span><span class="chm">' + sub + "未習</span></button>";
      }
      return '<button type="button" class="chcell' + (topicChapter === ch ? " sel" : "") + '" data-tch="' + esc(ch) + '"><span class="cht">' + main + '</span><span class="chm">' + sub + (dcount[ch] || 0) + "問</span></button>";
    };
    var thChs = [], ksChs = [];
    topicChapters().forEach(function (ch) { (ch.indexOf("計算") === 0 ? ksChs : thChs).push(ch); });
    if (thChs.length) html += '<h3 class="chgroup first">理論</h3><div class="chgrid">' + thChs.map(chCell).join("") + "</div>";
    if (ksChs.length) html += '<h3 class="chgroup">計算</h3><div class="chgrid">' + ksChs.map(chCell).join("") + "</div>";
    var chCards = CARDS.filter(function (c) { return c.ch === topicChapter && drillable(c); });
    var passed = ensureExtras().badges[topicChapter];
    html += '<section class="glass card"><h2 style="font-size:16.5px">' + esc(topicChapterLabel(topicChapter)) + "</h2>" +
      '<div class="maplegend"><span><span class="statusdot" style="background:var(--good)"></span>定着</span>' +
      '<span><span class="statusdot" style="background:var(--accent2)"></span>苦手</span>' +
      '<span><span class="statusdot" style="background:var(--warn)"></span>復習期限</span>' +
      '<span><span class="statusdot" style="background:var(--accent)"></span>学習中</span>' +
      '<span><span class="statusdot" style="background:var(--faint)"></span>未着手</span></div>' +
      '<button type="button" class="bigbtn" id="btn-chapter-test"' + (chCards.length ? "" : " disabled") + '>章テストを受ける（全' + chCards.length + '問・全形式ミックス）</button>' +
      '<p class="tiny dim" style="margin:8px 2px 0">この章の全問題をシャッフルして出題します。正答率80%以上で合格です。' + (passed ? '（合格済み: 正答率' + Math.round(passed.rate * 100) + '%）' : "") + "</p>";
    topicAgg(topicChapter).forEach(function (t) { html += topicRowHtml(topicChapter, t, false); });
    html += "</section>";
    body.innerHTML = html;
    var bs = body.querySelectorAll("[data-tch]");
    for (var i = 0; i < bs.length; i++) bs[i].addEventListener("click", function () { topicChapter = this.getAttribute("data-tch"); render(); });
    var ct = document.getElementById("btn-chapter-test");
    if (ct) ct.addEventListener("click", function () {
      var ids = shuffleArr(chCards.slice()).map(function (c) { return c.id; });
      startSession({ mode: "all", order: "random", deck: "all", cardIds: ids, label: topicChapter + " 章テスト", chapterTest: topicChapter });
    });
  } else {
    var hits = topicFiltered();
    var total = topicIndex().length;
    html += '<p class="small dim" style="margin:2px 2px 10px">' +
      (topicQuery.trim() ? "「" + esc(topicQuery.trim()) + "」" : "") +
      (topicSubject === "theory" ? "理論" : topicSubject === "keisan" ? "計算" : "") +
      "の論点 " + hits.length + "件（全" + total + "件中）" +
      (hits.length > TOPIC_RESULT_CAP ? " ・ 上位" + TOPIC_RESULT_CAP + "件を表示（キーワードを絞ると残りも出ます）" : "") +
      ' <button type="button" class="minibtn" id="btn-topic-clear" style="margin-left:6px">条件をクリア</button></p>';
    if (!hits.length) {
      html += '<section class="glass card"><p class="dim" style="margin:0">一致する論点はありませんでした。キーワードを短くするか、科目フィルタを「全部」に戻して試してください。</p></section>';
    } else {
      html += '<section class="glass card">';
      hits.slice(0, TOPIC_RESULT_CAP).forEach(function (e) { html += topicRowHtml(e.ch, { tp: e.tp, cards: e.cards }, true); });
      html += "</section>";
    }
    body.innerHTML = html;
    var clr = document.getElementById("btn-topic-clear");
    if (clr) clr.addEventListener("click", function () {
      topicQuery = ""; topicSubject = "all";
      var inp = document.getElementById("topic-search");
      if (inp) inp.value = "";
      var seg = document.getElementById("topic-subject-seg");
      if (seg) { var sb = seg.querySelectorAll("[data-tsubj]"); for (var s = 0; s < sb.length; s++) sb[s].className = sb[s].getAttribute("data-tsubj") === "all" ? "sel" : ""; }
      renderTopicsBody();
    });
  }
  var os = body.querySelectorAll("[data-opentopic]");
  for (var j = 0; j < os.length; j++) os[j].addEventListener("click", function () {
    var ch = this.getAttribute("data-opench") || topicChapter;
    topicChapter = ch;
    view = { tab: "topic", chapter: ch, topic: this.getAttribute("data-opentopic") }; render(); window.scrollTo(0, 0);
  });
}
function renderTopics() {
  if (!topicChapter || !LEARNED_CHAPTERS[topicChapter]) topicChapter = "第1章";
  /* Like renderDict: a background sync can re-render this tab mid-typing.
     Capture focus/caret so the search box survives the re-render. (Most
     keystrokes never reach here — the input handler only re-renders
     #topics-body, leaving the input element itself untouched.) */
  var prevInput = document.getElementById("topic-search");
  var hadFocus = !!(prevInput && document.activeElement === prevInput);
  var caret = null;
  if (hadFocus) { try { caret = prevInput.selectionStart; } catch (e) {} }
  var subjBtn = function (key, label) {
    return '<button type="button" data-tsubj="' + key + '" class="' + (topicSubject === key ? "sel" : "") + '">' + label + "</button>";
  };
  var html = '<div class="wrap rise"><h1 class="page serif">論点から選ぶ</h1>' +
    '<p class="sub">論点名で検索するか、章からたどれます。</p>' +
    '<input class="searchbox" id="topic-search" type="search" placeholder="例: 引当金、退職給付、ゴーイングコンサーン…" value="' + esc(topicQuery) + '" aria-label="論点を検索" autocomplete="off" style="margin-bottom:10px">' +
    '<div class="seg" id="topic-subject-seg" role="group" aria-label="科目で絞り込む" style="margin-bottom:12px">' +
    subjBtn("all", "全部") + subjBtn("theory", "理論") + subjBtn("keisan", "計算") + "</div>" +
    '<div id="topics-body"></div>';
  html += "</div>" + tabbarHtml("topics");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  renderTopicsBody();
  var inp = document.getElementById("topic-search");
  inp.addEventListener("input", function () { topicQuery = inp.value; renderTopicsBody(); });
  var segBtns = document.querySelectorAll("[data-tsubj]");
  for (var s = 0; s < segBtns.length; s++) segBtns[s].addEventListener("click", function () {
    topicSubject = this.getAttribute("data-tsubj");
    for (var k = 0; k < segBtns.length; k++) segBtns[k].className = segBtns[k] === this ? "sel" : "";
    renderTopicsBody();
  });
  if (hadFocus) {
    inp.focus();
    if (caret != null) { try { inp.setSelectionRange(caret, caret); } catch (e) {} }
  }
}
function figureHtml(fig, heading) {
  if (!fig) return "";
  /* Figures live as separate files (assets/figures/*.png), never as base64
     embedded in the page: decoding dozens of data-URI images at once is what
     killed the WebKit renderer on iPhone. loading="lazy" keeps any figure
     out of memory until it is actually scrolled to / opened. */
  var src = "assets/figures/" + fig.f + ".png";
  return '<figure class="figwrap" style="margin-left:0;margin-right:0">' +
    (heading ? '<div class="small b" style="margin-bottom:6px">' + esc(heading) + "</div>" : "") +
    '<img class="figimg" data-figzoom="1" src="' + src + '" alt="' + esc(fig.c) + '" loading="lazy" decoding="async">' +
    '<figcaption class="figcap">' + esc(fig.c) + ' <span class="fighint">タップで拡大表示</span></figcaption></figure>';
}
function renderTopicDetail() {
  var ch = view.chapter, tp = view.topic;
  /* ch can also be a 計算 lecture round when arriving from a dictionary
     suggestion (kdict chapters are rounds); those cards match via lr. */
  var cards = CARDS.filter(function (c) { return (c.ch === ch || c.lr === ch) && baseTopic(c.tp) === tp && c.f !== "mcq2"; });
  var de = dictEntryForTopic(ch, tp, cards[0]);
  var fig = FIGS[ch + "::" + tp] || (cards.length ? figureFor(cards[0]) : null);
  var s = cardStats(cards);
  var drillCards = cards.filter(drillable);
  var html = '<div class="wrap rise"><div class="sess-head"><button type="button" class="xbtn" id="btn-back" aria-label="論点一覧に戻る">‹</button>' +
    '<div class="grow" style="flex:1;min-width:0"><div class="tiny dim">' + esc(chapterLabel(ch)) + '</div><div class="b" style="font-size:17px">' + esc(tp) + "</div></div>" + topicStatusHtml(cards) + "</div>";
  if (de) {
    html += '<section class="glass card"><div class="chips" style="margin-top:0">' +
      '<span class="chip">ランク' + esc(de.rank) + "</span>" +
      (de.textPage ? '<span class="chip">テキスト ' + esc(de.textPage) + "</span>" : "") + "</div>" +
      '<p class="dictsum">' + esc(de.summary) + "</p>" +
      '<div style="margin-top:10px">' + (de.keywords || []).map(function (k) { return '<span class="kw">' + esc(k) + "</span>"; }).join("") + "</div>" +
      figureHtml(fig, "テキストの図で確認") + "</section>";
  }
  html += '<section class="glass card"><div class="small dim">この論点の問題 ' + cards.length + "問 ・ 回答済み" + s.attempted + " ・ 定着" + s.mastered + " ・ 苦手" + s.weak + "</div>" +
    '<button type="button" class="bigbtn" id="btn-topic-drill" ' + (drillCards.length ? "" : "disabled") + '>この論点だけ解く（' + drillCards.length + '問）</button>' +
    '<button type="button" class="bigbtn ghost" id="btn-chapter-drill">' + esc(chapterLabel(ch)) + " 全体を解く</button></section>";
  html += '<section class="glass card"><h2 style="font-size:15.5px">問題一覧</h2>';
  cards.forEach(function (c) {
    /* Drillable rows are buttons: tapping one starts the topic session
       from that card (audit M3 — the list used to be display-only, so a
       single question could not be picked out). Frozen/excluded cards
       stay plain rows. */
    var canDrill = drillable(c);
    var inner = '<span class="grow"><span class="ttl" style="white-space:normal">' + esc(c.q) + "</span>" +
      '<span class="meta" style="display:block">' + esc(FORMAT_LABELS[c.f] || c.f) + " ・ ランク" + esc(c.rk) + " ・ " + esc(DECK_LABELS[c.d]) + "</span></span>" + resultBadge(c) + (canDrill ? '<span class="chev">›</span>' : "");
    html += canDrill
      ? '<button type="button" class="rowline" data-card-drill="' + c.id + '">' + inner + "</button>"
      : '<div class="rowline">' + inner + "</div>";
  });
  html += "</section></div>" + tabbarHtml("topics");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  document.getElementById("btn-back").addEventListener("click", function () { topicChapter = ch; view = { tab: "topics" }; render(); });
  document.getElementById("btn-topic-drill").addEventListener("click", function () {
    startSession({ mode: "all", chapter: ch, topic: tp, order: "sequential", deck: "all", cardIds: drillCards.map(function (c) { return c.id; }), label: chapterLabel(ch) + " " + tp });
  });
  document.getElementById("btn-chapter-drill").addEventListener("click", function () {
    if (CARDS.some(function (c) { return c.ch === ch; })) {
      startSession({ mode: "chapter", chapter: ch, order: "sequential", deck: "all", label: chapterLabel(ch) + " 全体" });
    } else {
      /* Round-keyed page (arrived from a 計算辞書 suggestion): 「全体」
         means every drillable card carrying this lecture round as lr —
         a chapter-mode session would match zero cards by ch. */
      var ids = CARDS.filter(function (c) { return c.lr === ch && drillable(c); }).map(function (c) { return c.id; });
      startSession({ mode: "all", order: "sequential", deck: "all", cardIds: ids, label: chapterLabel(ch) + " 全体" });
    }
  });
  var cdb = document.querySelectorAll("[data-card-drill]");
  for (var cdi = 0; cdi < cdb.length; cdi++) cdb[cdi].addEventListener("click", function () {
    var id = Number(this.getAttribute("data-card-drill"));
    var ix = -1;
    for (var k = 0; k < drillCards.length; k++) if (drillCards[k].id === id) ix = k;
    if (ix < 0) return;
    var ordered = drillCards.slice(ix).concat(drillCards.slice(0, ix));
    startSession({ mode: "all", chapter: ch, topic: tp, order: "sequential", deck: "all", cardIds: ordered.map(function (c) { return c.id; }), label: chapterLabel(ch) + " " + tp });
  });
}

/* ---------------- dict / search ---------------- */
function dictCardHtml(e) {
  /* 計算辞書 entries are keyed by lecture round; their cards match via lr
     (audit H2 — with ch-only matching the drill button never appeared). */
  var cards = CARDS.filter(function (c) { return (c.ch === e.chapter || c.lr === e.chapter) && baseTopic(c.tp) === e.topic && c.f !== "mcq2"; });
  var fig = FIGS[e.chapter + "::" + e.topic];
  var id = "fig-" + Math.random().toString(36).slice(2, 9);
  var h = '<section class="glass card"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
    '<span class="tag a">' + esc(chapterTitle(e.chapter) || e.chapter) + '</span><span class="b" style="font-size:16px">' + esc(e.topic) + "</span>" +
    '<span class="tag">ランク' + esc(e.rank) + "</span>" +
    (e.textPage ? '<span class="tag">' + esc(e.textPage) + "</span>" : "") + "</div>" +
    '<p class="dictsum">' + esc(e.summary) + "</p>" +
    '<div style="margin-top:8px">' + (e.keywords || []).map(function (k) { return '<span class="kw">' + esc(k) + "</span>"; }).join("") + "</div>";
  /* The figure <img> is NOT part of the card's initial HTML: it is injected
     on the first tap of the toggle (see bindDictButtons). Rendering the whole
     dictionary with every figure present — even hidden — made iOS Safari
     decode them all and crash the renderer. */
  if (fig) h += '<button type="button" class="figtoggle" data-figtoggle="' + id + '">テキストの図を見る</button><div id="' + id + '" style="display:none" data-figlazy="' + esc(e.chapter + "::" + e.topic) + '"></div>';
  if (cards.length) h += '<button type="button" class="bigbtn" data-dictdrill="' + esc(e.chapter) + "::" + esc(e.topic) + '">この論点の問題を解く（' + cards.length + "問）</button>";
  return h + "</section>";
}
/* The browse list as a flat item stream: chapter headings interleaved with
   entries, in CHAPTER_ORDER. Chunk rendering walks this list and emits at
   most `count` entries starting after `skip` entries (a heading is emitted
   when the entries under it fall inside the emitted range). */
function dictItems() {
  var items = [];
  var all = DATA.dict.concat(DATA.kdict);
  var covered = {};
  CHAPTER_ORDER.forEach(function (ch) {
    var entries = all.filter(function (e) { return e.chapter === ch; });
    if (!entries.length) return;
    covered[ch] = 1;
    items.push({ h: ch });
    entries.forEach(function (e) { items.push({ e: e }); });
  });
  /* Dictionary chapters missing from CHAPTER_ORDER are appended instead
     of silently vanishing from the browse list. */
  var restChs = [];
  all.forEach(function (e) { if (!covered[e.chapter] && restChs.indexOf(e.chapter) < 0) restChs.push(e.chapter); });
  restChs.forEach(function (ch) {
    items.push({ h: ch });
    all.filter(function (e) { return e.chapter === ch; }).forEach(function (e) { items.push({ e: e }); });
  });
  return items;
}
/* Per-chapter cumulative entry counts for the browse jump chips
   (audit M5): cum = entries rendered up to and including that chapter. */
function dictChapterJumps() {
  var jumps = [], cum = 0, cur = null;
  dictItems().forEach(function (it) {
    if (it.h) { cur = { ch: it.h, cum: 0 }; jumps.push(cur); }
    else { cum++; if (cur) cur.cum = cum; }
  });
  return jumps;
}
var DICT_CHUNK = 24;
function dictChunkHtml(skip, count) {
  var items = dictItems(), seen = 0, out = "";
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (it.h) {
      if (seen >= skip && seen < skip + count) out += '<h2 class="serif" id="dict-h-' + esc(it.h) + '" style="font-size:17px;margin:22px 2px 0">' + esc(chapterLabel(it.h)) + "</h2>";
      continue;
    }
    if (seen >= skip && seen < skip + count) out += dictCardHtml(it.e);
    seen++;
    if (seen >= skip + count) break;
  }
  return out;
}
function dictMoreHtml() {
  var total = DATA.dict.length + DATA.kdict.length;
  if (dictShown >= total) return "";
  return '<div id="dict-more-wrap" style="margin-top:14px"><button type="button" class="bigbtn ghost" id="btn-dict-more">もっと表示（残り' + (total - dictShown) + '件）</button></div>';
}
/* Binds the per-card buttons inside a dict fragment (the initial render or
   one appended chunk): figure toggles (with on-first-open figure injection),
   per-topic drills, and search-result rows that jump to a topic. */
function bindDictButtons(scope) {
  var ft = scope.querySelectorAll("[data-figtoggle]");
  for (var i = 0; i < ft.length; i++) ft[i].addEventListener("click", function () {
    var box = document.getElementById(this.getAttribute("data-figtoggle"));
    if (!box) return;
    if (box.style.display === "none") {
      var key = box.getAttribute("data-figlazy");
      if (key && !box.getAttribute("data-figdone")) {
        var fig = FIGS[key];
        box.innerHTML = fig ? figureHtml(fig, "") : "";
        box.setAttribute("data-figdone", "1");
      }
      box.style.display = "block"; this.textContent = "図を閉じる";
    } else { box.style.display = "none"; this.textContent = "テキストの図を見る"; }
  });
  var dd = scope.querySelectorAll("[data-dictdrill]");
  for (var j = 0; j < dd.length; j++) dd[j].addEventListener("click", function () {
    var parts = this.getAttribute("data-dictdrill").split("::");
    var cards = CARDS.filter(function (c) { return (c.ch === parts[0] || c.lr === parts[0]) && baseTopic(c.tp) === parts.slice(1).join("::"); });
    if (cards.length) startSession({ mode: "all", chapter: parts[0], topic: parts.slice(1).join("::"), order: "sequential", deck: "all", cardIds: cards.map(function (c) { return c.id; }), label: chapterLabel(parts[0]) + " " + parts.slice(1).join("::") });
  });
  var gt = scope.querySelectorAll("[data-gotopic]");
  for (var k = 0; k < gt.length; k++) gt[k].addEventListener("click", function () {
    var parts = this.getAttribute("data-gotopic").split("::");
    view = { tab: "topic", chapter: parts[0], topic: parts.slice(1).join("::") }; render(); window.scrollTo(0, 0);
  });
}
function renderDict() {
  /* A background sync finishing calls render() on this tab too. Capture the
     search box's focus and caret first so the re-render can hand them back:
     without this, on a slow or flaky connection the typed keyword vanished
     (and the keyboard closed) before the user could ever press 検索. */
  var prevInput = document.getElementById("search-input");
  var hadFocus = !!(prevInput && document.activeElement === prevInput);
  var caret = null;
  if (hadFocus) { try { caret = prevInput.selectionStart; } catch (e) {} }
  var html = '<div class="wrap rise"><h1 class="page serif">論点辞書・検索</h1>' +
    '<p class="sub">論点名・キーワード・問題文から探せます。全' + (DATA.dict.length + DATA.kdict.length) + '論点（理論' + DATA.dict.length + '・計算' + DATA.kdict.length + '）の要点を収録しています。</p>' +
    '<form id="search-form" style="display:flex;gap:8px"><input class="searchbox" style="flex:1" id="search-input" type="search" placeholder="例: 継続性、引当金、正味売却価額…" value="' + esc(dictDraft) + '" aria-label="検索キーワード" autocomplete="off"><button type="submit" class="minibtn" style="padding:0 20px;font-size:15px">検索</button></form><div id="dict-suggest" class="suggestbox glass"></div><div id="dict-body">';
  if (dictResults) {
    var tps = dictResults.topics, cds = dictResults.cards;
    html += '<p class="small dim" style="margin:14px 2px 0">「' + esc(dictQuery) + "」の結果 — 論点 " + (dictResults.tTotal != null ? dictResults.tTotal : tps.length) + "件 ・ 問題 " + (dictResults.cTotal != null ? dictResults.cTotal : cds.length) + "件" +
      ((dictResults.tTotal > tps.length || dictResults.cTotal > cds.length) ? "（論点は上位" + tps.length + "件・問題は上位" + cds.length + "件を表示。キーワードを絞ると残りも出ます）" : "") + "</p>";
    tps.forEach(function (e) { html += dictCardHtml(e); });
    if (cds.length) {
      html += '<section class="glass card"><h2 style="font-size:15.5px">一致した問題</h2>';
      cds.forEach(function (c) {
        html += '<button type="button" class="rowline" data-gotopic="' + esc(c.ch) + "::" + esc(baseTopic(c.tp)) + '"><span class="grow"><span class="ttl" style="white-space:normal">' + esc(c.q) + "</span>" +
          '<span class="meta" style="display:block">' + esc(chapterLabel(c.ch)) + " ・ " + esc(baseTopic(c.tp)) + " ・ " + esc(FORMAT_LABELS[c.f] || c.f) + " ・ " + esc(DECK_LABELS[c.d]) + "</span></span>" + resultBadge(c) + '<span class="chev">›</span></button>';
      });
      html += '<button type="button" class="bigbtn" id="btn-search-drill">一致した問題を解く（' + cds.length + '問）</button></section>';
    }
    if (!tps.length && !cds.length) html += '<section class="glass card"><p class="dim" style="margin:0">一致する論点・問題はありませんでした。キーワードを短くして試してください。</p></section>';
  } else {
    /* Browse mode renders only the first dictShown entries. Building all 155
       cards at once (with their figure subtrees) is what overloaded the iOS
       WebKit renderer until Safari killed the page; the rest is appended in
       chunks via the もっと表示 button (bindDictButtons / dictChunkHtml). */
    /* Chapter jump chips (audit M5): reaching a late chapter used to take
       up to seven もっと表示 taps plus a long scroll. A chip expands the
       list through that chapter and scrolls to its heading. */
    html += '<div class="seg wrap" style="margin:14px 0 2px" role="group" aria-label="章へジャンプ">' + dictChapterJumps().map(function (j) {
      return '<button type="button" data-dictjump="' + esc(j.ch) + '" data-dictcum="' + j.cum + '">' + esc(chapterLabel(j.ch)) + "</button>";
    }).join("") + "</div>";
    html += dictChunkHtml(0, dictShown);
    html += dictMoreHtml();
  }
  html += "</div></div>" + tabbarHtml("dict");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  /* Keep the unsubmitted keyword in a draft on every keystroke (the same
     pattern the login form uses with authDraft), and give the focus back
     after a background re-render so typing can simply continue. */
  var searchInput = document.getElementById("search-input");
  /* Search suggestions (feature 33): as the user types, matching topic
     names drop down; tapping one jumps straight to that topic page. */
  var suggestEl = document.getElementById("dict-suggest");
  function renderSuggest() {
    var q = (searchInput.value || "").trim().toLowerCase();
    if (q.length < 1) { suggestEl.innerHTML = ""; return; }
    var hits = [];
    (DATA.dict.concat(DATA.kdict)).forEach(function (e) {
      if (hits.length >= 6) return;
      var inTopic = e.topic.toLowerCase().indexOf(q) >= 0;
      var inKw = (e.keywords || []).some(function (k) { return k.toLowerCase().indexOf(q) >= 0; });
      if (inTopic || inKw) hits.push(e);
    });
    suggestEl.innerHTML = hits.map(function (e) {
      return '<button type="button" class="rowline" style="padding:10px 14px" data-suggest="' + esc(e.chapter) + "::" + esc(e.topic) + '"><span class="grow"><span class="ttl" style="font-size:14px">' + esc(e.topic) + '</span>' +
        '<span class="meta" style="display:block">' + esc(chapterLabel(e.chapter)) + '</span></span><span class="chev">›</span></button>';
    }).join("");
    var sb = suggestEl.querySelectorAll("[data-suggest]");
    for (var si = 0; si < sb.length; si++) sb[si].addEventListener("click", function () {
      var parts = this.getAttribute("data-suggest").split("::");
      dictDraft = parts.slice(1).join("::");
      view = { tab: "topic", chapter: parts[0], topic: parts.slice(1).join("::") }; render(); window.scrollTo(0, 0);
    });
  }
  searchInput.addEventListener("input", function () { dictDraft = searchInput.value; renderSuggest(); });
  if (hadFocus && dictDraft) renderSuggest();
  if (hadFocus) {
    searchInput.focus();
    if (caret != null) { try { searchInput.setSelectionRange(caret, caret); } catch (e) {} }
  }
  document.getElementById("search-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var q = document.getElementById("search-input").value.trim();
    dictDraft = q;
    dictQuery = q;
    if (!q) { dictResults = null; renderDict(); return; }
    var ql = q.toLowerCase();
    var hit = function (s) { return String(s || "").toLowerCase().indexOf(ql) >= 0; };
    var topicsAll = (DATA.dict.concat(DATA.kdict)).filter(function (e) {
      return hit(e.topic) || hit(e.summary) || (e.keywords || []).some(hit);
    });
    var cardsAll = CARDS.filter(function (c) { return c.f !== "mcq2" && (hit(c.tp) || hit(baseTopic(c.tp)) || hit(c.q) || hit(c.a) || hit(c.ex)); });
    dictResults = { topics: topicsAll.slice(0, 20), cards: cardsAll.slice(0, 30), tTotal: topicsAll.length, cTotal: cardsAll.length };
    renderDict();
  });
  bindDictButtons(document);
  var djb = document.querySelectorAll("[data-dictjump]");
  for (var dji = 0; dji < djb.length; dji++) djb[dji].addEventListener("click", function () {
    var ch = this.getAttribute("data-dictjump");
    var cum = Number(this.getAttribute("data-dictcum"));
    if (cum > dictShown) { dictShown = cum; renderDict(); }
    var target = document.getElementById("dict-h-" + ch);
    if (target && target.scrollIntoView) { try { target.scrollIntoView(); } catch (e) {} }
  });
  var moreBtn = document.getElementById("btn-dict-more");
  if (moreBtn) moreBtn.addEventListener("click", function () {
    var from = dictShown;
    dictShown += DICT_CHUNK;
    var wrap = document.getElementById("dict-more-wrap");
    var holder = document.createElement("div");
    holder.innerHTML = dictChunkHtml(from, DICT_CHUNK);
    bindDictButtons(holder);
    var body = document.getElementById("dict-body");
    while (holder.firstChild) body.insertBefore(holder.firstChild, wrap);
    var total = DATA.dict.length + DATA.kdict.length;
    if (dictShown >= total) wrap.remove();
    else wrap.querySelector("button").textContent = "もっと表示（残り" + (total - dictShown) + "件）";
    armReveal();
  });
  var sd = document.getElementById("btn-search-drill");
  if (sd) sd.addEventListener("click", function () {
    startSession({ mode: "all", order: "sequential", deck: "all", cardIds: dictResults.cards.map(function (c) { return c.id; }), label: "検索: " + dictQuery });
  });
}

/* ---------------- weekly summary image / reports / weekly test ---------------- */
function saveWeeklyImage(ws) {
  var cv = document.createElement("canvas");
  cv.width = 1080; cv.height = 1080;
  var ctx = cv.getContext("2d");
  var dark = document.documentElement.getAttribute("data-theme") === "dark" ||
    (!document.documentElement.getAttribute("data-theme") && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  /* Same world as the app: a faint pastel wash (sky → lavender) with
     one frosted panel floating on it; deep gray with a whisper of
     color in dark mode. Quiet only — no glow, no neon. */
  var bgGrad = ctx.createLinearGradient(0, 0, 1080, 1080);
  if (dark) { bgGrad.addColorStop(0, "#1d2639"); bgGrad.addColorStop(.5, "#1a1a30"); bgGrad.addColorStop(1, "#261c38"); }
  else { bgGrad.addColorStop(0, "#e7f0fa"); bgGrad.addColorStop(.45, "#edecf8"); bgGrad.addColorStop(.75, "#f3edf7"); bgGrad.addColorStop(1, "#e9f4ef"); }
  ctx.fillStyle = bgGrad; ctx.fillRect(0, 0, 1080, 1080);
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(44, 44, 992, 992, 44); else ctx.rect(44, 44, 992, 992);
  ctx.fillStyle = dark ? "rgba(255,255,255,.05)" : "rgba(255,255,255,.66)"; ctx.fill();
  ctx.strokeStyle = dark ? "rgba(255,255,255,.1)" : "rgba(27,32,52,.08)"; ctx.lineWidth = 2; ctx.stroke();
  var acGrad = ctx.createLinearGradient(72, 0, 216, 0);
  acGrad.addColorStop(0, dark ? "#7ea9ec" : "#7ea6d8"); acGrad.addColorStop(1, dark ? "#ab8ff7" : "#a493d8");
  ctx.fillStyle = acGrad;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(72, 88, 144, 12, 6); else ctx.rect(72, 88, 144, 12);
  ctx.fill();
  ctx.fillStyle = dark ? "#f2f2f5" : "#1d1d1f";
  ctx.font = "700 44px sans-serif"; ctx.fillText("今週の学習サマリー", 72, 182);
  ctx.font = "400 30px sans-serif"; ctx.fillStyle = dark ? "#a9a9b2" : "#61616a";
  ctx.fillText(fmtDayShort(ws.mon) + "（月）〜 " + fmtDayShort(ws.sun) + "（日）", 72, 236);
  var rows = [
    ["学習時間", fmtDur(ws.sec)],
    ["解いた問題", ws.answered + "問"],
    ["正答率", ws.rate == null ? "—" : Math.round(ws.rate * 100) + "%"],
    ["定着したカード", ws.mastered + "問"],
    ["学習日数", ws.days + "日"]
  ];
  var valGrad = dark ? "#f2f2f5" : "#1d1d1f";
  rows.forEach(function (r, i) {
    var y = 340 + i * 132;
    ctx.font = "400 32px sans-serif"; ctx.fillStyle = dark ? "#a9a9b2" : "#61616a";
    ctx.fillText(r[0], 72, y);
    ctx.font = "800 64px sans-serif"; ctx.fillStyle = valGrad;
    ctx.fillText(r[1], 72, y + 72);
    ctx.strokeStyle = dark ? "rgba(255,255,255,.1)" : "rgba(27,32,52,.09)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(72, y + 98); ctx.lineTo(1008, y + 98); ctx.stroke();
  });
  ctx.font = "400 26px sans-serif"; ctx.fillStyle = dark ? "#7a7a85" : "#8a8a93";
  ctx.fillText("一問一答ドリル", 72, 1006);
  var finish = function (blob) {
    if (!blob) { toast("画像を作れませんでした"); return; }
    var file = null;
    try { file = new File([blob], "weekly-summary.png", { type: "image/png" }); } catch (e) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
      navigator.share({ files: [file] }).catch(function () {});
      return;
    }
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "weekly-summary.png";
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    toast("サマリー画像を保存しました");
  };
  if (cv.toBlob) cv.toBlob(finish, "image/png");
  else { try { finish(null); } catch (e) { toast("画像を作れませんでした"); } }
}
function reportsText() {
  var reps = ensureExtras().reports;
  var lines = ["【一問一答 問題の誤り報告】" + reps.length + "件"];
  reps.forEach(function (r) {
    var c = CARDMAP[r.id];
    if (!c) { lines.push("- [ID " + r.id + "] （カードが見つかりません）"); return; }
    lines.push("- [ID " + c.id + "] " + chapterLabel(c.ch) + "「" + baseTopic(c.tp) + "」 " + String(c.q || "").slice(0, 60) + "…");
  });
  return lines.join("\n");
}
function copyReports() {
  var text = reportsText();
  var done = function () { toast("報告" + ensureExtras().reports.length + "件をまとめてコピーしました"); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
  } else { fallbackCopy(text); done(); }
}
function fallbackCopy(text) {
  var ta = document.createElement("textarea");
  ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); } catch (e) {}
  ta.remove();
}
function startWeeklyTest() {
  var learnedTopics = {};
  CARDS.forEach(function (c) { var p = prog(c.id); if (p && p.a > 0) learnedTopics[c.ch + "::" + baseTopic(c.tp)] = true; });
  var pool = CARDS.filter(function (c) {
    return (c.f === "mcq" || c.f === "proc") && c.cs && c.cs.length > 1 && !isCalcHeavyCard(c) && learnedTopics[c.ch + "::" + baseTopic(c.tp)];
  });
  if (pool.length < 5) { toast("対象の問題がまだ少ないです（既習の選択問題が5問以上必要です）"); return; }
  var ids = shuffleArr(pool.slice()).slice(0, 20).map(function (c) { return c.id; });
  startSession({ mode: "all", order: "random", deck: "all", cardIds: ids, label: "週次総合テスト", exam: true, weeklyTest: true, timeLimitSec: ids.length * 45 });
}

function weeklySummaryHtml() {
  var ws = weeklySummary();
  var cell = function (label, val) {
    return '<div class="grow"><div class="small dim b">' + label + '</div><div><span class="num tnum" style="font-size:21px">' + val + "</span></div></div>";
  };
  return '<section class="glass card"><h2 style="font-size:16.5px">今週のサマリー</h2>' +
    '<p class="tiny dim" style="margin:4px 0 10px">' + fmtDayShort(ws.mon) + "（月）〜 " + fmtDayShort(ws.sun) + "（日）</p>" +
    '<div class="abstrip">' + cell("学習時間", esc(fmtDur(ws.sec))) + cell("解いた問題", ws.answered + "問") + cell("正答率", ws.rate == null ? "—" : Math.round(ws.rate * 100) + "%") + "</div>" +
    '<div class="abstrip" style="margin-top:10px">' + cell("定着したカード", ws.mastered + "問") + cell("学習日数", ws.days + "日") + '<div class="grow"></div></div>' +
    '<button type="button" class="bigbtn ghost" id="btn-weekly-img">画像で保存（Instagram投稿用）</button></section>';
}
function weeklyTestHtml() {
  var tp = todayStr().split("-").map(Number);
  var isSunday = new Date(Date.UTC(tp[0], tp[1] - 1, tp[2])).getUTCDay() === 0;
  if (!isSunday) return "";
  return '<section class="glass card"><h2 style="font-size:16.5px">週次総合テスト</h2>' +
    '<p class="small dim" style="margin:6px 0 0;line-height:1.8">日曜だけ開く総合テストです。既習範囲の選択問題からランダムに最大20問、制限時間つき（1問45秒）で出題します。分からない問題はスキップできます。</p>' +
    '<button type="button" class="bigbtn" id="btn-weekly-test">週次総合テストを始める</button></section>';
}
function overconfidentHtml() {
  var list = overconfidentTopics();
  var h = '<section class="glass card"><h2 style="font-size:16.5px">危険な思い込みリスト</h2>' +
    '<p class="small dim" style="margin:6px 0 0;line-height:1.8">「自信あり」で答えて間違えた問題を論点別に集計しています。タップすると、その問題だけをまとめて解き直せます。</p>';
  if (!list.length) {
    h += '<p class="small dim" style="margin:10px 0 0">いまのところ、自信ありで間違えた問題はありません。</p>';
  } else {
    list.forEach(function (t, i) {
      h += '<button type="button" class="rowline" data-oc="' + i + '"><span class="grow"><span class="ttl">' + esc(t.tp) + '</span>' +
        '<span class="meta" style="display:block">' + esc(chapterLabel(t.ch)) + "</span></span>" +
        '<span class="tag bad">' + t.cards.length + '件</span><span class="chev">›</span></button>';
    });
  }
  return h + "</section>";
}
function badgesHtml() {
  var badges = ensureExtras().badges;
  /* Chapter tests are now open for every learned chapter (audit H1), so
     the grid also lists any badge earned outside the legacy fixed list —
     otherwise a pass in e.g. 計算第9章 would be recorded but invisible. */
  var order = CHAPTER_ORDER.slice();
  Object.keys(badges).forEach(function (ch) { if (order.indexOf(ch) < 0) order.push(ch); });
  var cells = order.map(function (ch) {
    var b = badges[ch];
    return '<span class="badgecell' + (b ? " earned" : "") + '">' + (b ? "✓ " : "") + esc(chapterTitle(ch) || ch) + (b ? " 合格" : "") + "</span>";
  }).join("");
  var earned = order.filter(function (ch) { return badges[ch]; }).length;
  return '<section class="glass card"><h2 style="font-size:16.5px">章バッジ</h2>' +
    '<p class="small dim" style="margin:6px 0 10px">章テストで正答率80%以上を取った章にバッジが付きます（' + earned + " / " + order.length + '章）。</p>' +
    '<div style="display:flex;flex-wrap:wrap;gap:7px">' + cells + "</div></section>";
}
function reportsHtml() {
  var reps = ensureExtras().reports;
  var h = '<section class="glass card"><h2 style="font-size:16.5px">問題の誤り報告</h2>';
  if (!reps.length) {
    h += '<p class="small dim" style="margin:6px 0 0;line-height:1.8">報告済みの問題はまだありません。ドリルの解説画面にある「問題の誤りを報告」から記録できます。</p>';
  } else {
    reps.forEach(function (r) {
      var c = CARDMAP[r.id];
      h += '<div class="rowline"><span class="grow"><span class="ttl" style="white-space:normal">' + (c ? esc(String(c.q || "").slice(0, 60)) + "…" : "（カードが見つかりません）") + '</span>' +
        '<span class="meta" style="display:block">' + (c ? esc(chapterLabel(c.ch)) + " ・ " + esc(baseTopic(c.tp)) + " ・ " : "") + "ID " + r.id + "</span></span></div>";
    });
    h += '<button type="button" class="bigbtn" id="btn-reports-copy">報告をまとめてコピー（' + reps.length + '件）</button>' +
      '<button type="button" class="bigbtn ghost" id="btn-reports-clear">報告をすべて消す</button>';
  }
  return h + "</section>";
}

/* ---------------- rank title (progress tab only) ----------------
   A quiet ladder keyed to the cumulative mastered count, named after
   the 会計・監査 career path. Shown only here — never on home. */
var TITLE_LADDER = [
  { min: 0, name: "初学者" },
  { min: 15, name: "簿記見習い" },
  { min: 40, name: "仕訳担当" },
  { min: 80, name: "決算担当" },
  { min: 140, name: "監査アシスタント" },
  { min: 220, name: "監査シニア" },
  { min: 330, name: "監査マネージャー" },
  { min: 480, name: "監査パートナー" },
  { min: 700, name: "公認会計士" }
];
function titleHtml(mastered) {
  var cur = TITLE_LADDER[0], next = null;
  for (var i = 0; i < TITLE_LADDER.length; i++) {
    if (mastered >= TITLE_LADDER[i].min) cur = TITLE_LADDER[i];
    else { next = TITLE_LADDER[i]; break; }
  }
  var h = '<section class="glass card"><div class="small dim b">現在の称号</div>' +
    '<div class="titlename">' + esc(cur.name) + "</div>" +
    '<p class="small dim" style="margin:4px 0 0">定着した問題は累計 <span class="b" style="color:var(--ink)">' + mastered + "問</span>です。</p>";
  if (next) {
    var span = next.min - cur.min, doneIn = mastered - cur.min;
    h += '<div class="bar" style="margin-top:12px"><i class="good" style="width:' + Math.max(0, Math.min(100, Math.round(doneIn / span * 100))) + '%"></i></div>' +
      '<p class="tiny dim" style="margin:6px 0 0">次の称号「' + esc(next.name) + "」まで あと" + (next.min - mastered) + "問</p>";
  } else {
    h += '<p class="tiny dim" style="margin:8px 0 0">最高位の称号です。</p>';
  }
  return h + "</section>";
}

/* ---------------- progress / settings ---------------- */
function renderProgress() {
  var all = cardStats(CARDS.filter(function (c) { return c.f !== "mcq2"; }));
  var streak = currentStreak();
  var set = studiedDates();
  var days14 = "";
  for (var i = 13; i >= 0; i--) {
    var d = dateAdd(todayStr(), -i);
    days14 += '<span class="' + (set[d] ? "did" : "") + (i === 0 ? " today" : "") + '">' + fmtDayShort(d) + "</span>";
  }
  var week = "";
  var maxSec = 1;
  var last7 = [];
  for (var j = 6; j >= 0; j--) { var dd = dateAdd(todayStr(), -j); var rec = state.days[dd] || { sec: 0, n: 0 }; last7.push({ d: dd, sec: rec.sec, n: rec.n }); if (rec.sec > maxSec) maxSec = rec.sec; }
  last7.forEach(function (r) {
    week += '<div class="col"><em>' + (r.sec ? Math.round(r.sec / 60) + "分" : "") + '</em><i style="height:' + Math.max(4, Math.round(r.sec / maxSec * 52)) + 'px"></i><span>' + fmtDayShort(r.d) + "</span></div>";
  });
  var chapters = {};
  CARDS.forEach(function (c) { if (c.f !== "mcq2") (chapters[c.ch] = chapters[c.ch] || []).push(c); });
  var chRows = Object.keys(chapters).sort(function (a, b) { return chIdx(a) - chIdx(b); }).map(function (ch) {
    var s = cardStats(chapters[ch]);
    return '<div class="rowline"><span class="grow"><span class="ttl">' + esc(chapterLabel(ch)) + "</span>" +
      '<span class="meta" style="display:block">定着 ' + s.mastered + "/" + s.total + " ・ 回答済み " + s.attempted + " ・ 苦手 " + s.weak + (s.due ? " ・ 復習期限 " + s.due : "") + "</span>" +
      '<span class="bar" style="display:block;margin-top:6px"><i class="good" style="width:' + (s.total ? Math.round(s.mastered / s.total * 100) : 0) + '%"></i></span></span></div>';
  }).join("");
  var td = state.settings.targetDate;
  var daysLeft = null;
  if (td) daysLeft = Math.round((Date.UTC.apply(null, td.split("-").map(function (x, i) { return i === 1 ? Number(x) - 1 : Number(x); })) - Date.UTC.apply(null, todayStr().split("-").map(function (x, i) { return i === 1 ? Number(x) - 1 : Number(x); }))) / DAY_MS);

  var html = '<div class="wrap rise"><h1 class="page serif">進捗・設定</h1>' +
    '<p class="sub">学習記録はSupabase（外部データベース）に、ログイン中のアカウント専用で保存されます。どの端末で開いても、ログインすれば続きから使えます。</p>' +
    '<div class="topbar" style="padding-top:0">' + syncPillHtml() + unsyncedBadgeHtml() +
    '<button type="button" class="pill" id="btn-sync">今すぐ同期</button></div>' +
    '<section class="glass card"><h2 style="font-size:16.5px">アカウント</h2>' +
    '<p class="small dim" style="margin:6px 0 0">ログイン中: <span class="b" style="color:var(--ink)">' + esc(auth.email || "") + '</span></p>' +
    '<p class="small dim" style="margin:4px 0 0;line-height:1.8">記録はこのアカウント専用に保存され、他の人からは見えません。ログイン状態はこの端末のブラウザに保持され、タブやブラウザ（ホーム画面アプリ）を閉じてもログインは続きます。ログアウトは下のボタンからできます（記録自体はサーバーに残ります）。</p>' +
    '<button type="button" class="bigbtn ghost" id="btn-logout">ログアウト</button></section>' +
    '<section class="glass card"><div class="abstrip"><div class="grow"><div class="small dim b">全体の定着</div>' +
    '<div><span class="num tnum">' + all.mastered + '</span> <span class="dim">/ ' + all.total + '問</span></div></div>' +
    '<div class="grow"><div class="small dim b">連続学習</div><div><span class="num tnum">' + streak + '</span> <span class="dim">日</span></div></div>' +
    (daysLeft != null ? '<div class="grow"><div class="small dim b">目標日まで</div><div><span class="num tnum">' + daysLeft + '</span> <span class="dim">日</span></div></div>' : "") +
    '</div><div class="dots14">' + days14 + '</div><p class="tiny dim" style="margin:8px 0 0">直近14日（色つき＝ドリルを解いた日）</p></section>' +
    titleHtml(all.mastered) +
    '<section class="glass card"><h2 style="font-size:16.5px">直近7日のドリル時間</h2><div class="weekbars">' + week + "</div></section>" +
    weeklySummaryHtml() +
    weeklyTestHtml() +
    overconfidentHtml() +
    badgesHtml() +
    '<section class="glass card"><h2 style="font-size:16.5px">章別の進み具合</h2>' + chRows + "</section>" +
    '<section class="glass card"><h2 style="font-size:16.5px">設定</h2>' +
    '<p class="small dim" style="margin:6px 0 0">目標日（短答式試験の日など）と毎日のドリルの目標時間、「今日のタスク」の問題数を設定します。</p>' +
    '<div class="field"><label for="set-date">目標日</label><input type="date" id="set-date" value="' + esc(td || "") + '"></div>' +
    '<div class="field"><label for="set-min">1日の目標時間（分）</label><input type="number" id="set-min" min="5" max="60" step="5" value="' + (state.settings.dailyMinutes || 15) + '"></div>' +
    '<div class="field"><label for="set-count">今日のタスクの問題数</label><select id="set-count">' +
    DAILY_COUNT_CHOICES.map(function (n) { return '<option value="' + n + '"' + (loadDailyTask().count === n ? " selected" : "") + ">" + n + "問" + (n === DAILY_COUNT_DEFAULT ? "（標準）" : n === 10 ? "（軽めの日）" : n >= 30 ? "（多めの日）" : "") + "</option>"; }).join("") +
    "</select></div>" +
    '<p class="small dim" style="margin:2px 0 0">問題数はこの端末に保存されます。今日のタスクをすでに始めた日に変えた場合、その日のタスクは作り直さず、変更は翌日のタスクから反映されます。</p>' +
    (loadDailyTask().appliedDate === todayStr() && loadDailyTask().appliedCount && loadDailyTask().appliedCount !== loadDailyTask().count
      ? '<p class="small" style="margin:4px 0 0">今日のタスクは ' + loadDailyTask().appliedCount + '問で作成済みです。' + loadDailyTask().count + '問への変更は明日のタスクから反映されます。</p>' : "") +
    '<div class="field"><label for="set-display">表示モード</label><select id="set-display">' +
    '<option value="auto"' + (ensureExtras().displayMode === "auto" ? " selected" : "") + '>自動（端末の設定に合わせる）</option>' +
    '<option value="light"' + (ensureExtras().displayMode === "light" ? " selected" : "") + '>ライト固定</option>' +
    '<option value="dark"' + (ensureExtras().displayMode === "dark" ? " selected" : "") + '>ダーク固定</option></select></div>' +
    '<button type="button" class="bigbtn" id="btn-settings">設定を保存</button></section>' +
    reportsHtml() +
    '<section class="glass card"><h2 style="font-size:16.5px">記録について</h2>' +
    '<p class="small dim" style="margin:6px 0 0;line-height:1.8">記録の保存先はSupabaseの無料枠プロジェクトです。進捗はカード別、日ごとの学習時間と回答履歴も、それぞれあなたのユーザーIDに紐づけて保存され、データベース側のルール（RLS）で本人の分しか読み書きできないようになっています。通信できないときは、この画面を開いている間だけ記録を保持し、接続が戻ったときに保存し直します。設定（目標日・目標時間）と中断中のドリル、「今日のタスク」の問題数は、この端末のブラウザ内にだけ保持されます。Muse内の理論一問一答アプリとは別の記録として育ちます。</p>' +
    (legacyAvailable ? '<button type="button" class="bigbtn" id="btn-claim2">以前の記録をこのアカウントに引き継ぐ</button>' : "") + '</section>' +
    "</div>" + tabbarHtml("progress");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  bindSyncPill();
  document.getElementById("btn-logout").addEventListener("click", signOut);
  var bc2 = document.getElementById("btn-claim2");
  if (bc2) bc2.addEventListener("click", claimLegacy);
  document.getElementById("btn-sync").addEventListener("click", function () {
    if (syncStatus === "offline") {
      toast("再接続しています…");
      loadFromSupabase().then(function (ok) { if (ok) { doSave(); toast("同期しました"); } else toast("まだ接続できません。通信環境を確認してください"); });
    } else { doSave(); toast("同期しています…"); }
  });
  document.getElementById("btn-settings").addEventListener("click", function () {
    var d = document.getElementById("set-date").value;
    var m = Number(document.getElementById("set-min").value);
    settingsTouched = true;
    state.settings.targetDate = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
    state.settings.dailyMinutes = (isFinite(m) && m >= 5 && m <= 60) ? Math.round(m) : 15;
    var dm = document.getElementById("set-display");
    if (dm) { ensureExtras().displayMode = dm.value; applyDisplayMode(); }
    var sc = document.getElementById("set-count");
    if (sc) setDailyCount(Number(sc.value));
    persistLocal();
    scheduleSave(); toast("設定を保存しました"); renderProgress();
  });
  var bwi = document.getElementById("btn-weekly-img");
  if (bwi) bwi.addEventListener("click", function () { saveWeeklyImage(weeklySummary()); });
  var bwt = document.getElementById("btn-weekly-test");
  if (bwt) bwt.addEventListener("click", startWeeklyTest);
  var ocList = overconfidentTopics();
  var ocb = document.querySelectorAll("[data-oc]");
  for (var oi = 0; oi < ocb.length; oi++) ocb[oi].addEventListener("click", function () {
    var t = ocList[Number(this.getAttribute("data-oc"))];
    startSession({ mode: "all", order: "sequential", deck: "all", cardIds: t.cards.map(function (c) { return c.id; }), label: "思い込みチェック: " + t.tp });
  });
  var brc = document.getElementById("btn-reports-copy");
  if (brc) brc.addEventListener("click", copyReports);
  var brl = document.getElementById("btn-reports-clear");
  if (brl) brl.addEventListener("click", function () {
    ensureExtras().reports = [];
    persistLocal(); toast("報告をすべて消しました"); renderProgress();
  });
}
/* ---------------- random drill setup ----------------
   Pick a count (preset or free-form), the question types, and a deck
   range; the session is then built from a shuffled draw and recorded
   exactly like any other drill. The qa type (一問一答 cards, whose
   answers are written explanations of a topic — the 説明 / production
   format) is frozen as a whole: every qa card is kept in the data
   for later 論文式 study but is never drawn, here or in any other
   study path (see drillable()). */
var rndCount = 10;           /* preset count; 0 = all */
var rndCustom = "";          /* free-form count; wins over the preset while set */
var rndDeck = "all";
var rndFormats = { ox: true, mcq: true, fill: true, proc: true };
var RND_FORMAT_LABELS = { ox: "○×", mcq: "選択", fill: "穴埋め", proc: "手順" };
var RND_FORMAT_ORDER = ["ox", "qa", "mcq", "fill", "proc"];
function isExplainCard(c) {
  return c.f === "qa";
}
/* 説明 (production) cards — the whole qa format — are FROZEN: kept in
   the data (and in past records) for later 論文式 study, but excluded
   from every question pool — today's tasks, random draws, weak-focus
   drills, chapter tests, weekly tests and exam mode all build from
   drillable cards. The freeze is decided by format alone (f === "qa"),
   never by the wording of the question text. */
/* 後回しリスト (deferred topics): topics the lecturer explicitly skipped
   in class ("また今度やる" / "今喋ってもわからんので飛ばします"). Their cards
   stay in the data but are excluded from every question pool until the
   topic is covered in a later lecture. Registry: deferred_topics.md.
   #1 第4章 繰延ヘッジ損益 — 財務理論第4回 [42:34] で飛ばしを明言 (2026-11-11). */
function isHeldCard(c) { return !!c.tp && c.tp.indexOf("繰延ヘッジ") >= 0; }
/* 既習範囲ゲート (2026-11-12, user request 「まだやってない範囲は無効にして」):
   cards are grouped by textbook chapter (theory: 第N章, keisan: 計算第N章)
   and only chapters whose lectures are COMPLETE are served. Unlearned
   chapters stay in the data (search / dictionary still show them) but
   never enter any question pool; their chapter rows render disabled.
   The learned set is GENERATED by build_data.py from the registry
   (goal hidden_files/learned_chapters.md, 「現在の既習章」 section).
   To unlock chapters: update the registry, then run build_data.py build.
   Never edit the LEARNED_CHAPTERS block below by hand. */
/* ==== GENERATED: LEARNED_CHAPTERS — build_data.py が learned_chapters.md から生成。手で編集しない ====
   解禁の正本: goal hidden_files/learned_chapters.md の「現在の既習章」節。
   章を解禁するときはレジストリを更新して build を回すこと。 */
var LEARNED_CHAPTERS = {
  "第1章": 1, "第2章": 1, "第3章": 1, "第4章": 1, "第5章": 1, "第6章": 1,
  "第7章": 1, "第8章": 1, "第9章": 1, "第10章": 1, "第11章": 1, "第21章": 1,
  "第22章": 1, "第23章": 1, "第25章": 1, "第26章": 1, "計算第1章": 1, "計算第2章": 1,
  "計算第3章": 1, "計算第4章": 1, "計算第5章": 1, "計算第6章": 1, "計算第8章": 1, "計算第9章": 1,
  "計算第10章": 1, "計算第12章": 1, "計算第14章": 1, "計算第15章": 1, "計算第16章": 1, "計算第17章": 1,
  "計算第18章": 1, "計算第19章": 1, "計算第21章": 1, "計算第22章": 1, "計算第23章": 1, "計算第25章": 1
};
/* ==== /GENERATED: LEARNED_CHAPTERS ==== */
/* ==== GENERATED: CALC_HEAVY_EXCLUDED — build_data.py が data/excluded_calc_heavy.json から生成。手で編集しない ====
   電卓必須の計算問題カード（データには残し、出題プールからのみ除外）。
   追加・解除は excluded_calc_heavy.json を編集して build を回すこと。 */
var CALC_HEAVY_EXCLUDED = {
  "1565": 1, "1567": 1, "1570": 1, "1572": 1, "1578": 1, "1583": 1, "1585": 1, "1587": 1,
  "1591": 1, "1592": 1, "1593": 1, "1601": 1, "1605": 1, "1610": 1, "1612": 1, "1614": 1,
  "1624": 1, "1625": 1, "1628": 1, "1637": 1, "1644": 1, "1646": 1, "1658": 1, "1659": 1,
  "1663": 1, "1667": 1, "1736": 1
};
/* ==== /GENERATED: CALC_HEAVY_EXCLUDED ==== */
function isUnlearnedCard(c) { return !LEARNED_CHAPTERS[c.ch]; }
/* 電卓必須カードの除外 (2026-12-05, user request 「電卓ないとできない問題は
   いらない」): cards that need multi-step arithmetic (差異算定・償却・按分・
   複数数値の合算) stay in the data (search / records untouched) but are
   excluded from every question pool, exactly like the qa freeze. The id set
   is GENERATED by build_data.py from data/excluded_calc_heavy.json — never
   edit the CALC_HEAVY_EXCLUDED block by hand; edit the JSON and rebuild. */
function isCalcHeavyCard(c) { return !!CALC_HEAVY_EXCLUDED[c.id]; }
/* 実践 (mcq2, "pick 2 of 4") cards live ONLY in the 実践 mode below: they
   are excluded from drillable() so no ordinary path — today's tasks,
   random draws, weak-focus drills, chapter tests, weekly tests, exam
   mode, topic drills — can ever serve one. The 実践 pool applies its
   own filter (jissenPool), which still honours isHeldCard. */
function drillable(c) { return !isExplainCard(c) && !isHeldCard(c) && !isUnlearnedCard(c) && !isCalcHeavyCard(c) && c.f !== "mcq2"; }
function rndCategory(c) { return c.f; }
function rndPool() {
  return scopeCards(rndDeck).filter(function (c) { return drillable(c) && !!rndFormats[rndCategory(c)]; });
}
function rndTake(pool) {
  if (rndCustom !== "") {
    var n = parseInt(rndCustom, 10);
    if (isFinite(n) && n > 0) return Math.min(n, pool.length);
    return pool.length;
  }
  return rndCount === 0 ? pool.length : Math.min(rndCount, pool.length);
}
function renderRandomSetup() {
  var pool = rndPool();
  var take = rndTake(pool);
  var catCounts = {};
  scopeCards(rndDeck).forEach(function (c) { var k = rndCategory(c); catCounts[k] = (catCounts[k] || 0) + 1; });
  var html = '<div class="wrap rise">';
  html += '<div class="sess-head"><button type="button" class="xbtn" id="btn-rnd-back" aria-label="ホームに戻る">‹</button>' +
    '<h1 class="page serif" style="margin:0;font-size:22px">ランダム出題</h1></div>';
  html += '<p class="sub" style="margin-top:8px">条件を選ぶと、その場でシャッフルして出題します。回答は通常のドリルと同じく、進捗と復習間隔に記録されます。</p>';
  html += '<section class="glass card"><h2 style="font-size:16.5px">問題数</h2>' +
    '<div class="seg" id="rnd-countseg" style="margin-top:12px">' +
    [5, 10, 20, 30, 0].map(function (n) {
      return '<button type="button" data-rcount="' + n + '" class="' + (rndCustom === "" && rndCount === n ? "sel" : "") + '">' + (n === 0 ? "全件" : n + "問") + "</button>";
    }).join("") + "</div>" +
    '<div class="field"><label for="rnd-custom">自由に指定（半角数字）</label>' +
    '<input type="number" id="rnd-custom" min="1" max="999" inputmode="numeric" placeholder="例: 15" value="' + esc(rndCustom) + '"></div></section>';
  html += '<section class="glass card"><h2 style="font-size:16.5px">問題の種類（複数選択）</h2>' +
    '<div class="pickrow">' + RND_FORMAT_ORDER.filter(function (f) { return catCounts[f]; }).map(function (f) {
      return '<button type="button" class="pickchip' + (rndFormats[f] ? " sel" : "") + '" data-rfmt="' + f + '">' + esc(RND_FORMAT_LABELS[f]) + ' <span class="cnt">' + catCounts[f] + "問</span></button>";
    }).join("") + "</div>" +
    '<p class="tiny dim" style="margin:8px 2px 0">「一問一答」（論点の説明を答えるタイプ）は論文式対策用に保留中のため、現在は出題されません。計算問題は下の「出題範囲」で計算を選ぶと出ます。</p></section>';
  html += '<section class="glass card"><h2 style="font-size:16.5px">出題範囲</h2>' +
    '<div class="seg" style="margin-top:12px">' + ["all", "kiso", "jissen", "keisan"].map(function (d) {
      return '<button type="button" data-rdeck="' + d + '" class="' + (rndDeck === d ? "sel" : "") + '">' + DECK_LABELS[d] + "</button>";
    }).join("") + "</div></section>";
  html += '<section class="glass card"><div class="abstrip"><div class="grow"><div class="small dim b">対象の問題</div>' +
    '<div><span class="num tnum" id="rnd-poolnum">' + pool.length + '</span> <span class="dim">問</span></div></div>' +
    '<div class="small dim" id="rnd-take" style="text-align:right">このうち <strong>' + take + "問</strong> を<br>ランダムに出題</div></div>" +
    '<button type="button" class="bigbtn" id="btn-rnd-start" ' + (take ? "" : "disabled") + ">ランダムで始める（" + take + "問）</button></section>";
  html += "</div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  document.getElementById("btn-rnd-back").addEventListener("click", function () { view = { tab: "home" }; render(); window.scrollTo(0, 0); });
  var cs = document.querySelectorAll("[data-rcount]");
  for (var i = 0; i < cs.length; i++) cs[i].addEventListener("click", function () { rndCount = Number(this.getAttribute("data-rcount")); rndCustom = ""; renderRandomSetup(); });
  var ci = document.getElementById("rnd-custom");
  ci.addEventListener("input", function () {
    rndCustom = ci.value.replace(/[^\d]/g, "");
    var seg = document.getElementById("rnd-countseg");
    if (seg) { var bs = seg.querySelectorAll("button"); for (var j = 0; j < bs.length; j++) bs[j].classList.toggle("sel", rndCustom === "" && Number(bs[j].getAttribute("data-rcount")) === rndCount); }
    refreshRndSummary();
  });
  var fs = document.querySelectorAll("[data-rfmt]");
  for (var a = 0; a < fs.length; a++) fs[a].addEventListener("click", function () { var f = this.getAttribute("data-rfmt"); rndFormats[f] = !rndFormats[f]; renderRandomSetup(); });
  var ds = document.querySelectorAll("[data-rdeck]");
  for (var b = 0; b < ds.length; b++) ds[b].addEventListener("click", function () { rndDeck = this.getAttribute("data-rdeck"); renderRandomSetup(); });
  document.getElementById("btn-rnd-start").addEventListener("click", function () {
    var p = rndPool(); var t = rndTake(p);
    if (!t) { toast("対象の問題がありません。条件を変えてください"); return; }
    var ids = shuffleArr(p.slice()).slice(0, t).map(function (c) { return c.id; });
    startSession({ mode: "all", order: "random", deck: rndDeck, cardIds: ids, label: "ランダム " + t + "問" });
  });
}
function refreshRndSummary() {
  var pool = rndPool(); var take = rndTake(pool);
  var pn = document.getElementById("rnd-poolnum"); if (pn) pn.textContent = pool.length;
  var tk = document.getElementById("rnd-take"); if (tk) tk.innerHTML = "このうち <strong>" + take + "問</strong> を<br>ランダムに出題";
  var st = document.getElementById("btn-rnd-start"); if (st) { st.disabled = !take; st.textContent = "ランダムで始める（" + take + "問）"; }
}

/* ---------------- session engine ---------------- */
var S = null; /* active session */
var tickTimer = null;

function resumeKeyFor(spec) {
  if (spec.cardIds && spec.label) return "list|" + spec.label;
  if (spec.exam) return "exam|" + (spec.deck || "all");
  return ["drill", spec.mode || "all", spec.chapter || "", spec.topic || "", spec.format || "", spec.rank || "", spec.deck || "all"].join("|");
}
function buildSessionCards(spec) {
  var now = Date.now();
  if (spec.cardIds && spec.cardIds.length) {
    var list = spec.cardIds.map(function (id) { return CARDMAP[id]; }).filter(function (c) { return c && drillable(c); });
    return list;
  }
  var pool = scopeCards(spec.deck || "all").filter(drillable);
  if (spec.chapter) pool = pool.filter(function (c) { return c.ch === spec.chapter; });
  if (spec.topic) pool = pool.filter(function (c) { return baseTopic(c.tp) === spec.topic; });
  if (spec.format) pool = pool.filter(function (c) { return c.f === spec.format; });
  if (spec.rank) {
    if (spec.rank === "AB") pool = pool.filter(function (c) { return c.rk === "A" || c.rk === "B"; });
    else pool = pool.filter(function (c) { return c.rk === spec.rank; });
  }
  if (spec.exam) pool = pool.filter(function (c) { return (c.f === "mcq" || c.f === "proc") && c.cs && c.cs.length > 1; });
  if (spec.mode === "review") pool = pool.filter(function (c) { return isDue(c, now); });
  if (spec.mode === "weak") pool = pool.filter(function (c) { return isWeak(c); });
  pool.sort(function (a, b) { return chIdx(a.ch) - chIdx(b.ch) || a.so - b.so || a.id - b.id; });
  if (spec.order === "random") return shuffleArr(pool);
  if (spec.mode === "review" || spec.mode === "weak") {
    var pri = function (c) { var p = prog(c.id); return !p || !p.r ? 2 : p.r === "missed" ? 0 : p.r === "shaky" ? 1 : 3; };
    return pool.slice().sort(function (a, b) { return pri(a) - pri(b); });
  }
  return pool;
}
function startSession(spec) {
  var cards, idx = 0, elapsed = 0, tally = { known: 0, shaky: 0, missed: 0 }, history = [], examPicks = [], orders = {}, ansLog = [];
  var key;
  if (spec.resumeFrom) {
    var r = spec.resumeFrom;
    key = r.key;
    cards = r.cardIds.map(function (id) { return CARDMAP[id]; }).filter(function (c) { return c && drillable(c); });
    idx = Math.min(r.index || 0, cards.length);
    elapsed = r.elapsed || 0;
    tally = r.tally || tally;
    examPicks = r.examPicks || [];
    history = r.history || [];
    ansLog = r.ansLog || [];
    orders = r.choiceOrders || {};
    if (!cards.length) { toast("再開できる問題がありませんでした"); return; }
  } else {
    cards = buildSessionCards(spec);
    key = resumeKeyFor(spec);
    if (!cards.length) { toast("対象の問題がありません"); return; }
  }
  /* Remember where the session was launched from (and how far that screen
     was scrolled) so ✕ can return there instead of always dumping the user
     back on home — e.g. a topic drill opened from search results should go
     back to those results. Restarting from the done screen (もう一周 /
     解き直す) inherits the finished session's origin. */
  var returnView = null, returnScroll = 0;
  if (view.tab !== "session" && view.tab !== "done") {
    returnView = {};
    for (var rvk in view) returnView[rvk] = view[rvk];
    returnScroll = window.pageYOffset || 0;
  } else if (S && S.returnView) {
    returnView = S.returnView;
    returnScroll = S.returnScroll || 0;
  }
  S = {
    spec: spec, key: key, cards: cards, idx: idx, elapsed: elapsed, tally: tally, history: history,
    examPicks: examPicks, orders: orders, revealed: false, picked: null, pickedChoice: null,
    confidence: null, paused: false, lastFlush: elapsed, figOpen: false, choicesOpen: false, done: false, kwChecked: {},
    ansLog: ansLog, viewIdx: null, redoIdx: null, liveState: null,
    returnView: returnView, returnScroll: returnScroll
  };
  cards.forEach(function (c) {
    if ((c.f === "mcq" || c.f === "proc") && c.cs && c.cs.length > 1 && !S.orders[c.id]) {
      S.orders[c.id] = shuffleArr(c.cs.map(function (_, i) { return i; }));
    }
  });
  view = { tab: "session" };
  renderSession();
  window.scrollTo(0, 0);
  startTimer();
  requestWakeLock();
}
function persistSnapshot() {
  if (!S || S.done) return;
  if (S.idx >= S.cards.length) { delete state.resumes[S.key]; scheduleSave(); return; }
  state.resumes[S.key] = {
    key: S.key, label: S.spec.label || "ドリル", mode: S.spec.mode || "all",
    chapter: S.spec.chapter || null, topic: S.spec.topic || null, format: S.spec.format || null,
    rank: S.spec.rank || null, deck: S.spec.deck || "all", order: S.spec.order || "sequential",
    exam: !!S.spec.exam, examPicks: S.examPicks, choiceOrders: S.orders, history: S.history, ansLog: S.ansLog,
    cardIds: S.cards.map(function (c) { return c.id; }), index: S.idx,
    elapsed: S.elapsed, tally: S.tally, savedAt: new Date().toISOString()
  };
  var keys = Object.keys(state.resumes);
  if (keys.length > 60) {
    keys.sort(function (a, b) { return (state.resumes[a].savedAt || "") < (state.resumes[b].savedAt || "") ? -1 : 1; });
    for (var i = 0; i < keys.length - 60; i++) delete state.resumes[keys[i]];
  }
  scheduleSave();
}
function flushStudyTime() {
  if (!S) return;
  var d = S.elapsed - S.lastFlush;
  if (d > 0) {
    var t = todayStr();
    if (!state.days[t]) state.days[t] = { sec: 0, n: 0 };
    state.days[t].sec += d;
    S.lastFlush = S.elapsed;
    scheduleSave();
  }
}
function startTimer() {
  stopTimer();
  tickTimer = setInterval(function () {
    if (!S || S.paused || view.tab !== "session" || document.hidden) return;
    S.elapsed += 1;
    var el = document.getElementById("timer-clock");
    if (el) el.textContent = fmtClock(S.elapsed);
    if (S.spec.timeLimitSec) {
      var lc = document.getElementById("limit-clock");
      if (lc) lc.textContent = fmtClock(Math.max(0, S.spec.timeLimitSec - S.elapsed));
      if (S.elapsed >= S.spec.timeLimitSec) { toast("制限時間になりました。ここまでの回答で終了します"); finishSession(); return; }
    }
    if (S.elapsed % 15 === 0) { flushStudyTime(); persistSnapshot(); }
  }, 1000);
}
function stopTimer() { if (tickTimer) { clearInterval(tickTimer); tickTimer = null; } }
document.addEventListener("visibilitychange", function () {
  if (document.hidden) { flushStudyTime(); persistSnapshot(); if (dirty && !saving) doSave(); }
});

/* Explanation keyword emphasis (feature 26), kept restrained: the
   topic's dictionary keywords, 「quoted」 terms and figures with units
   are bolded; everything else stays plain. Runs on the escaped text. */
/* Explanation label remap (2026-11-09 fix): choices are shuffled per
   session and relabelled by display position, but explanations refer to
   limbs by their ORIGINAL labels. Rewrite standalone limb-label
   references in the explanation to display labels using the session's
   order for this card, so the text matches the on-screen choices.
   Only standalone label mentions are rewritten: a label at the start of
   the text or after whitespace/punctuation, followed by a particle or
   punctuation (は・も・が・を・に・の・と・は、・。・「・」・（・）・：・
   、). Labels glued inside other words are never touched. When no
   session order exists (dictionary/search surfaces) the original text
   is returned unchanged, because those surfaces show original order. */
function remapExplLabels(text, card) {
  if (!text || !card || !card.cs || card.cs.length < 2) return text;
  if (typeof S === "undefined" || !S || !S.orders) return text;
  var order = S.orders[card.id];
  if (!order) return text;
  var identity = true;
  for (var i = 0; i < order.length; i++) if (order[i] !== i) { identity = false; break; }
  if (identity) return text;
  var map = {};
  order.forEach(function (origIdx, dispIdx) {
    var o = CHOICE_LABELS[origIdx], d = CHOICE_LABELS[dispIdx];
    if (o && d && o !== d) map[o] = d;
  });
  if (!Object.keys(map).length) return text;
  return String(text).replace(/(^|[\s、。・「」（）：:；;／/…―ーはのと肢個〜めりてしるくぐれいな])([アイウエオカ])(?=[はもがをにのとへや、。・「」『』（）()：:；;／/…―ー〜\s]|$|である|であり|も誤|は誤|の誤|は逆|も逆|は正|も正|が正|は対|は入|はす|は資|は流|は固|は無|は有|は別|は同|は範|は具|は範|は表|は計|は処|は取|は償|は減|は損|は利|は売|は購|は製|は自|は賃|は投|は現|は預|は手|は債|は株|は資|は経|は営|は特|は雑|は受|は支|は未|は長|は短|は流動|は固定)/g,
    function (m, pre, lab) { return pre + (map[lab] || lab); });
}
function hlExpl(text, card) {
  var h = esc(card ? remapExplLabels(text, card) : text);
  var de = card ? dictEntryFor(card) : null;
  var kws = de && de.keywords ? de.keywords.slice().sort(function (a, b) { return b.length - a.length; }) : [];
  kws.forEach(function (k) {
    var ek = esc(k);
    if (ek && h.indexOf(ek) >= 0) h = h.split(ek).join("<strong>" + ek + "</strong>");
  });
  h = h.replace(/「([^」]{1,30})」/g, "「<strong>$1</strong>」");
  h = h.replace(/(\d[\d,]*\.?\d*\s*(?:%|％|年|月|日|倍))/g, "<strong>$1</strong>");
  return h;
}
function displayInfo(card) {
  var order = S.orders[card.id] || card.cs.map(function (_, i) { return i; });
  var displayChoices = order.map(function (oi) { return card.cs[oi]; });
  var correctOrig = CHOICE_LABELS.indexOf(card.a);
  var displayAnswer = correctOrig >= 0 ? CHOICE_LABELS[order.indexOf(correctOrig)] : card.a;
  var correctText = correctOrig >= 0 ? card.cs[correctOrig] : "";
  return { order: order, choices: displayChoices, answer: displayAnswer, correctText: correctText };
}
/* ---------------- back / review / redo ----------------
   Every answered question leaves a snapshot in S.ansLog (index-aligned
   with S.cards): what was picked, the grade, and a deep copy of the
   card's progress entry from BEFORE the answer was recorded. The back
   button replays a snapshot read-only — nothing is recorded while
   looking back. Only an explicit 回答し直す re-answers: the old
   record is reverted to its pre-answer state first, then the new
   answer is recorded, so the stored record ends up reflecting just
   the new answer. The timer and the live position (S.idx) never move
   while reviewing or redoing. */
function snapshotAnswer(card, grade, skipped) {
  var p = prog(card.id);
  return {
    id: card.id, grade: grade, skipped: !!skipped,
    picked: S.picked, pickedChoice: S.pickedChoice, confidence: S.confidence,
    kwChecked: S.kwChecked ? JSON.parse(JSON.stringify(S.kwChecked)) : {},
    prevProg: p ? JSON.parse(JSON.stringify(p)) : null,
    dayKey: todayStr()
  };
}
function revertLoggedAnswer(entry) {
  if (!entry || entry.skipped || entry.grade == null) return;
  if (entry.prevProg) state.progress[entry.id] = JSON.parse(JSON.stringify(entry.prevProg));
  else delete state.progress[entry.id];
  if (entry.dayKey && state.days[entry.dayKey]) state.days[entry.dayKey].n = Math.max(0, (state.days[entry.dayKey].n || 0) - 1);
  for (var i = pendingAttempts.length - 1; i >= 0; i--) {
    if (pendingAttempts[i].card_id === String(entry.id)) { pendingAttempts.splice(i, 1); break; }
  }
  if (S.tally[entry.grade]) S.tally[entry.grade] = Math.max(0, S.tally[entry.grade] - 1);
}
function setHistoryGrade(id, grade) {
  for (var i = 0; i < S.history.length; i++) if (S.history[i].id === id) { S.history[i] = { id: id, grade: grade }; return; }
  S.history.push({ id: id, grade: grade });
}
function removeHistoryEntry(id) {
  for (var i = 0; i < S.history.length; i++) if (S.history[i].id === id) { S.history.splice(i, 1); return; }
}
function loadViewState(entry) {
  S.revealed = true;
  S.picked = entry ? entry.picked : null;
  S.pickedChoice = entry ? entry.pickedChoice : null;
  S.confidence = entry ? entry.confidence : null;
  S.kwChecked = entry && entry.kwChecked ? JSON.parse(JSON.stringify(entry.kwChecked)) : {};
  S.figOpen = false; S.choicesOpen = false;
}
function applyLiveState() {
  var ls = S.liveState || { revealed: false, picked: null, pickedChoice: null, confidence: null, kwChecked: {}, figOpen: false, choicesOpen: false };
  S.revealed = ls.revealed; S.picked = ls.picked; S.pickedChoice = ls.pickedChoice; S.confidence = ls.confidence;
  S.kwChecked = ls.kwChecked || {}; S.figOpen = !!ls.figOpen; S.choicesOpen = !!ls.choicesOpen;
  S.liveState = null;
}
function viewEntry(idx) {
  var e = S.ansLog[idx];
  return e && e.id === S.cards[idx].id ? e : null;
}
function goBackQuestion() {
  if (!S || S.redoIdx != null) return;
  if (S.viewIdx == null) {
    if (S.idx <= 0) return;
    S.liveState = { revealed: S.revealed, picked: S.picked, pickedChoice: S.pickedChoice, confidence: S.confidence, kwChecked: S.kwChecked, figOpen: S.figOpen, choicesOpen: S.choicesOpen };
    S.viewIdx = S.idx - 1;
  } else if (S.viewIdx > 0) {
    S.viewIdx -= 1;
  } else return;
  loadViewState(viewEntry(S.viewIdx));
  queueSlide(-1); renderSession(); window.scrollTo(0, 0);
}
function goForwardQuestion() {
  if (!S || S.viewIdx == null || S.redoIdx != null) return;
  if (S.viewIdx < S.idx - 1) {
    S.viewIdx += 1;
    loadViewState(viewEntry(S.viewIdx));
  } else {
    S.viewIdx = null;
    applyLiveState();
  }
  queueSlide(1); renderSession(); window.scrollTo(0, 0);
}
function startRedo() {
  if (!S || S.viewIdx == null) return;
  S.redoIdx = S.viewIdx;
  S.revealed = false; S.picked = null; S.pickedChoice = null; S.confidence = null; S.kwChecked = {}; S.figOpen = false; S.choicesOpen = false;
  renderSession(); window.scrollTo(0, 0);
}
function cancelRedo() {
  if (!S || S.redoIdx == null) return;
  var ti = S.redoIdx;
  S.redoIdx = null;
  loadViewState(viewEntry(ti));
  renderSession(); window.scrollTo(0, 0);
}
function exitRedoToLive() {
  S.redoIdx = null;
  S.viewIdx = null;
  applyLiveState();
  persistSnapshot();
  queueSlide(1); renderSession(); window.scrollTo(0, 0);
}
/* Re-answer commit for the normal (non-exam) flow: revert the logged
   answer, record the new one in its place, then return to the live
   question exactly where it was left. */
function finishRedo(grade, opts) {
  opts = opts || {};
  var ti = S.redoIdx, card = S.cards[ti], old = S.ansLog[ti];
  var snap = snapshotAnswer(card, grade, false);
  revertLoggedAnswer(old);
  snap.prevProg = old && old.prevProg ? JSON.parse(JSON.stringify(old.prevProg)) : null;
  recordAnswer(card, grade, opts.confidence, opts.cause);
  S.ansLog[ti] = snap;
  S.tally[grade] = (S.tally[grade] || 0) + 1;
  setHistoryGrade(card.id, grade);
  exitRedoToLive();
}
function advance(grade, opts) {
  opts = opts || {};
  if (S.redoIdx != null) { finishRedo(grade, opts); return; }
  var card = S.cards[S.idx];
  var snap = snapshotAnswer(card, grade, false);
  if (!S.spec.exam) recordAnswer(card, grade, opts.confidence, opts.cause);
  S.ansLog[S.idx] = snap;
  S.tally[grade] = (S.tally[grade] || 0) + 1;
  S.history.push({ id: card.id, grade: grade });
  S.idx += 1;
  S.revealed = false; S.picked = null; S.pickedChoice = null; S.confidence = null; S.figOpen = false; S.choicesOpen = false; S.kwChecked = {};
  persistSnapshot();
  if (S.idx >= S.cards.length) finishSession(); else { queueSlide(1); renderSession(); window.scrollTo(0, 0); }
}
function examPick(label) {
  var card, info, grade, snap, old, ti;
  if (S.redoIdx != null) {
    ti = S.redoIdx; card = S.cards[ti]; info = displayInfo(card);
    grade = label === info.answer ? "known" : "missed";
    snap = snapshotAnswer(card, grade, false);
    snap.pickedChoice = label;
    old = S.ansLog[ti];
    revertLoggedAnswer(old);
    snap.prevProg = old && old.prevProg ? JSON.parse(JSON.stringify(old.prevProg)) : null;
    recordAnswer(card, grade, undefined, undefined);
    S.ansLog[ti] = snap;
    S.tally[grade] += 1;
    setHistoryGrade(card.id, grade);
    S.examPicks[ti] = { id: card.id, picked: label };
    exitRedoToLive();
    return;
  }
  card = S.cards[S.idx];
  info = displayInfo(card);
  grade = label === info.answer ? "known" : "missed";
  snap = snapshotAnswer(card, grade, false);
  snap.pickedChoice = label;
  recordAnswer(card, grade, undefined, undefined);
  S.ansLog[S.idx] = snap;
  S.tally[grade] += 1;
  S.history.push({ id: card.id, grade: grade });
  S.examPicks[S.idx] = { id: card.id, picked: label };
  S.idx += 1;
  persistSnapshot();
  if (S.idx >= S.cards.length) finishSession(); else { queueSlide(1); renderSession(); window.scrollTo(0, 0); }
}
function examSkip() {
  if (S.redoIdx != null) {
    var ti = S.redoIdx, old = S.ansLog[ti], card = S.cards[ti];
    revertLoggedAnswer(old);
    S.ansLog[ti] = { id: card.id, grade: null, skipped: true, picked: null, pickedChoice: null, confidence: null, kwChecked: {}, prevProg: old && old.prevProg ? JSON.parse(JSON.stringify(old.prevProg)) : null, dayKey: todayStr() };
    removeHistoryEntry(card.id);
    S.examPicks[ti] = { id: card.id, picked: null };
    exitRedoToLive();
    return;
  }
  var card2 = S.cards[S.idx];
  S.ansLog[S.idx] = { id: card2.id, grade: null, skipped: true, picked: null, pickedChoice: null, confidence: null, kwChecked: {}, prevProg: null, dayKey: todayStr() };
  S.examPicks[S.idx] = { id: card2.id, picked: null };
  S.idx += 1;
  persistSnapshot();
  if (S.idx >= S.cards.length) finishSession(); else { queueSlide(1); renderSession(); window.scrollTo(0, 0); }
}
function finishSession() {
  flushStudyTime();
  S.done = true;
  delete state.resumes[S.key];
  scheduleSave();
  stopTimer();
  releaseWakeLock();
  /* Chapter-test pass (80%+) earns the chapter's badge (feature 27). */
  if (S.spec.chapterTest) {
    var tot = (S.tally.known || 0) + (S.tally.shaky || 0) + (S.tally.missed || 0);
    if (tot > 0 && S.tally.known / tot >= 0.8) {
      ensureExtras().badges[S.spec.chapterTest] = { rate: S.tally.known / tot, at: todayStr() };
      persistLocal();
    }
  }
  view = { tab: "done" };
  renderDone();
  window.scrollTo(0, 0);
}
/* Exit with a revealed-but-ungraded pick (2026-12-08, live-test
   finding): for the auto-graded formats (○× and choice cards) the
   pick itself decides the grade — under the explanation, a correct
   pick only offers 分かった/あやふや and a miss has a single way
   forward. Until now, tapping ✕ in that state silently discarded
   the answer while the exit toast claimed the progress was saved:
   the home resume row showed 0問済み and the weekly counts never
   saw the question. Commit the pick with the same bookkeeping
   advance() does and park the session one question further along.
   Self-report formats (no objective pick) are untouched: nothing is
   recorded until the learner grades themselves, and the resume
   reopens the same question. Exam mode records at pick time, and
   review/redo states have their own commit paths — both skipped. */
function commitPendingPick() {
  if (!S || S.done || S.spec.exam) return false;
  if (S.viewIdx != null || S.redoIdx != null) return false;
  if (!S.revealed || S.idx >= S.cards.length) return false;
  var card = S.cards[S.idx];
  var grade = null, confidence = S.confidence;
  if (card.f === "ox") {
    if (S.picked == null) return false;
    grade = S.picked === card.a ? "known" : "missed";
  } else if (card.f === "mcq" || card.f === "proc") {
    if (S.pickedChoice == null) return false;
    grade = S.pickedChoice === displayInfo(card).answer ? "known" : "missed";
    if (grade === "known" && confidence == null) confidence = "sure";
  } else return false;
  var snap = snapshotAnswer(card, grade, false);
  recordAnswer(card, grade, confidence, undefined);
  S.ansLog[S.idx] = snap;
  S.tally[grade] = (S.tally[grade] || 0) + 1;
  S.history.push({ id: card.id, grade: grade });
  S.idx += 1;
  S.revealed = false; S.picked = null; S.pickedChoice = null; S.confidence = null; S.figOpen = false; S.choicesOpen = false; S.kwChecked = {};
  return true;
}
function exitSession() {
  commitPendingPick();
  flushStudyTime();
  persistSnapshot();
  stopTimer();
  releaseWakeLock();
  /* Go back to the screen the session was started from (search results, a
     topic page, …), restoring its scroll position; home only when the
     session was started there or the origin is unknown. */
  var rv = (S && S.returnView && S.returnView.tab !== "session" && S.returnView.tab !== "done") ? S.returnView : { tab: "home" };
  var rs = (S && S.returnScroll) || 0;
  S = null;
  view = rv;
  render();
  window.scrollTo(0, rs);
  toast("中断しました。ここまでの進捗は保存済みで、ホームの「続きから再開」から続けられます");
}
/* 「この論点の辞書を開く」(answer box): show the topic's dictionary
   entry as a bottom sheet over this session (see openDictSheet above).
   The session is NOT parked or exited — S, the timer and the rendered
   card stay exactly as they are underneath the sheet, so closing it
   returns to the same question with the answer still revealed, with
   no resume step. */
function openDictFromSession(entry, fig) {
  openDictSheet(entry, fig);
}

/* Keyword-check grading for 説明 cards: after revealing the model
   answer, the learner taps the dictionary keywords they managed to
   say, and the coverage ratio is converted into the usual grade +
   confidence so it flows through recordAnswer unchanged (all or
   nearly all = confident known, about half = shaky, almost none =
   missed). Cards whose topic has no usable keyword list keep the
   classic self-report buttons. */
function explainKeywords(card) {
  if (!isExplainCard(card)) return null;
  var de = dictEntryFor(card);
  if (!de || !de.keywords || de.keywords.length < 2) return null;
  return de.keywords;
}
/* Consecutive confident-correct streak within this session, derived
   from the answer log so looking back / re-answering stay consistent:
   a confident「分かった」extends it, a miss resets it, and a lucky
   correct（あやふや正解）or a self-reported あやふや neither extends
   nor breaks it. */
function sessionCombo() {
  if (!S || !S.ansLog) return 0;
  var n = 0;
  for (var i = 0; i < S.ansLog.length; i++) {
    var e = S.ansLog[i];
    if (!e || e.skipped || e.grade == null) continue;
    if (e.grade === "known" && e.confidence !== "guess") n++;
    else if (e.grade === "missed") n = 0;
  }
  return n;
}
/* 「この論点をもう数問」 pool: the other drillable cards on the same
   topic (same chapter + 論点), minus the current card and any card
   already answered in this session. 説明 cards stay frozen out via
   drillable(), exactly as in every other pool. */
function topicMorePool(card) {
  var doneIds = {};
  if (S && S.ansLog) S.ansLog.forEach(function (e) { if (e && e.grade != null) doneIds[e.id] = true; });
  return CARDS.filter(function (c) {
    return c.id !== card.id && c.ch === card.ch && baseTopic(c.tp) === baseTopic(card.tp) && drillable(c) && !doneIds[c.id];
  });
}
function kwJudge(total, said) {
  var r = total ? said / total : 0;
  if (r >= 0.75) return { grade: "known", confidence: "sure", label: "自信あり正解" };
  if (r >= 0.35) return { grade: "shaky", confidence: null, label: "あやふや" };
  return { grade: "missed", confidence: null, label: "分からなかった（×）" };
}
/* ===== 講義メモへの導線 (v45, 2026-11-24) =====
   解説だけでは場当たり的になるのを防ぐため、回答後の解説エリアに
   「講義メモで周辺を確認」ボタンを出し、該当する講義メモをこの
   アプリ内のシートで開く。v42〜v44 は講義ライブラリ (muse.ai) への
   外部リンクだったが、使い勝手が悪いため廃止し、メモ本文を
   MEMO_TEXTS に埋め込む方式に変えた（ユーザー決定）。
   対応は card_memo_link_map.csv（区分|章|論点 → メモ・節・確度）由来。
   MEMO_TEXTS は正本の講義要約 md（goals/goal/files/講義要約_*.md）を
   MEMO_LABELS と同じ並びで変換・埋め込んだもの。メモが増減・改題
   されたら MEMO_LABELS・MEMO_LINKS・MEMO_TEXTS を一緒に再生成する。
   確度「対応なし」(未習章) はリンク表に収録せず、ボタンを出さない。 */
var MEMO_LABELS = ["講義要約：財務会計論（理論）第1章「財務会計における基礎概念」（植田講師）", "講義要約：財務会計論（理論）第2章「一般原則」（植田講師）", "講義要約：財務会計論（理論）第3章「貸借対照表・損益計算書総論」（植田講師）", "講義要約：財務会計論（理論）第4章「収益費用アプローチと資産負債アプローチ」（植田講師）", "講義要約：財務会計論（理論）第5章「損益会計」（植田講師）", "講義要約：財務会計論（理論）第6章「貸借対照表総論」（植田講師）", "講義要約：財務会計論（理論）第7章「資産会計総論」（植田講師）", "講義要約：財務会計論（理論）第8章「流動資産・固定資産」（植田講師）", "講義要約：財務会計論（理論）第9章「繰延資産」（植田講師）", "講義要約：財務会計論（理論）第10章「負債会計」（植田講師）", "講義要約：財務会計論（理論）第11章「資本会計（伝統論）」（植田講師）", "講義要約 理論第6回「棚卸資産の評価」（永田講師）", "講義要約：財務会計論（理論）第22章 研究開発費（植田講師）", "講義要約：財務会計論（理論）第23章 減損会計（植田講師）", "講義要約 計算第1回「現金預金」（植田講師）", "講義要約 計算第2回「有形固定資産」（植田講師）", "講義要約 計算第3回 圧縮記帳・無形固定資産・繰延資産・引当金・経過勘定（植田講師）", "講義要約 計算第4回「商品売買・棚卸資産」（植田講師）", "講義要約：計算第11回 本支店会計（植田講師）", "講義要約：財務会計論 計算 第5回「有価証券①」（植田講師）", "講義要約：財務会計論（計算）第6回「有価証券②・手形・貸倒引当金」（植田講師）", "講義要約：計算第7回 リース①・研究開発費・ソフトウェア（植田講師）", "講義要約：計算第8回 減損①（植田講師）", "講義要約：計算第9回 税効果会計①（植田講師）", "講義要約：計算第10回 外貨①・社債（植田講師）", "講義要約：計算第13回 退職給付②・資産除去債務（植田講師）", "講義要約：計算第12回 退職給付①（植田講師）"];
var MEMO_LIB_IDS = [47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 72, 67, 68, 0, 1, 2, 3, 10, 4, 5, 6, 7, 8, 9, 12, 11];
var MEMO_TEXTS = ["<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第1章（①－1～①－16）。重要度は短答★★☆・論文☆☆☆。講義は1_1（約90分）＋1_2（約16分）の2パート。</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">第1章は財務会計という学問全体の地図を描く章で、論点は大きく3ブロックに分かれる。</p><ol class=\"mm-ol\"><li><strong>財務会計の全体像と制度会計</strong>（テキストp2～10）：財務会計と管理会計の違い、利害関係者と投資者の区別、財務会計の2つの機能（利害調整機能・情報提供機能）、そしてその機能を遂行する会社法会計・金融商品取引法会計の比較までが一つの流れ。</li><li><strong>会計基準の作り方</strong>（p12～13）：企業会計原則とは何か、帰納的アプローチと演繹的アプローチという2つの基準設定の考え方。</li><li><strong>会計公準</strong>（p14～16）：会計のあらゆる原則・手続の土台にある基礎的前提＝ギルマンの3公準。</li></ol><p class=\"mm-p\">植田講師の進め方はテキストの順番どおりではなく「心に残る順」で、まず用語（認識・測定）→財務会計と管理会計の区別→利害関係者→2つの機能→制度の比較、という流れで全体像を作ってから、基準設定と公準に入る。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"1_1 前半：財務会計の全体像と2つの機能\">1_1 前半：財務会計の全体像と2つの機能</h4><p class=\"mm-p mm-lead\"><strong>導入：認識と測定</strong></p><ul class=\"mm-ul\"><li>講義の最初に押さえる2語。<strong>認識＝「いつ」仕訳を切るか</strong>（例：売上は商品をトラックに積んだ時か、相手に届いた時か）。<strong>測定＝「いくらで」仕訳を切るか</strong>（例：売買目的有価証券は時価、子会社株式は取得原価）。この2語は理論全体の軸になる。</li></ul><p class=\"mm-p mm-lead\"><strong>財務会計と管理会計の区別</strong></p><ul class=\"mm-ul\"><li>財務会計は<strong>外部報告会計</strong>。会計基準という明確なルールがあり、正確性（1円単位まで正確に）、公平性（企業間で比較できること。トヨタと日産で同じ連結基準を使わなければ比べられない）、検証可能性（数字の裏に領収書や仕訳などの証拠があること）が要請される。</li><li>管理会計は<strong>内部報告会計</strong>。予算のように外へ出さない情報が対象で、会計基準のようなルールはなく、唯一の基準は<strong>有用性</strong>（役に立てばざっくりでもよい。1円単位まで正確な予算は求められない）。</li></ul><p class=\"mm-p mm-lead\"><strong>利害関係者と投資者</strong></p><ul class=\"mm-ul\"><li><strong>利害関係者</strong>は「<strong>現在</strong>」がキーワード。現在の株主、現在の債権者（銀行）に加え、仕入先・得意先・地域社会までを含む。</li><li><strong>投資者</strong>は利害関係者より広い概念で、現在の株主・債権者に加えて、<strong>将来の株主・債権者</strong>（今は株を持っていないが買おうか迷っている人、今は貸していないが貸そうか悩んでいる銀行）まで含む。</li></ul><p class=\"mm-p mm-lead\"><strong>財務会計の2つの機能（＝決算書を作る目的）</strong></p><ol class=\"mm-ol\"><li><strong>利害調整機能</strong>：利害の対立を調整する機能。対立は2か所ある。<ul class=\"mm-ul\"><li>株主 vs 経営者：経営者は株主から資金を預かる<strong>受託責任</strong>を負う。経営者が財務諸表を作成して株主に報告することで「預かった資金を私的に使っていない」ことを証明する。</li><li>株主 vs 債権者：<strong>配当をめぐる対立</strong>。株主に配当しすぎると債権者への返済原資がなくなる。これを調整するため、会社法は<strong>分配可能額</strong>（大づかみには、その他資本剰余金＋その他利益剰余金）を定めて配当の上限を設けている。</li><li>報告相手は「現在の」株主・債権者なので、開示は<strong>株主総会招集通知への添付</strong>という形になる。</li></ul></li><li><strong>情報提供機能</strong>：将来の投資者が「株を買うか・金を貸すか」を意思決定できるよう情報を提供する機能。開示はホームページ等で広く行われ、開示書類の正式名称は<strong>有価証券報告書</strong>（200～300ページのPDFで、財務諸表本体はそのうち10ページほど、末尾に監査報告書が付く）。</li></ol><p class=\"mm-p mm-lead\"><strong>対応関係（本章の心臓部）</strong></p><ul class=\"mm-ul\"><li><strong>利害調整機能は会社法会計</strong>によって、<strong>情報提供機能は金融商品取引法会計</strong>によって遂行される。</li><li>会社法は明治時代以来の古い法律で、無法地帯だった利害対立を是正するために生まれた。金商法の前身である証券取引法は戦後に生まれ、「安心して株式売買ができるように企業は決算書を開示せよ」という発想が起源。</li><li>もう一つ、税金計算目的の<strong>税務会計</strong>がある。適用範囲は、<strong>上場会社＝会社法＋金商法＋税務の3つ全部</strong>、<strong>非上場会社（例：サントリー、USJ、竹中工務店）＝会社法＋税務のみ</strong>（世界中から株主を募集していないので金商法の開示は不要）。</li></ul><h4 class=\"mm-h3\" data-sec=\"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較\">1_1 中盤：会計の分類と、会社法会計・金商法会計の比較</h4><p class=\"mm-p mm-lead\"><strong>会計の分類</strong></p><ul class=\"mm-ul\"><li>マクロ会計（国・地域全体の会計）は試験範囲外。試験範囲は<strong>ミクロ会計</strong>（1企業・1連結グループ）。その中は営利会計・非営利会計（NPO法人等）に分かれ、営利会計が財務会計と管理会計に分かれる。</li><li>財務会計の中は<strong>制度会計</strong>（会社法・金商法・税務という法制度に基づく会計）と<strong>非制度会計</strong>（個人商店が自分の意思で決算書を開示するようなもの。試験範囲外）に分かれる。</li></ul><p class=\"mm-p mm-lead\"><strong>会社法会計と金商法会計は「一元化」されている</strong></p><ul class=\"mm-ul\"><li>両者で利益の金額・純資産の金額・売上高が変わることはない。<strong>試算表（TB）は共通</strong>で、違うのは開示方法・注記の量・呼び方だけ。比較のポイントは以下のとおり。<ul class=\"mm-ul\"><li><strong>対象</strong>：会社法会計は全ての会社／金商法会計は上場会社。</li><li><strong>書類の名称</strong>：金商法では「財務諸表」、会社法では「<strong>計算書類等</strong>」（計算書類＋事業報告＋附属明細書）。</li><li><strong>注記の厚さ</strong>：金商法の附属明細<strong>表</strong>は手厚い（将来の投資者に多くの情報を出すため）。会社法の附属明細<strong>書</strong>は有形固定資産・引当金・販売費及び一般管理費の3項目のみとライト（相手はもう身内の現在の株主であり、招集通知に添付するので分厚くできない）。「表」と「書」の字の違い自体が両者の違い。</li><li><strong>キャッシュ・フロー計算書</strong>：金商法にはある／会社法にはない。会社法の目的は分配可能額の算定であり、それはBSとPLさえあれば計算できるため。</li><li><strong>中間財務諸表</strong>：金商法は半年に1回作成／会社法は年1回でよい（配当は通常年1回だから。年2回以上配当する場合は臨時計算書類を作る）。</li><li><strong>包括利益計算書</strong>：金商法にはある／会社法にはない。包括利益には分配できないその他有価証券評価差額金の変動が含まれるため、分配可能額の算定が目的の会社法では不要。</li><li><strong>比較情報</strong>：金商法は前期比較を表示する（情報提供では前年との比較が有用）／会社法は表示しない（終わった配当と比べる意味がない）。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"1_1 後半：企業会計原則とアプローチ、会計公準\">1_1 後半：企業会計原則とアプローチ、会計公準</h4><p class=\"mm-p mm-lead\"><strong>企業会計原則と基準設定の2つのアプローチ</strong></p><ul class=\"mm-ul\"><li><strong>企業会計原則の定義</strong>：「実務の中に慣習として発達したものの中から、一般に公正妥当と認められたところを<strong>要約</strong>したもの」。昭和24年に制定。</li><li><strong>帰納的アプローチ</strong>：各企業が思い思いに行っていた実務の中から、最大公約数を抽出して基準にする作り方。企業会計原則はこの方法で作られた。長所は実務に根ざしていること。短所は、①やったことのない新しい取引には対応できない、②バラバラな実務の寄せ集めでは基準同士の整合性（横軸）が通らないこと。また企業会計原則自体、全ての会計事象を網羅しているわけではなく（当時行われていなかった連結・リース等の記載はない）、後の会計基準に上書きされて死文化した部分もある（後入先出法は現行では廃止）。</li><li><strong>演繹的アプローチ</strong>：概念や目的を先に定め、それに準拠する形で基準を作る作り方。土台は2004年に定められた<strong>概念フレームワーク</strong>（会計基準そのものではなく、会計基準の「取扱説明書」にあたるもの）。例えば概念フレームワークの「投資のリスクから解放されたときに収益を認識する」という考え方からは、商品が売れた時の売上計上、売買目的有価証券の時価評価益（値下がりリスクから解放された）、連結における子会社利益の持分取込、まで横軸を通して説明できる。長所は首尾一貫性と新しい取引への対応力。短所は概念偏重で頭でっかちになり、実務で遵守されにくい面があること。</li><li>現在の基準設定は両アプローチの<strong>ハイブリッド</strong>。なお、会計基準の総称は<strong>GAAP</strong>（Generally Accepted Accounting Principles＝一般に公正妥当と認められた企業会計の基準）で、日本のものはJ-GAAPと呼ばれる。</li></ul><p class=\"mm-p mm-lead\"><strong>会計公準（ギルマンの3公準）</strong></p><ul class=\"mm-ul\"><li>会計公準とは、<strong>会計が行われるための基礎的前提</strong>。構造は「公準→原則・基準→具体的手続」の順で、例えば減価償却は、継続企業の公準（土台）→費用配分の原則→定額法・定率法という手続、と下りてくる。</li><li>①<strong>企業実体の公準</strong>（会計単位の公準）：キーワードは「<strong>範囲</strong>」。株主（出資者）とは区別された企業そのものの存在を仮定し、会計の行われる範囲を企業の経済活動だけに限定する（社長個人のポケットマネーの損益は入れない）。範囲は通常は法的実体で決まるが、連結財務諸表では経済的実体（企業集団全体）、本支店会計では法的実体の細分化、という決まり方もある。</li><li>②<strong>継続企業の公準</strong>（会計期間の公準）：企業は半永久的に経営活動を継続すると仮定する。だからこそ企業の一生を人為的に区切って毎期決算するし、固定資産の取得原価を耐用年数にわたって配分する<strong>減価償却</strong>が成り立つ（翌年に潰れる前提なら全額を即時費用化すべきになる）。注意点が2つ：この公準は<strong>自社にのみ</strong>当てはまる前提であること（他社が潰れない前提で貸倒引当金を計上しないのは誤り）、継続に疑義があればその旨の<strong>注記が必要</strong>なこと。</li><li>③<strong>貨幣的評価の公準</strong>（貨幣的測定の公準）：全ての会計事実を<strong>貨幣という統一的な尺度</strong>で測定・記録・報告すること、そして会計の対象は貨幣で評価可能なものに限られること（経営者のカリスマ性のような測定できないものは財務諸表に載せられない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"1_2：Master English（会計英語コーナー）\">1_2：Master English（会計英語コーナー）</h4><ul class=\"mm-ul\"><li>各講義の最後に設けられる会計英語のコーナー。短答式では英語が約1割（500点中50点）出題されるため、毎回少しずつ慣れていく趣旨。植田講師によれば、実務で英語を使う場面は大きく2つ：①海外親会社向けに日本の子会社・支店の監査結果を英語で報告する<strong>リファーラル業務</strong>（SRM＝Summary of Review Memorandumの作成）、②有価証券報告書を英訳した<strong>アニュアルレポート</strong>の作成。</li><li>今回の単語（第1章の内容と対応）：Financial Statements（FS）、Annual Securities Report（有価証券報告書。これを英訳したものがAnnual Reportで作成は任意）、Statutory（法定の。計算書類はStatutory Financial Statements）、Debit／Credit（Dr／Cr）、Recognition／Measurement（認識／測定）、Shareholders（株主。Stockholdersとも）、Creditors（債権者。protection of creditors＝債権者保護）、Investors（投資者）、GAAP、Accounting Standards／Accounting Principles（会計基準）、Deductive approach（演繹的）／Inductive approach（帰納的）、Going Concern（継続企業。GCと略す）。</li><li>センテンスは2文：「会社法に準拠して作成されている」という表示と、「継続企業の前提に基づいて作成されている（prepared on a going concern basis）」という表示。今は書ける必要はなく、読めればよい。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li><strong>利害調整機能＝会社法会計、情報提供機能＝金商法会計</strong>の対応は本章で一番大事（「決算書を作る目的を2つ言われたらこの2つ。絶対出るように」）。</li><li><strong>利害関係者は「現在の」、投資者は「将来の」まで含む</strong>。この一語の違いが、開示方法（招集通知への添付か、HPでの公開か）の違いまで決めている。</li><li>会社法と金商法で<strong>金額は変わらない（TBは共通）</strong>。違うのは開示・注記・名称だけという「一元化」の理解が比較表の土台。</li><li>比較表の違いは全て理由とセットで覚えること（なぜ会社法にCF計算書がないのか＝分配可能額の算定にBS・PLで足りるから、等）。</li><li>ギルマンの3公準はいずれも短答Aランク。名前だけでなく、各公準が成り立たせる制度（期間区切り・減価償却・注記）とセットで押さえること。</li><li>復習法の指示：短答対策問題集（○×）はスタートラインにすぎず、解いた内容を<strong>テキストにフィードバックして「究極の一冊」を作る</strong>こと。○×だけで終わる勉強は合格しない、と強く注意があった。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（理論）テキスト1 第1章「財務会計における基礎概念」（①－1～①－16）<ul class=\"mm-ul\"><li>第1節 財務会計総論（財務会計の定義、財務会計と管理会計の比較、企業会計の領域、主な利害関係者と利害内容、財務会計の機能）</li><li>第2節 制度会計（会計の分類、制度会計とは、会社法会計、金融商品取引法会計、両者の比較）①－7～</li><li>第3節 企業会計原則（意義と性格、必要性。帰納的・演繹的アプローチと概念フレームワーク）①－12～</li><li>第4節 会計公準（会計公準とは、ギルマンの3公準）①－14～</li></ul></li><li>講義では第2章p10（附属明細表と附属明細書の注記項目の比較）も先取りで参照した。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 認識＝「いつ」、測定＝「いくらで」と即答できる</li><li class=\"mm-check\">☐ 財務会計（外部報告・ルールあり・正確性/公平性/検証可能性）と管理会計（内部報告・ルールなし・有用性のみ）の違いを説明できる</li><li class=\"mm-check\">☐ 利害関係者（現在の株主・債権者＋仕入先・得意先・地域社会）と投資者（将来の株主・債権者まで含む）の区別がつく</li><li class=\"mm-check\">☐ 利害調整機能の2つの対立（株主vs経営者＝受託責任、株主vs債権者＝配当）と、分配可能額の意味を説明できる</li><li class=\"mm-check\">☐ 利害調整＝会社法（招集通知に添付）、情報提供＝金商法（HP開示・有価証券報告書）の対応を言える</li><li class=\"mm-check\">☐ 上場会社は会社法＋金商法＋税務、非上場会社は会社法＋税務、と言える</li><li class=\"mm-check\">☐ 会社法会計と金商法会計の比較6点（対象、名称＝計算書類等/財務諸表、附属明細書/表、CF計算書、中間財務諸表、包括利益計算書、比較情報）を理由つきで挙げられる</li><li class=\"mm-check\">☐ 「両者で利益額は変わらない（TBは共通）」＝一元化の意味を説明できる</li><li class=\"mm-check\">☐ 企業会計原則の定義文（慣習として発達したものの中から一般に公正妥当と認められたところを要約）を言える</li><li class=\"mm-check\">☐ 帰納的アプローチ（実務の最大公約数）と演繹的アプローチ（概念・目的が先行、概念フレームワーク）の長所・短所を対比できる</li><li class=\"mm-check\">☐ 概念フレームワークの「リスクからの解放」で、商品売買・売買目的有価証券・連結の収益認識を貫いて説明できる</li><li class=\"mm-check\">☐ GAAP／J-GAAPの意味を言える</li><li class=\"mm-check\">☐ ギルマンの3公準（企業実体＝範囲、継続企業＝期間区切りと減価償却、貨幣的評価＝貨幣尺度と評価可能性）を、別名（会計単位・会計期間・貨幣的測定）とセットで言える</li><li class=\"mm-check\">☐ 継続企業の公準の注意点2つ（自社にのみ適用、疑義があれば注記）を言える</li><li class=\"mm-check\">☐ 第1章範囲の短答対策問題集を解き、間違えた・迷った箇所をテキストに書き込んだ</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第2章（②-1 ～ ②-24あたり）重要度（テキスト表示）：短答 ★★☆ ／ 論文 ☆☆☆</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>企業会計原則の「第一 一般原則」に列挙された7つの原則に、注解で示される重要性の原則を加えた「7＋1＝8原則」がテーマ。真実性の原則が最高規範（キング）として頂点に立ち、残りは並列に位置するピラミッド構造で押さえる。</li><li>各原則の位置づけ：報告面（形式）の原則＝正規の簿記の原則・明瞭性の原則・単一性の原則（金額そのものには触れない）。計算面（実質）の原則＝資本取引・損益取引区分の原則・継続性の原則・保守主義の原則（金額に踏み込む）。</li><li>一般原則を損益計算書に適用したものが損益計算書原則（第二）、貸借対照表に適用したものが貸借対照表原則（第三）。これらは後の章で扱う。</li><li>講義冒頭（約7分）は単式簿記の実務逸話（顧問先のBSが大きくズレていた話）で、正規の簿記の必要性への導入。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"真実性の原則（テキスト②-2）\">真実性の原則（テキスト②-2）</h4><ul class=\"mm-ul\"><li>条文：「企業会計は、企業の財政状態及び経営成績に関して、真実な報告を提供するものでなければならない」</li><li>ここでいう真実は<strong>相対的真実</strong>であり、絶対的真実ではない。理由は3つ：①会計基準は時代・場所によって変わる（連結・リース基準は後から登場した）、②見積りや判断が入り込む（貸倒引当金など）、③代替的な会計処理の選択が認められている（先入先出法と平均法、定額法と定率法など）。</li><li>学習法として講師が勧めたのは「理由と結論（趣旨と結論）をセットで覚える」こと。</li></ul><h4 class=\"mm-h3\" data-sec=\"正規の簿記の原則（テキスト②-3）\">正規の簿記の原則（テキスト②-3）</h4><ul class=\"mm-ul\"><li>「正確な会計帳簿」の3要件＝<strong>網羅性・検証可能性・秩序性</strong>（覚え方「もう・け・ち」）。</li><li>通例は複式簿記で満たすが、取引の相手勘定が現金に限られるような<strong>小規模企業では単式簿記でも例外的に満たしうる</strong>。「複式簿記でなければ満たせない」は誤りになる論点。</li><li>財務諸表の作成は<strong>誘導法</strong>（仕訳→仕訳帳→総勘定元帳→財務諸表）が正規の方法。期末残高だけを拾う<strong>棚卸法</strong>は不可（貸借が合わない）。</li><li><strong>簿外資産・簿外負債は原則として存在してはならない</strong>。ただし重要性の原則の適用で生じた少額の簿外は認められる。両原則は矛盾しない：正規の簿記は取引を記録する「手段」、重要性は財務諸表作成時の「フィルター」、その結果が帳簿外になることもある、という関係。</li><li>同様に、重要性の適用で簿外資産・簿外負債があっても、<strong>貸借対照表完全性の原則には反しない</strong>（「反する」という出題は×）。ここは短答で狙われる。</li></ul><h4 class=\"mm-h3\" data-sec=\"資本取引・損益取引区分の原則（テキスト②-6）\">資本取引・損益取引区分の原則（テキスト②-6）</h4><ul class=\"mm-ul\"><li>資本取引＝株主との取引（純資産を<strong>直接</strong>増減させる。増資など、PLを通らない）。損益取引＝株主以外の第三者との取引（PLを通って純資産を<strong>間接</strong>に増減させる）。</li><li>講師の位置づけ：真実性の原則を除く配下の原則の中で<strong>最も重要</strong>。理由は、企業の活動の成果である損益取引（＝本業で汗をかいて稼いだ利益）を、株主から調達しただけの資本取引と混ぜてはいけないから。</li><li>例：増資で現金100が入る一方、株式交付費2を印刷会社に支払った場合、資本金は100、株式交付費2は損益取引（費用）として処理する。<strong>純額にして資本金98とするのは不可</strong>（企業会計原則注解2に明記され、○×でそのまま出題される）。</li><li>派生論点：<strong>資本剰余金と利益剰余金の区分</strong>。理論上は元本（資本金＋資本剰余金）は分配できず、果実（利益剰余金）のみ分配可能。しかし現実の会社法では<strong>その他資本剰余金が分配可能</strong>で理論とねじれている（平成13年改正で自己株式の取得が解禁され、元本の払戻しが可能になった）。</li><li>それでも区分が残る理由は<strong>情報提供機能</strong>：純資産100億円でも、元本99億円・果実1億円の会社と、元本1億円・果実99億円の会社では、投資家の判断がまったく違う。</li><li>注意：借入れ（現金／借入金）や土地の購入など、<strong>純資産が動かない取引は資本取引でも損益取引でもない</strong>。</li></ul><h4 class=\"mm-h3\" data-sec=\"明瞭性の原則（テキスト②-9）\">明瞭性の原則（テキスト②-9）</h4><ul class=\"mm-ul\"><li>キーワードは「<strong>必要な</strong>会計事実を明瞭に」。明瞭には相反する2方向があり、そのバランスを取る原則：<strong>詳細性</strong>（詳しく開示する）と<strong>外観性</strong>（見やすく表示する）。全部を注記すればよいわけではない。</li><li>外観性の例：損益計算書は勘定式ではなく<strong>報告式</strong>で、営業利益（本業）・経常利益・特別損益（異常なもの）の区別が読み取れる形にする。</li><li>詳細性の例：<strong>会計方針の注記</strong>は、代替的な会計処理の選択がある<strong>7項目</strong>についてのみ行う（その他有価証券の全部純資産直入法・部分純資産直入法、棚卸資産の先入先出法・平均法、減価償却の定額法・定率法など）。当たり前の処理は注記不要。</li><li>注記の記載位置は、現行の財務諸表等規則では<strong>キャッシュ・フロー計算書の次</strong>。企業会計原則注解の「貸借対照表・損益計算書の次」という記述は昭和24年当時のもので、現行制度ではあてはまらない。</li><li>注記の主な項目：<strong>会計方針</strong>、<strong>後発事象</strong>（貸借対照表日後に発生し、次期以降の財政状態・経営成績に影響する事象。注記のみの<strong>開示後発事象</strong>と、当期の財務諸表自体を修正する<strong>修正後発事象</strong>に分かれ、両者は同時に起こりうる）、<strong>追加情報</strong>（特殊な勘定科目・特殊な資産の使い方の説明）、<strong>継続企業の前提</strong>に関する注記（重要な疑義がある場合のみ、注記の最も目立つ位置＝先頭に記載）。</li></ul><h4 class=\"mm-h3\" data-sec=\"継続性の原則（テキスト②-15）\">継続性の原則（テキスト②-15）</h4><ul class=\"mm-ul\"><li>会計処理・表示は毎期継続して適用し、<strong>みだりに変更してはならない</strong>。裏を返せば、<strong>正当な理由があれば変更できる</strong>（例：在庫管理システムの導入に伴う平均法から先入先出法への変更、機械の使用実態の変化に伴う定額法から定率法への変更）。趣旨は<strong>利益操作の防止</strong>。</li><li>継続性が問題になるのは「正しい方法から別の正しい方法への変更」のみ。誤った方法への変更は認められず、誤りに気づいたら速やかに訂正する（これは継続性の原則の適用場面ではない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"保守主義の原則（テキスト②-17）\">保守主義の原則（テキスト②-17）</h4><ul class=\"mm-ul\"><li>内容は「収益は小さく・遅く計上し、費用は大きく・早く計上する」。趣旨は、利益を小さく遅くすることで分配可能利益が圧縮され、キャッシュが企業内に残り、<strong>企業の財務基盤が強固になる</strong>こと。</li><li>適用例（いずれも「2つの方法を比べて保守的な方を選ぶ」形）：<ul class=\"mm-ul\"><li>減価償却：<strong>定率法</strong>は定額法より費用を早期に大きく計上するので保守的</li><li>修繕費等：資本的支出か収益的支出か不明な場合は<strong>収益的支出</strong>として費用処理する方が保守的</li><li>その他有価証券：<strong>部分純資産直入法</strong>は評価差額（マイナス分）をPLの費用に落とすので、全部純資産直入法より保守的</li></ul></li><li>留意点：選べるのは<strong>会計基準に載っている方法同士</strong>の比較に限る。基準にない方法を自ら編み出して適用するのは「<strong>過度の保守主義</strong>」として禁止される（例：貸倒引当金を根拠なく100%積む）。あくまで真実性の原則が上位にあり、見積りの合理的な範囲の中で最も保守的な選択をするのが正しい適用。</li></ul><h4 class=\"mm-h3\" data-sec=\"単一性の原則（テキスト②-20）\">単一性の原則（テキスト②-20）</h4><ul class=\"mm-ul\"><li>株主総会提出目的・信用目的（銀行への提出）・税務目的など、目的ごとに形式は異なってよいが、<strong>実質（利益額・純資産額・売上高）は同一</strong>でなければならない。キーワードは「<strong>実質一元・形式多元</strong>」。</li><li>第1章の「一元化」（試算表は共通で、目的によって違うのは開示・注記・名称だけ）と同じ話を原則として言い直したもの。</li><li>目的ごとに別の帳簿を作る<strong>二重帳簿は禁止</strong>。銀行向けにだけ利益の大きい計算書、税務向けにだけ利益の小さい計算書を作ることは認められない。</li></ul><h4 class=\"mm-h3\" data-sec=\"重要性の原則（テキスト②-21）\">重要性の原則（テキスト②-21）</h4><ul class=\"mm-ul\"><li>2つの側面：<strong>積極的重要性</strong>（重要性の高いものは厳密に処理・表示する）と<strong>消極的重要性</strong>（重要性の乏しいものは簡便な処理・表示が認められる）。</li><li>消極面の適用例（企業会計原則注解）：消耗工具器具備品の取得時の費用処理、少額の付随費用を本体価格に算入しない処理、分割返済の定めのある債務を固定負債のまま表示すること、少額の特別損益項目を営業外損益で処理すること、過年度分の追徴税額・還付税額を当期の法人税等に含めること。</li><li>積極面の表示例：役員・親会社・子会社に対する債権は注記する（身内との取引は有利な条件で行われがちだから）。仮勘定（現金過不足など）のまま表示せず、意味を表す科目に置き換える。</li><li>他原則との関係：会計処理面では<strong>正規の簿記の原則</strong>と、表示面では<strong>明瞭性の原則</strong>と絡む。このため重要性の原則は一般原則の第一に列挙されず、注解に散りばめられる形で「7＋1」の構造になっている。</li><li>判断基準には<strong>量的重要性</strong>（金額。企業規模によって水準は異なる）と<strong>質的重要性</strong>（金額が小さくても性質上重要なもの）がある。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第2章分）\">Master English（第2章分）</h4><ul class=\"mm-ul\"><li>収録語：Fiscal Year（FY、会計年度）、Accounting Period（会計期間）、Prior Period / Current Period / Next Period（前期・当期・翌期。PriorとPreviousの使い分けは厳密に覚えなくてよい）、Beginning of the period / During the period / End of the period（期首・期中・期末）、Accounting Policies（会計方針＝「どの方法を採用するか」の決定そのもの）、Accounting Treatment（会計処理＝方針に沿った実際の計算・仕訳）、Journal Entry（仕訳。実務ではJ.E.と略す）、Recorded / Unrecorded（記帳済み・未記帳）、Bookkeeping（簿記＝記帳作業そのもの）、Notes to the Financial Statements（注記）。</li><li>注記の表記：注記全体の総称は「Notes」（複数形）だが、個別の注記を指すときは「Note 1」のように単数形でSを付けない。アニュアルレポートでは「Note 1: Summary of Significant Accounting Policies」（重要な会計方針の要約）が典型。</li><li>センテンス：「The accounting policies are consistent with those of the previous period」（会計方針は前期から継続適用されている＝継続性の原則の表現）、監査で使う「no unrecorded transactions」（未記帳の取引はない）。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>一般原則は「7＋1」のピラミッドで、真実性の原則が王様として最上位、他は並列。この構造自体が問われる。</li><li>配下の原則の中で最も大事なのは資本取引・損益取引区分の原則。株式交付費を資本金と純額処理できない点（注解2）は○×でそのまま出る。</li><li>「理由と結論をセットで覚える」学習法：真実性が相対的真実である理由3つ、継続性の趣旨＝利益操作の防止、保守主義の趣旨＝財務基盤の強化、など。</li><li>保守主義は「基準にある方法同士を比べて保守的な方を選ぶ」こと。新しい方法の開発は過度の保守主義として禁止され、真実性の原則が常に上位。</li><li>重要性の原則が一般原則の本文ではなく注解に置かれる理由（正規の簿記・明瞭性の両原則と絡むため）は、原則間の関係を問う論点として押さえる。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 一般原則の体系（②-1）</li><li>第2節 真実性の原則（②-2）</li><li>第3節 正規の簿記の原則（②-3）</li><li>第4節 資本取引・損益取引区分の原則（②-6）</li><li>第5節 明瞭性の原則（②-9）</li><li>第6節 継続性の原則（②-15）</li><li>第7節 保守主義の原則（②-17）</li><li>第8節 単一性の原則（②-20）</li><li>第9節 重要性の原則（②-21）</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 一般原則の「7＋1」の構成と、真実性の原則が最高規範であることを説明できるか</li><li class=\"mm-check\">☐ 報告面（形式）の原則3つと計算面（実質）の原則3つを分類できるか</li><li class=\"mm-check\">☐ 真実性が「相対的真実」である理由を3つ挙げられるか</li><li class=\"mm-check\">☐ 正確な会計帳簿の3要件（網羅性・検証可能性・秩序性）を言えるか</li><li class=\"mm-check\">☐ 単式簿記でも正規の簿記の原則を満たしうる場合を説明できるか</li><li class=\"mm-check\">☐ 誘導法と棚卸法の違いと、棚卸法が認められない理由を言えるか</li><li class=\"mm-check\">☐ 重要性の適用による簿外資産・簿外負債が、貸借対照表完全性の原則に反しないことを説明できるか</li><li class=\"mm-check\">☐ 資本取引と損益取引の定義（直接・間接）と、PLを通るかどうかで区別できるか</li><li class=\"mm-check\">☐ 株式交付費を資本金と相殺できない理由と根拠（注解2）を言えるか</li><li class=\"mm-check\">☐ 資本剰余金・利益剰余金の区分が残る理由（情報提供機能）を説明できるか</li><li class=\"mm-check\">☐ 明瞭性の2方向（詳細性・外観性）と、それぞれの適用例を挙げられるか</li><li class=\"mm-check\">☐ 会計方針の注記が必要なのは代替的処理の選択がある項目だけだと理解しているか</li><li class=\"mm-check\">☐ 開示後発事象と修正後発事象の違いを、例を挙げて説明できるか</li><li class=\"mm-check\">☐ 継続性の原則で変更が認められる場合（正当な理由）と、その趣旨（利益操作の防止）を言えるか</li><li class=\"mm-check\">☐ 保守主義の適用例を3つ（定率法・収益的支出・部分純資産直入法）挙げ、過度の保守主義が禁止される理由を説明できるか</li><li class=\"mm-check\">☐ 単一性の原則の「実質一元・形式多元」と、二重帳簿の禁止を説明できるか</li><li class=\"mm-check\">☐ 重要性の原則の積極面・消極面の適用例をそれぞれ挙げられるか</li><li class=\"mm-check\">☐ Master English：Accounting PoliciesとAccounting Treatmentの違い、NotesとNoteの使い分けを説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第3章（③-1 ～ ③-6あたり）重要度（テキスト表示）：短答 ☆☆☆ ／ 論文 ☆☆☆（各論点の個別表示は短答B・論文C）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>貸借対照表観の対立である<strong>静態論と動態論</strong>を、歴史の物語として理解する回。講師は「半分、歴史の授業」として進めた。</li><li>対応関係がすべて：<strong>静態論 ⇔ 棚卸法（財産目録法）⇔ 財産法</strong>、<strong>動態論 ⇔ 誘導法 ⇔ 損益法</strong>。どの方法がどの考え方に対応するかを取り違えないことが要点。</li><li>現行制度は動態論ベース（損益法＋誘導法）だが、期末の実地調査で財産法的に補完するハイブリッドである。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"静態論（テキスト③-4あたり）\">静態論（テキスト③-4あたり）</h4><ul class=\"mm-ul\"><li>時代背景：17世紀から20世紀初頭のアメリカ。知り合い10人程度で鉱山会社を作り、金（鉱石）を掘り尽くしたら山分けして解散する、という小規模企業が前提。証券市場が存在しないため、資金調達は銀行借入れのみ。継続企業の公準は成り立たない世界。</li><li>保護対象は<strong>債権者（銀行）</strong>。決算書の役割は「これだけ返済能力・財産がある」と示すことであり、貸借対照表は<strong>財産目録</strong>そのもの。BSが命で、PLへの関心は薄い。</li><li>BSに載せる項目：<strong>換金価値のあるものに限定</strong>し、評価は<strong>売却時価</strong>。負債は<strong>法的確定債務に限定</strong>（借入金のような「義務」だけ。修繕引当金は将来修繕するかどうか未定の「必要性」にすぎず、義務ではないので計上できない）。繰延資産（創立費・開業費など）は換金価値がないので計上できない。</li><li>純資産の差額（例：200）は山分けできる<strong>解体価値</strong>を表す。</li></ul><h4 class=\"mm-h3\" data-sec=\"動態論（テキスト③-4あたり）\">動態論（テキスト③-4あたり）</h4><ul class=\"mm-ul\"><li>時代背景：20世紀に入り企業は大規模化し、証券市場が整備されて世界中の投資者から資金調達できるようになった。継続企業の前提が成立する世界。</li><li>保護対象は<strong>投資者</strong>。保護の方法は、企業の<strong>収益力を表示</strong>し<strong>適正な期間損益計算</strong>を行うこと。立場はPL命となり、BSは「当期と次期の損益計算を結びつける<strong>連結環</strong>」にすぎない（講師は「ゴミ箱」と表現）。</li><li>BSの役割は、収入・支出と収益・費用の期間的なズレから生じる<strong>収支の未解決項目を収容</strong>し、次期へ繰り越すこと。未解決項目のパターンは3つ：<ol class=\"mm-ol\"><li>支出と費用のズレ：未払費用（費用が発生したが未払い）、前払金・前渡金（支出したが未費用）、商品・建物（支出したがまだ費用になっていない）</li><li>収入と収益のズレ：前受金（収入したが未収益）、未収収益・売掛金（収益を計上したが未収入）</li><li>支出と収入そのもの：貸付金（支出したが未収入＝資産）、借入金（収入したが未支出＝負債）</li><li>支出も費用計上も済んでいる「解決済み」の項目はBSに載らない。なお、現金（支払手段）と資本金（元手）は未解決項目ではないが、別の理由でBSに載る。</li></ol></li><li>計上項目の考え方：<strong>期間損益計算を適正に行う上で必要な項目はBSに計上してよい</strong>。したがって静態論で否定された繰延資産（例：株式交付費15を支出し、効果が3年なら毎年5ずつ費用化し、残り10をBSに載せる）や、債務性のない引当金（費用である引当金繰入額を計上する以上、相手勘定としてBSに立つ）も計上が認められる。</li><li>資産の評価：動態論では資産を2つに分ける。<strong>貨幣性資産</strong>（将来キャッシュになるもの。現金・売掛金など）は<strong>回収可能額</strong>で評価する（売掛金が90しか回収できないなら、売上も90で計上するのが適正な期間損益計算になる）。<strong>費用性資産</strong>（将来費用になるもの。棚卸資産・建物など）は<strong>取得原価</strong>で評価する（時価評価すると将来の費用が主観的になり、収益力の表示の客観性が保てないため）。</li></ul><h4 class=\"mm-h3\" data-sec=\"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）\">貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）</h4><ul class=\"mm-ul\"><li><strong>棚卸法（財産目録法）</strong>：決算日に実地調査を行い財産目録を作成し、それに基づいてBSを作る方法。静態論に対応。資産・負債は物理的に識別可能なもの・法律上の債権債務に限られ、繰延資産や債務性のない引当金は計上できない。BSはPLと独立に作成できる。</li><li><strong>誘導法</strong>：帳簿記録を基礎に、損益計算に算入されなかった項目を集めてBSを作る方法。動態論に対応。繰延資産・引当金も計上でき、BS作成の過程でPLの作成も可能になる。</li><li><strong>財産法</strong>：期首純資産と期末純資産（実地調査ベース）の比較で期間利益を算定する方法（BSによる利益計算）。実在するものを基礎にできる長所があるが、差額でしかないため<strong>利益の発生原因が分からない</strong>短所がある（本業で稼いだ50なのか営業外の50なのか区別できない）。</li><li><strong>損益法</strong>：帳簿記録に基づき、収益から費用を差し引いて期間利益を算定する方法（PLによる利益計算）。利益の発生原因を明らかにできる長所があるが、実地調査を前提としないため、記録に残らない損失を捉えられない短所がある。</li><li><strong>現行制度の取扱い</strong>：基本は損益法でPLを作るが、期末に実地調査をして記録の不備を補う。典型例が<strong>棚卸減耗損</strong>：帳簿上の期末在庫100に対し実地調査で80しかなければ、差額20（万引き等で消えた分）を損失として補完する。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第3章分）\">Master English（第3章分）</h4><ul class=\"mm-ul\"><li>基本語：Balance Sheet（貸借対照表）、Assets（資産）、Liabilities（負債）、Net Assets（純資産＝資産と負債の差額）、Income Statement / Profit and Loss Statement（損益計算書）。</li><li>収益・費用・利益：Income（収益の総称）の中に Revenue（収益）と Gains（利得＝たまたまの儲け）。Expenses（費用の総称）の中に Ordinary Expenses（通常の費用）と Losses（損失。Extraordinary Loss＝特別損失）。利益は Profit、PL表示では Net Income ともいう。</li><li>決算整理まわり：Trial Balance（残高試算表。Trial＝お試しにバランスさせたもの）、Unadjusted Trial Balance（整理前残高試算表。Pre-closing Trial Balance とも）、Adjusting Entries（決算整理仕訳。丁寧には Journal Entries に Closing Adjustments を加えた表現）、Adjusted Trial Balance（整理後残高試算表。Post-closing とも）。</li><li>理論用語：Static Accounting Theory（静態論）／ Dynamic Accounting Theory（動態論）、Asset and Liability Method（財産法＝BSで利益計算）／ Profit and Loss Method（損益法＝PLで利益計算）、Periodic Inventory Method（棚卸法＝期末に実地調査）／ Perpetual Inventory Method（誘導法＝絶え間なく帳簿記録）。</li><li>センテンス：IFRSにおける Income（収益）の定義 —「資産の増加または負債の減少であって、純資産の増加をもたらすもの。ただし、資本参加者（Equity Participants）からの拠出（Contributions）によるものを除く」。増資で純資産が増えても収益にはならない点がポイント。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>静態論と動態論は「赤と青の対比」で心に残すこと：保護対象（債権者か投資者か）、命になる計算書（BSかPLか）、計上できる項目、評価基準がすべて対で反転する。</li><li>静態論での引当金否定は「義務か必要性か」の区別で理解する（借入金＝義務、修繕引当金＝必要性）。</li><li>動態論のBSは連結環＝収支の未解決項目の収容器。未解決項目の3パターンの図（支出×費用、収入×収益、支出×収入）で資産・負債の載り方を押さえる。</li><li>現行制度は「基本は損益法、実地調査で補完」のハイブリッドであり、棚卸減耗損がその具体例。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 貸借対照表・損益計算書総論（③-1）<ul class=\"mm-ul\"><li>1．期間利益の算定方法（財産法と損益法、現行制度における取扱い）</li><li>2．貸借対照表の作成方法（棚卸法と誘導法）</li><li>3．静態論と動態論</li></ul></li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 静態論と動態論の対応表（棚卸法・財産法／誘導法・損益法）を正確に言えるか</li><li class=\"mm-check\">☐ 静態論の時代背景（小規模企業・銀行借入れのみ・解散前提）と保護対象（債権者）を説明できるか</li><li class=\"mm-check\">☐ 静態論で繰延資産と修繕引当金が計上できない理由をそれぞれ言えるか</li><li class=\"mm-check\">☐ 「義務」と「必要性」の区別で、法的確定債務のみが負債になることを説明できるか</li><li class=\"mm-check\">☐ 静態論の資産評価が売却時価であり、純資産差額が解体価値を表すことを言えるか</li><li class=\"mm-check\">☐ 動態論でBSが「連結環」と呼ばれる理由を説明できるか</li><li class=\"mm-check\">☐ 収支の未解決項目の3パターンと、それぞれの具体例（未払費用・前受金・貸付金など）を挙げられるか</li><li class=\"mm-check\">☐ 動態論で繰延資産・債務性のない引当金の計上が認められる理由を言えるか</li><li class=\"mm-check\">☐ 貨幣性資産と費用性資産の区別と、それぞれの評価方法（回収可能額・取得原価）を説明できるか</li><li class=\"mm-check\">☐ 財産法の長所・短所（発生原因が分からない）と損益法の長所・短所を対で言えるか</li><li class=\"mm-check\">☐ 現行制度が損益法を基本としつつ実地調査で補完する理由を、棚卸減耗損の例で説明できるか</li><li class=\"mm-check\">☐ Master English：Periodic Inventory MethodとPerpetual Inventory Methodの違い、Incomeの定義文の要点を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第4章（④-1 ～ ④-5）重要度（テキスト表示）：短答 ★☆☆ ／ 論文 ★☆☆（各論点の個別表示は短答B・論文B）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>利益の捉え方の2つのアプローチを学ぶ回。講義は歴史（第2節）から入り、その後に定義と比較（第1節）を扱った。</li><li>最重要の整理：<strong>静態論と動態論の区別は「貸借対照表観」の違い</strong>であるのに対し、<strong>収益費用アプローチと資産負債アプローチの区別は「利益の捉え方（連携利益観）」の違い</strong>であり、<strong>どちらも動態論の中の話</strong>。資産負債アプローチが台頭しても、BS命・継続企業×の静態論に戻ったわけではない（よくある誤解として講師が明示）。</li><li>わが国の現行制度は両アプローチの<strong>併用（ハイブリッド）</strong>であり、概念フレームワークも両者は相互補完的という立場。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"歴史と各アプローチの関係（テキスト④-5）\">歴史と各アプローチの関係（テキスト④-5）</h4><ul class=\"mm-ul\"><li>1949年（昭和24年）に企業会計原則が成立。それ以前は静態論（BS命・財産計算目的）の時代。以後は動態論（PL命・損益計算目的）の時代に入り、利益計算は<strong>収益費用アプローチ</strong>（収益－費用）が主流となった。</li><li>1996年の金融ビッグバン（日本の証券市場に世界の資金を呼び込む改革）を受け、1999年以降に<strong>会計ビッグバン</strong>：研究開発費・連結・キャッシュ・フロー・税効果など多数の個別基準が誕生した。</li><li>IFRS（国際財務報告基準）は<strong>資産負債アプローチ</strong>を採る。世界の投資家を呼び込むには日本の基準にもその考え方を取り入れる必要があり、資産負債アプローチ的な基準が増えていった。2007年の東京合意でコンバージェンス（国際的収斂）が加速。</li><li>伝統的な日本基準は損益計算書重視（収益費用アプローチと整合）、IFRSは貸借対照表重視（資産負債アプローチと整合）。資産負債アプローチ台頭の例：税効果会計の資産負債法、研究開発費の一括費用化、包括利益の算定。ただし収益費用アプローチが消えたわけではなく、その適用範囲が徐々に狭まっている、というのが現状。</li></ul><h4 class=\"mm-h3\" data-sec=\"2つのアプローチの定義と比較（テキスト④-1）\">2つのアプローチの定義と比較（テキスト④-1）</h4><ul class=\"mm-ul\"><li><strong>収益費用アプローチ</strong>：一期間の企業活動の成果としての収益と、そのために費やされた努力としての費用との差額を利益と捉える。重視するのは収益と費用の定義・認識・測定と、<strong>費用収益対応の原則</strong>に基づく適切な対応関係（例：売上高と売上原価の対応）。利益は実現利益＝<strong>当期純利益</strong>となり、未実現利益は排除される。BSは適正な期間損益計算のために収支の未解決項目を収容する場所にすぎず、計上項目の資産性・負債性は問われない（修繕引当金のような項目も計上できる）。資産は「将来費用（繰延費用）」、負債は「将来収益（繰延収益）」と捉えられる。</li><li><strong>資産負債アプローチ</strong>：資産と負債の差額である純資産の一期間における変動額（資本取引を除く）を利益と捉える。重視するのは資産と負債の定義・認識・測定。資産の定義＝<strong>経済的資源</strong>（将来キャッシュを生み出すもの）、負債の定義＝<strong>経済的資源を引き渡す義務</strong>（いずれも概念フレームワーク2004で定義）。利益は<strong>包括利益</strong>となり、収益は資産の増加・負債の減少から、費用は資産の減少・負債の増加から導かれる。</li><li>利益計算方法の対応：収益費用アプローチ＝損益法（期間収益－期間費用）、資産負債アプローチ＝財産法（期末純資産－期首純資産）。第3章の分類とつながる。</li></ul><h4 class=\"mm-h3\" data-sec=\"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）\">貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）</h4><ul class=\"mm-ul\"><li><strong>クリーン・サープラス関係</strong>とは、PLで算定される利益と、BSの純資産の変動額（資本取引を除く）が一致する状態（サープラス＝剰余金が「きれい」に連携している状態）。レシートで計算した儲けと財布の中身の増減が一致して初めて気持ち悪くない、という例えで説明された。一致しなければ会計情報に信頼性を付与できない。</li><li>数字例：収益1,200－費用700＝当期純利益500（収益費用アプローチ）。一方、純資産の変動は当期純利益500にその他有価証券評価差額金の増減100が加わり600（資産負債アプローチ）。両アプローチを併用すると（その他有価証券を時価評価しつつ、PLの利益は純利益に維持する現行制度のように）<strong>ギャップ（非連携）</strong>が生じる。</li><li>ギャップの解消＝連携の取り方は2通り：<ol class=\"mm-ol\"><li><strong>純利益と株主資本のクリーン・サープラス関係</strong>：純資産のうち株主資本（資本金・資本剰余金・利益剰余金）の変動だけを取り出せば、評価・換算差額等が除かれて当期純利益と一致する。<strong>日本基準が重視</strong>する形（日本型・変形型と呼ばれる）。</li><li><strong>包括利益と純資産のクリーン・サープラス関係</strong>：PLの末尾を当期純利益＋その他の包括利益＝<strong>包括利益</strong>とすれば、純資産全体の変動と一致する。<strong>IFRSが重視</strong>する形。</li></ol></li><li>大原則：いずれか1つのアプローチが貫かれている限り、連携は保たれる。現行制度には上記2つのクリーン・サープラス関係が併存している。</li></ul><h4 class=\"mm-h3\" data-sec=\"各アプローチの具体例（テキスト④-4）\">各アプローチの具体例（テキスト④-4）</h4><ul class=\"mm-ul\"><li><strong>修繕引当金</strong>：収益費用アプローチでは計上する。修繕費そのものは将来発生するが、その<strong>原因（当期に機械を使ったこと）は当期にある</strong>ので、当期の収益と対応させるため当期に費用計上し、相手勘定として引当金をBSに立てる。資産負債アプローチでは計上しない。修繕は自らの意思で回避できる「必要性」にすぎず、第三者へ経済的資源を引き渡す「義務」が生じていないため、負債の定義を満たさない（第3章の静態論の説明と同じ理屈）。</li><li><strong>その他有価証券の評価</strong>：収益費用アプローチでは<strong>原価評価</strong>。期末に保有しているだけで時価評価して評価益を計上するのは<strong>未実現利益</strong>であり認められない（売却益はよいが評価益はダメ）。資産負債アプローチでは<strong>時価評価</strong>。資産を適正な額（将来キャッシュを生む経済的資源の額）でBSに載せるため。</li><li><strong>繰延ヘッジ損益</strong>：為替差損益などをBSに繰り延べる項目。収益費用アプローチでは、ヘッジ対象の損益とヘッジ手段の損益を同一期間に対応させるため繰延べが認められる。資産負債アプローチでは、経済的資源でも引渡義務でもないため資産・負債への計上は否定される。現行制度はハイブリッドなので繰延ヘッジもその他有価証券の時価評価も採用されている（詳細は後の回）。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第4章分）\">Master English（第4章分）</h4><ul class=\"mm-ul\"><li>IFRS＝International Financial Reporting Standards（国際財務報告基準）。IAS＝International Accounting Standards は1970年代～2000年代初頭の旧基準群（IAS 1号・16号・38号など今も有効なものがある）。厳密には新基準（IFRS各号）＋旧基準（IAS）＋解釈指針の全体を指してIFRSと呼ぶ。</li><li>Asset and Liability View（資産負債アプローチ）／ Revenue and Expense View（収益費用アプローチ）。View＝「観（見方）」の意味で、日本語ではアプローチと訳される。</li><li>Clean Surplus Relationship（クリーン・サープラス関係）。</li><li>センテンス：連結財務諸表の注記文（\"The consolidated financial statements have been prepared in accordance with IFRSs, including IASs…\" のように、IFRSに小文字のsが付くことが多い）、「Income is derived from changes in assets and liabilities」（利益は資産と負債の変動から導かれる＝資産負債アプローチの説明文）、クリーン・サープラス関係の定義文（\"Under the clean surplus relationship, changes in equity during a period are explained by profit or loss and transactions with equity participants\"＝純資産の変動は、損益と、増資・配当などの資本参加者との取引で説明できる）。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>静態論・動態論（貸借対照表観）と2つのアプローチ（利益の捉え方）の階層を取り違えないこと。どちらも動態論の中の話であり、資産負債アプローチの台頭は静態論への回帰ではない。</li><li>クリーン・サープラス関係は数字例（純利益500 vs 純資産変動600）で理解する。日本＝純利益と株主資本の連携、IFRS＝包括利益と純資産の連携、という対比も押さえる。</li><li>具体例の結論は理由とセットで：修繕引当金（対応の原則 vs 義務の不存在）、その他有価証券（未実現利益の排除 vs 適正な資産額）。</li><li>わが国は併用（ハイブリッド）。今後の各論の講義でも「この基準はどちらのアプローチ的か」が繰り返し話題になる。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 利益の捉え方（④-1）：収益費用アプローチ／資産負債アプローチ／BSとPLの連携と各アプローチ／各アプローチの具体例</li><li>第2節 わが国の財務会計の歴史と各アプローチとの関係性（④-5）：日本基準とIFRSの特徴／時代の変遷と各アプローチ</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 静態論・動態論の区別（貸借対照表観）と2アプローチの区別（利益の捉え方）が別の階層であることを説明できるか</li><li class=\"mm-check\">☐ 収益費用アプローチの定義と、利益が当期純利益（実現利益）になる理由を言えるか</li><li class=\"mm-check\">☐ 費用収益対応の原則の意味を、売上高と売上原価の例で説明できるか</li><li class=\"mm-check\">☐ 資産負債アプローチの定義と、資産・負債の定義（経済的資源・引渡義務）を言えるか</li><li class=\"mm-check\">☐ 資産負債アプローチの利益が包括利益になる理由（評価・換算差額等の変動も含む）を説明できるか</li><li class=\"mm-check\">☐ クリーン・サープラス関係の意味と、それが崩れる（ギャップが生じる）場合を数字例で説明できるか</li><li class=\"mm-check\">☐ 2つのクリーン・サープラス関係（純利益と株主資本／包括利益と純資産）と、日本基準・IFRSのどちらが重視するかを言えるか</li><li class=\"mm-check\">☐ 修繕引当金について、両アプローチの結論と理由を対で説明できるか</li><li class=\"mm-check\">☐ その他有価証券について、両アプローチの結論（原価評価／時価評価）と理由を対で説明できるか</li><li class=\"mm-check\">☐ 繰延ヘッジ損益について、両アプローチの結論と理由を対で説明できるか</li><li class=\"mm-check\">☐ 年表（1949企業会計原則・1996金融ビッグバン・1999会計ビッグバン・2007東京合意）と各アプローチの関係を説明できるか</li><li class=\"mm-check\">☐ わが国で両アプローチが併用され、相互補完的とされることを、具体的な基準の例とともに言えるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第5章（⑤-1 ～ ⑤-19あたり）重要度（テキスト表示）：短答 ☆☆☆ ／ 論文 ☆☆☆（個別論点では一致の原則が短答A、実現主義・発生主義会計の構造・当期業績主義/包括主義などが短答B）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>テーマは「収益と費用を、いつ（認識）・いくらで（測定）損益計算書に計上するか」。</li><li>講義の進め方は独特で、まず第1章の2つの機能（利害調整機能・情報提供機能）から「利益に求められる性質と要件」の表を作り、その物差しで現金主義・発生主義・実現主義を採点していく流れ。前半（5_1）が認識基準の検討、後半（5_2）が測定基準・表示・当期業績主義/包括主義。</li><li>結論の骨格：<strong>費用は発生主義で認識し、収益は実現主義で認識する</strong>（企業会計原則における発生主義会計）。測定は<strong>収支額基準</strong>。両者のタイミングのズレは<strong>費用収益対応の原則</strong>で調整する。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前提：利益の特質と要件（テキスト⑤-2）\">前提：利益の特質と要件（テキスト⑤-2）</h4><ul class=\"mm-ul\"><li>利害調整機能を果たすには、利益が<strong>分配可能利益</strong>の性質を持つ必要がある（テキストのいう「分配可能性」）。情報提供機能を果たすには、利益が<strong>業績表示利益</strong>の性質を持つ必要がある（テキストのいう「尺度性」）。</li><li>分配可能利益たりうる要件は3つ：<strong>客観性</strong>（誰が計算しても同じ金額になる。恣意性が入らない）、<strong>確実性</strong>（一度計上した利益が後から取り消されない）、<strong>貨幣的裏付け</strong>（利益額に見合う現金が会社の中にある。配当は現金で払うため）。このうち貨幣的裏付けが分配可能利益固有の要件。</li><li>業績表示利益たりうる要件も3つ：客観性・確実性（共通）に、<strong>経営成績の適時表示</strong>（タイムリーに業績を表すこと）が固有の要件として加わる。</li><li>以後の認識基準の検討は、すべてこの「客観・確実・貨幣・適時」の物差しで行われる。</li></ul><h4 class=\"mm-h3\" data-sec=\"認識基準の検討（1）：現金主義（テキスト⑤-4）\">認識基準の検討（1）：現金主義（テキスト⑤-4）</h4><ul class=\"mm-ul\"><li>現金主義：収益は現金収入の時点、費用は現金支出の時点で認識する。客観性・確実性・貨幣的裏付けはすべて満たす（分配可能利益の観点では○）。</li><li>しかし<strong>適時性を満たさない</strong>ため不採用。理由は信用取引の存在：売上は現金入金より前に売掛金が発生した時点で、仕入は現金支出より前に買掛金が発生した時点で認識しなければタイムリーでない。さらに費用については、減価償却費のように現金支出を伴わない費用もあり、現金支出を求めること自体が成り立たない。</li></ul><h4 class=\"mm-h3\" data-sec=\"認識基準の検討（2）：発生主義（テキスト⑤-5～⑤-6）\">認識基準の検討（2）：発生主義（テキスト⑤-5～⑤-6）</h4><ul class=\"mm-ul\"><li>発生主義：価値増減の発生に基づいて認識する。費用については、価値減少の発生時点で認識でき、適時性も含め全要件を満たすので<strong>費用は発生主義でよい</strong>。</li><li>一方、収益を発生主義で認識すると、製造・工事の進捗に応じて販売前に収益を計上することになり、進捗度の見積りに<strong>客観性・確実性を欠き、未実現利益が計上されてしまう</strong>。よって収益は発生主義ではダメ、というのが原則。</li><li>例外的に発生主義で収益認識が認められるものが2つある：<ol class=\"mm-ol\"><li><strong>工事</strong>（工事進行基準）：原価総額と当期発生原価から進捗率が客観的に測れる（例：請負金額10億円・原価総額8億円・1年目の発生原価2億円なら進捗率25％、売上2.5億円を計上）。契約上、途中キャンセルができないのが通常で確実性もある。</li><li><strong>未収収益</strong>（家賃収入などの継続的役務提供契約）：契約で金額が決まっており、時の経過に従って確実に収益が発生する。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）\">認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）</h4><ul class=\"mm-ul\"><li><strong>実現主義の2要件</strong>：①企業外部の第三者に対して財貨または用役を提供したこと、②その対価として現金または現金等価物（売掛金など）を受領したこと。この2つを満たした時点で収益を認識する。一般に資産の売却時点が該当する。</li><li>商品売買については客観性・確実性・貨幣的裏付けを満たし、適時性も（発生主義ほどではないが）満たす。講師曰く、適時性は発生主義が「20丸」なら実現主義は「10丸」程度で、短所というほどではない、というのがテキストの相対評価の読み方。</li><li>認識基準の最終結論を機能別に見ると：現金主義は分配可能○・業績表示×、発生主義は分配可能×・業績表示○、実現主義は分配可能○・業績表示○。</li></ul><h4 class=\"mm-h3\" data-sec=\"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）\">企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）</h4><ul class=\"mm-ul\"><li>ここまでの結論「費用は発生主義、収益は実現主義」の組合せを、<strong>企業会計原則における発生主義会計</strong>と呼ぶ。通常の発生主義会計（収益も費用も発生主義で認識）とは別物なので、言葉を混同しないこと。</li><li>根拠は企業会計原則 第二 損益計算書原則1のA：「すべての費用及び収益は、その支出及び収入に基づいて計上し（＝収支額基準）、その発生した期間に正しく割当てられるように処理しなければならない（＝発生主義）。ただし、未実現収益は、原則として、当期の損益計算に計上してはならない（＝収益は実現主義）」。</li></ul><h4 class=\"mm-h3\" data-sec=\"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）\">費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）</h4><ul class=\"mm-ul\"><li>費用（発生主義）と収益（実現主義）では認識タイミングがズレる。このズレを調整するのが<strong>費用収益対応の原則</strong>。</li><li>パン工場の例：材料1,000を投入（価値減少が発生＝<strong>発生費用</strong>1,000）、製品800が焼き上がり、そのうち原価700分が1,200で売れた（実現主義で<strong>期間収益</strong>1,200を認識）。このとき発生費用1,000の中から期間収益1,200に対応する700だけを選び出して<strong>期間費用</strong>とし、期間利益500（＝当期純利益）を算定する。「選び出す」手続きの実物が、決算整理の仕入／繰入・繰越（しーくりくりしー）の仕訳による売上原価の算定である。</li><li>対応には2形態ある：<strong>個別的対応</strong>（商品を媒介にした対応。売上高と売上原価）と、<strong>期間的対応</strong>（商品と対応付けできない広告宣伝費などの費用を、一会計期間を媒介にして収益と対応させる）。</li><li>費用収益対応の原則の<strong>実質的意義</strong>は上記の対応付けそのもの（重要）。<strong>形式的意義</strong>は、PL表示上で対応する項目を近い位置に表示すること（重要度は低い）。</li></ul><h4 class=\"mm-h3\" data-sec=\"補足：経過勘定の流動・固定分類（テキスト⑤-12）\">補足：経過勘定の流動・固定分類（テキスト⑤-12）</h4><ul class=\"mm-ul\"><li>経過勘定4項目（前払費用・未払費用・未収収益・前受収益）のうち、<strong>1年基準による流動・固定の分類があるのは前払費用だけ</strong>。他の3つは常時流動項目として表示する（財務諸表等規則）。</li><li>なお、為替予約で出てくる「長期前受収益」は経過勘定ではないので、この話の例外ではない。</li></ul><h4 class=\"mm-h3\" data-sec=\"測定基準：収支額基準（テキスト⑤-7）\">測定基準：収支額基準（テキスト⑤-7）</h4><ul class=\"mm-ul\"><li>測定（いくらで計上するか）については<strong>収支額基準</strong>：収益・費用の金額決定の基礎を収入額・支出額（現金収支の額）に求める。根拠は損益計算書原則1のAの「支出及び収入に基づいて計上し」。</li><li>収支額には現在の収支だけでなく過去・将来の収支も含まれる（前受金の過去の収入額、掛売上の将来の収入額、掛仕入の将来の支出額など）。実際に企業へ流入・流出する金額で測るため客観性が確保され、測定値に信頼性が付与できる。講師の物差しでは、分配可能・業績表示の両面で○。</li><li><strong>一致の原則</strong>（テキストでは短答A）：企業の全存続期間の利益である<strong>全体利益</strong>（総収入－総支出、現金収支で測定）と、各期の<strong>期間利益の合計額</strong>は一致するという原則。収支額基準で収益・費用を測定するからこそ、この一致が成り立つ。</li></ul><h4 class=\"mm-h3\" data-sec=\"収益認識の考え方の変遷と「提供」の時点（テキスト⑤-10～⑤-11）\">収益認識の考え方の変遷と「提供」の時点（テキスト⑤-10～⑤-11）</h4><ul class=\"mm-ul\"><li>最近できた<strong>収益認識に関する会計基準</strong>は、実現主義を否定したものではなく、実現主義を引き継ぎつつ認識をより緻密にしたもの。実現主義という概念自体は生き続けている（詳細は後の各論で扱う）。</li><li>実現の2要件の「提供」がいつの時点かには、<strong>出荷基準</strong>（トラックに積んだ日）、<strong>引渡基準（着荷基準）</strong>（相手方に届いた日）、<strong>検収基準</strong>（相手方の検収が終わった日）の考え方がある。講師の紹介では、新基準は最も確実で取り消されにくい検収基準を望ましいとしている。</li></ul><h4 class=\"mm-h3\" data-sec=\"内部利益と原価差額（テキスト⑤-13）\">内部利益と原価差額（テキスト⑤-13）</h4><ul class=\"mm-ul\"><li><strong>内部利益</strong>：本店が原価100の商品を支店へ150で販売したときの利益50のような、企業内部の取引で生じた利益は、外部との取引で得たものではないので<strong>除去しなければならない</strong>。</li><li>ただし、負荷利益率などによる合理的な概算での除去も認められる。</li><li>対比論点：<strong>原価差額</strong>（予定振替額と実際原価の差額）は内部利益ではないので、売上原価に賦課して消去しては<strong>いけない</strong>。内部利益の除去と混同しないこと。</li></ul><h4 class=\"mm-h3\" data-sec=\"損益計算書の表示（テキスト⑤-18～⑤-19）\">損益計算書の表示（テキスト⑤-18～⑤-19）</h4><ul class=\"mm-ul\"><li>表示の細目：売上高は2種類以上の事業を営む場合は事業の種類別に区分する。製品売上高と商品売上高は分けて表示する。関係会社に対する売上高は、取引条件が有利・不利になりうるため注記する。少額で経常的に発生する特別損益項目は営業外損益で処理できる（第2章の重要性の原則の適用例と接続）。</li><li><strong>損益計算書原則（PL原則）3つ</strong>（一般原則をPLに適用したもの。パッと出るようにしておく）：<ol class=\"mm-ol\"><li><strong>総額主義の原則</strong>（損益計算書原則1のB）：収益と費用を相殺して純額表示してはならない。純額にすると取引の規模が分からなくなる（売上150・売上原価100なら、利益50だけではなく両方を表示する）。</li><li><strong>費用収益の対応表示</strong>（同1のC）：対応する収益と費用（売上高と売上原価・販売費など本業のもの同士）を近い位置に表示する。</li><li><strong>区分表示の原則</strong>（同2）：営業損益・営業外損益・特別損益の3区分を設ける。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"当期業績主義と包括主義（テキスト⑤-3）\">当期業績主義と包括主義（テキスト⑤-3）</h4><ul class=\"mm-ul\"><li><strong>当期業績主義</strong>：PLに明示すべき経営成績は、企業の主たる営業活動とこれに付随する活動から継続的・反復的に発生する経常損益のみだとする考え方。特別損益項目は載せない。重視する利益の特質は尺度性（業績表示利益）で、正常的・短期的な収益力を表す。</li><li>昔の日本のPLは当期業績主義で、経常利益が末尾だった。特別損益は経営者が「これは異常だ」と選んで簿外にできたため、都合の悪いものを外す<strong>利益操作の恐れ</strong>があるのが最大の欠点。もう1つの欠点は、特別損益を除く分だけ<strong>一致の原則が成り立たない</strong>こと（全体利益はキャッシュベースで変わらないのに、期間利益の合計だけが小さくなり、各期PLへの信頼性が揺らぐ）。</li><li><strong>包括主義</strong>：一期間に生じたすべての収益・費用（特別損益を含む）の差額で純利益を表す考え方。重視する特質は分配可能性（分配可能利益）で、平均的・長期的な収益力を表す。すべての項目を載せるので利益操作の余地がなく、一致の原則も成り立つ。</li><li><strong>現行制度は包括主義</strong>。ただし経常利益も併せて表示するので、業績表示利益（経常利益）と分配可能利益（当期純利益）の<strong>2種類の利益を同時に開示できる</strong>のが現行制度の落としどころ。企業会計原則（損益計算書原則）は「経常利益を表示し、これに特別損益を加減して当期純利益を表示する」と定めており、包括主義を採りながら従来の当期業績主義的な実務にも配慮した形になっている。なおIFRSには経常利益という区分自体がない。</li></ul><h4 class=\"mm-h3\" data-sec=\"収益・費用の分類（テキスト⑤-1）\">収益・費用の分類（テキスト⑤-1）</h4><ul class=\"mm-ul\"><li>収益・費用は、①経常的に発生するか否か、②営業活動に関連するか否か、で分類できる。狭義では収益・費用は経常的なものに限られ、非経常的なものは利得・損失と呼ばれる。企業会計原則は「収益－費用＝経常利益」の形を採っているので、<strong>企業会計原則の収益・費用は狭義</strong>の概念である。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第5章分）\">Master English（第5章分）</h4><ul class=\"mm-ul\"><li>Cash Basis（現金主義）／ Accrual Basis（発生主義）／ Realization Basis（実現主義）。後ろに Accounting を付けて Cash Basis Accounting のように使う。実現主義は \"Revenue is recognized when it is realized\" や Revenue Recognition Principle（収益認識原則）とも表現される。</li><li>収支額基準にぴったりの英単語はなく、直訳は Cash Receipts and Payments Basis。実務では単に Cash Basis と言うことが多く、<strong>recognized と言えば現金主義（いつの話）、measured と言えば収支額基準（いくらの話）</strong>と文脈で読み分ける。</li><li>Matching Principle / Matching Concept（一致の原則）、Principle of Matching Expenses with Revenues（費用収益対応の原則。Expenses の代わりに Costs を使う言い方もあり、文脈次第で単に Matching Principle とも）。</li><li>Direct Matching（個別的対応）／ Indirect Matching（期間的対応）。</li><li>Incurred Cost（発生費用）／ Period Cost（期間費用）。両者をBSの面から見た未払費用は Accrued Expenses。</li><li>PL原則の英語：Principle of Gross Presentation（総額主義。Gross⇔Net）、Principle of Matching in Presentation（費用収益対応表示）、Principle of Classification（区分表示）。</li><li>センテンス：\"Under the revenue recognition principle (realization basis), revenue is not recognized at the time cash is received, but when the earning process is completed.\"（収益は現金を受け取った時ではなく、収益獲得過程が完了した時に認識する）、\"Under the principle of gross presentation, revenues and expenses are presented on a gross basis without offsetting.\"（総額主義のもとでは、収益と費用は相殺せず総額で表示する）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>この章は「客観性・確実性・貨幣的裏付け・適時表示」の物差しで全ての基準を採点する構造で理解する。各基準の長所・短所は、この要件のどこを満たしどこを満たさないかで説明できる。</li><li>「企業会計原則における発生主義会計」は通常の発生主義会計とは別物（費用＝発生主義、収益＝実現主義）。この区別を取り違えないこと。</li><li>費用収益対応の原則は、発生費用から期間費用を「選び出す」仕組みとして、しーくりくりしーの仕訳と結びつけて理解する。</li><li>PL原則3つ（総額主義・対応表示・区分表示）は即答できるようにする。</li><li>当期業績主義の欠点は2つ（利益操作の恐れ、一致の原則が成り立たない）。現行の包括主義は経常利益も残すことで2種類の利益を開示している点までセットで押さえる。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 収益と費用（⑤-1）</li><li>第2節 利益の特質及び当期業績主義/包括主義（⑤-2）</li><li>第3節 現金主義会計と発生主義会計（収益・費用の認識基準）（⑤-4）</li><li>第4節 収益・費用の測定基準（⑤-7）</li><li>第5節 収益の認識基準（⑤-8）</li><li>第6節 費用の認識基準（⑤-14）</li><li>第7節 損益計算書の各項目とその表示（⑤-18）</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 分配可能利益の要件3つ（客観性・確実性・貨幣的裏付け）と、業績表示利益の要件3つ（客観性・確実性・適時表示）を言えるか</li><li class=\"mm-check\">☐ 現金主義が不採用の理由を、信用取引と減価償却費の例で説明できるか</li><li class=\"mm-check\">☐ 発生主義で費用はよいが収益はダメな理由（未実現利益）を説明できるか</li><li class=\"mm-check\">☐ 発生主義で収益認識が例外的に認められる2つ（工事・未収収益）と、その理由を言えるか</li><li class=\"mm-check\">☐ 実現主義の2要件を正確に言えるか</li><li class=\"mm-check\">☐ 「企業会計原則における発生主義会計」と通常の発生主義会計の違いを説明できるか</li><li class=\"mm-check\">☐ 損益計算書原則1のAの文章と、そこから読み取れる3つの基準（収支額基準・発生主義・実現主義）を言えるか</li><li class=\"mm-check\">☐ 発生費用と期間費用の違いを、パン工場の数字例（1,000・700・1,200・500）で説明できるか</li><li class=\"mm-check\">☐ 個別的対応と期間的対応の違いを、例を挙げて説明できるか</li><li class=\"mm-check\">☐ 経過勘定のうち前払費用だけに流動・固定分類があることを言えるか</li><li class=\"mm-check\">☐ 収支額基準の意味（過去・将来の収支を含む）と、一致の原則の内容を説明できるか</li><li class=\"mm-check\">☐ 内部利益は除去するが原価差額は売上原価に賦課して消してはいけない、という対比を説明できるか</li><li class=\"mm-check\">☐ PL原則3つ（総額主義・対応表示・区分表示）を即答できるか</li><li class=\"mm-check\">☐ 当期業績主義と包括主義の違い（載せる範囲・重視する特質・収益力の性格）を説明できるか</li><li class=\"mm-check\">☐ 当期業績主義の欠点2つ（利益操作・一致の原則不成立）を言えるか</li><li class=\"mm-check\">☐ 現行制度が包括主義でありながら経常利益も表示する理由（2種類の利益の開示）を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第6章（⑥-1 ～ ⑥-5）重要度（テキスト表示）：短答 ★☆☆ ／ 論文 ☆☆☆（各論点はいずれも短答B・論文C）講義構成：6_1 単独パート（48:51、冒頭約9分は受講生交流会の案内、末尾にMaster English）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>テーマは「貸借対照表（BS）をどう作るか」。第5章のPL原則3つに対応する<strong>BS原則3つ</strong>を入り口に、区分表示の中身（資産の部・負債の部の内訳）と、流動・固定分類の2段階ルール（正常営業循環基準→一年基準）、さらにその例外4つと、科目の配列（流動性配列法）までを一気に扱う。</li><li>講師が「今日一番大事」と明言したのはテキスト⑥-3（流動・固定分類の全体図）。計算（財計第1章の分類問題）にも直接関わるので、ステップ0〜2と例外4つの図をそのまま再現できるようにすることがこの回のゴール。</li><li>繰延資産は「財産価値がないため両基準の適用外」という位置づけで先取りして触れる（本格的な取扱いは第9章）。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"BS原則3つ（テキスト⑥-1）\">BS原則3つ（テキスト⑥-1）</h4><p class=\"mm-p\">BSを作るときの3原則は、PL原則と「2番だけ違う」と覚える（1番と3番は共通）。</p><ol class=\"mm-ol\"><li><strong>総額主義の原則</strong>（企業会計原則 第三 貸借対照表原則一のB）：資産・負債・資本は総額によって記載し、相殺して除去してはならない。PL原則の1番と同じ。</li><li><strong>貸借対照表完全性の原則</strong>（同 第三 一の本文）：「すべての資産、負債及び資本を記載」すること。BS原則だけの2番。ただし「重要性を加味した上で」と補って読む（金額の小さいものが載っていなくてもよい）。第2章の正規の簿記の原則のところでも登場済みの原則。</li><li><strong>区分表示の原則</strong>（同 第三 二）：資産の部・負債の部・純資産の部に区分して表示する。PL原則の3番と同じ。</li></ol><h4 class=\"mm-h3\" data-sec=\"総額主義の原則（テキスト⑥-1）\">総額主義の原則（テキスト⑥-1）</h4><ul class=\"mm-ul\"><li>相殺がダメな理由は、債権・債務のバランスと企業規模を示して財政状態を明らかにするため。具体例：<ul class=\"mm-ul\"><li>売掛金と買掛金を相殺すると、債権・債務の関係が隠蔽され、企業規模が分からなくなる（講師「取引規模が分からなくなる」）。</li><li>売掛金と貸倒引当金（評価勘定）を相殺すると、将来の貸倒の可能性と期末の法的債権額が示されなくなる。有形固定資産の取得原価と減価償却累計額を相殺すると、生産力規模や資金の留保額が示されない。</li></ul></li><li>例外：繰延税金資産と繰延税金負債の相殺などは認められる。</li></ul><h4 class=\"mm-h3\" data-sec=\"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）\">貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）</h4><ul class=\"mm-ul\"><li>資産の部は <strong>Ⅰ 流動資産、Ⅱ 固定資産、Ⅲ 繰延資産</strong> の3つが大項目。</li><li>固定資産の中が <strong>有形固定資産・無形固定資産・投資その他の資産</strong> に分かれる。</li><li>負債の部は <strong>Ⅰ 流動負債、Ⅱ 固定負債</strong> で終わり（シンプル）。</li><li>講師の鉄則：<strong>「資産の部は流動資産・固定資産・投資その他の資産に区分される」は×</strong>（引っかけの典型）。投資その他の資産は固定資産の中の一区分であって大項目ではない。講師曰く「投資その他の資産はゴミ箱。ゴミ箱をリビングの目立つところ（大項目）に置く人はいない。部屋の隅＝固定資産の中に隠す」。</li></ul><h4 class=\"mm-h3\" data-sec=\"流動・固定分類の全体図（テキスト⑥-2 ～ ⑥-3）― この回の核心\">流動・固定分類の全体図（テキスト⑥-2 ～ ⑥-3）― この回の核心</h4><p class=\"mm-p\">分類は次のステップで進める。</p><ul class=\"mm-ul\"><li><strong>ステップ0（講師の整理）</strong>：財産価値のない資産は両基準の適用外。創立費・開業費など司法書士への手数料のような「誰も買い取らない」ものは、<strong>繰延資産</strong>の区分に載る（BSのローマ数字Ⅲ）。</li><li><strong>ステップ1 正常営業循環基準</strong>：本業（営業循環過程）の中にある項目かどうかで分ける。過程内なら流動項目。該当例：現金及び預金（ただし長期の定期預金は除く）、商品、売掛金、受取手形、買掛金、支払手形、前払金、前受金。</li><li><strong>ステップ2 一年基準（ワンイヤールール）</strong>：ステップ1で弾かれた循環過程外の項目に適用する。貸借対照表日の翌日から1年以内に換金化・支払われるものは流動、1年を超えるものは固定。該当例：貸付金（1年内→流動、超→長期貸付金として固定）、借入金（短期借入金／長期借入金）。</li></ul><p class=\"mm-p\">具体例（講義で扱った財計第1章 例題8）：試算表60万円のうち現金5万円と定期預金55万円（10万円・15万円・30万円の3本）。現金は営業循環過程内の項目なので正常営業循環基準で流動。定期預金は引き出せず営業に使えないので循環過程外→一年基準を適用し、決算日から1年以内に満期の2本（10万円・15万円）は流動、1年を超える30万円だけが固定。</p><h4 class=\"mm-h3\" data-sec=\"なぜ基準が2つあるのか（テキスト⑥-2）\">なぜ基準が2つあるのか（テキスト⑥-2）</h4><ul class=\"mm-ul\"><li>昔は一年基準（ワンイヤールール）しかなかった。すると業種によって同じ「商品」の行き先が変わってしまう：スーパーの商品は1年以内に売れるから流動だが、建設業の商品（建物）やサントリーの12年物ウイスキーは完成・販売まで1年を超えるため固定になってしまい、BSが見にくく業種の違いが反映されない。</li><li>そこで「どの業種でも商品なら流動にしたい」という趣旨で、正常営業循環基準がステップ1として後から追加された。</li></ul><h4 class=\"mm-h3\" data-sec=\"両基準が適用されない・例外の項目（テキスト⑥-3）\">両基準が適用されない・例外の項目（テキスト⑥-3）</h4><p class=\"mm-p\">講師は例外を4つに整理した（テキストが繰延資産を例外のように並べる点には「繰延資産は財産価値がないのでそもそも弾かれるのであって例外ではない」と異論）。</p><ol class=\"mm-ol\"><li><strong>経過勘定</strong>：前払費用にだけ一年基準が適用され、流動・固定の分類がある。未収収益・未払費用・前受収益は一年基準の適用がなく、1年を超えるものでも全て流動（第5章テキスト⑤-12で学習済み）。</li><li><strong>残存耐用年数が1年以下となった固定資産</strong>：原則どおりなら一年基準で流動に振り替えることになるが、例外的に固定資産のまま（振替が煩雑なため）。</li><li><strong>恒常在庫品・余剰品</strong>：棚卸資産のうち恒常在庫品（急な注文に備えて常時保有する在庫）や余剰品（売れ残り）は、長期間所有しても固定にせず流動のまま。例外2・3の背景は<strong>性質による分類</strong>：固定資産は「使う性質」のものだから期間に関係なく固定、棚卸資産は「売る性質」のものだから売れ残っても流動。</li><li><strong>保有目的による分類</strong>（有価証券）：売買目的有価証券は1年を超えて保有しても流動、1年以内に満期の到来する社債は流動資産、子会社株式・関連会社株式は1年以内に売却しても固定。これらは一年基準の適用を受けず、保有目的そのもので分類する。</li></ol><ul class=\"mm-ul\"><li>なお、破産更生債権等は、正常営業循環過程から生じた債権（売掛金など）であっても循環過程外の項目とみなされ、一年基準が適用される（テキストの明記）。</li></ul><h4 class=\"mm-h3\" data-sec=\"貸借対照表の配列（テキスト⑥-4）\">貸借対照表の配列（テキスト⑥-4）</h4><ul class=\"mm-ul\"><li><strong>流動性配列法</strong>：流動性の高い順（資産は換金性の高い順、負債は返済期限の早い順）に配列する方法。流動資産で流動負債を支払う能力を明らかにするのに適しているため、財務諸表等規則上<strong>原則</strong>として採用。</li><li><strong>固定性配列法</strong>：流動性の低い順に配列する方法。固定資産の割合が極めて高い<strong>電力会社・ガス会社</strong>で例外的に採用されている。</li><li>講師の覚え方：「大事なものを上に載せる」。商社なら売掛金や商品（流動）を見たいから流動が上、電力・ガス会社なら発電・供給設備（固定）を見たいから固定が上。</li></ul><h4 class=\"mm-h3\" data-sec=\"BSの読み方（テキスト⑥-2の講師補足）\">BSの読み方（テキスト⑥-2の講師補足）</h4><ul class=\"mm-ul\"><li>流動資産＝1年以内にお金が入ってくる項目、流動負債＝1年以内にお金を払う項目。<strong>流動資産が流動負債の2倍以上あれば資金ショートしにくい安全な企業</strong>と判断できる、という読み方が紹介された。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第6章分）\">Master English（第6章分）</h4><ul class=\"mm-ul\"><li>BS原則3つ：Principle of Gross Presentation（総額主義の原則）、Principle of Completeness of Balance Sheet（貸借対照表完全性の原則）、Principle of Classification（区分表示の原則）。1と3はPL原則と英語でも同じ。</li><li>Normal Operating Cycle Rule（正常営業循環基準。Normalを落として Operating Cycle Rule ともいう）、One Year Rule（一年基準）。</li><li>流動性配列法：直訳の Current Arrangement はあまり言わず、<strong>Order of Liquidity</strong> が実際の文献の言い回し。固定性配列法：直訳は Capital Arrangement（capital＝投下資本＝長期のイメージ）だが、<strong>Order of Permanence</strong>（permanence＝長期性・恒久性）がより自然。</li><li>order には「注文」のほかに「順番・順序」の意味がある（野球・テニスのオーダー表）ので「配列」の訳語になっている。</li><li>センテンス：\"First, normal operating cycle rule shall be applied, and one year rule shall be applied to assets and liabilities not included in that operating cycle.\"（まず正常営業循環基準を適用し、営業循環に含まれない資産・負債には一年基準を適用する）、\"As a general rule, arrangement of account titles for assets and liabilities shall be by current arrangement.\"（原則として、資産・負債の科目の配列は流動性配列法による。as a general rule＝原則として）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>BS原則3つは「PL原則と2番だけ違う（総額主義・貸借対照表完全性・区分表示）」で即答できるようにする。</li><li>区分表示の最大の引っかけは「資産の部＝流動・固定・投資その他の資産」。大項目は流動・固定・繰延の3つで、投資その他の資産は固定資産の中。ゴミ箱の喩えで体に染み込ませる。</li><li>流動・固定分類はステップ1（正常営業循環基準）→ステップ2（一年基準）の2段階の流れを必ず理解する。⑥-3の全体図が計算にも波及する最重要ページ。</li><li>繰延資産は「例外」ではなく、財産価値がないためステップ0でそもそも適用対象から外れる、という整理で押さえる。</li><li>例外は4つ（経過勘定、残存耐用年数1年以下の固定資産、恒常在庫品・余剰品、保有目的による有価証券の分類）。例外2・3は「性質による分類」、例外4は「保有目的による分類」と理由セットで覚える。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 貸借対照表の表示・作成<ul class=\"mm-ul\"><li>1．総額主義の原則（⑥-1）</li><li>2．貸借対照表の区分表示（⑥-1）</li><li>3．貸借対照表の科目の分類（流動・固定分類）（⑥-2 ～ ⑥-3）</li><li>4．貸借対照表の配列（⑥-4）</li></ul></li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ BS原則3つ（総額主義・貸借対照表完全性・区分表示）と、それぞれの根拠（企業会計原則 第三）を言えるか</li><li class=\"mm-check\">☐ BS原則とPL原則の違いが「2番だけ」と説明できるか</li><li class=\"mm-check\">☐ 総額主義で相殺が禁止される理由を、売掛金×買掛金、売掛金×貸倒引当金、取得原価×減価償却累計額の例で説明できるか</li><li class=\"mm-check\">☐ 総額主義の例外（繰延税金資産・負債の相殺）を挙げられるか</li><li class=\"mm-check\">☐ 資産の部の大項目3つ（流動資産・固定資産・繰延資産）と、固定資産の内訳3つ（有形・無形・投資その他の資産）を正確に言えるか</li><li class=\"mm-check\">☐ 「資産の部は流動・固定・投資その他に区分される」がなぜ×なのかを説明できるか</li><li class=\"mm-check\">☐ 正常営業循環基準で流動になる項目の例（現金及び預金・商品・売掛金・買掛金・前払金・前受金など）を挙げられるか</li><li class=\"mm-check\">☐ 一年基準（ワンイヤールール）の内容と、適用対象（循環過程外の貸付金・借入金など）を説明できるか</li><li class=\"mm-check\">☐ 定期預金の例（1年以内の満期は流動、1年超は固定）で2段階の適用を再現できるか</li><li class=\"mm-check\">☐ 一年基準だけでは不十分だった理由（建設業の建物・12年物ウイスキーの例）を説明できるか</li><li class=\"mm-check\">☐ 繰延資産が両基準の適用外である理由（財産価値がない）を言えるか</li><li class=\"mm-check\">☐ 例外4つ（経過勘定、残存耐用年数1年以下の固定資産、恒常在庫品・余剰品、保有目的による有価証券分類）を挙げられるか</li><li class=\"mm-check\">☐ 破産更生債権等には一年基準が適用されることを言えるか</li><li class=\"mm-check\">☐ 流動性配列法が原則で、固定性配列法が電力・ガス会社の例外であることを説明できるか</li><li class=\"mm-check\">☐ 流動資産が流動負債の2倍以上で「安全」と読むBSの見方を言えるか</li><li class=\"mm-check\">☐ Master English：Completeness、Operating Cycle Rule、Order of Liquidity、Order of Permanence の意味を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第7章（⑦-1 ～ ⑦-12付近）重要度（テキスト表示）：短答 ☆☆☆ ／ 論文 ☆☆☆（資産の概念・支配・費用配分の原則が短答A、多くは短答B）講義構成：7_1 単独パート（107:49、冒頭約10分は講師の店「プランターズハイ」の紹介、末尾にMaster English）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>テーマは「資産とは何か、どう分類し、いくらで評価するか」。①資産の概念（定義）→ ②資産の分類（3つの視点）→ ③資産の評価（取得原価主義を原則とし、時価主義・割引現価主義と対比）の順に進む。</li><li>全体の背骨は「静態論から動態論へ」の流れ：動態論（PL重視）のもとでは PLを収支額基準で客観的に測定するために、BSの費用性資産は取得原価で評価する。一方で貨幣性資産は回収可能価額で評価する。この結論が、分類（貨幣・費用分類）と評価（取得原価主義）を貫いている。</li><li>講師が「Sランク、これが分からないとこの先何も分からない」と言ったのが、金融・事業分類の2×2マトリクス（後述）。そして最終まとめは第5章（損益会計）と第7章（資産会計）の対比表で、実現主義⇔取得原価主義、発生主義⇔費用配分の原則という対応関係がこの回の到達点。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"資産の概念（テキスト⑦-1）\">資産の概念（テキスト⑦-1）</h4><ul class=\"mm-ul\"><li>資産の定義（概念フレームワークにそのまま載っている定義。講師「丸覚えしていいくらい超大事」）：<strong>資産とは、過去の取引または事象の結果として、報告主体（企業）が支配している経済的資源をいう</strong>。</li><li>ポイントは3つ：<strong>①過去</strong>（将来購入予定の固定資産や、将来獲得が期待される特許権は資産計上できない）、<strong>②支配</strong>（所有権とは別概念。自由に利用して便益を享受できること）、<strong>③経済的資源</strong>（将来キャッシュを生む源泉。目に見える実物だけでなく、株券などの金融資産、売掛金、場合によっては繰延資産のような目に見えないものも含む）。</li><li>講師の例：自分の会社が2019年に買った土地は、過去の取引で取得し、自社が支配し（勝手にビニールハウスを建てられる）、植物を育てて売れば将来キャッシュが入る経済的資源。定義の3要素そのもの。</li></ul><h4 class=\"mm-h3\" data-sec=\"資産の概念の変遷（テキスト⑦-2）\">資産の概念の変遷（テキスト⑦-2）</h4><ul class=\"mm-ul\"><li><strong>静態論</strong>の時代はBS命：財産目録を作って解散・山分けする世界なので、資産は<strong>売却時価</strong>で評価された（山分けできるものが資産）。</li><li><strong>動態論</strong>の時代はPL命：継続企業（ゴーイング・コンサーン）が前提になり、収益力の開示が大事になった。PLを収支額基準（キャッシュイン・キャッシュアウトの金額）で測るのが客観的でよい。そのためには裏側でBSをキャッシュアウトに基づく<strong>取得原価</strong>で評価しておく必要がある：棚卸資産を取得原価で評価しておけば売れたときの売上原価もキャッシュアウトベースになり、建物を取得原価で置けば減価償却費もキャッシュアウトベースになる。どの時代でもBSの評価はPLと関わってくる、というのが講師の強調点。</li></ul><h4 class=\"mm-h3\" data-sec=\"資産の分類（1）：流動・固定分類（テキスト⑦-3）\">資産の分類（1）：流動・固定分類（テキスト⑦-3）</h4><ul class=\"mm-ul\"><li>第6章で学習済み（正常営業循環基準と一年基準）。これは<strong>BS表示に影響する</strong>分類。</li></ul><h4 class=\"mm-h3\" data-sec=\"資産の分類（2）：貨幣・費用分類（テキスト⑦-3）\">資産の分類（2）：貨幣・費用分類（テキスト⑦-3）</h4><ul class=\"mm-ul\"><li>資本循環過程（資金調達過程→資本投下過程→資本回収過程。金は天下の回りもので、調達→投下→回収をくるくる回る）の中のどこにあるかで分ける。これは<strong>BS評価に影響する</strong>分類。</li><li><strong>費用性資産</strong>：資本投下過程にある資産＝「将来費用になる資産」。棚卸資産（将来売上原価になる）、建物（将来減価償却費になる）。</li><li><strong>貨幣性資産</strong>：資本回収過程にある資産＝「将来キャッシュになる資産」。売掛金、貸付金など。</li><li>評価への帰結：費用性資産は<strong>取得原価</strong>で評価する（BSを取得原価にしておけば、PLも収支額基準で測定でき、動態論に沿う）。貨幣性資産は<strong>回収可能価額</strong>で評価する（売掛金100のうち10返ってこなさそうなら、貸倒引当金10を控除した90が回収可能価額）。</li></ul><h4 class=\"mm-h3\" data-sec=\"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」\">資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」</h4><ul class=\"mm-ul\"><li>2×2のマトリクス。縦は<strong>見た目</strong>で分ける：株券のような紙切れ状のものが金融資産、構築物のような物体が事業資産。横は<strong>目的</strong>で分ける：転売して儲ける目的が金融投資、使う目的が事業投資。これも<strong>BS評価に影響する</strong>分類。</li><li>通常パターンは左上（金融資産×金融投資。例：売買目的有価証券）と右下（事業資産×事業投資。例：棚卸資産、建物など設備）。</li><li>例外パターンが右上と左下にある：<ul class=\"mm-ul\"><li>見た目は金融資産なのに事業投資目的：<strong>子会社株式・関連会社株式</strong>（支配・影響力のために持ち、すぐ売るつもりはない）、<strong>満期保有目的債券</strong>（満期まで持つ）、<strong>売掛金・貸付金</strong>（契約どおり返ってくるのを待つもので、転売目的ではない）。</li><li>見た目は事業資産なのに金融投資目的：<strong>金</strong>（値上がり益狙いで持つ）、<strong>投資不動産</strong>（自社で使わず、賃貸して家賃収入を得る）。</li></ul></li><li>評価への帰結：<strong>金融投資は時価評価</strong>（いつでも誰が売っても時価でしか売れない＝今すぐ売れる）。<strong>事業投資は取得原価評価</strong>（事業上の制約で簡単には売れないし、誰が使うかで将来収益がまったく異なる＝企業固有の成果を期待して持つもの。そもそも時価以上の成果を期待して保有しているのだから、時価変動は関係ない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"資産の評価基準の分類（テキスト⑦-5）\">資産の評価基準の分類（テキスト⑦-5）</h4><p class=\"mm-p\">市場（購買市場か売却市場か）×時点（過去・現在・将来）の表で整理する。</p><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th></th><th>購買市場</th><th>売却市場</th></tr></thead><tbody><tr><td>過去</td><td><strong>取得原価</strong>（歴史的原価）</td><td>―</td></tr><tr><td>現在</td><td><strong>再調達原価</strong>（取替原価）</td><td><strong>正味実現可能価額</strong>（売却時価）</td></tr><tr><td>将来</td><td>―</td><td><strong>割引現在価値</strong></td></tr></tbody></table></div><h4 class=\"mm-h3\" data-sec=\"取得原価主義（テキスト⑦-6）― 原則\">取得原価主義（テキスト⑦-6）― 原則</h4><ul class=\"mm-ul\"><li>費用性資産を時価評価せず取得原価で評価し続ける考え方。これにより<strong>未実現利益が排除</strong>される：BSをキャッシュアウトベースで評価しておけば、PLに立つのは売却時の売上原価や減価償却費だけで、売れる前に評価益が出ることはない。</li><li>講師の喩え：<strong>実現主義と取得原価主義は表裏一体（コインの表裏）</strong>。未実現利益という敵に対して、実現主義と取得原価主義の「ゴールキーパー2人」で守っている。</li><li>長所：支出額に基づくので客観性・検証可能性が高い（時価主義の短所の裏返し）。</li><li>短所は3つ：<ol class=\"mm-ol\"><li>時価評価しないので、BSの資産額が<strong>経済的価値（タイムリーな時価）を表さない</strong>。</li><li><strong>物価水準の異なる収益と費用が対応する</strong>：×1年に100で仕入れた商品を×2年に210で売ると、収益210は×2年の物価水準、売上原価100は×1年の物価水準で、対応がおかしい。</li><li><strong>操業利益と保有利得が区別できない</strong>：上記の例では利益110が出るが、その内訳は営業努力による操業利益80と、持っているだけで値上がりした保有利得（棚ぼた）30。本来把握したいのは80だけなのに、取得原価主義では混在して110としか出ない。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"費用配分の原則（テキスト⑦-7）― 短答A\">費用配分の原則（テキスト⑦-7）― 短答A</h4><ul class=\"mm-ul\"><li>取得原価を、消費した部分（発生費用）と未消費部分（資産）に分ける原則。パン工場の例（第5章の完全版）：材料仕入1,500のうち払出1,000が発生費用、期末在庫500が資産。仕掛品は完成800・期末残100、製品は原価700のものが1,200で売れて期間費用700・期間収益1,200・利益500。</li><li>3つの関係性で押さえる：<ol class=\"mm-ol\"><li><strong>取得原価主義との関係</strong>：資産をキャッシュアウト（取得原価）で評価しておけば、配分される費用（売上原価など）も自動的にキャッシュアウトベースになる。</li><li><strong>発生主義との関係</strong>：使った分（経済価値の減った分）を発生主義で費用に認識すれば、残りの未消費分は自動的に計算でき、費用配分が達成される。使った1,000が分かれば残り500も分かる、という表裏の関係。</li><li><strong>費用収益対応の原則との関係</strong>：費用配分の原則が<strong>ステップ1</strong>（発生費用の認識）、費用収益対応の原則が<strong>ステップ2</strong>（発生費用から期間費用を選び出す）。配分は対応の1個前段階。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用\">時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用</h4><ul class=\"mm-ul\"><li>長所・短所は取得原価主義のほぼ裏返し（講師「P6の逆。頭のメモリーを節約できる」）。</li><li>短所：①鑑定者によって金額が変わり、その時点の時価は後から検証もできない（<strong>客観性・検証可能性の喪失</strong>）。②売れていないのに評価益が出る（<strong>未実現利益の計上</strong>＝実現主義に反する）。</li><li>組合せの法則：<strong>「原価／実現」</strong>（取得原価主義は実現主義と合う）に対して<strong>「時価／発生」</strong>（時価主義は発生主義と合う）。時価主義と実現主義は水と油で相容れない。</li></ul><h4 class=\"mm-h3\" data-sec=\"時価（1）：正味実現可能価額（テキスト⑦-10付近）\">時価（1）：正味実現可能価額（テキスト⑦-10付近）</h4><ul class=\"mm-ul\"><li>別名、正味売却価額。「今売ったらいくらか」から<strong>アフターコスト</strong>（見積販売経費＋見積追加製造原価。例：運送費、裾上げ代）を差し引いたもの。例：売価210－アフターコスト10＝<strong>200</strong>。</li><li>長所：今売れば実質いくらになるか（支払・弁済能力）が分かる。</li><li>短所は3つ：①未実現利益（評価益100など）が計上され実現主義に反する。②「今売ったらいくら」で評価するのは解散・清算を前提とするもので、<strong>継続企業の前提に反する</strong>（静態論のBSに戻ってしまう）。③<strong>売却市場が存在しない場合は把握できない</strong>（トヨタは部品を転売していないので、部品単独の売却価格は分からない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"時価（2）：再調達原価（テキスト⑦-10）\">時価（2）：再調達原価（テキスト⑦-10）</h4><ul class=\"mm-ul\"><li>「もう一度買ってきたらいくらか」＝現物価格＋付随費用（例：本体95＋付随費用5＝100）。購買市場の現在の価格で、過去の取得原価と一致することも多い。</li><li>長所：資産の現在の経済的価値を適切に表す。</li><li>短所：<strong>購買市場が存在しない場合は把握できない</strong>（トヨタは完成車を買ってくることはないので、完成車の再調達原価は取れない。部品・材料なら取れる）。</li><li>数値例（テキスト⑦-11）：仕入100の商品が再調達原価120→130と値上がりするたび評価益20・10を計上し、220で売れれば操業利益90。合計利益110は取得原価主義と同じだが、<strong>保有利得30と操業利益90を区別できる</strong>のが時価主義の長所。裏返すと30は売ってもいないのに計上した未実現利益で、これが短所。</li><li>正味実現可能価額で同じことをすると、買った瞬間に購買利得が出てしまう上、保有利得は20（売却市場の動き）となり、再調達原価の30（購買市場の動き）とズレる。<strong>購買市場と売却市場は通常は別物</strong>（トヨタは部品メーカーから仕入れ、消費者に売る）。一致する例外は有価証券（ファンドは証券取引所で買って証券取引所で売る）。</li></ul><h4 class=\"mm-h3\" data-sec=\"割引現価主義（テキスト⑦-12）\">割引現価主義（テキスト⑦-12）</h4><ul class=\"mm-ul\"><li>貨幣の時間価値に基づく考え方。今の100万円は金利10%なら1年後に110万円と等価値だから、将来金額を利率で割り引けば現在価値（PV、Present Value）が出る：1年後の110万円÷1.1＝100万円。</li><li>例：家賃収入が3年間毎年200、割引率20%の不動産のPV＝200/1.2＋200/1.2²＋200/1.2³＝<strong>421</strong>。理論値421のものを400で売れと言われれば断り、450なら売ってもよい、という判断に使える。株式の理論値（将来配当の割引現在価値）も同じ発想。目安の割引率：不動産は6〜8%、株式は8〜10%（ベンチャーは20%程度）。</li><li>長所：資産の定義の「経済的資源」（将来キャッシュフロー）という今日の資産概念に合致する。</li><li>短所：①分子（将来キャッシュフローの見積り）も分母（割引率）も当てにならず、<strong>信頼性がない</strong>。②個々の資産（ベルトコンベア1台）からどれだけキャッシュが獲得できるか分からない（資産単位でCFを測れない）。→ 原則としては採用されていない。</li></ul><h4 class=\"mm-h3\" data-sec=\"第5章と第7章の対比（講義の最終まとめ）\">第5章と第7章の対比（講義の最終まとめ）</h4><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th></th><th>損益会計（第5章）</th><th>資産会計（第7章）</th></tr></thead><tbody><tr><td>原則</td><td>収益は実現主義、費用は発生主義</td><td>資産は取得原価主義で評価</td></tr><tr><td>ステップ1</td><td>発生主義で発生費用を認識</td><td>費用配分の原則で消費分・未消費分に分ける</td></tr><tr><td>ステップ2</td><td>費用収益対応の原則で期間費用を認識</td><td>（対応する話はない）</td></tr></tbody></table></div><ul class=\"mm-ul\"><li>実現主義と取得原価主義は表裏一体で、ともに未実現利益を排除する。ただし動態論の現行制度ではPL側がメイン（実現主義がスタメン）で、BS側はサブ（取得原価主義は控えのゴールキーパー）。両面から期間損益計算の適正化を図っている、というのが講師の総括。</li><li>発生主義と費用配分の原則も同じことの両面：PL側から見るか（使った1,000）、BS側から見るか（残った500）の違いだけ。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第7章分）\">Master English（第7章分）</h4><ul class=\"mm-ul\"><li>Valuation（評価。Recognition＝認識、Measurement＝測定と並ぶ3点セット）、Economic Resource（経済的資源）。</li><li>Monetary Asset（貨幣性資産）／ Non-monetary Asset（費用性資産。Expense-type Assetという言い方もあるが直訳的で一般的でない）。</li><li>Financial Asset（金融資産）／ Business Asset（事業資産）、Financial Investment（金融投資）／ Business Investment（事業投資）。</li><li>Acquisition Cost（金額に着目）／ Historical Cost（時点に着目）＝取得原価。主義は Basis を付けて Acquisition Cost Basis / Historical Cost Basis、Historical Cost Convention ともいう。文脈では Cost Concept とも。</li><li>Recoverable Amount（回収可能価額）、Principle of Cost Allocation（費用配分の原則。allocate＝配分する）、Replacement Cost（再調達原価。replace＝置き換える）、Net Realizable Value, NRV（正味実現可能価額）。</li><li>センテンス：\"An asset is a present economic resource controlled by the entity as a result of past events.\"（IFRSの資産の定義。日本の定義はこのパクリ）、\"As a general rule, non-monetary assets are measured at acquisition cost, while monetary assets are measured at recoverable amount.\"（原則として、費用性資産は取得原価で、貨幣性資産は回収可能価額で測定される。while＝一方で）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>資産の定義（過去・支配・経済的資源）は概念フレームワークそのもので、丸覚え級に大事。</li><li>金融・事業分類の2×2表は「Sランク」。見た目×目的の分け方と、通常パターン2つ・例外パターン2つ（子会社株式等／金・投資不動産）を確実に。</li><li>貨幣・費用分類は評価方法を決める分類：費用性資産＝取得原価、貨幣性資産＝回収可能価額。この結論は動態論の比較表（第5章）の伏線回収でもある。</li><li>取得原価主義の短所は3つセット（経済的価値を表さない／物価水準の不一致／操業利益と保有利得の不区別）。数字例（100→210、利益110＝80＋30）で説明できるように。</li><li>費用配分の原則と費用収益対応の原則は「ステップ1・ステップ2」の前後関係。混同しない。</li><li>時価主義の長所短所は取得原価主義の裏返し。「原価／実現」「時価／発生」の組合せもセットで覚えるとメモリー節約になる。</li><li>第5章（損益会計）と第7章（資産会計）は対比表で整理する。実現主義⇔取得原価主義（表裏一体）、発生主義⇔費用配分の原則（同じことのPL面／BS面）。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 資産の概念（⑦-1 ～ ⑦-2）</li><li>第2節 資産の分類（⑦-3 ～ ⑦-4）</li><li>第3節 資産の評価（⑦-5 ～ ⑦-12）<ul class=\"mm-ul\"><li>資産の評価基準の分類（⑦-5）</li><li>取得原価主義（⑦-6）</li><li>費用配分の原則（⑦-7）</li><li>時価主義・再調達原価・正味実現可能価額（⑦-9 ～ ⑦-11）</li><li>割引現価主義（⑦-12）</li></ul></li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 資産の定義を正確に言え、3つのポイント（過去・支配・経済的資源）を例で説明できるか</li><li class=\"mm-check\">☐ 静態論では売却時価、動態論では取得原価が裏側で支える理由（収支額基準との関係）を説明できるか</li><li class=\"mm-check\">☐ 資本循環過程（調達→投下→回収）の図で、費用性資産と貨幣性資産の位置を示せるか</li><li class=\"mm-check\">☐ 費用性資産＝取得原価、貨幣性資産＝回収可能価額という評価の結論と理由を言えるか</li><li class=\"mm-check\">☐ 金融・事業分類の2×2表（見た目×目的）を再現し、通常2パターンと例外2パターンの例を挙げられるか</li><li class=\"mm-check\">☐ 金融投資は時価評価、事業投資は取得原価評価となる理由（事業上の制約・企業固有の成果）を説明できるか</li><li class=\"mm-check\">☐ 評価基準の分類表（購買/売却市場 × 過去/現在/将来）を再現できるか</li><li class=\"mm-check\">☐ 取得原価主義と実現主義が表裏一体と言われる理由（未実現利益の排除）を説明できるか</li><li class=\"mm-check\">☐ 取得原価主義の短所3つを、100→210の数字例（利益110＝操業利益80＋保有利得30）で説明できるか</li><li class=\"mm-check\">☐ 費用配分の原則の内容と、取得原価主義・発生主義・費用収益対応の原則との関係（ステップ1/2）を説明できるか</li><li class=\"mm-check\">☐ 正味実現可能価額の算定（売価－アフターコスト）と短所3つ（実現主義違反・継続企業前提違反・売却市場不存在）を言えるか</li><li class=\"mm-check\">☐ 再調達原価の意味（現物価格＋付随費用）と、購買市場が存在しない例（トヨタの完成車）を説明できるか</li><li class=\"mm-check\">☐ 保有利得と操業利益が時価主義では区別できること、合計利益は取得原価主義と同じになることを数字で説明できるか</li><li class=\"mm-check\">☐ 購買市場と売却市場が通常異なる理由と、一致する例外（有価証券）を言えるか</li><li class=\"mm-check\">☐ 割引現在価値の計算（家賃200×3年・20%→421）と、割引現価主義の長所・短所を説明できるか</li><li class=\"mm-check\">☐ 第5章と第7章の対比表（実現主義⇔取得原価主義、発生主義⇔費用配分の原則）を再現できるか</li><li class=\"mm-check\">☐ Master English：Valuation、Monetary/Non-monetary Asset、Historical Cost、Recoverable Amount、Replacement Cost、NRV の意味を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第8章（⑧-1 ～ ⑧-27付近）重要度（テキスト表示）：短答 ☆☆☆ ／ 論文 ★☆☆（取得形態別の取得原価・取替法が短答A、多くは短答B）講義構成：8_1（60:23、流動資産総論＋固定資産の分類＋取得原価）＋ 8_2（88:34、減価償却＋表示＋無形固定資産＋投資その他の資産、末尾にMaster English）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>流動資産は論点が少なくパッと終わらせ、章の本体は固定資産。固定資産は「取得原価をいくらにするか（取得）→ どう費用化するか（減価償却）→ どう見せるか（表示）」の3場面で有形固定資産を徹底的にやり、最後に無形固定資産とのれん、投資その他の資産を扱う。</li><li>財計（計算）と融合した回で、数値例は財計テキスト第2章とほぼ同じ。財理側の付加価値は「なぜその処理なのか」の理由付け：付随費用を算入する理由、稼働前利息を算入しない理由（と本当の理由）、交換・贈与で時価を使う理由、など。</li><li>講師が最後に挙げた重要論点は有形固定資産の整理とのれん（買入のれんはOK、自己創設のれんはダメ。今後何度も出てくる）。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"流動資産総論（テキスト⑧-1 ～ ⑧-2）\">流動資産総論（テキスト⑧-1 ～ ⑧-2）</h4><ul class=\"mm-ul\"><li>流動資産の項目一覧（現金及び預金、受取手形、売掛金、売買目的有価証券、商品、その他流動資産など）は「覚えるものではなく体に染みつくもの」。</li><li><strong>売掛金は3つに分かれる</strong>（信号の喩え。今後の債権の話の前提）：一般債権（青信号。回収に問題なし）、貸倒懸念債権（黄色信号。雲行きが怪しいが基本的には返ってくる）、破産更生債権等（赤信号。取引先が倒産し返ってこない）。青・黄色は流動のままだが、<strong>破産更生債権等だけは固定資産の投資その他の資産</strong>に入れる（第6章の話と接続：正常営業循環過程外として一年基準の対象）。</li><li>未収金や未収収益などの経過勘定項目は「その他流動資産」に入る。</li><li>現金及び預金：財計第1章と完全にリンクする範囲。会計上の現金は現金通貨そのものではなく「キャッシュへの換金チケット」で理解する（他人振出小切手、送金小切手、送金為替手形、預金手形、郵便為替証書、小口現金など）。<strong>未渡小切手は現金ではなく当座預金</strong>に戻す（振り出したつもりが期末に金庫に残っていた＝払っていないのだから預金が復活する）。</li></ul><h4 class=\"mm-h3\" data-sec=\"固定資産の意義と分類（テキスト⑧-2）\">固定資産の意義と分類（テキスト⑧-2）</h4><ul class=\"mm-ul\"><li>固定資産は主に、①長期にわたって利用する費用性資産と、②決算日から1年を超えて現金化される貨幣性資産（長期貸付金、投資有価証券）から構成される。表示区分は有形固定資産・無形固定資産・投資その他の資産（第6章の区分表示の復習）。繰延資産は含まない。</li><li><strong>有形固定資産の定義のチェックポイント3つ</strong>：<ol class=\"mm-ol\"><li>「<strong>通常の営業活動のために</strong>」所有するもの。自社ビルは有形固定資産だが、同じ建物を他人に貸せば投資その他の資産になる（賃貸用不動産との区別）。</li><li>「長期に使用」には<strong>休止中・遊休のものも含む</strong>（今使っていなくても、いつか使うなら有形固定資産。例：駐車場の料金バーは災害時に無料開放で上がりっぱなしでも、いつか有料に戻す以上は資産）。</li><li>「<strong>具体的な形態</strong>（物理的形態）」がある＝目に見えるもの。目に見えない特許権などは無形固定資産との区別。</li></ol></li><li><strong>償却しない資産（非償却性資産）</strong>：土地（使っても価値が減らない）、建設仮勘定（ブルーシートを被った建設途中のもので、まだ使っていない）、借地権・地上権（土地に準ずる）、電話加入権（何年経っても通話品質は劣化しない＝価値が減らない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"取得原価の決定（1）：購入（テキスト⑧-3）― 短答A\">取得原価の決定（1）：購入（テキスト⑧-3）― 短答A</h4><ul class=\"mm-ul\"><li>取得原価＝<strong>購入代価＋付随費用－値引・割戻</strong>。講義例：マンション本体5,550万円＋登記費用100万円－値引50万円＝<strong>5,600万円</strong>。</li><li>ただし付随費用は、その一部または全部を加算しないで取得原価とすることもできる（<strong>重要性の原則の適用</strong>。棚卸資産でも有形固定資産でも同じ扱い）。</li><li>付随費用を原則として算入する理由は2つ：<ol class=\"mm-ol\"><li><strong>不可避的に生じる支出</strong>だから（切っても切り離せない）。登記しなければ自分のものと主張できない以上、実質的な経済的価値は本体＋登記費用。</li><li><strong>費用収益対応の原則</strong>：建物を買っただけでは売上は立たないのに付随費用だけを即時費用化すると対応が崩れる。取得原価に入れて減価償却を通じて売上と対応させるのが正しい姿。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"取得原価の決定（2）：自家建設と稼働前借入利子（テキスト⑧-4）― 短答A\">取得原価の決定（2）：自家建設と稼働前借入利子（テキスト⑧-4）― 短答A</h4><ul class=\"mm-ul\"><li>自家建設の取得原価は、適正な原価計算による製造原価（材料費＋労務費＋経費）。</li><li>論点は<strong>稼働前借入利子</strong>（建設期間中の支払利息。財計の例題：製造原価44,200＋利息600＝44,800にできるか）。結論：<strong>原則は算入しない</strong>。理由は3つ：<ol class=\"mm-ol\"><li><strong>比較可能性</strong>：自己資金で建てれば44,200、借金で建てれば44,800では、同じ場所・同じ素材・同じ高さの建物のBS価額が資金調達方法で変わってしまう。</li><li><strong>恣意性の排除</strong>：借入金は設備投資や運転資金とまとめて借りることが多く、建設に要した分だけを切り分ける資金的結び付けが不明確で、金額を勝手に決められてしまう。</li><li><strong>利息の性質</strong>：利息は財務費用（営業外費用）なのに、取得原価に入れると減価償却費を通じて販売費に混じり、PLの段階損益が歪む。</li></ol></li><li>例外的に算入できる2要件：<strong>建設に要する利息</strong>であること、<strong>稼働前の期間</strong>のものであること（稼働後の利息は費用のみ）。</li><li>講師の裏話：算入を認める本当の理由は理論ではなく<strong>政策的配慮</strong>。建設期間中は売上が立たないのに利息だけ費用になると赤字決算になり、新たな資金調達に悪影響が出て、完成前に企業が潰れかねない。それを政策的に回避するため。表向きの理論的説明として費用収益対応の原則が持ち出されるが、「書いてないことの方が大事なこともある」と講師。</li></ul><h4 class=\"mm-h3\" data-sec=\"取得原価の決定（3）：現物出資（テキスト⑧-3付近）\">取得原価の決定（3）：現物出資（テキスト⑧-3付近）</h4><ul class=\"mm-ul\"><li>現金ではなく物で出資を受けた場合は、<strong>公正な評価額</strong>をもって取得原価とする（財計の例：土地13,500で出資を受け資本金13,500。等価値になるよう株式を発行するので借方・貸方は一致する）。</li></ul><h4 class=\"mm-h3\" data-sec=\"取得原価の決定（4）：交換（テキスト⑧-5）― 短答A\">取得原価の決定（4）：交換（テキスト⑧-5）― 短答A</h4><ul class=\"mm-ul\"><li><strong>同種資産の交換</strong>（建物⇔建物）：取得原価は<strong>譲渡資産の帳簿価額</strong>を付け替える（退借差額は出ない）。理由は<strong>投資の継続性</strong>：場所が変わっただけで引っ越したようなもので、売ったわけではないから売却益などのPLインパクトを出すべきでない。過去の支出額（例：1,000）を引き継ぐので、取得原価主義にも反しない。</li><li><strong>異種資産の交換</strong>（有価証券⇔建物）：取得原価は<strong>譲渡資産の時価</strong>（帳簿価額1,000・時価1,200の有価証券を渡せば、建物1,200・売却益200）。いったん現金で売って買い直したと考える。理由は2つ：①投資の継続性がなく<strong>投資が清算</strong>されている、②時価1,200を支出額とみなせるので<strong>取得原価主義を貫くことができる</strong>。</li></ul><h4 class=\"mm-h3\" data-sec=\"取得原価の決定（5）：贈与と原価即価値説・原価即事実説（テキスト⑧-7）\">取得原価の決定（5）：贈与と原価即価値説・原価即事実説（テキスト⑧-7）</h4><ul class=\"mm-ul\"><li>贈与は不等価交換の最たる例。取得原価は<strong>譲り受け資産の時価</strong>（建物13,500／受贈益13,500）。理由は2つ：①<strong>比較可能性</strong>（ゼロ評価ではBSに表示されず減価償却もできず、買った企業と比べられない）、②渡したものがないので<strong>譲渡資産の評価額から従属的に決定できない</strong>。</li><li>背景にある2つの考え方：<ul class=\"mm-ul\"><li><strong>原価即価値説</strong>：時価（価値）こそが取得原価だとする説。採用されている。ただし欠点として、貸方の受贈益は資金的裏付けのない<strong>未実現利益</strong>の計上になってしまう（借方はよいが貸方が嫌だ、と講師）。それでも比較可能性の理由が勝つ。</li><li><strong>原価即事実説</strong>：支払額（キャッシュアウト）こそが取得原価だとする説。贈与は支払ゼロだからゼロ評価・仕訳なし、となり採用されていない。</li><li>等価交換では支払額と価値が一致するので両説は同じ結果になる。<strong>不等価交換のときだけ</strong>どちらの説を採るかが問題になる。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"資本的支出と収益的支出（テキスト⑧-9）\">資本的支出と収益的支出（テキスト⑧-9）</h4><ul class=\"mm-ul\"><li><strong>資本的支出</strong>：増築・用途変更など大きなリフォームで、耐用年数の延長や資産価値の増加をもたらすもの → <strong>取得原価に算入</strong>。</li><li><strong>収益的支出</strong>：雨漏りの修理・ペンキの塗り直しなど、維持・修繕のための小さなリフォーム → <strong>発生時に費用処理</strong>。</li><li>両方を同時に行った場合は分けて処理する（財計の例題24）。</li></ul><h4 class=\"mm-h3\" data-sec=\"正規の減価償却（テキスト⑧-10 ～ ⑧-12）\">正規の減価償却（テキスト⑧-10 ～ ⑧-12）</h4><ul class=\"mm-ul\"><li>前提の違い：棚卸資産の原価は「売れた数量×単価」で客観的・物理的に把握できるが、有形固定資産の価値減少は目に見えず把握できない。だから耐用年数・残存価額・償却方法といった<strong>仮定を置いて計画する</strong>しかない。</li><li><strong>正規の減価償却</strong>とは、費用配分の原則に基づき、取得原価を耐用期間にわたり<strong>計画的・規則的に</strong>配分する手続き（定義のキーワードは「計画的・規則的」）。目的は適正な期間損益計算。</li><li>償却費の行き先：工場設備の償却費は製造原価に入り（売れれば売上原価＝個別的対応、売れ残れば仕掛品・製品としてBSに残る）、本社設備の償却費は販売費及び一般管理費（期間的対応）。発生費用の中から期間費用を選び出すのが費用収益対応の原則で、第7章でやった商品版の図の「固定資産版」がここ。</li><li><strong>副次的効果2つ</strong>（主目的ではない）：<ol class=\"mm-ol\"><li><strong>固定資産の流動化</strong>：建物1,800を3年定額で償却すると、償却費600は売上債権900の中に転化する。固定資産600が流動資産に付け替わったと見る効果。</li><li><strong>自己金融効果</strong>：減価償却費は非現金支出費用なので、現金売上900があっても現金は出ていかず、利益300＋償却費600＝900が企業内に残る。償却費と同額の資金を調達したのと同じ効果。なお<strong>資金留保効果</strong>はこれに配当の観点まで加えたもので、利益300を全額配当しても600は残る、という点まで含めて言う（言っていることはほぼ同じ）。</li><li>注意：自己金融効果を得たいから定率法を採用する、はダメ。あくまで適正な期間損益計算が第一で、効果は副次的なもの。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）\">減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）</h4><ul class=\"mm-ul\"><li>減価には<strong>物質的減価</strong>（目に見える減価）と<strong>機能的減価</strong>（目に見えない減価。陳腐化・古臭くなること）がある。</li><li><strong>予測可能な減価</strong>（物質的・機能的の双方）は、正規の減価償却の<strong>耐用年数に折り込む</strong>。機能的減価でも予想できるなら折り込むのが面白いところ、と講師。</li><li><strong>予測できない物質的減価</strong>（火災・地震）：償却に折り込めていないので減価償却ではなく<strong>臨時損失</strong>（固定資産の評価減として特別損失）にする。性質は商品評価損に近い。</li><li><strong>予測できない機能的減価</strong>：<strong>プロスペクティブ方式</strong>で処理する（現行制度）。旧制度の<strong>キャッチアップ方式（臨時償却）</strong>と混同しない（臨時損失とも全く別物）。<ul class=\"mm-ul\"><li>数値例：取得原価8,000・残存価額800・耐用年数4年・定額法（年1,800）。1年後の簿価6,200の時点で、残存耐用年数があと2年しかないと判明した。</li><li>プロスペクティブ方式：過去は修正せず、残り（6,200－800）÷2＝<strong>2,700ずつ</strong>をあと2年で償却する。論拠：過去の見積りが間違っていたのではなく<strong>新たな事実</strong>が発生したのだから、未来に向かって補正すればよい（会計上の見積りの変更）。</li><li>キャッチアップ方式（旧）：そもそも耐用年数3年だったものとして再計算し（年2,400）、不足分600を<strong>臨時償却費</strong>として変更年に計上する（2年目は2,400＋600＝3,000）。論拠は「過去の計画が間違っていたなら過去から修正すべき」という考え方。現行では採用されていないが、単語としては知っておく。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"減価償却の計算方法（テキスト⑧-13 ～ ⑧-16）\">減価償却の計算方法（テキスト⑧-13 ～ ⑧-16）</h4><ul class=\"mm-ul\"><li>償却には3つの仮定が要る：①<strong>償却基礎</strong>（スタート。通常は取得原価）、②<strong>残存価額</strong>（ゴール。10%か1円か）、③<strong>配分の仕方</strong>（耐用年数で配分する方法と、利用度で配分する方法）。</li><li>耐用年数には2種類あり選択適用：<strong>一般的耐用年数</strong>（税法の耐用年数表に基づくもの。コンクリート造の建物50年など。実務ではこちらが多数）と、<strong>個別的耐用年数</strong>（海沿いの塩害など特殊条件を加味した経済的耐用年数。理論的には正しいが、見積りが難しく客観性に欠ける）。</li><li><strong>定額法</strong>：メリットは毎期均等で計算が簡単。</li><li><strong>定率法</strong>：メリットは4つ。①修繕費（初期は小さく後期は大きい）と合計すると<strong>費用が平準化</strong>でき、資金繰りの予測がしやすい。②費用を大きく・早く計上する点で<strong>保守主義</strong>に適う。③<strong>未償却残高（簿価）さえ分かれば</strong>償却費が計算できる。④早期に非現金支出費用を計上できるので<strong>財務的効果（自己金融効果）</strong>に優れる（ただし④を主目的に採用するのは不可）。</li><li><strong>級数法</strong>：定率法の簡便法。計算が楽で、定率法ほど急激ではないが初期に多めの償却と財務的効果が得られる。</li><li><strong>生産高比例法</strong>：利用度に応じて償却するので<strong>最も理論的</strong>（原価が目に見え、余計な仮定が要らない）。ただし欠点は適用できる資産が限られること：総利用可能量が分かり、かつ原価が利用に比例して発生する、という2要件を満たす資産だけ。実務では工業用設備くらい（自動車や航空機は総利用量が読みにくく、実務では定額法や発着回数ベースが使われる）。</li></ul><h4 class=\"mm-h3\" data-sec=\"個別償却と総合償却（テキスト⑧-16）\">個別償却と総合償却（テキスト⑧-16）</h4><ul class=\"mm-ul\"><li><strong>総合償却</strong>は複数の資産（煙突・タンク・ベルトコンベア・パイプが一体で稼働する工場設備など）をまとめて1つの単位として償却する方法。特徴は2つ：<ol class=\"mm-ol\"><li>個別資産の減価償却累計額が分からないので、<strong>除却時に除却損を計上しない</strong>（累計額の90%を除却したものとし、10%を貯蔵品とみなす）。個別償却なら累計額が分かるので除却損が出るのと対照的。</li><li><strong>取替更新が前提</strong>なので、平均耐用年数が到来した後でも、いずれかの資産が残存する限り償却費の計上を継続する（一部の資産を取り替えれば全体の寿命が延びるため）。</li></ol></li></ul><h4 class=\"mm-h3\" data-sec=\"減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）\">減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）</h4><ul class=\"mm-ul\"><li><strong>減耗償却</strong>（森林・埋蔵資源）：山を買って木を伐採したら、その分を有形固定資産から棚卸資産に振り替える処理。資産を減らして費用にするのではなく資産に振り替えるので、計画的・規則的な減価償却とは別物。仮定を置かず目に見える原価を処理するので正確な方法として認められる（木はまた生えてくる＝なくなるものではない、というイメージ）。</li><li><strong>取替法</strong>（レール・信号機）― 短答A：部分的取替の支出を取替費としてそのまま費用処理する方法（レール5万円を区間ごとに取り替え、今年は取替費1万1千円など）。資産自体は減らないので減価償却とは異なる。認められる理由は2つ：①直近の支出が費用になる点で、かつて商品で認められた<strong>後入先出法の考え方に似ている</strong>、②簡便な手続きでありながら、結果的に減価償却した場合と<strong>費用計上額が近似する</strong>（全部取り替え終われば合計はほぼ取得原価に等しくなる）。</li></ul><h4 class=\"mm-h3\" data-sec=\"有形固定資産の表示（テキスト⑧-24 ～ ⑧-25）\">有形固定資産の表示（テキスト⑧-24 ～ ⑧-25）</h4><ul class=\"mm-ul\"><li>BS表示は原則として<strong>科目ごとに間接控除</strong>（取得原価から減価償却累計額を控除）。理由は<strong>再投資額を明らかにする</strong>ため：建物は使い終われば買い替える前提で、将来の再投資額（例：5,000）に対して累計額（例：2,000＝自己金融で企業内に貯まった額、40%分）がどれだけ備えられているかを示す。例外として合算表示も認められるが、その場合も累計額を注記するなど、いずれかの方法で累計額が分かるようにする。</li><li>PL表示（減価償却費の区分）：製造用設備は製造原価（→売上原価または棚卸資産）、本社設備は販売費及び一般管理費、投資不動産（賃貸用）は営業外費用、<strong>休止資産・遊休資産も営業外費用</strong>（使っていなくても価値は減るので償却自体はする）。</li><li><strong>備忘価額</strong>：残存価額は10%か<strong>1円</strong>。「0」と言ってきたが正確には1円で、簿価を0にすると資産が存在しない（お化け）ようになるため。耐用年数は仮定にすぎず、年数を過ぎても使い続けることがあるので、存在を忘れないよう1円残す。</li><li>表示の細目：建設仮勘定は有形固定資産に含まれる。休止設備・未稼働設備も含まれる。他人に貸している建物は有形固定資産ではなく投資その他の資産。</li></ul><h4 class=\"mm-h3\" data-sec=\"無形固定資産（テキスト⑧-26 ～ ⑧-27）\">無形固定資産（テキスト⑧-26 ～ ⑧-27）</h4><ul class=\"mm-ul\"><li>目に見えない資産（特許権、商標権など）。取扱いのキーワードは有形との対比：<ul class=\"mm-ul\"><li><strong>残存価額はゼロ</strong>（目に見えないので鉄骨のような残存価値がない）。</li><li>表示は<strong>直接法</strong>（未償却残高をそのまま表示し、累計額は示さない）。理由は、無形は<strong>再投資しない</strong>から（特許は期間が切れたら同じ特許を再申請できないので、再投資への備えを示す累計額が要らない）。</li><li>償却は<strong>定額法</strong>（使用状況が見えないので、定率法のような仮定は置けず定額でならしていく＝なし崩し償却）。</li></ul></li><li>例外的な項目：借地権・地上権・電話加入権は<strong>非償却</strong>。鉱業権は定額法でも生産高比例法でもよい（総利用可能量が分かるため）。</li><li><strong>のれん</strong>は最大<strong>20年</strong>以内で償却（日本基準）。</li></ul><h4 class=\"mm-h3\" data-sec=\"のれん：買入のれんと自己創設のれん（テキスト⑧-27）― 講師の最重要論点の1つ\">のれん：買入のれんと自己創設のれん（テキスト⑧-27）― 講師の最重要論点の1つ</h4><ul class=\"mm-ul\"><li><strong>買入のれん（有償取得のれん）は計上OK</strong>：純資産100（資産120－負債20）の会社を150で買収すれば、差額50がのれん。50多く払ったのは<strong>超過収益力</strong>（合体すれば1＋1が3にも4にもなる将来キャッシュへの期待）への対価で、実際に150払ったというキャッシュアウトの根拠があり客観性がある。</li><li><strong>自己創設のれんは計上NG</strong>：経営者が「将来キャッシュを割り引いたら自社の価値は180ある」と勝手に言い出し、純資産100との差額80をのれん・利益として計上するようなもの。借方には<strong>恣意性</strong>が介入し、貸方は売ってもいない<strong>未実現利益</strong>そのもの。ダメなところだらけで認められない。</li></ul><h4 class=\"mm-h3\" data-sec=\"投資その他の資産（テキスト⑧-29）\">投資その他の資産（テキスト⑧-29）</h4><ul class=\"mm-ul\"><li>入るもの：投資有価証券、関係会社株式、長期貸付金、長期前払費用、長期性預金、投資不動産。要するに<strong>一年基準から外れた「長期」のもの</strong>が入る受け皿（第6章の分類ルールの帰結）。金融商品の詳細は後の回で扱うので、この回は表示上の位置づけだけ。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第8章分）\">Master English（第8章分）</h4><ul class=\"mm-ul\"><li>取得方法：Purchase（購入）、Self-construction（自家建設）、Contribution in Kind（現物出資。PIK＝Payment in Kind＝物で払う）、Exchange（交換。Exchange of Similar Assets＝同種資産の交換、Exchange of Dissimilar Assets＝異種資産の交換）、Gift（贈与）＝Acquisition without Consideration（無償取得。有償は with Consideration）。</li><li>Capital Expenditure（資本的支出）／ Revenue Expenditure（収益的支出）。</li><li>Individual Depreciation（個別償却）／ Composite Depreciation（総合償却。composite＝合成・複合）。</li><li>Extraordinary Loss（臨時損失。PLの特別損失と同じ単語）、Extraordinary Depreciation（臨時償却＝キャッチアップ方式のこと）、Depletion（減耗償却。天然資源の枯渇）、Replacement Method（取替法）。</li><li>センテンス：\"Certain assets were acquired without consideration through a gift. Such assets were initially recognized at fair value at the date of acquisition.\"（一部の資産は贈与により無償で取得された。これらの資産は取得日の公正価値で当初認識された）、\"The company recognized an extraordinary loss of X million during the year, primarily due to damage caused by a natural disaster.\"（自然災害による損害のため、臨時損失X百万円を計上した）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>付随費用の算入には理由が2つ（不可避的支出・費用収益対応）。理由なしに「足す」だけでは財理にならない。</li><li>稼働前利息は「原則算入しない＋理由3つ（比較可能性・恣意性の排除・利息の性質）」と「例外の2要件（建設に要する・稼働前）」をセットで。裏側の政策的配慮も含めて理解する。</li><li>交換は同種＝帳簿価額（投資の継続性）、異種＝時価（投資の清算＋取得原価主義を貫ける）の対比で覚える。</li><li>減価償却の定義は「計画的・規則的」。臨時損失・臨時償却・減耗償却・取替法は、いずれも「減価償却ではないもの」として区別する。</li><li>プロスペクティブ方式（現行）とキャッチアップ方式・臨時償却費（旧制度）の混同注意。耐用年数の変更は「新たな事実」への対応で、過去の間違いの修正ではない。</li><li>定率法のメリットは4つ言えるように（平準化・保守主義・簿価だけで計算可能・財務的効果）。ただし財務的効果狙いの採用は不可。</li><li>のれんは「買入はOK（キャッシュアウトの根拠）、自己創設はNG（恣意性＋未実現利益）」。今後何度も出てくる。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 流動資産総論（⑧-1 ～ ⑧-2）</li><li>第2節 固定資産の意義と分類（⑧-2）</li><li>第3節 有形固定資産各論（⑧-3 ～ ⑧-9）<ul class=\"mm-ul\"><li>取得形態別の取得原価の決定（購入⑧-3／自家建設⑧-4／交換⑧-5／贈与⑧-7）</li><li>資本的支出と収益的支出（⑧-9）</li></ul></li><li>第4節 減価償却（⑧-10 ～ ⑧-21）<ul class=\"mm-ul\"><li>正規の減価償却（⑧-10）・減価の分類と会計処理（⑧-12）</li><li>減価償却の計算方法（⑧-13 ～ ⑧-16）・個別償却と総合償却（⑧-16）</li><li>取替法（⑧-21）</li></ul></li><li>第5節 有形固定資産の表示（⑧-24）</li><li>第6節 無形固定資産（⑧-26 ～ ⑧-27）</li><li>第7節 投資その他の資産（⑧-29付近）</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 売掛金の3区分（一般債権・貸倒懸念債権・破産更生債権等）と、破産更生債権等だけが投資その他の資産に入る理由を言えるか</li><li class=\"mm-check\">☐ 有形固定資産の定義の3ポイント（通常の営業活動のため・休止中も含む・具体的形態）を、対比相手とセットで説明できるか</li><li class=\"mm-check\">☐ 非償却性資産4つ（土地・建設仮勘定・借地権・地上権・電話加入権）と、それぞれ償却しない理由を言えるか</li><li class=\"mm-check\">☐ 購入の取得原価の算定式と、付随費用を算入する理由2つ・算入しないことができる根拠（重要性の原則）を説明できるか</li><li class=\"mm-check\">☐ 稼働前借入利子を原則算入しない理由3つと、例外的に算入できる2要件を言えるか</li><li class=\"mm-check\">☐ 稼働前利息の算入を認める政策的配慮（資金調達への悪影響の回避）を説明できるか</li><li class=\"mm-check\">☐ 現物出資では公正な評価額が取得原価になることを言えるか</li><li class=\"mm-check\">☐ 同種資産の交換＝帳簿価額、異種資産の交換＝時価となる理由（投資の継続性・清算、取得原価主義）を説明できるか</li><li class=\"mm-check\">☐ 贈与で譲り受け資産の時価を使う理由2つ（比較可能性・従属的に決定できない）を言えるか</li><li class=\"mm-check\">☐ 原価即価値説と原価即事実説の違いと、不等価交換のときだけ両説が問題になる理由を説明できるか</li><li class=\"mm-check\">☐ 資本的支出と収益的支出の区別と処理（取得原価算入／発生時費用）を例で言えるか</li><li class=\"mm-check\">☐ 正規の減価償却の定義（計画的・規則的）と、棚卸資産との違い（原価が目に見えない）を説明できるか</li><li class=\"mm-check\">☐ 減価償却の副次的効果2つ（固定資産の流動化・自己金融効果）と、資金留保効果との違いを数字例で説明できるか</li><li class=\"mm-check\">☐ 物質的減価・機能的減価×予測可能・不可能の4象限の処理（償却に折り込む／臨時損失／プロスペクティブ）を言えるか</li><li class=\"mm-check\">☐ プロスペクティブ方式とキャッチアップ方式の処理の違いを、8,000・800・4年の数値例で再現できるか</li><li class=\"mm-check\">☐ 定額法・定率法・級数法・生産高比例法のメリット（特に定率法の4つ）を言えるか</li><li class=\"mm-check\">☐ 一般的耐用年数と個別的耐用年数の違いと、選択適用であることを説明できるか</li><li class=\"mm-check\">☐ 総合償却の特徴2つ（除却損を計上しない・平均耐用年数後も償却継続）を言えるか</li><li class=\"mm-check\">☐ 減耗償却と取替法が「減価償却ではない」理由と、取替法が認められる理由2つを説明できるか</li><li class=\"mm-check\">☐ BS表示で間接控除が原則である理由（再投資額の明示）と、減価償却費のPL区分4つ（製造原価・販管費・営業外費用×2）を言えるか</li><li class=\"mm-check\">☐ 備忘価額1円の意味を説明できるか</li><li class=\"mm-check\">☐ 無形固定資産の処理（残存価額ゼロ・直接法・定額法）と、それぞれ有形と異なる理由を説明できるか</li><li class=\"mm-check\">☐ 買入のれんは計上でき、自己創設のれんは計上できない理由を説明できるか</li><li class=\"mm-check\">☐ 投資その他の資産に入る項目（長期もの・投資不動産など）を挙げられるか</li><li class=\"mm-check\">☐ Master English：Contribution in Kind、without Consideration、Composite Depreciation、Extraordinary Depreciation、Depletion の意味を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第9章（⑨-1 ～ ⑨-11）重要度（テキスト表示）：短答 ★☆☆ ／ 論文 ☆☆☆（5項目の列挙・償却期間は短答A、臨時巨額の損失は短答A）講義構成：9_1（58:20、単独パート、末尾にMaster English）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>繰延資産は5項目（株式交付費・社債発行費・創立費・開業費・開発費）の限定列挙。章の半分は「なぜ5項目だけなのか、なぜ資産として載るのか」という制度の成り立ち（旧商法8項目→会社法改正→実務対応報告）に割かれ、静態論と動態論の折衷として現行制度を理解するのが講義の芯。</li><li>ポイントは「繰延資産は財産価値があるから載るのではない。原則は費用処理で、PL（期間損益計算の適正化）を重視した結果として、消極的・結果的にBSに残るだけ」という理解。最後に、名前が似ているが全く別物の「臨時巨額の損失の繰延経理」を対比する。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"制度の歴史：8項目から5項目へ（テキスト⑨-3付近）\">制度の歴史：8項目から5項目へ（テキスト⑨-3付近）</h4><ul class=\"mm-ul\"><li>旧商法の時代、繰延資産は<strong>8項目</strong>が法律に列挙され、企業会計原則（第三・四の四）にも8項目が載っていた。ただし企業会計原則には償却年数の定めがなく、<strong>償却年数は旧商法が定めていた</strong>。</li><li>平成18年（2006年）5月1日の会社法施行の際、この8項目と償却年数の定めは引き継がれなかった。理由は、国際的に見ても<strong>会計のことに法律が口を出すのはおかしい</strong>（会計と法律は別物）から。結果として「何年で償却するのか」が宙に浮いた。</li><li>約1か月後の平成18年6月6日、実務対応報告「<strong>繰延資産の会計処理に関する当面の取扱い</strong>」が出て、<strong>5項目</strong>と償却年数を規定した。実務対応報告は会計基準そのものではなく、会計基準を補足する実務指針。これにより企業会計原則の8項目の記載は<strong>死文化</strong>した。</li></ul><h4 class=\"mm-h3\" data-sec=\"静態論と動態論の折衷としての現行制度（テキスト⑨-3）\">静態論と動態論の折衷としての現行制度（テキスト⑨-3）</h4><ul class=\"mm-ul\"><li><strong>静態論</strong>（旧商法の時代の考え方。財産目録を作って解散する世界で、債権者保護が目的）：キーワードは<strong>財産的価値</strong>。財産的価値を有しないものは、計上するにしても<strong>限定すべき</strong>であり、計上しても<strong>早期償却すべき</strong>（創立費のような売れないものを財産目録に載せたくないし、載せてもさっさと消すべき）。</li><li><strong>動態論</strong>（現在の考え方。PLで収益力を開示する世界）：繰延資産を計上する論拠は<strong>期間損益計算の適正化</strong>。将来の収益獲得が期待される支出を資産計上し、<strong>効果の及ぶ期間で償却</strong>して売上と対応させる。この論理だけなら5項目に限定する必要はなく、広告宣伝費や接待交際費まで繰り延べてよいことになる。</li><li>現行制度は両者の<strong>折衷案</strong>：動態論の論拠（費用収益対応）を認めつつ、静態論の歯止めとして<strong>5項目に限定列挙</strong>し、償却期間を定めて早期に消していく。</li></ul><h4 class=\"mm-h3\" data-sec=\"繰延資産の定義と資産性（テキスト⑨-1）\">繰延資産の定義と資産性（テキスト⑨-1）</h4><ul class=\"mm-ul\"><li>原則は<strong>費用処理</strong>。5項目についても「容認として」資産計上ができるにすぎない。</li><li>定義（企業会計原則の注解15と同旨）の3要素：<ol class=\"mm-ol\"><li><strong>既支出</strong>：支払が完了している。</li><li><strong>既費消</strong>：これに対応する役務の提供を受けた（「費消」は消費と同じ意味）。</li><li><strong>その効果が将来にわたって発現する</strong>。</li><li>繰延資産を繰延資産たらしめているのは③。接待交際費や広告宣伝費も①②は満たすが、将来の売上が確実とはいえないので③を満たさず、資産計上は認められない。創立費は「創立したからこそ売上が上がる」ので効果が確実。</li></ol></li><li><strong>資産性の誤解に注意</strong>：繰延資産は積極的に財産価値があるからBSに載るのではない。費用と収益を対応させてPLを適正化した結果として、消極的・結果的にBSに残っているだけ。</li></ul><h4 class=\"mm-h3\" data-sec=\"繰延資産と前払費用の違い（テキスト⑨-2）\">繰延資産と前払費用の違い（テキスト⑨-2）</h4><ul class=\"mm-ul\"><li>共通点：①両者とも本来費用とすべきものの繰延べ（費用の繰延べ）、②両者とも<strong>既支出</strong>（払い終わっている）。</li><li>相違点：<ul class=\"mm-ul\"><li><strong>前払費用</strong>（例：前払家賃）は<strong>未費消</strong>（まだ住んでいない＝役務の提供を受けていない）で、<strong>財産価値がある</strong>（今年払った分、将来の支出が軽減される）。</li><li><strong>繰延資産</strong>は<strong>既費消</strong>（設立サービスなどを受け終わっている）で、<strong>財産価値はない</strong>（期間損益計算の適正化のために計上しただけ）。</li></ul></li><li>繰延資産は<strong>費用性資産</strong>。表示はBSの大項目の3番目に「繰延資産」として独立表示され、償却は<strong>直接控除</strong>（再投資＝取替投資を前提としないので、累計額を開示する必要がない。創立費を5年後に創立し直すことはないため、第8章の有形固定資産の間接控除と対比）。</li></ul><h4 class=\"mm-h3\" data-sec=\"各論（1）：株式交付費（テキスト⑨-4）\">各論（1）：株式交付費（テキスト⑨-4）</h4><ul class=\"mm-ul\"><li>具体例：株式募集のための広告費、金融機関・証券会社の取扱手数料、株券の印刷代など。</li><li>資産計上が容認されるのは<strong>増資など企業規模拡大のための支出</strong>（企業内にキャッシュが入り、将来の売上と償却費を対応させられる）。</li><li><strong>株式分割・株式無償割当ての際の印刷代は資産計上できない</strong>（支出時に費用処理）。1株が2株になるだけで企業内に1円も入ってこず、売上に結びつかないので対応が成立しない。</li><li>資本取引・損益取引区分の原則との関係（第2章の復習）：日本基準は<strong>取引相手</strong>で区別する（株主との取引＝資本取引、印刷会社などの第三者との取引＝損益取引）。だから出資100のうち印刷代2は費用になる。一方<strong>IFRSは取引の性質</strong>で区別し、増資という一つの取引から生じたものはまとめて資本取引として98を資本とする。日本が費用処理を採る論拠：①株式発行費は資金調達コストであり支払利息に似ている、②純額98にしてしまうと、調達コストがいくらかかったか（会社の業績・経営の巧拙）が分からなくなる。</li></ul><h4 class=\"mm-h3\" data-sec=\"各論（2）：社債発行費（テキスト⑨-5付近）\">各論（2）：社債発行費（テキスト⑨-5付近）</h4><ul class=\"mm-ul\"><li>社債の印刷代金など。論点はほぼなく、唯一のポイントは<strong>新株予約権付社債</strong>の新株予約権部分の印刷代：本体を一括法（社債にまとめて処理）で扱う以上、その印刷代も社債発行費にまとめてよい。</li></ul><h4 class=\"mm-h3\" data-sec=\"各論（3）：創立費・開業費（テキスト⑨-7 ～ ⑨-8）\">各論（3）：創立費・開業費（テキスト⑨-7 ～ ⑨-8）</h4><ul class=\"mm-ul\"><li><strong>創立費</strong>：範囲は狭い。定款の作成・認証費用（公証人への認証料）、設立登記の費用など、会社設立そのものにかかる費用。<ul class=\"mm-ul\"><li>余談：会社法には創立費を資本金から減額できる規定があったが、当面の取扱い（平成18年6月6日）で「原則費用・容認として繰延資産計上」と定められ、その規定は約1か月で死文化した。</li></ul></li><li><strong>開業費</strong>：創立費より範囲が広く、開業前の費用（賃借料、開業前の広告宣伝費、通信交通費、消耗品費など）を広く含む。ただし歯止めとして、<strong>直接支出したもの・本当に必要なものだけ</strong>（開業前に不要なコピー機10台分まで入れるようなことは不可）。</li></ul><h4 class=\"mm-h3\" data-sec=\"各論（4）：開発費（テキスト⑨-9付近）\">各論（4）：開発費（テキスト⑨-9付近）</h4><ul class=\"mm-ul\"><li>開発費は、新技術・新経営組織の採用のための費用、資源の開発のための費用など。</li><li><strong>経常費の性質を持つものは開発費に含まれず、資産計上できない</strong>（毎年の市場調査費のようなものは、プロジェクトもなく売上に結びつかないので費用処理）。</li><li>資産計上が容認されるのは<strong>特別なプロジェクト</strong>がある場合（講義例：ビールを主婦層にも売るための特別プロジェクトで人気タレントを起用したCM費用のように、将来の売上が見込めるもの）。</li><li><strong>研究開発費は資産計上できない（費用処理）</strong>。開発費の「新技術の採用」は確立した特許・技術をそのまま使うことで売上が確実だが、「研究」は新製品・新技術を探る雲をつかむような話で成功が見えない（新薬の成功確率は30万分の1）。「研究」は「採用」より手前の段階。</li></ul><h4 class=\"mm-h3\" data-sec=\"償却のまとめ（テキスト⑨-9 ～ ⑨-10）\">償却のまとめ（テキスト⑨-9 ～ ⑨-10）</h4><ul class=\"mm-ul\"><li>5項目の整理：<strong>新株予約権発行費は株式交付費に含める</strong>（株券の前売りチケットだから）。償却期間の覚え方：<strong>漢字5文字（株式交付費・社債発行費）は3年以内、漢字3文字（創立費・開業費・開発費）は5年以内</strong>。</li><li>例外2つ：<ol class=\"mm-ol\"><li><strong>社債発行費は社債の償還期間</strong>で償却できる（社債が存続する限り効果があると考えられる。10年の社債なら10年）。</li><li><strong>開発費</strong>は、効果の及ぶ期間が償却期間より短い場合は、その期間で償却を終える。</li></ol></li><li>償却方法：原則は<strong>定額法</strong>（目に見えないものなので価値が減っていくことを仮定する）。例外として<strong>社債発行費は利息法</strong>も認められる（社債発行費は金利の性質を有し、借入金の支払利息と似ているため。利息法は定額法に対する定率法のようなイメージで、実効金利で配分する方法）。</li><li>償却費の表示区分：原則は<strong>営業外費用</strong>（本業ではないから）。例外：<ul class=\"mm-ul\"><li><strong>開業費は販売費及び一般管理費も可</strong>。時系列で見ると、創立費は会社成立前で売上からほど遠いので営業外費用だが、開業費は営業開始間近で売上に対応しそうなものは販管費でもよい。</li><li><strong>開発費は売上原価または販管費</strong>（工場のラインの横で研究データ取りをしているなら製造原価→売上原価、独立した研究所なら販管費、と内容による）。</li></ul></li><li><strong>一時償却</strong>：効果が期待されなくなった場合は、未償却残高を一時償却しなければならない（起用タレントの引退・不祥事でプロジェクトの効果が消えた場合など）。</li><li><strong>月数償却</strong>が現行の扱い。旧商法時代は<strong>年償却</strong>だった（価値のないものを早くBSから消したいので、1か月しか使っていなくても1年分に切り上げて償却していた）という歴史がある。</li><li><strong>継続性の原則</strong>：繰延資産に計上するか費用処理するかの選択にも適用される。一度繰延資産にした支出を翌年から費用処理に変えるのは<strong>会計方針の変更</strong>として扱い、<strong>遡及修正</strong>（過去の決算書の作り直し）が必要。ただし支出内容自体が変わった場合（今年は無償割当て増資など）は方針変更ではないので遡及は不要。初めての支出であれば継続性の問題は生じない。</li></ul><h4 class=\"mm-h3\" data-sec=\"臨時巨額の損失と繰延経理（テキスト⑨-11）― 短答A\">臨時巨額の損失と繰延経理（テキスト⑨-11）― 短答A</h4><ul class=\"mm-ul\"><li>繰延資産とは<strong>全く別物</strong>。企業会計原則の注解10に基づく制度で、次の<strong>3要件</strong>をすべて満たす場合に、被った損失を資産計上（繰延経理）できる：<ol class=\"mm-ol\"><li>天災等が発生したこと</li><li>巨額の損失を被ったこと</li><li><strong>法令が発動</strong>されたこと</li></ol></li><li>東日本大震災でも法令は発動されなかった（制度上あるだけで、発動のハードルは極めて高い）。</li><li>趣旨は会計理論ではなく<strong>財務政策上の特別の配慮</strong>：被災企業が再建のために出資を募るには配当を行える状態が必要だが、巨額の損失を一時に計上すると赤字で配当できない。そこで損失を繰り延べて配当可能性を確保し、資金調達を助ける。費用収益対応という論拠のある繰延資産とは性格が正反対。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第9章分）\">Master English（第9章分）</h4><ul class=\"mm-ul\"><li>Deferred Assets（繰延資産）は既習。5項目：Share Issuance Costs（株式交付費。Stock Issuance Costsとも）、Bond Issuance Costs, etc.（社債発行費等）、Stock Acquisition Rights Issuance Costs（新株予約権発行費。Warrant Issuance Costsとも。warrant＝権利を保障する証明書）、Organization Costs（創立費）、Start-up Costs／Opening Costs（開業費）、Development Costs（開発費）。Research &amp; Development Costs（研究開発費）。</li><li>繰延資産の英語は Costs に複数形の s が付くことが多い（いろいろな費用の集まりで一つの勘定科目になっているため）。</li><li>センテンス：\"Under IFRS, share issuance costs are deducted from equity and are not recognized as expenses.\"（IFRSでは株式交付費は資本から控除され費用として認識されない。日本基準では費用処理が必要なので、Under Japanese GAAP なら誤り）、\"The company amortizes bond issuance costs over the redemption period of the bonds using the straight-line method.\"（社債発行費を社債の償還期間にわたり定額法で償却している。amortize＝償却：有形固定資産は depreciation、無形・繰延資産は amortization。redemption period＝償還期間、straight-line method＝定額法）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>繰延資産のキーワードは「原則費用・5項目は容認」。そして資産性は財産価値ではなく費用収益対応から来る消極的なもの、という点を誤解しないこと。</li><li>定義の3要素のうち、繰延資産を繰延資産たらしめているのは「効果が将来にわたって発現する」こと。広告宣伝費・接待交際費がダメな理由はここ。</li><li>株式交付費は「増資なら可、株式分割・無償割当てなら不可」。日本基準（取引相手で区別）とIFRS（取引の性質で区別）の対比も押さえる。</li><li>開発費と研究開発費の区別：「採用」（確立した技術を使う＝売上確実）は開発費になりうるが、「研究」（成功が見えない）は費用処理。</li><li>償却期間は「漢字5文字＝3年、漢字3文字＝5年」。例外は社債発行費の償還期間と、開発費の効果期間。</li><li>繰延資産と繰延経理（臨時巨額の損失）は名前が似ているが全くの別物。後者は法令発動が要件で、政策的配慮によるもの。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 繰延資産総論（⑨-1 ～ ⑨-3）<ul class=\"mm-ul\"><li>繰延資産の意義・定義と前払費用との比較（⑨-1 ～ ⑨-2）</li><li>繰延資産の歴史的沿革と静態論・動態論（⑨-3）</li></ul></li><li>第2節 繰延資産各論（⑨-4 ～ ⑨-10）<ul class=\"mm-ul\"><li>株式交付費（⑨-4）・社債発行費等（⑨-5付近）</li><li>創立費・開業費（⑨-7 ～ ⑨-8）</li><li>開発費と研究開発費（⑨-9付近）</li><li>繰延資産の償却（⑨-9 ～ ⑨-10）</li></ul></li><li>第3節 臨時巨額の損失（⑨-11）</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 繰延資産の5項目を挙げ、限定列挙であることを言えるか</li><li class=\"mm-check\">☐ 旧商法8項目→会社法で引き継がれず→実務対応報告「当面の取扱い」で5項目になった経緯（平成18年5月1日・6月6日）を説明できるか</li><li class=\"mm-check\">☐ 静態論（財産的価値・限定すべき・早期償却）と動態論（期間損益計算の適正化）の対比と、現行制度が折衷であることを説明できるか</li><li class=\"mm-check\">☐ 繰延資産の定義の3要素（既支出・既費消・効果が将来に発現）を言え、なぜ広告宣伝費が繰り延べられないかを説明できるか</li><li class=\"mm-check\">☐ 繰延資産の資産性が「消極的・結果的」なものである理由を説明できるか</li><li class=\"mm-check\">☐ 繰延資産と前払費用の共通点2つ・相違点（未費消か既費消か、財産価値の有無）を説明できるか</li><li class=\"mm-check\">☐ 繰延資産の償却が直接控除である理由（再投資を前提としない）を言えるか</li><li class=\"mm-check\">☐ 株式交付費で資産計上できる場合（増資）とできない場合（株式分割・無償割当て）の区別と理由を説明できるか</li><li class=\"mm-check\">☐ 資本取引・損益取引の区別について、日本基準（取引相手）とIFRS（取引の性質）の違いと、日本が費用処理を採る論拠2つを言えるか</li><li class=\"mm-check\">☐ 新株予約権付社債の新株予約権部分の印刷代を社債発行費に含めてよい理由（一括法）を言えるか</li><li class=\"mm-check\">☐ 創立費（範囲が狭い）と開業費（範囲が広いが直接支出したものに限る）の違いを説明できるか</li><li class=\"mm-check\">☐ 開発費に含まれるものと含まれないもの（経常費・研究開発費）の区別を、プロジェクトの有無で説明できるか</li><li class=\"mm-check\">☐ 償却期間（株式交付費・社債発行費は3年以内、創立費・開業費・開発費は5年以内）と例外2つ（社債の償還期間・開発費の効果期間）を言えるか</li><li class=\"mm-check\">☐ 償却方法が原則定額法、社債発行費は利息法も可である理由（金利の性質）を説明できるか</li><li class=\"mm-check\">☐ 償却費の表示区分（原則営業外費用、開業費は販管費も可、開発費は売上原価または販管費）を理由とともに言えるか</li><li class=\"mm-check\">☐ 一時償却が必要な場合と、月数償却（旧商法では年償却）の歴史を説明できるか</li><li class=\"mm-check\">☐ 繰延資産の会計処理の変更が会計方針の変更として遡及修正を要すること（支出内容の変化は除く）を説明できるか</li><li class=\"mm-check\">☐ 臨時巨額の損失の繰延経理の3要件と、その趣旨（財務政策上の配慮・配当可能性の確保）を繰延資産との違いとともに説明できるか</li><li class=\"mm-check\">☐ Master English：Share Issuance Costs、Stock Acquisition Rights、Organization Costs、Development Costs の意味を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第10章（⑩-1 ～ ⑩-17）重要度（テキスト表示）：短答 ★★☆ ／ 論文 ☆☆☆（引当金の4要件・債務保証の取扱いが短答A）講義構成：10_1（72:40、負債総論＋引当金）＋ 10_2（57:03、引当金の比較論点＋偶発債務と偶発損失、末尾にMaster English）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>負債会計の根拠条文は、今も企業会計原則の注解18しかない。だからこの章は「どの考え方（静態論／動態論＝収益費用アプローチ／資産負債アプローチ）で負債・引当金を捉えるか」の対比が全体を貫く。</li><li>前半は負債の定義と分類（法的債務性の有無で計上根拠が変わる）、負債を時価評価しない理由（負債のパラドックス）、そして引当金の4要件と分類・各論。後半は引当金と周辺制度（減価償却累計額・積立金・未払費用・繰延資産・準備金）の比較と、偶発債務→引当金→確定債務という「ランクアップ」の流れで債務保証を軸に整理する。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"負債の定義（テキスト⑩-1）\">負債の定義（テキスト⑩-1）</h4><ul class=\"mm-ul\"><li>概念フレームワークの負債の定義は「過去の取引又は事象の結果として、報告主体が支配している<strong>経済的資源を放棄もしくは引き渡す義務</strong>」。資産の定義と途中まで同じで、最後が「引き渡す義務」になる。簡単に言えば、買掛金（1か月後に払う）も借入金（返済する）も「引き渡す義務」。</li></ul><h4 class=\"mm-h3\" data-sec=\"負債の分類：法的債務性の有無（テキスト⑩-1 ～ ⑩-2）\">負債の分類：法的債務性の有無（テキスト⑩-1 ～ ⑩-2）</h4><ul class=\"mm-ul\"><li>この分類は<strong>負債の計上根拠（論拠）に影響する</strong>点が重要。</li><li><strong>法律上の債務</strong>（法的債務性あり）：<ul class=\"mm-ul\"><li><strong>確定債務</strong>：支払うことが確定しているもの。財産目録に載るような負債（相続の財産目録に載る借金のイメージ）。</li><li><strong>条件付債務</strong>：支払（取引）が未確定で、ある条件が整ったときに確定するもの。例：退職給付引当金（退職したら払う）、製品保証引当金（製品が壊れて持ち込まれたら払う）。</li></ul></li><li><strong>会計上の債務</strong>（法的債務性なし）：未払費用・前受収益などの<strong>経過勘定項目</strong>と、<strong>修繕引当金</strong>。法的根拠はないが、適正な期間損益計算（PL重視）の結果として、繰入額の<strong>相手勘定</strong>としてBSに載っているだけ。<ul class=\"mm-ul\"><li>修繕引当金は負債の定義（引き渡す義務）を満たさない。修繕は義務ではなく<strong>必要性</strong>にすぎない（修繕しなくてもよい）。それでもBSに載るのは費用収益対応のため：今期の売上に対応する修繕費（来期発生）を見越し計上すると、相手勘定としてBSに載らざるを得ない。</li></ul></li><li>考え方との対応：<strong>静態論</strong>では負債は確定債務のみ。<strong>動態論（収益費用アプローチ）</strong>ではPLを重視する分、条件付債務・経過勘定・修繕引当金まで負債の範囲が広がる。</li><li><strong>資産負債アプローチ</strong>（IFRS。会計ビッグバン以降、日本にもハイブリッドで入ってきた）で考えると、負債の定義に合致するかで判断するので、修繕引当金は引き渡す義務がないため<strong>負債の部への計上は否定される</strong>（講師の喩え：三度の食事ではなく「三時のおやつ」。食べなくても死なない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"流動・固定分類と表示の特例（テキスト⑩-2 ～ ⑩-3）\">流動・固定分類と表示の特例（テキスト⑩-2 ～ ⑩-3）</h4><ul class=\"mm-ul\"><li>流動固定分類はBS表示に影響する論点。資産と同じく正常営業循環基準＋一年基準で分ける（支払手形・買掛金・前受金は流動、借入金は営業外なので一年基準で1年超は長期借入金＝固定負債）。</li><li><strong>退職給付引当金はワンイヤールールの適用を受けず、常に固定負債</strong>（退職は通常1年を超えるため、全額固定でよい）。</li><li>関係会社・従業員からの長期借入金が長期借入金総額の<strong>5%を超える</strong>場合は、別科目で表示する（無利子・超長期など取引条件が異なる可能性があるため）。</li></ul><h4 class=\"mm-h3\" data-sec=\"負債の評価と「負債のパラドックス」（テキスト⑩-3）\">負債の評価と「負債のパラドックス」（テキスト⑩-3）</h4><ul class=\"mm-ul\"><li>負債は時価でBSに載せたことがない。ほぼ<strong>簿価（契約額・額面）</strong>で計上する（唯一の例外は将来扱う資産除去債務のみ、時価で載せる）。</li><li>時価とは将来キャッシュフローを割引率で割り引いた現在価値。固定金利の借入金（毎年5万の利息＋3年後に元本100万）を時価評価すると：自社の業績が悪化→銀行の要求金利（割引率）が上がる→分子（将来CF）は一定なのに分母が大きくなる→<strong>負債の時価は小さくなる</strong>。業績が悪い会社ほどBSの負債が小さく見えるのはおかしい。これが<strong>負債のパラドックス</strong>で、負債を時価評価せず額面で計上する落とし所の理由。</li></ul><h4 class=\"mm-h3\" data-sec=\"引当金の4要件（テキスト⑩-6）― 最重要\">引当金の4要件（テキスト⑩-6）― 最重要</h4><ul class=\"mm-ul\"><li>根拠は<strong>企業会計原則の注解18</strong>。負債に関する会計基準は昭和24年制定の注解18しか今も存在しない（リース・減損・金融商品の基準はあるのに負債の基準はない）。将来「負債会計基準」ができれば注解18は死文化するかもしれないと言われている。</li><li><strong>引当金の4要件</strong>（講師：「知らない会計士は会計士じゃない」レベル）：<ol class=\"mm-ol\"><li><strong>将来の特定の費用又は損失</strong>であること</li><li>その発生が<strong>当期以前の事象に起因</strong>すること</li><li>発生の<strong>可能性が高い</strong>こと</li><li>その金額を<strong>合理的に見積もることができる</strong>こと</li></ol></li><li>4要件を満たさない例：地震損失引当金は①は満たしても②～④を満たさないので計上できない。</li></ul><h4 class=\"mm-h3\" data-sec=\"日本とIFRSの引当金の論拠の違い（テキスト⑩-6 ～ ⑩-7）\">日本とIFRSの引当金の論拠の違い（テキスト⑩-6 ～ ⑩-7）</h4><ul class=\"mm-ul\"><li><strong>日本＝収益費用アプローチ（費用収益対応の原則）</strong>：企業会計原則が作られた時代の考え方そのもの。今年の売上を原因として来年発生する貸倒損失を見越し計上し、貸倒引当金は<strong>繰入額の相手勘定</strong>としてBSに載る（修繕引当金と同じ構造）。注解18に修繕引当金が列挙されていること自体が、日本が収益費用アプローチで引当金を考えている証拠。</li><li><strong>IFRS＝資産負債アプローチ</strong>：貸倒引当金は、負債の定義（将来お金が返ってこない分は実質的に経済的資源を引き渡す義務）からも、資産の定義（売掛金100のうち10返ってこないなら経済的資源は90しかない）からも、計上の根拠を説明する。</li><li>少数説として<strong>原因発生主義</strong>：通常の発生主義（経済的価値の減少が実際に発生したら費用）より広く、実際に発生していなくても<strong>原因さえ当期に発生していれば</strong>当期に費用・負債を計上してよいとする立場。日本の引当金の根拠をここに求める学者もいるが少数派で、多数派は費用収益対応の原則。</li></ul><h4 class=\"mm-h3\" data-sec=\"引当金の分類（テキスト⑩-6 ～ ⑩-7）\">引当金の分類（テキスト⑩-6 ～ ⑩-7）</h4><ul class=\"mm-ul\"><li>PLの観点（借方の繰入額の性格）：<ul class=\"mm-ul\"><li><strong>費用性引当金</strong>：費用収益対応の原則で説明できる通常の引当金。繰入額の区分は内容により製造原価・販売費及び一般管理費・営業外費用。</li><li><strong>損失性引当金</strong>：債務保証・損害賠償など<strong>異常な損失</strong>に対する引当金。売上と対応しないので費用収益対応では説明できず、<strong>保守主義の原則</strong>に論拠を求める。繰入額は<strong>特別損失</strong>。</li><li><strong>収益控除性引当金</strong>（売上割戻引当金など）：繰入額を売上から直接控除していたが、<strong>収益認識基準により廃止（死文化）</strong>。将来割戻しが見込まれるなら、そもそも売上を減額後の金額で計上する。<strong>返品調整引当金</strong>も同様に死文化（返品が見込まれる分は売上に上げない）。</li></ul></li><li>BSの観点：<ul class=\"mm-ul\"><li><strong>評価性引当金</strong>＝<strong>貸倒引当金のみ</strong>（一択）。資産（受取手形・売掛金）から控除する形で資産の部にマイナス表示される唯一の引当金。「貸倒引当金が負債の部に計上される」は絶対に×。</li><li><strong>負債性引当金</strong>：負債の部に載るもの。さらに、法的債務性のある<strong>債務性引当金</strong>（＝条件付債務。条件を満たせば財産目録に載る）と、法的債務性のない<strong>非債務性引当金</strong>（＝会計上の債務。PL重視で相手勘定として載る。例：修繕引当金）に分かれる。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"引当金の各論（テキスト⑩-8 ～ ⑩-10）\">引当金の各論（テキスト⑩-8 ～ ⑩-10）</h4><ul class=\"mm-ul\"><li><strong>貸倒引当金の表示</strong>：減価償却累計額と全く同じ構造。原則は受取手形・売掛金それぞれから間接控除、例外として合算表示＋注記、さらに純額表示＋注記も可。</li><li><strong>製品保証引当金</strong>：前提は<strong>無償保証</strong>。今年の売上に対応して来年発生する無償修理の費用を見越し計上する（費用収益対応）。<strong>有償保証なら引当金は不要</strong>（将来、修理費用に見合う収益が立つので将来同士で対応する）。</li><li><strong>賞与引当金</strong>：計上論拠は<strong>発生主義</strong>。支給対象期間（例：12月1日～5月31日）のうち決算日までに経過した期間分を見積額に乗じて計上する（予想30万×4か月/6か月＝20万）。あくまで予想・未確定だから引当金になる。支給対象期間が決算日までに終わり金額が<strong>確定</strong>しているなら、引当金ではなく<strong>未払賞与（未払費用）</strong>にする（見積りの余地がないものは引当金ではない）。</li><li><strong>修繕引当金とIFRS</strong>：日本は計上可だが、IFRSは義務でないため計上不可。その代わりIFRSでは、減価償却で資産価値を減額しておき、実際に修繕したときに<strong>修繕による資産価値の復活</strong>（資産の増額）を認める処理をする（航空機の例）。</li><li><strong>株主優待引当金</strong>：注解18の列挙にはないが計上が認められる引当金。株主優待は配当の一種とも捉えられるため<strong>会社法</strong>に定めがある（法律が会計に口を出す珍しい例）。計上論拠は製品保証引当金と同じ収益費用アプローチ（今年株主になったことと、将来クーポン等を渡す義務が対応する）。</li><li>引当金の表示区分のまとめ：負債性引当金には一年基準の適用があり原則は流動負債だが、<strong>退職給付引当金と特別修繕引当金だけは固定負債</strong>（特別修繕は船舶のドックなど数年に1回の大規模修繕で、周期的に発生し通常1年を超える）。</li><li><strong>引当金にも自己金融効果（資金留保効果）がある</strong>：繰入額は非現金支出費用なので、同額が企業内に留保される。減価償却費と同じ。ただしあくまで副次的効果で、主目的は適正な期間損益計算。</li></ul><h4 class=\"mm-h3\" data-sec=\"引当金の認識：蓋然性をめぐる日本とIFRS（テキスト⑩-11）\">引当金の認識：蓋然性をめぐる日本とIFRS（テキスト⑩-11）</h4><ul class=\"mm-ul\"><li>日本は4要件の「発生の可能性が高い」ことを厳格に要求する。可能性が低ければ（例：1%の確率で100の損失）計上しない、<strong>All or Nothing</strong>の考え方。</li><li>IFRSは蓋然性（可能性）を金額に織り込み、<strong>確率加重平均（期待値）</strong>で部分的に計上する（1%×100＋99%×0＝1だけ引当てる）。</li><li>「蓋然性」という用語は概念フレームワークでも出てくるので見慣れておく。将来、日本に負債会計基準ができればIFRS型に変わるかもしれないと言われている。</li></ul><h4 class=\"mm-h3\" data-sec=\"引当金と周辺制度の比較（テキスト⑩-12 ～ ⑩-13）\">引当金と周辺制度の比較（テキスト⑩-12 ～ ⑩-13）</h4><ul class=\"mm-ul\"><li><strong>減価償却累計額との比較</strong>：共通点は両者とも資産の控除項目としてBS貸方に載ること。相違点は、貸倒引当金が<strong>未発生</strong>の損失に対するものであるのに対し、減価償却累計額は<strong>既発生</strong>の原価の配分であること（今年もう設備を使った＝原価は発生済み）。</li><li><strong>積立金との比較</strong>（例：新築積立金）：積立金は繰越利益剰余金から振り替えて<strong>純資産の部</strong>に表示し、配当されないようブロックする（貯金のイメージ）。共通点は両者とも資金留保効果があること。相違点は趣旨（引当金は期間損益計算の適正化が主目的で資金留保は副次的／積立金は資金留保が主目的）と表示場所。</li><li><strong>未払費用との比較</strong>：共通点は未支出であること・当期の費用になること。相違点は、未払費用は<strong>既費消</strong>（電気はもう使っている）だが負債性引当金は<strong>未費消</strong>（まだ修繕を受けていない）であること、引当金は見積りゆえ<strong>恣意性が介入するおそれ</strong>があるが未払費用（電気料金など）は契約で決まっていて見積りの余地がないこと。</li><li><strong>繰延資産との比較</strong>：共通点は両者とも適正な期間損益計算のために計上が認められる（動態論・収益費用アプローチ）こと。相違点は、①引当金は<strong>未費消・未支出</strong>、繰延資産は<strong>既費消・既支出</strong>、②繰延資産は<strong>5項目限定列挙</strong>（それ以外は絶対にダメ。実務で5項目以外の繰延資産を見ることは絶対にない）だが、引当金は<strong>4要件さえ満たせば何でも計上可能</strong>（ポイント引当金など、注解18の列挙以外の引当金も実務には多数ある）。</li></ul><h4 class=\"mm-h3\" data-sec=\"準備金の2類型（テキスト⑩-13）\">準備金の2類型（テキスト⑩-13）</h4><ul class=\"mm-ul\"><li><strong>租税特別措置法上の準備金</strong>（海外投資等損失準備金、輸入製品国内市場開拓準備金、特別償却準備金）：趣旨は<strong>産業育成</strong>で、その裏には税務上の恩恵がある（例：特別償却準備金は、IT設備を買えば初年度30%の特別償却を認めて節税させる。国策のエサ。計算で一番出る）。租税特別措置法は時限立法。引当金の4要件を満たせば引当金にできるが、実際は④（金額の合理的見積り）を満たさないことがほとんどで、その場合は引当金にはならず<strong>純資産の部に「〜準備金」</strong>として計上される。会計は税務上の恩恵には道を譲らない。</li><li><strong>特別法上の準備金</strong>（渇水準備金＝水力発電会社が渇水に備える、責任準備金＝保険会社が保険金支払に備える）：趣旨は<strong>社会の公共性</strong>（発電できない・保険金が払われないと社会が困る）。これらも4要件（特に③④）を満たさないことが多いが、取扱いが違い、<strong>固定負債と純資産の間に「特別法上の引当金を含む準備金」という別区分</strong>を設けて計上できる（負債に準ずるものとして）。社会の公共性のために会計が道を譲っている。温度感の違いを押さえる。</li></ul><h4 class=\"mm-h3\" data-sec=\"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A\">偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A</h4><ul class=\"mm-ul\"><li><strong>偶発事象</strong>とは、利益又は損失の発生が不確実な状況が決算日現在に既に存在し、その不確実性が将来の事象によって確定するもの（講師の喩え：導火線に火がついた爆弾を抱えている状態）。</li><li><strong>偶発利益は計上禁止</strong>：<strong>未実現利益排除</strong>の観点から認められない（宝くじが当たるかもしれないからといって利益を計上できない）。</li><li><strong>偶発債務</strong>とは、債務保証・係争事件に係る賠償義務など、現実には発生していないが将来負担となる可能性のある債務。取扱いは原則<strong>注記</strong>（内容及び金額。重要性の乏しいものは省略可）。BSには載せられないが、利害関係者の注意を喚起するために開示する。注記が原則になるのは、通常は引当金の4要件のうち③（可能性が高い）と④（見積可能）を満たさないから。</li><li><strong>偶発債務を伴う偶発損失</strong>と<strong>伴わない偶発損失</strong>：債務保証は元々「卵（爆弾）」を抱えていて、それが孵化して損になる＝伴う偶発損失。貸倒は元々債務はなく、取引先が突然潰れて損になる＝伴わない偶発損失（注記する対象自体がないので、可能性があれば貸倒引当金を計上するだけ）。</li><li><strong>債務保証の段階的処理</strong>（財計第4章例題6の復習）：<ol class=\"mm-ol\"><li>保証しているだけの段階：発生可能性が高くないので4要件を満たさず、<strong>注記のみ</strong>（これが単なる偶発債務）。</li><li>債務者の経営が悪化し、可能性が高く金額も見積もれるようになった部分：<strong>引当金にランクアップ</strong>（債務保証損失引当金。繰入額は営業外費用又は特別損失、BSは一年基準で流動負債又は固定負債）。設例：子会社Aの借入金1,000を親会社が保証し、Aが倒産。確実に肩代わりする300は引当金、残り700はまだ要件を満たさず注記のまま。<strong>引当金にした分は注記額から控除する</strong>（二重計上の回避）。</li><li>全額を実際に肩代わりすることになった段階：引当金ではなく<strong>未払金（確定債務）</strong>になる。肩代わりした分は債務者への<strong>求償権</strong>（未収入金）を計上する（回収できるかは別問題として権利はある）。</li></ol></li><li>偶発債務の他の例：<strong>係争中の損害賠償責任</strong>、<strong>手形の割引・裏書をした場合の手形遡求義務</strong>（割引・裏書した手形の振出人が倒産すると、譲受人から返金を求められる義務）。どちらも債務保証と同じく「発生時は注記→4要件を満たせば引当金にランクアップ」の構造。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第10章分）\">Master English（第10章分）</h4><ul class=\"mm-ul\"><li>Current Liabilities（流動負債）／ Non-current Liabilities（固定負債。Fixed Liabilitiesとはあまり言わない。Long-term Liabilitiesとも。なお固定資産はFixed AssetsでもNon-current Assetsでもよい）</li><li>Notes Payable（支払手形。受取手形はNotes Receivable）、Accounts Payable - Trade（買掛金。略してAP）、Accounts Payable - Other（未払金。trade＝本業、other＝本業以外）、Accounts Receivable（売掛金。略してAR）、Advances Received（前受金。前払金はAdvance Payments）、Short-term Borrowings／Long-term Borrowings（短期・長期借入金）</li><li>引当金の英語：評価性引当金は <strong>Allowance</strong>（例：Allowance for Doubtful Accounts＝貸倒引当金）、負債性引当金は <strong>Provision</strong>（例：Provision for Special Repairs＝特別修繕引当金）</li><li>Loss on Guarantees（債務保証損失）、Loss on Compensation Claims（損害賠償損失。compensation＝賠償、claims＝請求）</li><li>Contingent Liability（偶発債務）／ Contingent Loss（偶発損失）。contingent＝不確定な・条件付きの</li><li>センテンス：負債の定義（\"…an obligation to transfer an economic resource…\"。transfer＝引き渡す）、貸倒引当金は受取手形及び売掛金（Notes and Accounts Receivable）に対する控除科目（contra asset account）として各科目から別々に（separately stated）控除して表示する</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>法的債務性の有無による分類は「計上根拠が違う」ことが本質。確定債務（静態論）→条件付債務・経過勘定・修繕引当金（動態論）と範囲が広がる流れで理解する。</li><li>修繕引当金は負債の定義を満たさない（義務ではなく必要性）。日本では費用収益対応で計上できるが、資産負債アプローチのIFRSでは計上できない。この対比は今後も繰り返し出る。</li><li>引当金の4要件は絶対暗記。根拠条文が企業会計原則注解18しかないという事実もセットで。</li><li>負債を時価評価しない理由は「負債のパラドックス」。業績が悪い会社の負債ほど小さく見えるのはおかしい、という一言で説明できるように。</li><li>債務保証は「注記→引当金→確定債務（未払金）」のランクアップで整理する。引当金にした分は注記から控除することも忘れない。</li><li>偶発利益は未実現利益排除で計上禁止。偶発損失だけが開示・引当ての対象。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>第1節 負債会計総論（⑩-1 ～ ⑩-5）<ul class=\"mm-ul\"><li>負債の意義と法的債務性による分類（⑩-1 ～ ⑩-2）</li><li>流動固定分類と表示の特例（⑩-2 ～ ⑩-3）</li><li>負債の評価と負債のパラドックス（⑩-3）</li></ul></li><li>第2節 引当金（⑩-6 ～ ⑩-13）<ul class=\"mm-ul\"><li>引当金の意義と設定要件（4要件）（⑩-6）</li><li>引当金の分類（⑩-6 ～ ⑩-7）</li><li>引当金の各論と表示（⑩-8 ～ ⑩-11）</li><li>引当金と他の制度との比較・準備金（⑩-12 ～ ⑩-13）</li></ul></li><li>第3節 偶発債務と偶発損失（⑩-14 ～ ⑩-17）<ul class=\"mm-ul\"><li>偶発事象と偶発利益・偶発損失（⑩-14）</li><li>偶発債務と債務保証の会計処理（⑩-15 ～ ⑩-17）</li></ul></li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 概念フレームワークの負債の定義（経済的資源を放棄もしくは引き渡す義務）を言えるか</li><li class=\"mm-check\">☐ 確定債務・条件付債務・会計上の債務の区別と、それぞれの具体例・計上根拠を説明できるか</li><li class=\"mm-check\">☐ 静態論と動態論で負債の計上範囲がどう変わるかを説明できるか</li><li class=\"mm-check\">☐ 修繕引当金が負債の定義を満たさない理由と、それでも日本で計上できる論拠、IFRSで計上できない理由を説明できるか</li><li class=\"mm-check\">☐ 退職給付引当金が常に固定負債である理由と、関係会社等からの長期借入金の5%ルールを言えるか</li><li class=\"mm-check\">☐ 負債のパラドックスを、固定金利の借入金の数値イメージで説明できるか</li><li class=\"mm-check\">☐ 引当金の4要件を正確に挙げ、根拠が企業会計原則注解18であることを言えるか</li><li class=\"mm-check\">☐ 4要件を満たさない例（地震損失引当金）を挙げられるか</li><li class=\"mm-check\">☐ 日本（収益費用アプローチ）とIFRS（資産負債アプローチ）の引当金の論拠の違いを、貸倒引当金で説明できるか</li><li class=\"mm-check\">☐ 原因発生主義が通常の発生主義とどう違うかを説明できるか</li><li class=\"mm-check\">☐ 費用性引当金・損失性引当金の区別と論拠（費用収益対応／保守主義）、繰入額のPL区分を言えるか</li><li class=\"mm-check\">☐ 売上割戻引当金・返品調整引当金が収益認識基準で死文化した理由を説明できるか</li><li class=\"mm-check\">☐ 評価性引当金＝貸倒引当金のみであること、債務性引当金と非債務性引当金の区別を説明できるか</li><li class=\"mm-check\">☐ 製品保証引当金は無償保証が前提で、有償保証では不要である理由を言えるか</li><li class=\"mm-check\">☐ 賞与引当金と未払賞与の区別（未確定か確定か）を、支給対象期間の例で説明できるか</li><li class=\"mm-check\">☐ IFRSにおける修繕の代替処理（資産価値の復活）を説明できるか</li><li class=\"mm-check\">☐ 株主優待引当金が注解18にないのに認められる理由（会社法・製品保証と同じ論拠）を言えるか</li><li class=\"mm-check\">☐ 引当金の自己金融効果と、それが副次的効果にとどまる理由を説明できるか</li><li class=\"mm-check\">☐ 蓋然性の扱いの違い（日本のAll or Nothing／IFRSの期待値）を数値例で説明できるか</li><li class=\"mm-check\">☐ 引当金と減価償却累計額・積立金・未払費用・繰延資産の比較（共通点と相違点）をそれぞれ説明できるか</li><li class=\"mm-check\">☐ 租税特別措置法上の準備金と特別法上の準備金の趣旨と計上区分の違い（純資産の部／固定負債と純資産の間の別区分）を説明できるか</li><li class=\"mm-check\">☐ 偶発利益が計上できない理由（未実現利益排除）を言えるか</li><li class=\"mm-check\">☐ 偶発債務の取扱い（注記が原則）と、債務保証が「注記→引当金→確定債務」へランクアップする流れを設例（1,000のうち300）で説明できるか</li><li class=\"mm-check\">☐ 引当金計上分を注記額から控除する理由（求償権の計上も含め）を言えるか</li><li class=\"mm-check\">☐ 偶発債務の具体例3つ（債務保証・係争中の損害賠償・手形遡求義務）を挙げられるか</li><li class=\"mm-check\">☐ Master English：Non-current Liabilities、Accounts Payable、Provision と Allowance の使い分け、Contingent Liability の意味を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト1 第11章（⑪-1 ～ ⑪-12）重要度（テキスト表示）：短答 ★☆☆ ／ 論文 ☆☆☆（会計主体論・資本維持論が短答B）講義構成：11_1（61:13、会計主体論＋贈与剰余金・評価替剰余金＋資本維持論、冒頭に名言コレクション、末尾にMaster English）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><ul class=\"mm-ul\"><li>資本会計の伝統論は、「決算書を作る主人公は誰か」（会計主体論）を出発点に、株主以外から無償でもらったもの（国庫補助金・保険差益）を資本にするか利益にするかを検討し、最後に「期末の資本をいくらに維持するか」（資本維持論）までを一つの流れで扱う章。</li><li>貫く対比は <strong>資本主理論（現行制度が採用）vs 企業主体理論（不採用）</strong>。補助金・保険差益の「資本説 vs 利益説」もこの対立の応用であり、利益説が採用されているのは資本主理論の帰結である。</li><li>資本維持論では、名目・実質・実体の3概念の違いは「資本の金額の違い」に見えて、実は <strong>費用計上額の違い</strong> であることが講義の核心。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"会計主体論（テキスト⑪-1）― 短答B\">会計主体論（テキスト⑪-1）― 短答B</h4><ul class=\"mm-ul\"><li>会計主体論とは、会計を行う判断主体は誰か（株主と企業のいずれの立場に立って会計を考えるか）に関する議論で、会計の基本的立脚点を表す。</li><li><strong>資本主理論</strong>（現行制度が採用）：会計の主体を資本主（株主）に求める。株主は企業の <strong>内部者</strong>、債権者は外部者。<ul class=\"mm-ul\"><li>BSの捉え方：資本等式「<strong>資産 − 負債 ＝ 資本</strong>」。重視されるのは資本主の持分（株主の取り分はいくらか）。</li><li>資本取引の範囲：株主からの拠出部分に <strong>限定</strong> される。</li><li>利益の帰属：利益は発生した時点で資本主に帰属する。</li><li>支払配当金の性格：内部者への利益の還元なので費用ではなく <strong>剰余金の処分（減少）</strong>。支払利息は外部者へのコストなので費用。</li></ul></li><li><strong>企業主体理論</strong>（不採用）：会計の主体を企業それ自体に求める。株主も債権者も <strong>外部者</strong>。<ul class=\"mm-ul\"><li>BSの捉え方：貸借対照表等式「<strong>資産 ＝ 負債 ＋ 資本</strong>」。重視されるのは資金の運用状況と調達源泉。</li><li>資本取引の範囲：株主からの拠出に限定されない（国庫補助金なども含まれる）。</li><li>利益の帰属：利益はまず企業自体に帰属し、配当された部分のみが資本主に帰属する。</li><li>支払配当金の性格：株主も外部者なので、支払利息と同様に <strong>費用処理</strong> すべきことになる。</li></ul></li><li>現行制度で配当が費用でなく繰越利益剰余金の減少として処理されていることが、資本主理論が採用されている証拠になる（講師の説明の軸）。</li><li>補足：企業実体の公準（会計の範囲を企業に限定する概念）と企業主体理論（どの立場で会計を考えるか）は別概念。ただし両理論とも企業実体の公準を前提としている点は共通。</li></ul><h4 class=\"mm-h3\" data-sec=\"贈与剰余金と国庫補助金の本質（テキスト⑪-2）\">贈与剰余金と国庫補助金の本質（テキスト⑪-2）</h4><ul class=\"mm-ul\"><li>贈与剰余金とは、企業が資産の無償提供・低廉譲渡・債務免除を受けることによって生じた資本の増加部分。具体例は資本助成目的の国庫補助金と、公益企業の工事負担金。</li><li>国庫補助金の本質には資本剰余金とみる <strong>資本説</strong> と、利益とみる <strong>利益説</strong> があり、現行制度は <strong>利益説</strong> を採用（受け入れたら国庫補助金受贈益として利益処理）。<ul class=\"mm-ul\"><li>資本説の論拠（企業主体理論）：株主以外からの払込でも、企業資本の助成・充実を目的とする限り資本とすべき。利益扱いすると課税・配当で社外流出し、贈与者の意図を達成できない。</li><li>利益説の論拠（資本主理論）：資本として維持拘束すべき部分は株主からの拠出に限定する。補助金で支出負担が軽くなった事実を損益計算に反映しないと、廉価取得が経営成績に与える影響をPLに反映できない。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）\">国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）</h4><p class=\"mm-p\">設例：補助金 50,000千円を受け入れ、機械 80,000千円を購入（耐用年数5年・定額法）。</p><ol class=\"mm-ol\"><li><strong>資本剰余金として処理する方法</strong>（資本説）：受入額を資本剰余金とする。現行制度上 <strong>採用できない</strong>。</li><li><strong>直接減額方式</strong>（利益説）：受贈益（特別利益）と同額の固定資産圧縮損（特別損失）を立て、取得原価を直接減額する。会計上○・税務上○。計算で学習済みの方式。なお直接減額は強制ではなく、積立金方式や処理自体を行わないことも選択できる。</li><li><strong>積立金方式</strong>（利益説）：受贈益を特別利益に計上した上で、繰越利益剰余金から圧縮積立金（任意積立金）に振り替え、耐用年数にわたり取り崩す。会計上○だが <strong>税務上は×</strong>（税務上はあくまで直接減額方式として扱われるため、結果として課税の繰延効果は直接減額方式と同じになる）。</li><li><strong>繰延収益処理</strong>（利益説）：受入時に繰延収益として負債の部に計上し、耐用年数にわたり収益化する。会計上×・税務上×で、計算でも一生扱わない。</li></ol><ul class=\"mm-ul\"><li>3方式（直接減額・積立金・繰延収益）に共通の趣旨は <strong>課税の繰延効果</strong>：補助金を一発で課税されると補助金の効果が薄まるため、課税を将来へ繰り延べる。免税ではなく繰延べである点に注意（直接減額では取得原価が圧縮されて減価償却費が減る分、翌期以降の利益・税金は増える）。</li></ul><h4 class=\"mm-h3\" data-sec=\"利益説3方式の比較（講義の表）\">利益説3方式の比較（講義の表）</h4><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>観点</th><th>直接減額方式</th><th>積立金方式</th><th>繰延収益処理</th></tr></thead><tbody><tr><td>取得原価</td><td>×（支出額と一致しない）</td><td>○</td><td>○</td></tr><tr><td>減価償却（デップ）</td><td>×（圧縮され他社比較不能）</td><td>○</td><td>○</td></tr><tr><td>損益区分</td><td>×（受贈益が償却費の減少を通じて営業利益に混入し、段階損益が歪む）</td><td>○</td><td>○</td></tr><tr><td>制度上の可否</td><td>会計○ 税務○</td><td>会計○ 税務×</td><td>会計× 税務×</td></tr></tbody></table></div><ul class=\"mm-ul\"><li>直接減額方式は理論上の欠点が3つもあるのに、会計上も税務上も認められているのが現行制度の特徴。</li><li>繰延収益処理が会計上も認められない理由は、繰延収益が <strong>負債の定義（経済的資源を引き渡す義務）を満たさない</strong> から。</li></ul><h4 class=\"mm-h3\" data-sec=\"評価替剰余金と保険差益（テキスト第3節）\">評価替剰余金と保険差益（テキスト第3節）</h4><ul class=\"mm-ul\"><li>評価替剰余金とは、資産価値を再評価したことによって生じた資本の増加。具体例は固定資産評価益（会社更生・整理等や法律で認められた評価替えによる評価益）と <strong>保険差益</strong>。</li><li>保険差益は、保険対象資産に事故が生じて受け取った保険金が、失った資産の帳簿価額を超える部分。固定資産評価益とまとめて扱われることが多い（どちらも「誰かが時価評価した差額」という点で同質：固定資産評価益は自社・不動産鑑定士、保険差益は保険会社が査定する）。</li><li>保険差益の本質にも資本説と利益説があり、現行制度は <strong>利益説</strong>（保険差益としてPL処理）。計算で学習済み。<ul class=\"mm-ul\"><li>資本説の論拠：保険金が対象資産の再取得に充てられるなら実質的変化はなく利益は生じない。利益として配当・課税されると再取得が困難になり、保険をかけた意味がない。</li><li>利益説の論拠：実際に保険金を受け取っており、固定資産の売却益と同様に利益として実現している。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"保険差益と資本維持（テキスト補足）\">保険差益と資本維持（テキスト補足）</h4><ul class=\"mm-ul\"><li>保険差益は物価変動を理由に生じる側面があるため、資本維持概念と関連づけて主張が分かれる。<ul class=\"mm-ul\"><li>実体資本維持：保険差益を利益とすると社外流出し再取得資金が不足するので、全額資本とすべき。</li><li>実質資本維持：貨幣価値の変動により生じた部分のみ資本とし、その他の部分は利益とすべき。</li><li>名目資本維持：物価変動で維持すべき資本額は変わらず、拠出がないのに資本は増えないので、全額利益とすべき（現行制度）。</li></ul></li><li>設例（建物 500万円・減価償却累計額 200万円が火災で焼失、保険金 350万円、うち20万円は貨幣価値の下落によるもの）：名目資本維持では保険差益は全額利益で期末資本は300万円のまま。実質資本維持では20万円を剰余金として期末資本320万円。実体資本維持では再調達価額350万円まで資本を維持し、資本剰余金50万円を計上して期末資本350万円。</li></ul><h4 class=\"mm-h3\" data-sec=\"資本維持論（テキスト第4節）― 短答B\">資本維持論（テキスト第4節）― 短答B</h4><ul class=\"mm-ul\"><li>資本維持とは企業が維持すべき資本のことで、特に物価変動期において企業が処分しうる利益の額を決定する概念。3つに分類される。<ul class=\"mm-ul\"><li><strong>名目資本維持</strong>（現行制度が採用）：貨幣額で資本を維持する。物価変動を反映しない。</li><li><strong>実質資本維持</strong>（購買力資本維持）：一般物価水準の変動を加味し、当初の貨幣の購買力を維持する。</li><li><strong>実体資本維持</strong>：資本を「物」と捉え、個別具体的な物的資産（再調達価額）を維持する。時価主義につながる考え方。</li></ul></li><li>名目と実質は合わせて <strong>貨幣資本維持</strong>（資本を金と考える）。実体は資本を物と考える。</li><li>数値例（出資100で商品を仕入れ、180で売却、全額配当）：<ul class=\"mm-ul\"><li>名目資本維持：費用100 → 利益80 → 期末資本100（期首と同額）。</li><li>実質資本維持（物価1.2倍）：購買力の低下分20を費用に上乗せ → 費用120 → 利益60 → 期末資本120。</li><li>実体資本維持（再調達価額130）：評価し直し分30を費用に上乗せ → 費用130 → 利益50 → 期末資本130。</li></ul></li><li>3者の違いは資本金額（100／120／130）の違いに見えるが、本質は <strong>費用計上額の違い</strong> であり、それが利益の差・資本の差に表れているだけである。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第11章分）\">Master English（第11章分）</h4><ul class=\"mm-ul\"><li>資本主理論＝Proprietary Theory（proprietary は所有者の意）。企業主体理論＝Entity Theory（entity は企業・実体）。</li><li>国庫補助金受贈益＝Government Grant Income。</li><li>固定資産圧縮損＝Loss on Tax Purpose Reduction Entry of Non-current Assets（Reduction Entry が圧縮記帳）。</li><li>圧縮積立金＝Reserve for Tax Purpose Reduction Entry（積立金は Reserve。例：配当積立金＝Reserve for Dividends）。</li><li>保険差益＝Gain on Insurance Claims（claims は保険金請求）。</li><li>IFRSにおける資本維持の整理：貨幣資本維持＝Financial Capital Maintenance（名目貨幣単位＝in Nominal Monetary Units／恒常購買力単位＝Units of Constant Purchasing Power）、実体資本維持＝Physical Capital Maintenance。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li><strong>現行制度は資本主理論</strong>。判断の決め手は「配当が費用ではなく剰余金の減少として処理されている」こと。企業主体理論なら配当も利息も両方費用になるはず、という対比で押さえる。</li><li>補助金・保険差益はいずれも「資本説（不採用）vs 利益説（採用）」の構図であり、会計主体論と地続きの論点として理解すること。</li><li>直接減額方式は欠点だらけ（取得原価・デップ・損益区分の3点）でも会計・税務の両方で認められている、という「理論と制度のねじれ」が試験で問われやすい。</li><li>積立金方式は「会計上は採用できるが税務上はダメ」。会計と税務で認められる範囲が違うのは目的が違うから（適正な期間損益計算 vs 適切な課税）。</li><li>繰延収益処理は、繰延収益が負債の定義を満たさないため会計上も税務上も認められない。第10章の負債の定義とつなげて理解する。</li><li>資本維持論の数値例は「費用をいくら計上するか」の違いとして見ること。名目資本維持だけが現行制度の採用概念。</li><li>冒頭の名言コレクション（王貞治・エジソンの努力論、「寄り道こそ合格への最短ルート」）は講師恒例のモチベーション話。勉強法として「自分に合う復習方法の試行錯誤自体が最短ルート」という趣旨だった。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>テキスト1 第11章「資本会計（伝統論）」（⑪-1 ～ ⑪-12、PDF p.188 ～ 199）<ul class=\"mm-ul\"><li>第1節 会計主体論（⑪-1）</li><li>第2節 贈与剰余金（⑪-2 ～ ⑪-7）：国庫補助金の本質と会計処理（資本剰余金処理・直接減額方式・積立金方式・繰延収益処理）</li><li>第3節 評価替剰余金（⑪-8 ～ ⑪-9）：固定資産評価益・保険差益、補足「保険差益と資本維持」</li><li>第4節 資本維持論（⑪-10 ～ ⑪-12）：維持すべき資本概念と数値例</li></ul></li><li>関連する計算の範囲：計算テキストの圧縮記帳（国庫補助金・保険差益の直接減額方式）は計算第3回で学習済み。積立金方式は計算では今後扱う。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 会計主体論の意義（会計を行う判断主体は誰か）を言えるか</li><li class=\"mm-check\">☐ 資本主理論と企業主体理論で、株主・債権者を内部者とみるか外部者とみるかを説明できるか</li><li class=\"mm-check\">☐ 資本等式と貸借対照表等式の違いと、それぞれが重視するものを説明できるか</li><li class=\"mm-check\">☐ 両理論で資本取引の範囲（国庫補助金を含むか）がどう違うか言えるか</li><li class=\"mm-check\">☐ 利益の帰属（発生時点で株主に帰属／まず企業に帰属し配当分のみ株主へ）を対比できるか</li><li class=\"mm-check\">☐ 支払配当金の性格の違い（剰余金の処分／費用）から、現行制度が資本主理論である理由を説明できるか</li><li class=\"mm-check\">☐ 企業実体の公準と企業主体理論が別概念であること、両理論とも公準を前提とすることを言えるか</li><li class=\"mm-check\">☐ 贈与剰余金の意義と具体例（国庫補助金・工事負担金）を挙げられるか</li><li class=\"mm-check\">☐ 国庫補助金の資本説・利益説それぞれの論拠を説明できるか</li><li class=\"mm-check\">☐ 国庫補助金の会計処理4つ（資本剰余金処理・直接減額・積立金・繰延収益）を挙げ、現行制度で採用できるものを言えるか</li><li class=\"mm-check\">☐ 利益説3方式に共通する趣旨が課税の繰延効果であり、免税ではない理由を説明できるか</li><li class=\"mm-check\">☐ 直接減額方式の欠点3つ（取得原価≠支出額、デップ他社比較不能、損益区分の歪み）を言えるか</li><li class=\"mm-check\">☐ 積立金方式が会計上○・税務上×であることと、その帰結（課税繰延効果は直接減額と同じ）を説明できるか</li><li class=\"mm-check\">☐ 繰延収益処理が認められない理由（負債の定義を満たさない）を説明できるか</li><li class=\"mm-check\">☐ 評価替剰余金の具体例（固定資産評価益・保険差益）を挙げられるか</li><li class=\"mm-check\">☐ 保険差益の資本説・利益説の論拠を説明できるか</li><li class=\"mm-check\">☐ 保険差益について名目・実質・実体の各資本維持の立場からの主張を、設例（350万円・うち20万円）の数値で説明できるか</li><li class=\"mm-check\">☐ 資本維持の3概念（名目・実質・実体）と、名目＋実質＝貨幣資本維持の整理を言えるか</li><li class=\"mm-check\">☐ 資本維持の数値例（仕入100・売上180）で、3概念それぞれの費用・利益・期末資本を再現できるか</li><li class=\"mm-check\">☐ 資本維持論の本質が「資本金額の違い」ではなく「費用計上額の違い」であることを説明できるか</li><li class=\"mm-check\">☐ Master English：Proprietary Theory と Entity Theory、Government Grant Income、Gain on Insurance Claims、Financial Capital Maintenance と Physical Capital Maintenance の意味を説明できるか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（理論）テキスト2 第21章「棚卸資産の評価に関する会計基準」（短答：★★☆ 論文：★☆☆）音声：前半80分（㉑－1～14ページ）＋後半69分（㉑－15～29ページ）。自動文字起こしからの要約。対応する計算は財務計算テキスト1 第5章「商品売買・棚卸資産」。</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">企業会計原則には載っていない棚卸資産評価の現行基準を取り上げる回。前半（基準の1～4番）は商品評価損以外の基礎――棚卸資産の範囲、取得原価、数量計算、単価計算――を確認し、後半の大半は商品評価損（収益性の低下に基づく簿価切下げ）の考え方と細則に充てられた。計算で既に習った処理について「なぜその処理をするのか」という論拠を補う位置づけで、固定資産の減損（第23章）との比較が随所に入る。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半（㉑－1～14）\">前半（㉑－1～14）</h4><p class=\"mm-p mm-lead\"><strong>導入：この章の位置づけ</strong></p><ul class=\"mm-ul\"><li>テキスト2・3は会計基準論点で、論文でも問われやすい。ただし本章は論文の網掛け範囲外であり、重点出題論点ではない。それでも第23章「固定資産の減損」と比較させる形で論文に出題された実績があるため、無視はできない。短答対策としては厚めにやるべき章という位置づけ。</li></ul><p class=\"mm-p mm-lead\"><strong>第1節 棚卸資産の範囲</strong></p><ul class=\"mm-ul\"><li>棚卸資産＝商品・製品・半製品・原材料・仕掛品等で、営業目的達成のために所有し売却を予定する資産。加えて、売却を予定しなくても販売活動・一般管理活動で短期間（1年内）に消費される事務用消耗品等も含まれる（使うためのものも棚卸資産）。</li><li>範囲は連続意見書第四の区分（イ）販売目的で保有する財貨・用役、（ロ）製造中の財貨・用役、（ハ）生産のために短期間に消費される財貨、（ニ）販売・一般管理活動で短期間に消費される財貨をそのまま引き継いでおり、昔も今も変わらない。連続意見書と本基準で内容が違えば新しい本基準が優先する、という前提も確認された。</li><li>（ハ）と（ニ）の違いに注意：どちらも短期間に消費されるが、（ハ）は「作るために使われるもの」（原材料・工場用消耗品）、（ニ）は「販売・管理活動のために使われるもの」（事務用消耗品・荷造用品）。</li><li>定義の「売却」には、市場価格の変動で利益を得るトレーディングも含まれる（トレーディング目的の金なども棚卸資産）。</li><li>該当する例：不動産売買業者が販売目的で保有する土地・建物、証券業者が販売目的で保有する有価証券（彼らにとっては商品と同じ）。加工のみを委託された場合の加工費（労務費・経費）から構成される仕掛品は、現物が見えなくても棚卸資産になる。</li><li>該当しない例：耐用年数が残り1年になった固定資産（固定資産のまま）、本来の用途を外れて売却目的で保有されることになった機械等の貯蔵品（流動資産にはなるが、本業のために売るものではないので棚卸資産ではない）。</li></ul><p class=\"mm-p mm-lead\"><strong>第2節 棚卸資産の取得原価</strong></p><ul class=\"mm-ul\"><li>購入の場合：送り状価格（購入代価）から値引・割戻しを控除し、付随費用を加算する。付随費用を取得原価に入れる理由は固定資産の場合と同じ（財計で学習済みとして簡潔に確認）。</li><li>仕入値引・仕入割戻しは仕入（仕入勘定）から控除するのに対し、<strong>仕入割引だけは営業外収益</strong>。割引は代金の早期決済で生じた金利的性質のもの（受取利息に近い）だからである。</li><li>仕入割引の処理には2つの見解がある（論文向け）。①現行制度：割引は早期支払いという財務活動の成果であり、本業の営業取引とは区別すべき → 営業外収益。②批判的見解：決済までを一連の取引と見て仕入から控除すべき。論拠は2つ。（i）購入側が実際に支払うのは割引後の現金価格であり、払った対価で取得原価を測定する支払対価主義（＝原価測定の事実説的な考え方）と整合しない。（ii）仕入価格には支払いを遅らせるための利息相当分が含まれているが、財務費用（利息）は本来取得原価を構成しない（自家建設の借入金利息は例外）。</li><li>生産品の取得原価は、適正な原価計算手続による実際製造原価。標準原価・予定原価により算定された原価も取得原価主義の枠内の評価とされる（理由の詳細は管理会計が進んでから再確認するよう指示）。</li></ul><p class=\"mm-p mm-lead\"><strong>第3節 棚卸資産の数量計算</strong></p><ul class=\"mm-ul\"><li>継続記録法：受入・払出の都度、商品有高帳に記録し、帳簿上の残高が常に分かる。在庫管理上有効（仕入れるべきか判断できる）だが、事務が煩雑で、実地棚卸をしないと棚卸減耗が把握できない。</li><li>棚卸計算法：受入のみ記録し、期末に実地棚卸で実在量を数え、払出数量を差額で推定する。事務は簡便だが在庫管理には向かず、減耗が払出数量に混入して把握できない。</li><li>現行制度は継続記録法と実地棚卸の<strong>併用</strong>で、帳簿数量と実地数量の差として減耗を把握できる。ただし重要性の乏しいものには棚卸計算法も実務上適用されうる。</li><li><strong>棚卸減耗の表示区分</strong>：原価性のあるもの（正常な営業過程で不可避的に生じる減耗）は製造原価・売上原価または販管費へ。原価性のないもの（火災・盗難など異常な原因）は営業外費用または特別損失へ。</li></ul><p class=\"mm-p mm-lead\"><strong>第4節 棚卸資産の単価（価格）計算</strong></p><ul class=\"mm-ul\"><li>本基準が認める評価方法は4つ：<strong>個別法、平均原価法（総平均法・移動平均法）、先入先出法、売価還元法</strong>。棚卸資産の種類等の区分ごとに選択でき、継続適用が原則（正当な理由なく変更できない）。</li><li>個別法は仮定計算ではなく、実際に払い出した個品の原価で厳密に計算する方法。正確だが事務が煩雑で、払い出す個品を経営者が恣意的に選ぶことで利益操作に使われる恐れがある。貴金属・宝石・不動産など、個別性が強く高価で単価差の著しいものに適する。</li><li>総平均法は期間末にまとめて平均単価を出すため簡便だが、売上原価を迅速に計算できない。移動平均法は受入の都度単価を計算し直すため手間がかかるが、売上原価がリアルタイムで分かる。両者は相反する性格。</li><li>先入先出法：最も古く取得されたものから払い出すとみなす。物の物理的流れと合致し、期末在庫は新しい金額でB/Sに載るため期末の経済的価値を概ね示す。短所は、収益が現在の物価水準なのに費用が過去の物価水準となり同一物価水準での収益・費用対応ができないこと、物価上昇時に営業利益と保有利得が混在すること（取得原価主義の短所と同じ）。</li><li>後入先出法：最も新しく取得されたものから払い出すとみなす。収益・費用の同一物価水準での対応ができ、物価上昇時も保有利得の計上を抑えられるが、物の流れと合致せず、期末在庫が古い金額のまま時価と大きく乖離する。<strong>現行基準では適用できない</strong>。</li><li>売価還元法：値入率・利益率等の類似した商品をグルーピングし、グループごとの期末売価合計に原価率を掛けて期末原価を求める。商品有高帳を付けなくてよいため簡便だが、グルーピングに恣意性が介入する恐れがある。取扱品種の極めて多い小売業・卸売業（デパート、スーパー、問屋、商社など）の評価に適用される。</li><li>最終仕入原価法：期末に最も近い受入日の取得単価で全ての期末棚卸資産を評価する。事務は非常に簡便。期末数量が最終仕入数量以下なら先入先出法と結果が一致し問題ないが、<strong>期末数量が最終仕入数量を超えると、超過分が本来の取得単価より高い最終仕入単価で評価され、取得原価主義から逸脱する</strong>。そのため本基準では原則適用できない（重要性が乏しい場合など、期間損益に弊害がなければ例外的に適用されることもある）。</li></ul><p class=\"mm-p mm-lead\"><strong>第5節 棚卸資産の会計処理の基本的な考え方（前半分）</strong></p><ul class=\"mm-ul\"><li>低価基準：決算時に原価と時価を比較し、いずれか低い方で評価する方法。昔は「容認」（原則ダメだが例外的に可）だったが、<strong>現行基準では強制</strong>。</li><li>強制される理由：収益性が低下した場合には、回収可能性を反映させ、将来に損失を繰り延べないために、過大な帳簿価額を減額する処理が、固定資産の減損や有価証券の減損でも一般的に行われており、それとの整合性を図るため。収益性の低下とは「帳簿価額を超えるキャッシュ・フローの獲得が見込めない状況」のこと。将来見込まれる販売損失を、将来に計上するのではなく今のうちに簿価切下げとして計上する。</li><li>この簿価切下げは<strong>時価基準ではなく取得原価基準の枠内の処理</strong>。時価が上がったときに評価益を計上する余地はなく、あくまで取得原価の範囲内で、将来回収できない部分を切り捨てるだけである。</li><li>取得原価基準の捉え方の変化：従来は「当初取得原価（名目額）のまま据え置くこと」が本質とされた。低価基準は、販売前に費用だけが先行して期間損益を歪めるという批判があり、例外的に認められた根拠は保守主義（販売損失を早期に計上できる）だった。現在は「将来の収益を生み出す有用な原価（回収可能な原価）だけを繰り越すこと」が本質とされる。将来の収益を生まない部分は損失として今切り下げ、収益を生む部分だけを資産として費用配分する。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半（㉑－15～29）\">後半（㉑－15～29）</h4><p class=\"mm-p mm-lead\"><strong>第5節の続き：適用する時価と基本的な会計処理</strong></p><ul class=\"mm-ul\"><li>低価基準で取得原価と比較する時価は<strong>正味売却価額</strong>（連続意見書の「正味実現可能価額」と同じ意味で、名称が変わった）。売価から見積追加製造原価と見積販売直接経費を控除して求める。「今売ればいくら回収できるか」の金額であり、控除するのは直接経費だけ（販売直接経費とは発送費など売るときに直接かかる費目のことで、棚卸資産との直接的な関係が稀薄な間接経費は控除しない）。計算とも絡む点として注意が促された。</li><li>見積追加製造原価の意味（テキストの脚注の数値例）：期末の仕掛品の帳簿価額が100、完成までに追加製造原価10がかかり完成品原価110、その完成品を売価80で売る場合、将来の販売損失は30になる。このとき仕掛品の正味売却価額は売価80から見積追加製造原価10を控除した70となり、帳簿価額100との比較で評価損30が計上される。将来生じる販売損失を正味売却価額経由で当期に反映させる仕組みであることが、数値で確認された。</li><li>もう一つの時価である<strong>再調達原価</strong>は「今買い換えるならいくら払うか」という購買市場の時価に購入の付随費用を加算したもの。原則として使うのは正味売却価額だが、例外的に再調達原価で切り下げることができる場合があり、第6節で扱う。</li><li>基本的な会計処理（基準の規定そのもの）：通常の販売目的（販売するための製造目的を含む）で保有する棚卸資産は、取得原価をもって貸借対照表価額とし、期末における正味売却価額が取得原価よりも下落している場合には、当該正味売却価額をもって貸借対照表価額とする。この場合の差額は当期の費用（商品評価損）として処理する。昔は「できる」規定だったが現行は「とする」であり、強制適用である点が改めて強調された。なお、この基本処理が想定しているのは販売目的の棚卸資産であり、販売・一般管理活動で使用される棚卸資産はここでは想定していない。</li><li>収益性の低下と投資回収形態（16ページ）：各資産の会計処理は投資の性質に対応して定められているため、収益性の低下の有無も投資が回収される形態に応じて判断する。固定資産は使用（場合によっては売却）により回収されるので、使用により得られる割引前将来キャッシュ・フローと帳簿価額の比較で判断する（第23章の減損、第32章で詳述）。これに対し棚卸資産は契約や使用ではなく通常は販売によってのみ資金を回収するので、評価時点における資金回収額を示す正味売却価額が帳簿価額を下回っているときに収益性が低下したと判断する。棚卸資産に正味売却価額を使う理由はこの回収形態にある。</li></ul><p class=\"mm-p mm-lead\"><strong>第6節 適用する時価</strong></p><ul class=\"mm-ul\"><li>1. いつの時点の正味売却価額を使うか（17ページ）：論点は、将来販売時点の正味売却価額を使うべきか、期末時点のものを使うべきか。①将来販売時点説の論拠は、最終的な投資の成果の確定は将来の販売時点であり、販売損失も売った時点で生じる以上、その差額で評価損を立てるのが望ましいというもの。②期末時点説の論拠は、将来販売時点の価額は見積りが難しく、また棚卸資産は一般的に短期間の投資で両者に大きな差はないため、把握しやすい期末時点のものでよいというもの。本会計基準は、理論的には①が正しいとしつつ、見積りの困難さも踏まえ、「期末における正味売却価額」という表現で両方の意味が含まれるようにしている（将来の価額が分かるならそれを使い、分からなければ期末の価額でよい）。補足の事例：取得原価100、期末時点の正味売却価額80、将来販売時点の見込額120の場合、将来販売損失が生じないことが見込まれているので簿価切下げは不要。ただし期末に下がって将来回復する事例は極めて稀であり、イレギュラーなケースとして押さえればよいとされた。逆に、期末時点で下落していなくても将来下落する見込みがあり、契約等の制約ですぐに販売できないものは切り下げる必要がある。</li><li>2. 正味売却価額の算定――売価の決め方（18ページ）：売却市場において市場価格が存在する場合（市場で広く出回っている商品）は、その市場価格を売価とする。ただし棚卸資産に市場価格が存在することは多くなく、市場価格が観察できない場合は「合理的に算定された価額」を売価とする。これは同等の棚卸資産を実際に販売可能な価額として見積るもので、具体例として①期末前後での販売実績に基づく価額、②契約により取り決められた一定の売価が含まれる。取引参加者が少なく当該企業のみが売手となる相対取引しか行われない場合も含まれ、観察可能でなくても売手が実際に販売できると合理的に見込まれる程度の価格を含む。実務上の取扱いとして、収益性が低下していないことが明らかで、事務負担をかけて判断を行うまでもないと認められる場合（粗利率が十分高い商品、価格が安定している商品、購入後間もない商品など）には、正味売却価額を見積る必要はない。</li><li>3. 営業循環過程から外れた滞留又は処分見込み等の棚卸資産（19ページ）：売れ残って期間が経過した在庫や処分予定の棚卸資産は通常の価額で売れることが少なく、合理的に算定された価額によることが困難な場合がある。その場合は正味売却価額まで切り下げる方法に代えて、①帳簿価額を処分見込価額（ゼロ又は備忘価額（1円）を含む）まで切り下げる方法、②一定の回転期間を超える場合に、回転期間に応じて規則的に帳簿価額を切り下げる方法（講師の例：滞留1年以内は2割、1年超3年以内は5割、3年超5年以内は7割、5年超は全額を切り下げるような段階付け）により、収益性の低下の事実を適切に反映させる。通常どおり売れるのであれば原則どおり合理的に算定された価額を計算しなければならない。</li><li>4. 正味売却価額が異常な水準の場合：期末時点の正味売却価額が突発的な要因により異常な水準になっている場合は、その価額を使うのは不適切であり、期末付近の合理的な期間の平均的な売価に基づく正味売却価額を用いる。補足として、正味売却価額がマイナスになる場合（見積追加製造原価と見積販売直接経費の合計が売価を超える場合）は、帳簿価額をゼロまでしか切り下げられずマイナス部分は反映できないため、引当金設定の要件を満たす場合は引当金を設定することで反映させるのが合理的とされる（講師の例：仕掛品の帳簿価額30、正味売却価額マイナス20なら、評価損は30までしか計上できず、残りの20は引当金で対応）。</li><li>5. 複数の売却市場に参加している場合（20ページ）：消費者への直接販売と代理店経由の間接販売、正規販売とアウトレット販売のように、販売経路ごとに売価が異なる場合をいう。この場合は、実際に販売できると見込まれる売価を用いるのが原則（直接販売用と決まっている棚卸資産には直接販売の売価、代理店販売用にはその売価）。棚卸資産をそれぞれの市場向けに区分できないときには、それぞれの市場の販売比率に基づいた加重平均売価等による（講師の例：直接100・代理店110で販売比率5対5なら加重平均105）。</li><li>6. 再調達原価を適用できる場合（21ページ）：製造業における原材料は、原則は仕掛品と全く同じ判断をする。すなわち、完成後の製品売価から見積追加製造原価等を控除した正味売却価額が帳簿価額を上回っていれば切り下げは不要（講師の例：材料の帳簿価額100、追加コスト10、完成品の売価120なら正味売却価額は110で、帳簿価額を上回るため不要）。ただし、完成品の売価や追加コストの見積りは実務上難しく、原材料は購買市場から常時購入しているため再調達原価の方が把握しやすい。そこで、製造業における原材料等のように再調達原価の方が把握しやすく、かつ正味売却価額が当該再調達原価に歩調を合わせて動くと想定される場合には、継続して適用することを条件として、再調達原価（最終仕入原価を含む）によることができる。これは容認規定（「できる」規定）である。要件のうち特に「歩調を合わせて動く」ことを欠いた○×問題が出やすいと注意があった。なお、再調達原価に含める購入の付随費用は、重要性を考慮して含めないことも認められる。</li></ul><p class=\"mm-p mm-lead\"><strong>第7節 棚卸資産に関するその他の論点</strong></p><ul class=\"mm-ul\"><li>1. 簿価切下げの単位（22ページ）：収益性の低下の判断と簿価切下げは、原則として個別品目ごとに行う（投資の成果は通常、個別品目ごとに確定するため）。ただし、複数の棚卸資産を一括りとした単位で行うことが適切と判断される場合（補完的な関係にある複数の商品を併せて販売する場合、同じ製品に使われる材料・仕掛品・製品を1グループとして扱う場合）には、継続して適用することを条件として、グループ単位の方法も認められる。ここは計算で学習済みの内容であり、講義では自習扱いとされた。</li><li>2. 切放し法と洗替え法（23ページ）：前期に計上した簿価切下額を翌期に戻し入れるかどうかで2つの方法がある。数値イメージ（取得原価100→当期末の時価90→翌期末の時価96）：切放し法では当期末に評価損10を計上した後は戻入れをせず、翌期に時価が回復しても何もしない。洗替え法では当期末に評価損10を計上し、翌期首に戻入れ（＋10）をして取得原価100に戻した上で、翌期末に改めて評価損4を計上する。洗替え法では時価の回復の影響がP/Lに反映される点が異なる。論拠は対照的で、切放し法は固定資産の減損処理との整合性に求められる（減損は損失発生の可能性が高い場合にのみ厳格な判断の上で認識する処理であり、価値が回復することは想定されないため戻入れは不要）。これに対し棚卸資産の切下げは、損失発生の可能性が高いかどうかの判断を行わず、単に正味売却価額と帳簿価額を比較するだけなので、事後的に正味売却価額が回復する可能性は否めず、回復の事実を反映させる洗替え法にも妥当性がある。本会計基準では、どちらが原則・例外という位置づけではなく、洗替え法と切放し法のいずれかを棚卸資産の種類ごとに選択適用できる。さらに、売価の下落要因を区分把握できる場合には要因ごとにも選択でき、物理的劣化（傷）や経済的劣化（時代遅れ）は通常回復しないので切放し法、市場の需給変化は回復があり得るので洗替え法、という使い分けも可能である。いったん採用した方法は継続して適用しなければならない。なお財務計算では切放し法ベースで学習してきた点も確認された（24ページの補足は論文レギュラーの範囲として講義では省略）。</li><li>3. 正味売却価額の下落が収益性の低下と結びつかない場合（25ページ）：販売活動及び一般管理活動目的で保有する棚卸資産（ボールペンのような事務用品）は、販売によって投資が回収されるものではないため、正味売却価額が帳簿価額より下落していても簿価切下げを行う必要はない。ただし、価格下落の要因が物理的劣化（傷がついた）や経済的劣化（より高性能な製品の登場で旧製品の価値が下がった）である場合には、通常の棚卸資産と同様に帳簿価額を切り下げる。</li><li>4. 品質低下、陳腐化による評価損と低価法評価損（25ページ）：旧制度では、売価が下がった発生原因に応じて評価損の科目とP/L上の計上区分を分けていた。品質低下による評価損は物質的（物理的）劣化、陳腐化による評価損は経済的劣化（新製品の登場による旧製品の相対的劣化など）、低価法評価損は市場の需給変化によるもので、回復可能性は品質低下・陳腐化にはなく、低価法にはある、という違いがあった。本会計基準では、収益性が低下している点では同じであり、特に経済的劣化と市場の需給変化は実務上明確に区分することが困難であるため、会計処理上差異を設ける必要性は乏しいとして、これらの評価損の取扱いは同じものとしている。品質低下品だからといって特別な処理はせず、評価損は通常どおり売上原価に入る（テキストの例題でも確認できる）。</li><li>5. 売価還元法を採用している場合の収益性の低下（26ページ）：原則法は通常の場合と同じで、期末における正味売却価額（値入率等の類似性に基づくグループの売価合計額から見積販売直接経費を控除した金額）が帳簿価額よりも下落しているときは、当該正味売却価額をもって貸借対照表価額とする。例外法（財務計算でいう売価還元低価法）は、値下額等が売価合計額に適切に反映されている場合に、値下額及び値下取消額を除外した売価還元法の原価率により求められた期末棚卸資産の帳簿価額を、収益性の低下に基づく簿価切下額を反映したものとみなすことができる、というもので、あくまで「できる」規定である。例外が認められるのは、売価還元法の対象は取扱品種が極めて多く、個別商品ごとに見積販売直接経費を控除して正味売却価額を把握するのが実務上非常に困難なためという便宜による。一方で、値下げはそのまま将来の販売損失を意味しない（値下げ後でも販売益が出る場合がある）ため、この方法は収益性の低下に基づく簿価切下げの考え方と必ずしも整合しない、という批判も紹介された。</li><li>6. トレーディング目的で保有する棚卸資産（27ページ）：市場価格の変動により利益を得る目的で保有する棚卸資産（金など）は、売買目的有価証券とほぼ同じ処理をする。時価をもって貸借対照表価額とし、評価差額は当期の損益として処理する（評価益の計上も認められる）。理由は、投資者にとって有用な情報は期末時点の市場価格であり、評価差額は制約なく売買・換金できることから投資活動の成果と考えられるため。表示については、売却損益及び評価損益は原則として純額で売上高に表示する（棚卸資産から生じた損益であり本業として行われていることが前提。期中に頻繁に売買されると総額表示では金額が膨らんで投資者の判断を誤らせるため、純額とする）。ただし評価差額のみを取り上げれば、その金額の重要性が乏しい場合には営業外損益に含めることもできる。なお、トレーディング目的への分類や保有目的の変更の処理は、金融商品に関する会計基準における売買目的有価証券の取扱いに準じる。</li></ul><p class=\"mm-p mm-lead\"><strong>第8節 開示</strong></p><ul class=\"mm-ul\"><li>1. 簿価切下額のP/L計上区分（28ページ）：商品評価損の計上先は、売上原価、製造原価、特別損失のいずれかである。原則は<strong>売上原価</strong>。商品評価損は将来の販売損失を早期に計上するものであり、当期の売上総利益に反映させるためには売上原価に入れるしかない（販売活動を行う上で不可避的に発生したものとして、売上高に対応する売上原価として扱うのが適当）というのが理由である。製造原価に入れるのは、棚卸資産の製造に関連し不可避的に発生すると認められる場合（原材料の価格が下落した場合など。なお品質低下に起因する切下額もここに含まれ、重要性が乏しい場合には売上原価として計上することもできる）。特別損失に入れるのは、簿価切下額が臨時の事象に起因し、かつ、多額である場合で、臨時の事象の具体例は①重要な事業部門の廃止、②災害損失の発生。この場合は価値が回復することは明らかでないため、洗替え法を適用していても当該簿価切下額の戻入れを行ってはならない。注意点として、販売費及び一般管理費や営業外費用には計上しないこと、また正味売却価額が帳簿価額よりも著しく下落したという理由をもって営業外費用又は特別損失に計上することはできないこと（有価証券の減損では著しい下落を理由に特別損失計上する処理があるが、棚卸資産では認められない）が強調され、○×問題で問われやすいとされた。</li><li>2. 簿価切下額の表示方法（29ページ）：収益性の低下による簿価切下額（洗替え法で前期の切下額を戻し入れる場合は、戻入額と相殺した後の額）は、「注記による方法」又は「売上原価等の内訳項目として独立掲記する方法」により示さなければならない（金額の重要性が乏しい場合はこの限りでない）。数値イメージ（期中に商品2個を単価100で購入し、うち1個を販売、期末に1個が残り正味売却価額70の場合）：期末商品棚卸高を帳簿価額100のまま控除し、評価損30を足し戻して売上原価130とする表示と、期末商品棚卸高を切下げ後の70で控除して売上原価130とし、売上原価に評価損30が含まれている旨を注記する表示とでは、売上原価の金額は一致する。後者は一見すると評価損がないように見えるため、注記で明示する必要がある。</li><li>講義の締め：短答対策問題集の第21章（Cランクだが解いておくべき問題が数問ある）を解くことが指示された。また、財務計算のテキストに載っていない理論の知識を使って計算を解かせる問題が本試験で出ることがあるため、計算と理論を双方向にリンクさせながら復習すること（財計で棚卸資産の計算をやる際に、論拠や取扱いを本章で確認する）が求められた。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 永田講師が強調した点\">3. 永田講師が強調した点</h3><ul class=\"mm-ul\"><li>正味売却価額の計算で控除するのは直接経費だけであり、間接経費は控除しない。計算とも絡む点として注意が促された。</li><li>基準の文言の「とする」（強制）と「できる」（容認）の読み分けが繰り返し指摘された。基本的な会計処理における簿価切下げは強制であり、再調達原価の適用や売価還元低価法は例外的な「できる」規定である。</li><li>再調達原価の容認要件は、要件を一つ欠いた形で○×問題にされやすい。特に「正味売却価額が再調達原価に歩調を合わせて動くと想定されること」を見落とさないこと。</li><li>商品評価損の表示区分は売上原価・製造原価・特別損失の3つに限られ、販売費及び一般管理費には絶対に載らない。ここは○×問題で狙われやすいと明言された。</li><li>正味売却価額が著しく下落したという理由だけでは営業外費用・特別損失に計上できない。有価証券の減損処理と混同しないこと。</li><li>第5節の「収益性の低下と投資回収形態」と第6節の時点論は、第23章「固定資産の減損」を学んだ後に見返すと理解が深まる箇所として位置づけられた。</li><li>計算と理論は双方向のリンクが前提で、理論テキスト2・3の論点は計算の本試験問題を解くためにも必要になる。短答対策問題集の第21章も解いておくこと。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>本章の範囲は『財務会計論(理論)_テキスト_2_2027-2028_訂正反映版』第21章「棚卸資産の評価に関する会計基準」。前半（㉑－1～14）は第1節「棚卸資産の範囲」から第5節「棚卸資産の会計処理の基本的な考え方」の途中まで、後半（㉑－15～29）は第5節の残り（㉑－15～16）、第6節「適用する時価」（㉑－17～21）、第7節「棚卸資産に関するその他の論点」（㉑－22～27）、第8節「開示」（㉑－28～29）。</li><li>対応する計算は財務計算テキスト1 第5章「商品売買・棚卸資産」。切放し法・洗替え法のイメージは、入門第4回・売買目的有価証券の翌期の処理（テキスト④－39）とも共通する。</li><li>24ページの補足（切放し法と洗替え法に関するその他の論点）は論文レギュラーの範囲として、本講義では扱われなかった。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 正味売却価額の定義（売価－見積追加製造原価－見積販売直接経費）を言え、控除するのは直接経費のみであることを説明できる</li><li class=\"mm-check\">☐ 仕掛品について、将来の販売損失と、正味売却価額を経由して計算した評価損が一致することを数値で再現できる</li><li class=\"mm-check\">☐ 収益性の低下の判断が投資回収形態に応じて決まること（固定資産＝使用により回収→将来キャッシュ・フローとの比較、棚卸資産＝販売により回収→正味売却価額との比較）を説明できる</li><li class=\"mm-check\">☐ 「期末における正味売却価額」が将来販売時点と期末時点の両義を含むことと、将来販売損失が生じない見込みの場合に切り下げない取扱いを言える</li><li class=\"mm-check\">☐ 売価の決め方（市場価格／合理的に算定された価額とその具体例2つ）と、正味売却価額の見積りが不要な場合を挙げられる</li><li class=\"mm-check\">☐ 滞留・処分見込等の棚卸資産に対する2つの切下げ方法と、正味売却価額がマイナスになる場合の引当金による処理を言える</li><li class=\"mm-check\">☐ 複数の売却市場がある場合の原則（実際に販売できると見込まれる売価）と、区分できない場合の加重平均売価の取扱いを言える</li><li class=\"mm-check\">☐ 再調達原価を適用できる要件（把握しやすいこと・歩調を合わせて動くこと・継続適用）を挙げ、「できる」規定であることを言える</li><li class=\"mm-check\">☐ 切放し法と洗替え法の処理の違い（数値例100→90→96）を再現し、それぞれの論拠と、種類ごと・要因ごとに選択できることを説明できる</li><li class=\"mm-check\">☐ 販売・一般管理活動目的の棚卸資産は原則として切り下げないことと、物理的劣化・経済的劣化の場合の例外を言える</li><li class=\"mm-check\">☐ 品質低下・陳腐化・低価法の各評価損を本基準では同じ取扱いにしている理由を言える</li><li class=\"mm-check\">☐ 売価還元法の原則法と例外法（売価還元低価法）の違いと、例外が認められる理由・整合しない点への批判を言える</li><li class=\"mm-check\">☐ トレーディング目的で保有する棚卸資産の処理（時価評価・評価差額は当期の損益）と表示（原則として純額で売上高、評価差額のみなら重要性が乏しい場合に営業外損益も可）を言える</li><li class=\"mm-check\">☐ 商品評価損の計上区分3つ（売上原価・製造原価・特別損失）とそれぞれの条件を言え、販管費・営業外費用には計上しないこと、著しい下落だけでは特別損失にできないことを確認できる</li><li class=\"mm-check\">☐ 簿価切下額の表示方法（注記による方法／内訳項目として独立掲記する方法）を言える</li></ul>", "<ul class=\"mm-ul\"><li>対象テキスト: 財務会計論（理論）テキスト2（訂正反映版）第22章「研究開発費等に係る会計基準」（㉒－1〜19）</li><li>重要度: 短答★★☆ / 論文★☆☆（計算第7回で扱った研究開発費・ソフトウェアの理論的裏付け。植田講師の色分けは「青＝費用（＝雲を掴むような話）」「黄色＝資産（＝売上が見えてきたもの）」）</li><li>講義構成: 22_1 1時間39分24秒（単独パート、MP3実測。冒頭約7分は合格後の研修制度（実務補修所・修了考査・CPE）の話、本編は研究開発費の歴史→定義・範囲→会計処理→ソフトウェアの目的別処理→償却→開示・導入費用、末尾にMaster English＋おまけでIFRS（IAS38）の開発費6要件）</li></ul><h3 class=\"mm-h2\" data-sec=\"1. 全体像\">1. 全体像</h3><ul class=\"mm-ul\"><li>研究開発費は<strong>発生時費用処理</strong>が原則。これは「研究開発は将来の売上と対応しない（雲を掴むような話）」だから。新薬の成功確率は30万分の1程度で、コストを資産計上して売上と対応させることは基本的にできない。</li><li>ただし歴史的には紆余曲折がある: 1998年以前は費用処理と繰延資産（試験研究費）の<strong>選択適用</strong>で比較可能性が× → 1998年に基準ができて全て発生時費用処理に統一 → それでも概念フレームワーク・国際的調和の観点からデメリットが残り、2008年に<strong>企業結合により取得した研究開発のみ資産計上</strong>という一部改正が入った（現行制度）。</li><li>後半のソフトウェアは、<strong>製作目的別（＝将来収益との対応関係別）に会計処理が変わる</strong>のが最大のテーマ。研究開発目的→費用処理、受注制作→工事的処理（仕掛品）、市場販売目的→製品マスター完成までは研究開発費・完成後の改良強化は資産計上、自社利用→原則資産計上（5年・定額法）。目に見える有形固定資産が「取得形態別」に処理を変えるのと対比される。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"なぜ発生時費用処理なのか（導入）\">なぜ発生時費用処理なのか（導入）</h4><ul class=\"mm-ul\"><li>研究開発は成功するかどうか見えない「雲を掴むような話」。将来売上とコストが対応しない以上、資産計上して償却で対応させることはできず、<strong>発生した期に一発で費用処理</strong>する。</li><li>1998年より前は基準がなく、発生時費用処理する企業と繰延資産にする企業が混在（当時の繰延資産は今の5項目の限定列挙ではなく種類が多く、研究開発は「試験研究費」という勘定科目で資産計上されていた。今は試験研究費という科目自体がない）。デメリットは<strong>比較可能性が×</strong>になること。</li><li>1998年に「研究開発費等に係る会計基準」ができ、全て発生時費用処理に統一され、比較可能性の問題は解消された。</li></ul><h4 class=\"mm-h3\" data-sec=\"それでも残るデメリットと2008年一部改正\">それでも残るデメリットと2008年一部改正</h4><ul class=\"mm-ul\"><li>デメリット① <strong>概念フレームワークとの矛盾</strong>: 2004年の概念フレームワークは「同じ事実には同じ会計処理、異なる事実には異なる会計処理を適用することこそ比較可能性を担保する」と言う。しかし研究開発の中身は一様ではない（新薬のようにほぼ失敗するものもあれば、車のモデルチェンジのようにほぼ成功するものもある＝異なる事実）。それを一律に費用処理するのは、かえって比較可能性を損なうのではないか。</li><li>デメリット② <strong>国際的調和×</strong>: IFRSは6要件を定め、要件を満たす開発費は資産計上を認めている。日本は全て費用処理なので国際的調和が取れていない。</li><li>対応として2008年に<strong>一部改正</strong>: 「全て発生時費用処理」の規定は残したまま、<strong>企業結合により取得した研究開発費だけは資産計上</strong>する。買収するということは、その研究が成功しそうだと判断したからであり、将来売上と対応するから資産計上して償却で対応させる、というロジック（通信速度を研究するベンチャーを買収する例）。全面改正にしなかったのは、IFRSの6要件が抽象的で、日本で同じように定めるのは難しいため（詳しくは企業結合会計の回で扱う）。</li></ul><h4 class=\"mm-h3\" data-sec=\"研究と開発の定義／開発費（繰延資産）との対比（テキスト㉒－1〜3）\">研究と開発の定義／開発費（繰延資産）との対比（テキスト㉒－1〜3）</h4><ul class=\"mm-ul\"><li><strong>研究</strong> = 新しい知識の探究（まだ雲を掴む段階）。<strong>開発</strong> = 研究の成果が具体化してきた段階（将来売上が見えてくる）。その後に生産・販売へ進む。</li><li>「研究」には、従来品の改良のように「0から1」ではなく「0.5から1」を生むものや、従来と異なる使い方を考えるものも含まれる。</li><li>開発費（繰延資産）として資産計上が<strong>容認</strong>されるものは、いずれも「売上が近い」もの: ①新技術の採用のうち既存の特許・技術をそのまま使うもの（ゼロから技術を開発するものは研究開発費）、②新型組織の採用（製品はできていて組織を作るだけ）、③資源の開発（埋蔵が分かっていて掘るだけ。本会計基準は資源の開発には<strong>適用しない</strong>＝開発費として処理する、という形で基準に書かれている）、④市場の開拓（製品はできていて知ってもらうだけ）。</li><li>製造現場の改良活動: <strong>明確なプロジェクトとして行われる大規模な改良</strong>（例: ガソリン車から電気自動車への転換プロジェクト）は研究開発に該当し研究開発費になる。一方、<strong>日々の改善活動</strong>（工具の置き場所の工夫のような気づきレベル）は単なる労務費であり、研究開発費として処理されない（費用ではあるが注記もされない。研究開発費は将来の収益に関する重要な情報なので注記される点が違う）。</li></ul><h4 class=\"mm-h3\" data-sec=\"適用範囲（テキスト㉒－2）\">適用範囲（テキスト㉒－2）</h4><ul class=\"mm-ul\"><li>本会計基準は、研究開発を<strong>他の企業に行わせる場合（委託者側）には適用</strong>するが、<strong>他の企業のために行う場合（受託者側）には適用しない</strong>。</li><li>仕訳で確認: 委託者は前渡金を払い、成果の引渡し・検収のときに初めて研究開発費を計上する。受託者は受け取った前受金を置き、研究にかかった原価を<strong>仕掛品</strong>にプールし、引渡時に仕掛品を売上原価へ振り替え、対価を売上に計上する（受託者に研究開発費は発生しない）。</li><li>共同研究の場合は、<strong>自社が負担した金額だけ</strong>が自社の研究開発費になる。</li></ul><h4 class=\"mm-h3\" data-sec=\"制度化の際に検討された2案（テキスト㉒－4）\">制度化の際に検討された2案（テキスト㉒－4）</h4><ul class=\"mm-ul\"><li>案① <strong>全て資産計上</strong>: 「研究開発は将来の収益獲得を目的としている」というロジック。しかし成功確率が限られるものを資産計上して将来収益と対応させるのは乱暴、として不採用。</li><li>案② <strong>IFRS式に要件を設けて一部資産計上</strong>: 要件を客観的に規定するのは実務上難しく、抽象的な要件では結局企業ごとの判断がばらついて比較可能性が損なわれ、1998年以前と同じことになる、として不採用。</li><li>結果として「全て発生時費用処理」に落ち着き、比較可能性が高まった。その後のデメリットへの対応が2008年の企業結合の一部改正。</li></ul><h4 class=\"mm-h3\" data-sec=\"研究開発費の会計処理（テキスト㉒－5〜6）\">研究開発費の会計処理（テキスト㉒－5〜6）</h4><ul class=\"mm-ul\"><li>研究開発費には<strong>全ての原価要素</strong>（材料費・労務費・経費）が含まれる。特定の研究開発にのみ使用される資産を買った場合、その購入代金は機械等ではなく<strong>研究開発費</strong>にする（例: 触媒の研究のために買った自動車は、研究後は乗れなくなるので車両ではなく研究開発費）。</li><li>ただし、その資産が研究使用後に<strong>他の目的へ転用できる</strong>場合は、研究に使った期間分だけ減価償却費を研究開発費とし、転用後は通常の減価償却費として処理する（計算の例題2の話）。</li><li>表示区分: 原則は<strong>一般管理費</strong>（売上との対応関係＝牽連性がないため、売上原価にはしない）。<strong>製造現場で行われる研究開発</strong>（明確なプロジェクトがあるもの）は<strong>当期製造費用</strong>に含めることもできる。ただし、期末仕掛品に多額に残ってしまうような場合は、事実上資産計上しているのと同じになるため、その処理は妥当とは認められないという制約がある。</li><li>研究開発費の総額は<strong>注記</strong>する（将来の収益に関わる重要な情報だから）。</li></ul><h4 class=\"mm-h3\" data-sec=\"ソフトウェアの全体像（テキスト㉒－7）\">ソフトウェアの全体像（テキスト㉒－7）</h4><ul class=\"mm-ul\"><li>ソフトウェア製作費は製作目的で4つに分かれる: ①研究開発目的（研究に必要な分析ソフト等）、②受注制作（オーダーメイド）、③市場販売目的（ゲームソフト等）、④自社利用（会計ソフト等）。</li><li>図の上に行くほど収益との対応関係が<strong>不明確</strong>、下に行くほど<strong>明確</strong>: 受注制作は個別原価計算そのもの（コスト500に対して対価700と対応が明確）→ 市場販売は見込販売ベース（総合原価計算的）→ 自社利用は「ソフトがあるから客が来る」程度の漠然とした対応 → 研究開発目的は将来売上自体が不確実。</li><li>つまりソフトウェアは<strong>将来収益との対応関係別＝製作目的別</strong>に会計処理を変えている。目に見えない無形のものだからこそ、目的で処理を分ける。対比: <strong>有形固定資産は取得形態別</strong>（購入・交換・自家建設・現物出資）に処理を変える（目に見えるから取得の形態で分けられる）。</li></ul><h4 class=\"mm-h3\" data-sec=\"ソフトウェアの目的別処理（テキスト㉒－8〜13）\">ソフトウェアの目的別処理（テキスト㉒－8〜13）</h4><ul class=\"mm-ul\"><li><strong>研究開発目的のソフトウェア制作費</strong>（㉒－8）: 研究そのものに必要なソフトを自社で作る場合など、雲を掴む話なので<strong>研究開発費として発生時費用処理</strong>。</li><li><strong>受注制作のソフトウェア</strong>（㉒－9）: 工事と同じ処理。制作費を<strong>仕掛品</strong>に集計し、引渡時に売上原価へ（第1節の受託者側の処理と同じ）。</li><li><strong>市場販売目的のソフトウェア</strong>（㉒－9〜11）: 図で押さえる。①<strong>最初に製品化された製品マスターの完成まで</strong>にかかる費用は<strong>研究開発費</strong>（売上まで遠い）。②完成後の<strong>改良・強化</strong>は、売上に近づいているので<strong>無形固定資産として資産計上</strong>する。ただし<strong>著しい改良</strong>はちゃぶ台返し＝再び研究開発に戻るので研究開発費。③<strong>機能維持</strong>（バグ取り）はメンテナンスであり、勘定科目は研究開発費ではなく<strong>維持費</strong>として発生時費用処理（注記もしない）。④完成後のコピー・パッケージ・販売手数料等のコストは製造原価・販売費等として処理し、売れ残りは棚卸資産になる。</li><li><strong>自社利用のソフトウェア</strong>（㉒－12〜13）: 資産計上できるのは、①<strong>外部へのサービス提供の契約が締結されている場合</strong>（ネット予約システム、スマホゲームのサーバー用ソフト等。外部の利用者が収益を生む）、②<strong>完成品を購入した場合</strong>（弥生会計のような市販ソフト。収益獲得・費用削減が確実）。一方、<strong>社内利用目的で自社制作・委託制作したものは費用処理</strong>する。自分で作ったソフトは本当に優秀かどうか分からず、目に見えないものを資産計上できると費用を資産に付け替える不正の温床になるため。収益獲得・費用削減が確実とは言えないものは資産にしない、という線引き。</li></ul><h4 class=\"mm-h3\" data-sec=\"ソフトウェアの減価償却（テキスト㉒－14〜16）\">ソフトウェアの減価償却（テキスト㉒－14〜16）</h4><ul class=\"mm-ul\"><li><strong>市場販売目的</strong>: <strong>見込販売数量又は見込販売収益</strong>に基づき償却する（期間は残存有効期間、<strong>3年以内</strong>）。ただし各期の償却額は、<strong>残存有効期間に基づく均等配分額を下回ってはならない</strong>（売れなくても最低でも3分の1ずつは費用化する＝保守主義。ゲームは売れなくなりやすい性質への対応）。より合理的なのは販売収益ベース（単価が下がっていくため）。償却費は<strong>売上原価</strong>（売上との<strong>個別的対応</strong>）。また<strong>減損の規定</strong>があり、未償却残高が将来の収益見込みを上回る場合は切り下げる。</li><li><strong>自社利用</strong>: <strong>定額法・5年</strong>（会計ソフトは長く使えるため市場販売の3年より長い）。毎年ほぼ均等に使うので定額法が合う。償却費は<strong>販売費及び一般管理費</strong>（売上との<strong>一般的対応＝期間的対応</strong>）。ただしネット予約システムのように収益との対応が測れるものは、収益ベースの償却も認められる。</li><li>機械装置と一体になっているソフトウェア（パソコンにプリインストールされたOS等）は、区別が困難で耐用年数も相互関連性が高いため、<strong>機械装置に含めて</strong>処理してよい。</li></ul><h4 class=\"mm-h3\" data-sec=\"開示と導入費用等（テキスト㉒－17〜19）\">開示と導入費用等（テキスト㉒－17〜19）</h4><ul class=\"mm-ul\"><li>ソフトウェアの資産の姿: 製品マスター自体は売るものではなくコピーして売るものなので棚卸資産ではない。「利用するから固定資産」「目に見えないから無形」「取得原価が分かる」を消去法でたどって<strong>無形固定資産</strong>。制作途中のものは<strong>ソフトウェア仮勘定</strong>（建設仮勘定と同じ発想）に入れ、完成時に無形固定資産へ振り替える。対比: 受注制作のソフトウェアは、それ自体が販売の目的物なので<strong>仕掛品（棚卸資産）</strong>。</li><li>研究開発費の注記は、ソフトウェアに係る分も<strong>合算して総額で注記</strong>すればよい（分けて注記する必要はない）。</li><li>導入費用の取扱い: ソフトウェアの設定・修正など<strong>使用するために不可欠な費用</strong>は<strong>取得原価に含める</strong>。<strong>データのコンバート費用</strong>は不可欠とは言えないので<strong>費用処理</strong>。<strong>トレーニング費用</strong>は労務費として<strong>費用処理</strong>。</li><li>自社仕様への変更: <strong>大幅な変更・大幅なバージョンアップ</strong>は再び「雲を掴む話」に戻るので<strong>研究開発費</strong>。<strong>大幅でないバージョンアップ</strong>は着実に売上へ近づくものとして<strong>資産計上</strong>（市場販売の改良・強化と同じ発想。FF15の発売後の大幅アップデート費用はスクエニ側で研究開発費にしているはず、という講師の余談つき）。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第22章）\">Master English（第22章）</h4><ul class=\"mm-ul\"><li>ソフトウェア仮勘定 = <strong>Software in Progress</strong>（建設仮勘定 = Construction in Progress、仕掛品 = Work in Progress と同じ「in progress ＝ 進行中」の構文）</li><li>センテンス: \"Development costs for software are capitalized as an intangible asset in progress until the asset is available for use.\"（使用可能になるまでは無形固定資産の仮勘定として資産計上する）</li><li>おまけ: IFRS（IAS 38）の開発費資産計上の<strong>6要件</strong>（全てを立証できた場合に限り資産計上）: ①Technical feasibility（技術的実行可能性）②Intention（完成させる意図）③Ability to use or sell（使用又は販売する能力）④Probable future economic benefits（将来の経済的便益の可能性）⑤Available resources（完成させるための資源の利用可能性）⑥Reliable measurement of expenditure（支出を信頼性をもって測定できること）。英文の型は \"An entity shall recognize an intangible asset arising from development, if and only if, ... demonstrate all of the following\"（〜の場合に限り）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>色分けの軸は1つ: <strong>青＝費用＝雲を掴む話（売上が見えない）、黄色＝資産＝売上が見えてきたもの</strong>。研究開発費も開発費もソフトウェアも、この「売上までの距離」で全部説明がつく。</li><li>発生時費用処理は「正しいから」ではなく「比較可能性を取るため」に選ばれた処理。概念フレームワークに照らすと一律処理には問題があり、国際的調和も取れていない、という<strong>デメリットを抱えたままの制度</strong>であることを理解しておくこと（2008年の企業結合の一部改正はその緩和策）。</li><li>ソフトウェアは<strong>製作目的別＝収益との対応関係別</strong>に処理が変わる。有形固定資産の「取得形態別」と対比して覚えること。</li><li>市場販売目的の図（製品マスター完成まで＝研究開発費／改良・強化＝資産計上／著しい改良＝研究開発費に戻る／機能維持＝維持費）は、基準の文章を読み解く前提として頭に入れておくこと。文章の○×判断はこの図が分かっていればできる。</li><li>バグ取り（機能維持）は費用でも<strong>研究開発費ではなく維持費</strong>。研究開発費は注記される重要な情報だが、維持費は注記されない。同じ費用でも科目と意味が全然違う。</li><li>市場販売の償却で「均等配分額を下回ってはならない」ルールは保守主義の表れ。自社利用との比較（3年 vs 5年、数量・収益ベース vs 定額法、売上原価 vs 販管費＝個別的対応 vs 期間的対応）もセットで押さえること。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>テキスト2 第22章（㉒－1〜19）: 本会計基準の適用範囲及び研究開発費の会計処理（研究開発とは／適用範囲／会計処理の概要／具体的な会計処理）= ㉒－1〜6 ／ ソフトウェアの分類と会計処理（ソフトウェアの意義／制作費の分類／研究開発目的／受注制作／市場販売目的／自社利用）= ㉒－7〜13 ／ ソフトウェアの減価償却（概要／具体的な償却計算）= ㉒－14〜16 ／ ソフトウェアに関するその他の論点（開示／導入費用等の取扱い）= ㉒－17〜19</li><li>関連: 財務計算第7回（研究開発費・ソフトウェアの計算処理。例題2の転用可能な資産の処理、市場販売3年・自社利用5年の償却計算）、理論第9章 繰延資産（開発費の資産計上容認）、理論第12章 概念フレームワーク（比較可能性の定義）、企業結合会計（企業結合により取得した研究開発の資産計上は後の回で詳述）</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 研究開発費が発生時費用処理になる理由（将来売上と対応しない＝雲を掴む話）を、新薬の例で説明できる</li><li class=\"mm-check\">☐ 1998年以前の処理（費用処理と試験研究費による繰延資産の選択適用）と、そのデメリット（比較可能性×）を説明できる</li><li class=\"mm-check\">☐ 現行制度のデメリット2つ（概念フレームワークの比較可能性の考え方と合わない／IFRSとの国際的調和が取れていない）を説明できる</li><li class=\"mm-check\">☐ 2008年一部改正の内容（企業結合により取得した研究開発費のみ資産計上）と、そのロジック（買収＝成功しそうだと判断したから）を説明できる</li><li class=\"mm-check\">☐ 研究と開発の定義の違い（新しい知識の探究／成果の具体化）を説明できる</li><li class=\"mm-check\">☐ 開発費として繰延資産計上が容認される4類型（既存技術を使う新技術の採用／新型組織の採用／資源の開発／市場の開拓）に共通する考え方（売上が近い）を説明できる</li><li class=\"mm-check\">☐ 製造現場の大規模プロジェクト型の改良は研究開発費、日々の改善活動は労務費（研究開発費ではない）という区別を説明できる</li><li class=\"mm-check\">☐ 適用範囲（委託者側には適用・受託者側には適用しない）を、委託者・受託者の仕訳（前渡金／前受金／仕掛品／売上原価／検収時に研究開発費）で説明できる</li><li class=\"mm-check\">☐ 共同研究では自社負担分だけが研究開発費になることを言える</li><li class=\"mm-check\">☐ 制度化の際に不採用となった2案（全て資産計上／IFRS式の要件設定）と、それぞれの不採用理由を説明できる</li><li class=\"mm-check\">☐ 研究開発費に全ての原価要素が含まれることと、特定研究専用の資産の購入代金が研究開発費になる例（研究用自動車）を説明できる</li><li class=\"mm-check\">☐ 研究使用後に転用できる資産は、研究期間分のみ償却費を研究開発費とし転用後は通常の減価償却費にすることを説明できる</li><li class=\"mm-check\">☐ 研究開発費の表示（原則は一般管理費、製造現場の研究は当期製造費用も可だが期末仕掛品に多額に残る場合は認められない）と、総額が注記されることを説明できる</li><li class=\"mm-check\">☐ ソフトウェアが製作目的別（＝収益との対応関係別）に処理を変えることと、有形固定資産の取得形態別との対比を説明できる</li><li class=\"mm-check\">☐ 研究開発目的のソフトウェア制作費が発生時費用処理になることを言える</li><li class=\"mm-check\">☐ 受注制作のソフトウェアが仕掛品に集計され引渡時に売上原価になる（工事と同じ）ことを説明できる</li><li class=\"mm-check\">☐ 市場販売目的の図（製品マスター完成まで＝研究開発費／改良・強化＝資産計上／著しい改良＝研究開発費／機能維持＝維持費）を再現できる</li><li class=\"mm-check\">☐ 自社利用で資産計上できる2場合（外部サービス提供の契約あり／完成品の購入）と、社内利用の自社制作・委託制作が費用処理になる理由（不正の温床）を説明できる</li><li class=\"mm-check\">☐ 市場販売目的の償却（見込販売数量・収益ベース、3年以内、均等配分額を下回らない、償却費は売上原価）と減損規定を説明できる</li><li class=\"mm-check\">☐ 自社利用の償却（定額法・5年、償却費は販管費）と、サービス提供型では収益ベースも認められることを説明できる</li><li class=\"mm-check\">☐ ソフトウェアが無形固定資産になる理由（マスター自体は売らない＝棚卸資産でない、利用するから固定資産、無形、原価が分かる）と、制作中はソフトウェア仮勘定になることを説明できる</li><li class=\"mm-check\">☐ 導入費用の区分（設定等の不可欠な費用＝取得原価／データコンバート＝費用／トレーニング＝費用）を説明できる</li><li class=\"mm-check\">☐ 大幅な変更・バージョンアップは研究開発費、大幅でないバージョンアップは資産計上という区別を説明できる</li><li class=\"mm-check\">☐ Software in Progress の意味と、IAS 38の開発費資産計上6要件を挙げられる</li></ul>", "<ul class=\"mm-ul\"><li>対象テキスト: 財務会計論（理論）テキスト2（訂正反映版）第23章「固定資産の減損に係る会計基準」（㉓－1〜31）</li><li>重要度: 短答★★★ / 論文★★★（計算第8回「減損①」で扱った3ステップ計算の理論的裏付け。植田講師の色分けは「青＝蓋然性基準（日本）」「黄色＝経済性基準（IFRS）」、将来キャッシュ・フローの見積りでは「青＝含めるもの／赤＝含めないもの」）</li><li>講義構成: 前半（23_1）84分56秒＋後半（23_2）48分37秒（いずれもMP3実測）。冒頭約6分は指を切った話と勉強法の話（まとめ・相関図は自分で作る過程で点が上がる／Cランクを切ればコストも下がるが合格可能性も下がる）。前半は導入の歴史→固定資産の評価原則→臨時償却との比較→減損の問題点→対象資産→ステップ0グルーピング→ステップ1兆候→ステップ2認識まで、後半はステップ3測定→将来キャッシュ・フローの見積り→共用資産とのれん→減損処理後の会計処理・表示→Master English</li></ul><h3 class=\"mm-h2\" data-sec=\"1. 全体像\">1. 全体像</h3><ul class=\"mm-ul\"><li>減損会計基準は<strong>2002年</strong>に導入された。それ以前は、固定資産の収益性が低下しても取得原価のまま据え置いてよかった。バブル崩壊で土地・建物の価値が暴落しても（30億で取得したものが実は1億）、BSには取得原価で載り続け、<strong>BSの過大表示・信頼性の喪失</strong>が問題になった。導入の背景はこの問題の解消と、IFRS・米国基準に減損があったことによる<strong>国際的調和</strong>。ただし産業界が強く反対し、当初予定の2000年から<strong>2年遅れて</strong>2002年導入になった。</li><li>日本の基準は減損損失を<strong>認識しにくい設計（講師曰く「骨抜き」）</strong>: ステップ1兆候→ステップ2認識→ステップ3測定（グルーピングを入れれば4段階）のフィルターを全て通過しないと減損損失は出ない。産業界への配慮が本音で、表向きの理由は「相当程度確実な場合に限る（蓋然性基準）」。</li><li>減損の本質: <strong>時価評価ではない</strong>。取得原価主義のもとで行う臨時的な減額であり、<strong>取得原価の修正＝費用配分の一種（減価償却の前倒し）</strong>。将来キャッシュ・フローが増えても値上がり益は認識しない（下がったときだけ切り下げる）。</li><li>認識基準の3類型（ハードルの高さ）: <strong>永続性基準</strong>（回復が絶対にない場合のみ認識。メジャーな基準では採用なし、最も高い）／<strong>蓋然性基準</strong>（日本・米国。中程度）／<strong>経済性基準</strong>（IFRS。簿価が回収可能価額を上回れば1ステップで即認識、最も低い）。日本が蓋然性基準なのは産業界への配慮、米国が蓋然性基準なのは<strong>ビッグバス問題</strong>への対処（経営者交代時に一括減損して翌期以降の減価償却費を小さくし、V字回復を自作自演するのを防ぐ）で、同じ基準でも背景の趣旨は全く違う。</li><li><strong>減損の戻入れは日本では行わない</strong>（蓋然性基準で3ステップを経て認識した以上、回復は想定されていない）。IFRSは経済性基準なので戻入れあり。対比: 日本の棚卸資産の商品評価損は経済性基準（1ステップで認識）で洗替法＝戻入れが認められており、IFRSの減損と同型。</li></ul><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"固定資産を取得原価で評価する理由（テキスト㉓－1〜2）\">固定資産を取得原価で評価する理由（テキスト㉓－1〜2）</h4><ul class=\"mm-ul\"><li>理由①（BSに着目）: 固定資産は<strong>事業投資</strong>であり、売却価値（時価）よりも使った方が儲かる＝将来キャッシュ・フローの方が大きいから企業は保有し続けている（投資の継続）。時価と将来キャッシュ・フローは切り離されているので、時価が変わっても評価に反映すべきでない。対比: 売買目的有価証券のような<strong>金融投資</strong>は売るつもりで持っているので時価評価でよい。</li><li>理由②（PLに着目）: <strong>未実現利益の排除</strong>。売ってもいないのに時価評価益を計上するのはよくない。</li><li>収益費用対応の図で見る減損: 通常は減価償却費と売上が対応している。収益性が低下して売上が下がると、大きな償却費と小さな売上で対応が崩れる。そこで取得原価を低下した将来キャッシュ・フローの水準まで切り下げ（＝減損）、小さくなった償却費と小さな売上で対応を回復させる。つまり減損は<strong>費用配分の一種</strong>であり、基準も「資産の過大な帳簿価額を減額し、将来の損失を繰り延べないための処理」と位置づけている。配分（PL重視・収益費用アプローチ）と評価（BS重視・資産負債アプローチ）の対比で、日本の減損は配分の考え方をとる。</li></ul><h4 class=\"mm-h3\" data-sec=\"臨時償却との比較（テキスト㉓－2）\">臨時償却との比較（テキスト㉓－2）</h4><ul class=\"mm-ul\"><li>共通点: どちらも取得原価主義の範疇（時価評価ではない）、将来に損失を繰り延べないための臨時的な減額。</li><li>相違点: 減損はキーワードが<strong>収益性の低下</strong>（将来キャッシュ・フローの低下）で耐用年数は基本的に変わらない。臨時償却は<strong>陳腐化＝機能的減価</strong>（新製品の登場で古くなった）が原因で、耐用年数の短縮をもたらす話。</li><li>2×2の整理（陳腐化あり/なし × 収益性の低下あり/なし）: 両方あり→減損で取得原価を修正しつつ、翌期以降は変更後の耐用年数で償却（<strong>プロスペクティブ方式</strong>。旧制度のキャッチアップ方式＝臨時償却は現行では採用されていない）／陳腐化のみ→耐用年数の変更のみ／収益性低下のみ→減損のみで耐用年数は従来どおり／両方なし→通常の減価償却のみ。</li></ul><h4 class=\"mm-h3\" data-sec=\"減損会計の問題点（テキスト第6節付近の総論、数値例で確認）\">減損会計の問題点（テキスト第6節付近の総論、数値例で確認）</h4><ul class=\"mm-ul\"><li>数値例: 取得原価500・残存価額0・定額法で毎年100ずつ償却する資産。2年目末の簿価は300。残存期間の将来キャッシュ・フローの合計が200なら、簿価300＞200で減損アウトになる。しかし投資期間全体（5年）で見れば当初計画どおり回収できている資産であり、キャッシュの発生が<strong>前加重</strong>（最初に大きく稼ぐ）の資産は、本来セーフなのにアウトになってしまう。</li><li>問題点① 過去の回収額を考慮すべきではないか → 現行制度の反論: 投資期間全体の回収可能性を考慮するのは<strong>実務上困難</strong>（期間全体の予測は困難で煩雑）。少なくとも期末以降のキャッシュで判断するしかない。</li><li>問題点② 原因は償却計算の遅れ（定額法でなく定率法的に償却すべきだった）ではないか → 反論: 現行制度に<strong>過年度修正の規定はない</strong>。</li><li>結論: 期末簿価と期末以降のキャッシュだけを比べる以上、収益性の低下を正しく認識できていない場合がある、という問題点は現行制度にも残っている。</li></ul><h4 class=\"mm-h3\" data-sec=\"対象資産（テキスト㉓－4）\">対象資産（テキスト㉓－4）</h4><ul class=\"mm-ul\"><li>他の基準に減損の定めがある資産は本基準の対象外: 有価証券の減損（50%以上下落時の損切り等）は<strong>金融商品会計基準</strong>、市場販売目的ソフトウェアの減損は<strong>研究開発費会計基準</strong>で定められている。</li><li>本基準の対象は固定資産全般（有形・無形・投資その他）。<strong>自社利用のソフトウェアは本基準</strong>の対象（市場販売目的は研究開発費基準、という対比が大事）。</li><li><strong>建設仮勘定も対象</strong>。建設仮勘定は未稼働で減価償却をしないため、完成しても売上が上がらない建物について、建設中の労務費などを費用化せず建設仮勘定に溜め込んで赤字を隠す（損失の繰延べ）ことに使われる可能性がある。その隠蔽に網をかけるために対象に入れた。</li></ul><h4 class=\"mm-h3\" data-sec=\"一連の流れ（テキスト㉓－3）\">一連の流れ（テキスト㉓－3）</h4><ul class=\"mm-ul\"><li><strong>ステップ0 グルーピング → ステップ1 減損の兆候 → ステップ2 減損損失の認識の判定 → ステップ3 減損損失の測定</strong>。前半はステップ2まで、後半はステップ3以降。</li></ul><h4 class=\"mm-h3\" data-sec=\"ステップ0:資産のグルーピング（テキスト㉓－5〜7）\">ステップ0:資産のグルーピング（テキスト㉓－5〜7）</h4><ul class=\"mm-ul\"><li>定義: 「他の資産又は資産グループのキャッシュ・フローから<strong>概ね独立</strong>したキャッシュ・フローを生み出す<strong>最小の単位</strong>」。例: アパレル店舗ごとに、土地・建物・備品（棚・レジ）を1グループにする（店舗内をこれ以上細かく分けてもキャッシュは測れないし、他店舗とは独立）。</li><li>この単位でグルーピングする理由①: 収益性の十分な資産と低下した資産を一緒にするとキャッシュが合算され、減損が隠れてしまう。説例: A（簿価＜将来CFでセーフ）とB（簿価＞将来CFでアウト、減損200）を別々に判定すれば適切だが、全体で判定すると合計ではセーフになり、Bの減損がAにカバーされて隠れる。</li><li>理由②: グルーピングのルールがなければ企業が自由に決めてしまい、<strong>比較可能性</strong>が損なわれる。ルールを定めたことで比較可能性が担保される。</li><li><strong>遊休資産</strong>のうち重要なものは、他の資産から独立した最小の単位として取り扱う（遊休は将来キャッシュが大きく減っている可能性が高い。切り離しても、他の資産グループを減損させることには通常ならない）。</li><li><strong>継続性</strong>: グルーピングは継続するのが原則（毎年変えると減損隠し＝利益操作になりかねない）。例外は4つ: ①事業の再編成（M&amp;A等）②資産グループに属する資産の処分（店舗を売ればグループ自体がなくなる）③セグメンテーションの方法の変更④<strong>連結の観点からの見直し</strong>（連結では親会社と子会社の同一事業をまとめてグルーピングし直すため、子会社が個別財務諸表で計上した減損損失が連結では不要になる＝修正消去されることがある。<strong>持分法ではグルーピングの見直しはしない</strong>＝計算書を合算しないから）。</li><li><strong>減損損失の配分</strong>: グループ内の各資産へ<strong>帳簿価額に基づき</strong>配分する（時価に基づいて配分することも認められる。計算では問題文の指示に従う）。</li></ul><h4 class=\"mm-h3\" data-sec=\"ステップ1:減損の兆候（テキスト㉓－8〜9）\">ステップ1:減損の兆候（テキスト㉓－8〜9）</h4><ul class=\"mm-ul\"><li>兆候は4つ。<strong>どれか1つでも該当すれば兆候あり</strong>としてステップ2へ進む（全部そろう必要はない）。上2つが内部要因、下2つが外部要因と整理できる。<ol class=\"mm-ol\"><li><strong>営業活動から生ずる損益が継続してマイナス</strong>（具体的には過去2期連続マイナス等。本業の営業損益が悪い＝ヤバそう）</li><li><strong>回収可能価額を著しく低下させる変化</strong>: 事業の廃止・再編成／1年以内に処分が決まった（予定外の突然の閉鎖など）／当初の予定と異なる用途への転用（店舗がいつの間にか貸し会議室になっている）／遊休状態</li><li><strong>経営環境の著しい悪化</strong>: 材料価格の高騰（円安による輸入価格上昇）／技術革新（Zoomの普及でスーツ需要が消えた例）／重要な法律の改正（輸入関税の引上げ等）</li><li><strong>市場価格の著しい下落</strong>（<strong>50%以上</strong>の下落が目安。バブル崩壊が典型例）</li></ol></li><li>兆候のステップを設けた理由: ステップ2は全ての資産グループについて将来キャッシュ・フローを見積もる必要があり、会社側にも監査側にも過重な負担になる。ヤバそうなものだけに絞って精査するためのフィルター（実務への配慮）。</li></ul><h4 class=\"mm-h3\" data-sec=\"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）\">ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）</h4><ul class=\"mm-ul\"><li>判定: <strong>帳簿価額と割引前将来キャッシュ・フローを比較</strong>し、割引前将来CFが簿価を下回れば減損を認識する（ステップ3へ）。</li><li>なぜ割引前か（表向きの理由）: 金融資産と違い、事業用資産の将来キャッシュ・フローは<strong>主観的にならざるを得ない</strong>（誰が使うかで変わる事業投資だから）。そこで、割引前（本来は大きいはずの金額）でも簿価を下回る、<strong>相当程度確実な場合（蓋然性が高い場合）に限って</strong>認識することにした。</li><li>なぜ割引前か（本音）: 産業界への配慮。数値例: 将来CFが毎年100×3年＝割引前300、割引率8%で割引くとPV258、簿価200なら、ステップ2は割引前300＞簿価200でセーフ＝減損しない。<strong>割引前と割引後の間に簿価が入るケースを減損しないことにして、減損しない状況を増やす</strong>ためのハードルである。</li><li><strong>認識の判定にはリスクを反映させない</strong>（ステップ3との対比で重要。後述）。</li><li>割引前将来キャッシュ・フローの見積期間は<strong>20年で区切る</strong>: 経済的残存使用年数が20年を超える場合、20年経過時点における資産グループの残存価額（20年時点まで割り引いた額）を20年目までのキャッシュに含める。無制限に見積もれると（「100年使います」と言えば）割引前CFが大きくなりすぎて減損する余地がなくなるため。ただし<strong>ステップ3の使用価値は20年で区切らない</strong>（100年使えば100年分を割り引く）。この計算方法の非対称性（歪み）も蓋然性基準に由来する。IFRS（経済性基準）にはこの仕組みはない。</li><li><strong>主要な資産と構成資産（サブの資産）</strong>: 資産グループの主要な資産（例: ゴルフ場のプレーコース＝土地・構築物）の経済的耐用年数が到来した時点で、構成資産（例: クラブハウス）は主要な資産なしには使用されないので、その時点で<strong>売却したとみなし</strong>、その売却価格を見積期間末までの将来キャッシュ・フローに含める（構成資産の耐用年数が長くても、それ以降の使用は無視する）。この論点の計算は計算の減損②で扱う。</li></ul><h4 class=\"mm-h3\" data-sec=\"ステップ3:減損損失の測定（テキスト㉓－16〜20）\">ステップ3:減損損失の測定（テキスト㉓－16〜20）</h4><ul class=\"mm-ul\"><li><strong>回収可能価額 = 正味売却価額と使用価値のうち高い方</strong>。「高い方」と暗記するのではなく、経営合理的に儲かる方（我慢して使い続けるか、今売るか）を企業が選ぶから高い方になる、と理解する。</li><li><strong>正味売却価額</strong> = 売却時価 − 処分費用見込額（取壊し費用など売却に要する費用を控除した純額）。</li><li><strong>使用価値</strong> = 将来キャッシュ・フローの割引現在価値（20年で区切らない）。</li><li>使用価値の算定では<strong>リスクを反映させる</strong>: 方法A「分子を下げる」＝将来キャッシュ自体を引き下げ、分母は無リスク利率のまま／方法B「分母を上げる」＝将来キャッシュはそのままに割引率にリスクを上乗せする。理論的には<strong>どちらで反映させても使用価値は同じ金額</strong>になる。</li><li>対比（表で整理）: ステップ3の使用価値は分子か分母のどちらかでリスクを反映させる。ステップ2の割引前将来キャッシュはリスクを<strong>反映させない</strong>。割引前には分母（割引）がないので、反映させるとしたらキャッシュの額自体を下げるしかなく、下げ方によってステップ2の判定結果（セーフ/アウト）が変わってしまう。だからステップ2ではリスクは無視することにした。</li></ul><h4 class=\"mm-h3\" data-sec=\"将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）\">将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）</h4><ul class=\"mm-ul\"><li><strong>企業固有の事情を反映する</strong>: 事業投資だから、同じ設備でもノウハウを持つ企業（トヨタの例）が使えば将来キャッシュは増える。誰が使っても同じ金融投資とは違う。</li><li><strong>現在の使用状況と合理的な使用計画に基づく</strong>: 期末日時点の使用状況を基礎に、合理的な使用計画がある場合のみその計画を考慮する。計画のない「もしかしたら稼働するかも」は見積りに入れてはいけない。遊休資産は現在の状況に基づき見積もる（売るしかないので売却価格ベース）。</li><li>見積りに<strong>含めるもの（青）</strong>: 現在の資産の価値を維持するための合理的な設備投資・維持費（控除する形で含める）／本社費など各グループへ配分（配賦）されている費用（各グループの将来キャッシュから控除）／<strong>建設仮勘定の今後発生する費用</strong>（完成まで・完成後に追加でかかる支出を控除。例: 将来キャッシュ800 − 完成までの追加支出300 − 完成後の追加支出100 = 400）。</li><li>見積りに<strong>含めないもの（赤）</strong>: <strong>利息の支払額</strong>、<strong>法人税等の支払額・還付額</strong>（本業から生じるものではないから）。</li><li>見積方法: <strong>最頻値法</strong>（最も可能性の高い金額を採用）と<strong>期待値法</strong>（確率で加重平均）の<strong>選択適用</strong>。</li><li>実務上の見積り: 予算は普通、発生主義で作られている（現金主義の予算を作る会社はほぼない）。そこで<strong>当期純利益に減価償却費を足し戻して</strong>現金基準に組み替えた金額を将来キャッシュとして使う企業が多く、それで問題ないとされている（減価償却費はキャッシュアウトのない費用だから）。</li></ul><h4 class=\"mm-h3\" data-sec=\"共用資産とのれん（テキスト㉓－24〜28）\">共用資産とのれん（テキスト㉓－24〜28）</h4><ul class=\"mm-ul\"><li><strong>共用資産</strong> = 全社的なキャッシュ・フローを生み出す資産（本社ビル、研究開発施設、ディーゼルの南青山デニムギャラリー＝そこでは買えないが集客に貢献する施設）。単独ではキャッシュを生まない。</li><li>共用資産とのれんの<strong>違いは2つ</strong>: ①のれんは<strong>事業ごとに分割可能</strong>（買収したノウハウを複数事業に配分できる。例: 光ディスク会社ののれんをPS4事業とPS5事業に配分）だが、共用資産は分割しない／②共用資産は<strong>有形</strong>、のれんは<strong>無形</strong>。以下の違いはすべてここから派生する。</li><li>ステップ0（グルーピング）: 両者とも違いなし。「共用資産/のれんを含むより大きな単位でグルーピングする」か「各資産グループへ配分する」か。</li><li>ステップ1（兆候）: <strong>違いあり</strong>。共用資産は「共用資産そのもの」か「共用資産を含むより大きな単位」のいずれかで兆候を見る（有形なので単独でも兆候が把握できる）。のれんは無形で単独の将来キャッシュが分からないため、<strong>「のれんを含むより大きな単位」でしか兆候を見ない</strong>。</li><li>ステップ2（認識）: 両者とも同じ。原則として、より大きな単位で認識の判定を行う。</li><li>ステップ3（測定・原則法）: より大きな単位での減損損失が、各資産グループの減損損失の合計より大きい場合、その増加分はまず共用資産/のれんに帰属させる点は同じ。<strong>違いは切り下げの下限</strong>: 共用資産は有形で価値が残るため<strong>回収可能価額（正味売却価額）まで</strong>しか切り下げない（例: 増加分50のうち共用資産への帰属は40）／のれんは無形なので<strong>ゼロまで</strong>切り下げる（例: 80を全額切り下げ）。腐っても有形の共用資産には回収可能価額分の価値が残る、という発想。</li><li>ステップ3（測定・例外法）: <strong>違いあり</strong>。共用資産は、認識した減損損失を本体（資産グループ）と共用資産に<strong>按分配分</strong>する／のれんは、まず<strong>のれんに優先的に配分</strong>し、残りを本体に配分する。</li><li>共用資産とのれんは、原則としてステップ2の「<strong>主要な資産</strong>」には該当しない（客が来る主役にはなれないし、目に見えないものが主人公にはなれない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"減損処理後の会計処理と表示（テキスト㉓－29〜31）\">減損処理後の会計処理と表示（テキスト㉓－29〜31）</h4><ul class=\"mm-ul\"><li><strong>減価償却</strong>: 減損後の帳簿価額に基づいて行う。減損が取得原価の修正＝費用配分の一種であることの表れ（時価主義ではないからこそ、切り下げ後の取得原価を償却していく）。</li><li><strong>減損損失の戻入れ</strong>: 日本では<strong>行わない</strong>（蓋然性基準のもと3ステップを経て「ほぼ確実にダメだ」と判断して認識した以上、回復は想定されていない）。IFRSは経済性基準なので戻入れを行う。日本の棚卸資産の商品評価損（経済性基準・洗替法）も戻入れが認められていて、IFRSの減損と同型。</li><li><strong>BS表示</strong>: 減損損失は<strong>直接控除</strong>が原則（取得原価の修正だから。減価償却累計額の間接控除とは性質が違う: 減損は突発的、減価償却は計画的・規則的。ただし累計額のようにまとめて表示する例外もある）。</li><li><strong>PL表示</strong>: 減損損失は<strong>特別損失</strong>。</li></ul><h4 class=\"mm-h3\" data-sec=\"Master English（第23章）\">Master English（第23章）</h4><ul class=\"mm-ul\"><li>収益性の低下 = <strong>Decline in Profitability</strong>（固定資産の減損でも商品の評価損でも同じ単語を使う）</li><li>最頻値法 = <strong>Most Likely Amount Method</strong> / 期待値法 = <strong>Expected Value Method</strong>（本来はIFRS第15号の変動対価の見積方法の用語）</li><li>減損の戻入れ = <strong>Reversal of Impairment Loss</strong>、使用価値 = <strong>Value in Use</strong>、回収可能価額 = <strong>Recoverable Amount</strong>、資産グループ = <strong>Cash Generating Unit</strong></li><li>センテンスはいずれもアニュアルレポート（注記）に書かれそうな文章3つ: ①「20××年3月末において、当社は製造設備について減損損失××百万円を認識した。これは主に、市場需要の減少の結果として予想将来キャッシュ・フローが減少したことに起因する」（原因は Decline in Profitability と書くより具体的に書くのがアニュアルレポートの実務）②「使用価値の算定は、将来の売上成長率・営業利益率・割引率に関する仮定に最もセンシティブ（影響を受けやすい）である」③「当社は、市場環境の改善により関連する資金生成単位の回収可能価額が増加したため、前年度に認識した減損損失の一部を戻し入れた」（戻入れをしている時点でIFRS適用企業の注記）</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>日本の減損基準は産業界の反対で2年遅れ、しかも3ステップで認識しにくい「骨抜き」の基準。基準の表向きの説明（相当程度確実・蓋然性）と本音（産業界への配慮）を分けて理解しておくこと。米国が同じ蓋然性基準を採る理由はビッグバス対策で、全く趣旨が違う点も面白い対比。</li><li><strong>減損は時価評価ではなく取得原価の修正＝費用配分の一種（減価償却の前倒し）</strong>。この一線が、処理後の減価償却（減損後の簿価で償却）やBSの直接控除表示の根拠にもなっている。</li><li>認識基準の3類型（永続性・蓋然性・経済性）のハードルの違いと、戻入れの可否は基準の類型から導ける（蓋然性＝戻入れなし、経済性＝戻入れあり）。日本の棚卸の商品評価損は経済性基準で、IFRSの減損と同じ側にいる。</li><li>ステップ2とステップ3の非対称性は試験で狙われる形: 20年で区切るのはステップ2の割引前だけ（使用価値は区切らない）、リスクを反映させるのはステップ3の使用価値だけ（認識の判定には反映させない）。</li><li>共用資産とのれんの違いは「事業ごとに分割可能か」と「有形か無形か」の2点から全部導ける。特に測定の下限（回収可能価額まで vs ゼロまで）と、例外法での配分の仕方（按分 vs のれん優先）は計算と直結する。</li><li>勉強法として: まとめや相関図は、配られたものを見るのではなく<strong>自分で作る過程</strong>で点が上がる。Cランクを切る判断は、コストだけでなくパフォーマンス（合格可能性）も下がることを覚悟してすること。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>テキスト2 第23章（㉓－1〜31）: 減損会計総論（固定資産の減損とは／事業用固定資産の評価と収益性の低下／減損処理と金融商品の時価評価との相違）= 第1節 ㉓－1〜2 ／ 減損会計の一連の流れ = 第2節 ㉓－3 ／ 減損会計の対象資産 = 第3節 ㉓－4 ／ 資産のグルーピング（必要性／方法と論拠／継続性／見直し／減損損失の配分）= 第4節 ㉓－5〜7 ／ 減損の兆候 = 第5節 ㉓－8〜9 ／ 減損損失の認識の判定（判定方法／割引前将来キャッシュ・フローの見積年限）= 第6節 ㉓－10〜15 ／ 減損損失の測定（基本的な考え方／回収可能価額／正味売却価額／使用価値／理論的な減損会計）= 第7節 ㉓－16〜20 ／ 将来キャッシュ・フローの見積り（算定／企業固有の事情／現在の状況／間接的支出・利息等／見積り方法）= 第8節 ㉓－21〜23 ／ 共用資産とのれん（共用資産とは／のれんの帳簿価額の分割／グルーピング／原則法／例外法）= 第9節 ㉓－24〜28 ／ 減損処理後の会計処理及び財務諸表の開示（減価償却／戻入れ／BS表示／PL表示／注記）= 第10節 ㉓－29〜31</li><li>関連: 財務計算第8回（減損①: 3ステップの計算・例題。本講義の数値例と対応）、計算第19回（減損②: 割引前キャッシュの20年・主要な資産と構成資産の計算はここで扱うと講師が予告）、理論第21章 棚卸資産（商品評価損は経済性基準・洗替法で戻入れ可）、理論第22章 研究開発費（市場販売目的ソフトウェアの減損は研究開発費基準側）、理論第6章・第8章（固定資産の取得原価評価・臨時償却と機能的減価）</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 減損会計基準が2002年に導入された背景（バブル崩壊後のBS過大表示の問題と国際的調和）と、産業界の反対で2年遅れた経緯を説明できる</li><li class=\"mm-check\">☐ 減損が時価評価ではなく「取得原価の修正＝費用配分の一種（減価償却の前倒し）」であることを、収益費用対応の図で説明できる</li><li class=\"mm-check\">☐ 固定資産を取得原価で評価する理由2つ（事業投資は時価と将来キャッシュが切り離されている／未実現利益の排除）を説明できる</li><li class=\"mm-check\">☐ 減損と臨時償却の共通点・相違点（収益性の低下 vs 陳腐化・機能的減価）を説明し、2×2の4パターンの処理（プロスペクティブ方式を含む）を言える</li><li class=\"mm-check\">☐ 減損会計の問題点（投資期間全体では回収可能な前加重型の資産がアウトになる）と、それへの現行制度の反論2つ（実務上困難／過年度修正の規定なし）を説明できる</li><li class=\"mm-check\">☐ 対象資産の範囲（有価証券・市場販売目的ソフトウェアは他基準、自社利用ソフトウェアと建設仮勘定は本基準）を、建設仮勘定が対象になる理由（損失繰延べの隠蔽防止）とともに説明できる</li><li class=\"mm-check\">☐ グルーピングの定義（概ね独立したキャッシュを生み出す最小の単位）と、その単位にする理由2つ（減損が隠れるのを防ぐ／比較可能性）を説例で説明できる</li><li class=\"mm-check\">☐ グルーピングの継続性の例外4つ（事業の再編成／資産の処分／セグメンテーションの変更／連結の観点）と、連結では子会社の減損損失が修正消去され得ること・持分法では見直しがないことを説明できる</li><li class=\"mm-check\">☐ 減損の兆候4つ（営業損益の継続的マイナス／回収可能価額を著しく低下させる変化／経営環境の著しい悪化／市場価格の著しい下落＝50%以上）を挙げ、どれか1つでステップ2へ進むこと、兆候を設けた理由（実務負担への配慮）を説明できる</li><li class=\"mm-check\">☐ 認識の判定が割引前将来キャッシュ・フローとの比較である理由（事業用資産の将来キャッシュは主観的→相当程度確実な場合に限る建前と、産業界への配慮という本音）を、割引前と割引後の間に簿価が入る数値例で説明できる</li><li class=\"mm-check\">☐ 割引前将来キャッシュは20年で区切る（20年時点の残存価額を割り引いて含める）が、使用価値は区切らないという非対称性を説明できる</li><li class=\"mm-check\">☐ 主要な資産の耐用年数が到来したら構成資産は売却したとみなして売却価格を将来キャッシュに含めることを説明できる</li><li class=\"mm-check\">☐ 回収可能価額が「正味売却価額と使用価値の高い方」になる理由（経営合理的に儲かる方を選ぶから）を説明できる</li><li class=\"mm-check\">☐ 使用価値のリスク反映の2方法（分子を下げる／分母を上げる）では理論的に同じ金額になることと、認識の判定にはリスクを反映させない理由（反映させ方で判定結果が変わるため）を説明できる</li><li class=\"mm-check\">☐ 将来キャッシュの見積りに含めるもの（含める: 維持のための設備投資・配賦される本社費・建設仮勘定の今後発生費用／含めない: 利息・法人税等）と、企業固有の事情と使用計画に基づく見積りの考え方を説明できる</li><li class=\"mm-check\">☐ 最頻値法と期待値法の選択適用と、実務では当期純利益＋減価償却費の足し戻しで見積もる方法が認められていることを説明できる</li><li class=\"mm-check\">☐ 共用資産とのれんの違い2つ（事業ごとに分割可能か／有形か無形か）から、兆候の見方・測定の下限（回収可能価額まで vs ゼロまで）・例外法の配分（按分 vs のれん優先）の違いを導ける</li><li class=\"mm-check\">☐ 減損処理後は減損後の簿価で減価償却すること、BSは直接控除・PLは特別損失であることを説明できる</li><li class=\"mm-check\">☐ 日本で減損の戻入れが認められない理由（蓋然性基準）と、IFRS（経済性基準）や日本の商品評価損（洗替法）では戻入れがあることを対比できる</li><li class=\"mm-check\">☐ 認識基準の3類型（永続性・蓋然性・経済性）のハードルの順序と、日本・米国・IFRSの採用状況、米国が蓋然性基準を採る理由（ビッグバス問題）を説明できる</li><li class=\"mm-check\">☐ Decline in Profitability / Most Likely Amount Method / Expected Value Method / Reversal of Impairment Loss / Value in Use / Cash Generating Unit の意味を言える</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（計算）テキスト1 第1章「現金預金」音声：前半73分＋後半77分（自動文字起こしからの要約。金額はテキストの例題で照合済み）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">財務会計論（計算）の初回。第1章「現金預金」を扱い、現金の範囲（通貨代用証券の判定）と現金過不足、当座預金・当座借越と銀行勘定調整表、定期預金の表示分類、小口現金を学ぶ。通底するテーマは「覚えるのではなく、処理の理由を理解して腹落ちさせる」ことと、問題を解くための「紙下書き」を型として身につけること。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半（第1節「現金」）\">前半（第1節「現金」）</h4><p class=\"mm-p mm-lead\"><strong>講義の進め方（導入）</strong></p><ul class=\"mm-ul\"><li>板書・メモは配布されず、講義を聞きながら自分でテキストに書き込む形式。手・目・耳を動かして受けることが求められる。</li><li>計算は「回」、理論は「章」が単位。計算1回は約2時間半〜3時間。</li></ul><p class=\"mm-p mm-lead\"><strong>現金の範囲</strong></p><ul class=\"mm-ul\"><li>会計上の現金 ＝ 通貨 ＋ 通貨代用証券。</li><li>通貨代用証券の判定基準は一貫して「金融機関などですぐ現金に換えられるか」。講師はこれを「現金への引換チケット」と表現し、テキスト掲載の項目を1つずつ理由づけした。<ul class=\"mm-ul\"><li>現金になるもの：他人振出小切手、配当金領収証、利払日が到来している公社債の利札、郵便為替証書、送金小切手、送金為替手形、預金手形、一覧払手形（振出日＝満期日なので即時換金可）、振替貯金払出証書、官公庁支払命令書・法人税等の還付通知書。</li><li>現金にならないもの：利払日が未到来の利札（まだ換金できない）、自己振出小切手（自分の小切手が回り回って戻ってきたもの。過去に計上した当座預金のマイナスを取り消す＝当座預金として処理）、先日付小切手（即時換金できないので実質は手形＝受取手形）、郵便切手・回数券・収入印紙（使った分は費用、未使用分は貯蔵品。例：切手100円分を買い3/5使えば費用60円・貯蔵品40円）、領収書（支払の証拠にすぎない）。</li></ul></li><li>外国通貨も現金。ただし決算日のレート（CR）で換算し、円貨で計上する（例：100ドル×150円＝15,000円）。</li></ul><p class=\"mm-p mm-lead\"><strong>現金過不足と「紙下書き」</strong></p><ul class=\"mm-ul\"><li>現金問題の下書きは3つの場面で整理する：①決算整理前残高試算表（前TB）の帳簿残高 → ②原因の分かる修正を入れた「修正後帳簿残高」 → ③現金実査額（金庫の中身＝絶対的に正しいゴール）。修正後と実査額の差が、理由不明分として雑損（実査＜帳簿）または雑益（実査＞帳簿）になる。</li><li>例題1：前TB 8,800円。実査額は通貨1,500＋他人振出小切手6,200＋配当金領収証200＋到来済利札500＝8,400円（先日付小切手1,000・自己振出小切手800・未到来利札1,500は含めない）。差額400円は雑損。</li><li>例題2：前TB 10,390円から、為替差益＋10（外貨5ドル：帳簿490円→CR 100円/ドルで500円）、先日付小切手△1,000（受取手形へ）、自己振出小切手△800（当座預金へ）、配当金領収証の未記帳＋200（受取配当金）を修正して修正後8,800円。実査額8,400円との差400円が雑損。仕訳は計5本。</li><li>例題3（例題2の応用）：期中に判明した不足を仮勘定「現金過不足」1,200円（借方）として前TBに計上済みのケース。<ul class=\"mm-ul\"><li>まず現金勘定を修正：前TB 28,200円 → 先日付小切手△2,000、利札の未記帳＋900（有価証券利息）、旅費交通費の出金メモ未記帳△1,500 → 修正後25,600円。実査額26,400円（通貨15,000＋他人振出小切手10,000＋配当金領収証500＋利札900。出金メモは既に支払済みなので現金に含めない）との差は雑益800円。</li><li>次に現金過不足1,200円を整理：原因が判明した支払利息1,000円・受取利息300円を本来の科目に振り替え、残額500円は雑損。</li><li>P/Lでは雑損500円と雑益800円を通算し、雑益300円が表示される。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"後半（第2節「当座預金」〜第4節「小口現金」）\">後半（第2節「当座預金」〜第4節「小口現金」）</h4><p class=\"mm-p mm-lead\"><strong>当座預金の基礎</strong></p><ul class=\"mm-ul\"><li>預金の全体像は普通預金・当座預金・定期預金の区別から整理（普通預金に大きな論点はない）。</li><li>当座預金は法人のみ開設でき、利息は付かない。小切手を振り出すと当座預金が減少する。</li></ul><p class=\"mm-p mm-lead\"><strong>当座借越（例題4・5）</strong></p><ul class=\"mm-ul\"><li>銀行と当座借越契約を結んでいれば、限度額の範囲で当座預金がマイナスになれる。マイナス分が当座借越。</li><li>例題4：期首残高220,000円・限度額150,000円。買掛金支払のため小切手300,000円を振り出すと当座借越80,000円が発生。その後、売上代金400,000円が入金されると借越が解消し当座預金320,000円になる。<ul class=\"mm-ul\"><li>一勘定制：当座預金勘定だけで処理（マイナス残高も当座預金）。</li><li>二勘定制：プラスは当座預金、マイナスは当座借越と勘定を使い分ける。</li></ul></li><li>例題5（B/S表示）：TB上は純額で当座預金46,000円と表示されていても、B/Sでは相殺しない。A銀行のプラス50,000円は「現金及び預金」、B銀行のマイナス4,000円は借入金200,000円と合わせて「短期借入金」204,000円。一勘定制・二勘定制のどちらで記帳していてもB/S表示は変わらない。当座借越は通常1年以内に解消するので流動負債。</li></ul><p class=\"mm-p mm-lead\"><strong>銀行勘定調整表（例題6・7）― 第2節の中心論点</strong></p><ul class=\"mm-ul\"><li>企業の当座預金残高と銀行の残高証明書が食い違う理由を両側から調整し、修正後残高を一致させる。紙下書きは「企業側（前TB→修正後）」と「銀行側（証明書残高→修正後）」の2列で書く。</li><li>企業側で修正仕訳が必要なもの：<ul class=\"mm-ul\"><li>未処理項目（売掛金の直接振込、手形の満期入金、電話料の自動引落し、支払手形の決済など）は本来の仕訳を切る。</li><li>未渡小切手（振り出したつもりが渡し忘れ）：当座預金を復活させる。相手科目は、買掛金の支払用なら買掛金を復活させるが、広告宣伝費など費用の支払用なら費用は取り消さず未払金にする（発生した費用は取り消せない）。</li></ul></li><li>銀行側の調整のみで、企業は仕訳不要なもの（いずれも時間の経過で解消）：<ul class=\"mm-ul\"><li>時間外預入（夜間金庫への預入が銀行未反映）→ 銀行側に加算。</li><li>未取立小切手（手形交換のタイムラグ）→ 銀行側に加算。</li><li>未取付小切手（受取人がまだ銀行に持ち込んでいない）→ 銀行側で減算。</li></ul></li><li>例題6：企業側 191,000＋80,000（売掛金の振込）＋20,000（受取手形の満期入金）＋12,000（未渡小切手・広告宣伝費分→未払金）−18,000（電話料引落し）−35,000（支払手形決済）＝250,000円。銀行側 234,000＋42,000（時間外預入）＋24,000（未取立小切手）−50,000（未取付小切手）＝250,000円。一致した250,000円がB/Sの当座預金。</li><li>例題7（パズル型）：企業側128,000円・銀行側120,000円。未渡小切手の金額が未知数（？）。先に銀行側を確定させる（120,000＋42,000時間外預入−20,000未取付＝142,000円）と、差額から未渡小切手14,000円が逆算できる。答えは当座預金142,000円、買掛金84,000円（70,000＋14,000）。</li></ul><p class=\"mm-p mm-lead\"><strong>定期預金（例題8）― 論点はB/S表示のみ</strong></p><ul class=\"mm-ul\"><li>決算日から1年以内に満期が到来するものは流動資産「現金及び預金」、1年を超えるものは固定資産（投資その他の資産）の「長期性預金」。</li><li>例題8：TBの現金預金600,000円 ＝ 定期預金550,000円 ＋ 現金50,000円。定期の内訳は、100,000円（年利2%、×10年3月31日満期→流動）、300,000円（年利3%、×11年3月31日満期→長期性預金）、150,000円（年利2%、×8年7月1日預入・×9年6月30日満期→流動）。よってB/S流動の「現金及び預金」は現金50,000＋流動の定期250,000＝300,000円。</li><li>利息：年額は2,000円＋9,000円、当期中に受け取った3本目の半年分1,500円で、受取利息のTB 12,500円と一致。3本目は利払日（6月末・12月末）と決算日がずれるため、1〜3月分の経過利息 150,000×2%×3/12＝750円を未収収益として計上する。受取利息は13,250円となり、未収収益750円も流動資産に入る（流動資産の合計は300,750円）。</li></ul><p class=\"mm-p mm-lead\"><strong>小口現金（例題9）</strong></p><ul class=\"mm-ul\"><li>定額資金前渡制度：担当者に定額を前渡し（例：100,000円）、支払はそこから行い、使用額を補給して常に定額を維持する。場面は「使うとき」と「補給するとき」の2つ。</li><li>例題9：当座預金400,000円・小口現金100,000円。支払報告（福利厚生費2,600＋旅費交通費1,300＋通信費3,300＋支払保険料2,500＋雑費500＝10,200円）と補給が未処理だったため、（借）各費用 10,200／（貸）小口現金 10,200、（借）小口現金 10,200／（貸）当座預金 10,200 を計上。B/Sの現金及び預金は当座預金389,800＋小口現金100,000＝489,800円。小口現金も「現金」に含まれる点がポイント。</li></ul><p class=\"mm-p mm-lead\"><strong>復習の指示（講義の最後）</strong></p><ul class=\"mm-ul\"><li>まずテキストの例題を全部解き直す。次に個別計算問題集の指定分を、次の財計の講義までに3回転する。1回転目はテキストや解説を見ながらゆっくり、2回転目は紙下書きを自分なりに工夫しながら、3回転目はさらに工夫するかミスした箇所のみ。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>「覚えたら落ちる」：膨大な範囲を丸暗記はできない。通貨代用証券の10項目も「即時換金できるか」という1つの理由で統一して理解する。本試験はテキスト・問題集の知識をひねって出すため、理由まで腹落ちしていないと応用が利かない。</li><li>会計士試験では仕訳そのものを書かせる問題は出ず、「B/Sの現金はいくらか」「雑損はいくらか」とピンポイントで聞かれる。仕訳は大事だが、頭の中で切れる速さまで練習すること。</li><li>財計を得意にするコツは2つ：①紙下書きの安定化（現金なら3場面、銀行勘定調整表なら両面の下書きを毎回同じ型で書く）、②ミスに向き合うこと。ケアレスミスで終わらせず、ミスの理由を特定して下書きや手順を改善する（例：例題3で期中発生分の雑損500円を通算し忘れると、P/Lの答えが雑益800円になってしまう）。</li><li>銀行勘定調整表（テキスト①－17〜23）は「今日一番大事と言ってもいい論点」。</li><li>未渡小切手の処理の分かれ目：買掛金は復活させるが、発生済みの費用は取り消せないので未払金にする。</li><li>例題8の未収収益750円は漏らしやすい。流動資産の合計を聞かれたら300,000円ではなく300,750円。</li><li>現金実査は監査実務で1年目に任される最初の仕事。金庫に預金手形が入っていたら通貨代用証券として即答できるレベルが必要、と実務に結びつけて動機づけした。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><p class=\"mm-p\">財務会計論（計算）テキスト1 第1章「現金預金」</p><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>節</th><th>ページ</th><th>対応する講義部分</th></tr></thead><tbody><tr><td>第1節 現金</td><td>①－1〜</td><td>前半。現金の範囲・通貨代用証券、外国通貨、現金過不足（例題1〜3）</td></tr><tr><td>第2節 当座預金</td><td>①－13〜</td><td>後半。当座預金の特徴、当座借越（例題4・5）、銀行勘定調整表（例題6・7、①－17〜23）</td></tr><tr><td>第3節 定期預金</td><td>①－24〜</td><td>後半。長短分類と未収収益（例題8）</td></tr><tr><td>第4節 小口現金</td><td>①－29〜</td><td>後半。定額資金前渡制度（例題9）</td></tr><tr><td>第5節 その他の預金</td><td>①－31〜</td><td>今回の講義では扱われなかった（普通預金に大きな論点はない旨の言及のみ）。テキストのみの範囲</td></tr><tr><td>論点チェックリスト</td><td>①－32</td><td>前半・後半のクロージングで確認した章末チェックリスト</td></tr></tbody></table></div><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 現金の範囲を「即時換金できるか」で判定できるか（通貨代用証券になるもの／ならないものの区別、特に自己振出小切手と先日付小切手の行き先）</li><li class=\"mm-check\">☐ 紙下書き（前TB → 修正後帳簿残高 → 現金実査額）で例題1・2を解き、B/S現金と雑損・雑益を即答できるか</li><li class=\"mm-check\">☐ 例題3型に対応できるか（期中の現金過不足の振替：原因判明分は本来の科目へ、残額は雑損。期末分の雑損益との通算まで）</li><li class=\"mm-check\">☐ 当座借越の一勘定制・二勘定制の仕訳が切れ、B/Sでは相殺せずマイナス分を短期借入金に表示できるか</li><li class=\"mm-check\">☐ 銀行勘定調整表の下書きで、企業側修正（未処理・未渡小切手）と銀行側調整（時間外預入・未取立・未取付）を正しく振り分けられるか。未渡小切手の相手科目（買掛金か未払金か）の判断を含む</li><li class=\"mm-check\">☐ 例題7型のパズル（銀行側から修正後残高を確定し、差額で未知数を逆算）が解けるか</li><li class=\"mm-check\">☐ 定期預金の長短分類（決算日から1年基準）と、利払日のズレによる未収収益（経過利息）の計上ができるか</li><li class=\"mm-check\">☐ 小口現金の2つの仕訳（支払報告・補給）が切れ、B/S「現金及び預金」に小口現金を合算し忘れていないか</li></ul>", "<p class=\"mm-p\">対象テキスト：財務会計論（計算）テキスト1 第2章「有形固定資産」（短答：★★★）音声：前半78分＋後半66分（自動文字起こしからの要約。金額はテキストの例題で照合済み）※ この回の講義はテキスト②－42まで。第10節「圧縮記帳」は次回範囲で、今回には含まれていない。</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">有形固定資産を「取得 → 減価償却 → 売却（除却・火災）」の3場面で整理する回。取得は購入・買換・一括購入・交換・贈与・現物出資・自家建設まで形態別に押さえ、減価償却は方法5つ（定額・定率・生産高比例・級数・総合）と時代区分を学ぶ。後半は記帳方法・BS表示から、変更系（耐用年数・償却方法・資本的支出）までを例題1〜24で一巡する。変更系の共通技術は「紙下書き（長方形の面積で残存要償却額を出す）」。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半（テキスト②－1〜22）\">前半（テキスト②－1〜22）</h4><p class=\"mm-p mm-lead\"><strong>総論・3場面の整理（第1節）</strong></p><ul class=\"mm-ul\"><li>有形固定資産の論点は「取得」「減価償却」「売却」の3場面に分けて考えると頭が整理できる。</li><li>勘定科目は保有目的で決まる：自社使用なら「建物」（有形固定資産の区分）で、減価償却費は販管費。賃貸目的なら「投資不動産」（投資その他の資産の区分）で、減価償却費は営業外費用になる。</li><li>建設仮勘定は未完成・未稼働なので減価償却しない。一方、遊休固定資産（物はあるが使っていない資産）は、放置しても価値が減っていくので減価償却する（ただし本業ではないので営業外で処理）。</li></ul><p class=\"mm-p mm-lead\"><strong>取得原価：購入代価＋付随費用（第2節・例題1）</strong></p><ul class=\"mm-ul\"><li>取得原価 ＝ 購入代価 ＋ 付随費用 － 値引。付随費用は本体と「切っても切り離せない」費用（登記料・不動産取得税・仲介手数料など）で、費用として別行にせず資産の金額に足し込む。例題1(1)：土地 70,000 ＋ 付随費用 2,500 － 値引 500 ＝ 72,000。</li><li>建設仮勘定（例題1(2)(3)）：建設中の支払は建設仮勘定で処理し（着手金10,000）、完成・引渡時に建物へ振り替える（建物40,000）。</li><li>投資不動産（例題1(4)）：賃貸目的で購入した建物5,000は「投資不動産」勘定で処理する。</li></ul><p class=\"mm-p mm-lead\"><strong>買換（例題2）</strong></p><ul class=\"mm-ul\"><li>買換は「旧資産の売却」と「新資産の購入」が同時に行われたと考える。処理は2方法：<ul class=\"mm-ul\"><li><strong>値引を把握する方法</strong>（指示がない場合はこちら）：旧資産を時価で売却したと考える。値引額 ＝ 下取価額 － 時価。例題2：旧車両（簿価1,600、時価1,500、下取価額2,000）→ 固定資産売却損 100（＝時価1,500－簿価1,600）、新車両の取得原価 ＝ 現金正価5,000 － 値引500 ＝ 4,500、現金支出は3,000。</li><li><strong>値引を把握しない方法</strong>（指示がある場合のみ）：旧資産を下取価額2,000で売却したと考え、固定資産売却益 400、新車両の取得原価は現金正価のまま5,000。</li></ul></li><li>仕訳は「売却」と「購入」の2つに分けて切ってよい（まとめてもスピードは変わらない）。</li></ul><p class=\"mm-p mm-lead\"><strong>一括購入（例題3）</strong></p><ul class=\"mm-ul\"><li>取得原価主義が前提：実際に払った金額（キャッシュアウト）を時価の割合で按分する。例題3(1)：支出60,000を時価 12,600：50,400 で按分 → 建物12,000・土地48,000。</li><li>新築目的で建物付土地を買った場合、建物に利用価値はないので全額が土地の取得原価（例題3(2)：54,000）。その後の取壊費用2,300と整地費用1,800も、土地を使用可能にするための付随費用として土地の取得原価に含める（この土地の取得原価は54,000＋4,100＝58,100。例題3全体の土地の取得原価合計は106,100）。</li></ul><p class=\"mm-p mm-lead\"><strong>交換（例題4）</strong></p><ul class=\"mm-ul\"><li><strong>同種資産の交換 ＝ 投資の継続</strong>：売却したとは考えず、売却損益は認識しない。取得資産の取得原価 ＝ 譲渡資産の帳簿価額（例題4(1)：42,000）。交換差金を支払った場合はその額を加算する（例題4(2)：42,000＋5,000＝47,000）。</li><li><strong>異種資産の交換 ＝ 投資の清算</strong>：譲渡資産を時価で売却したと考え、売却損益を認識する。取得資産の取得原価 ＝ 譲渡資産の時価（例題4(3)：売買目的有価証券 簿価42,000・時価50,000 → 有価証券売却益8,000、土地の取得原価50,000）。</li></ul><p class=\"mm-p mm-lead\"><strong>贈与（例題5）・現物出資（例題6）</strong></p><ul class=\"mm-ul\"><li>どちらも「渡したもの」がない（贈与）か対価が株式（現物出資）なので、取得資産の時価で取得原価を決める。例題5：土地の時価13,500で計上し、貸方は固定資産受贈益（特別利益）。例題6：時価13,500で土地を計上し、貸方は資本金。</li></ul><p class=\"mm-p mm-lead\"><strong>自家建設と稼働前利息（例題7）</strong></p><ul class=\"mm-ul\"><li>自家建設の取得原価は製造原価（材料費・労務費・経費）。例題7：建設費用44,200、借入金20,000×3％で稼働前の支払利息600が発生。<ul class=\"mm-ul\"><li><strong>原則</strong>：利息は取得原価に入れず支払利息（営業外費用）→ 建物44,200。</li><li><strong>容認</strong>（問題文に指示がある場合のみ）：稼働前の利息を取得原価に算入 → 建物44,800。稼働後の利息は常に費用。</li></ul></li><li>容認の背景は「政策的配慮」：売上ゼロの建設期間に利息費用だけ計上されると会社が潰れかねないため。ただし利息を資産化すると後年度の減価償却費（販管費）に化けるので、理論的にはP/Lの区分が歪むという問題がある。</li></ul><p class=\"mm-p mm-lead\"><strong>減価償却の時代区分（第3節）</strong></p><ul class=\"mm-ul\"><li>取得時期で方法が変わる：平成19年3月まで＝旧定額法・旧定率法（残存価額10％あり）／平成19年4月〜平成24年3月＝定額法・250％定率法（残存なし）／平成24年4月以降＝定額法・200％定率法（残存なし）。</li><li>ただし財計（計算）では問題文に方法と率の指示が必ず付くので、この区分表自体を覚える必要はない（税法では必要になる）。</li></ul><p class=\"mm-p mm-lead\"><strong>旧定率法（例題8）</strong></p><ul class=\"mm-ul\"><li>償却率は「耐用年数到来時に帳簿価額が取得原価の10％になる率」として設定され、残存10％が率の中に織り込み済み。だから定額法と違い <strong>0.9を掛けない</strong>。期首簿価（取得原価－期首累計額）に率を掛けるだけ。例題8：(500,000－184,500)×0.369 ≒ 116,420。</li></ul><p class=\"mm-p mm-lead\"><strong>200％定率法（例題9・10）</strong></p><ul class=\"mm-ul\"><li>償却率 ＝ 定額法償却率（1÷耐用年数）× 200％。例題9：1÷8×2 ＝ 0.25、(500,000－125,000)×0.25 ＝ 93,750。</li><li>例題10（備品120,000、6年、償却率0.333、保証率0.09911、改定償却率0.334）がこの回の山場：<ul class=\"mm-ul\"><li><strong>償却保証額</strong> ＝ 取得原価 × 保証率 ＝ 120,000 × 0.09911 ≒ 11,893。これが毎期最低限償却しなければならないライン。</li><li>第1期 39,960（120,000×0.333）→ 第2期 26,653（80,040×0.333）→ 第3期 17,778（53,387×0.333）。いずれも保証額をクリア。</li><li>第4期は調整前償却額 35,609×0.333 ＝ 11,858 が保証額11,893を下回る → ここで<strong>改定償却率に切り替え</strong>、改定取得価額（切替時の期首簿価35,609）× 改定償却率0.334 ≒ 11,893 を償却費とする。第5期も11,893。</li><li>最終期（第6期）は備忘価額1円まで償却するので、期首簿価11,823 － 1 ＝ 11,822。</li><li>つまり新定率法の正体は「前半は定率法的に曲線で減らし、保証額を割ったところから定額法的に均等に減らす」方法。</li></ul></li></ul><p class=\"mm-p mm-lead\"><strong>生産高比例法（例題11）</strong></p><ul class=\"mm-ul\"><li>減価償却費 ＝（取得原価 － 残存価額）× 当期利用量 ÷ 総利用可能量。例題11：150,000 × 0.9 × 2,000km ÷ 10,000km ＝ 27,000。</li><li><strong>月割計算はしない</strong>。期中に買っても、当期利用量（走行距離）自体に当期の使用分が織り込み済みだから。</li></ul><p class=\"mm-p mm-lead\"><strong>級数法（例題12・13）</strong></p><ul class=\"mm-ul\"><li>総項数 ＝ n(n＋1)／2、1項当たり償却費 ＝（取得原価 － 残存価額）÷ 総項数。例題12（3年）：5,400 ÷ 6項 ＝ 900／項 → 第1期2,700・第2期1,800・第3期900、第2期末累計額は 900 × 5項 ＝ 4,500。</li><li>期中取得（例題13、4年・決算期とズレる場合）は項数を月割する：第3期は2.25項 → 1,620、第3期末累計額は8.5項 → 6,120。</li><li>位置づけは「新定率法の簡便法」：序盤に大きく償却する税務上のメリットは新定率法と同じで、計算はないものねだり級に簡単。</li></ul><p class=\"mm-p mm-lead\"><strong>総合償却（例題14）</strong></p><ul class=\"mm-ul\"><li>複数の資産を一体として償却する。手順は必ずこの順序：① 全体の要償却額 ＝（28,000）× 0.9 ＝ 25,200 → ② 各資産の年間償却額を個別に合計 ＝ 3,250（A 900・B 750・C 600・D 1,000）→ ③ 平均耐用年数 ＝ 25,200 ÷ 3,250 ＝ 7.75… → 切り捨て7年 → ④ 年間償却費 ＝ 25,200 ÷ 7 ＝ 3,600。</li><li>一部の資産を除却したとき：個別の累計額は分からないので、要償却額の全額（取得原価 × 0.9）を累計額として消し、残存分を貯蔵品に振り替える（例：B機械5,000 → 累計額4,500・貯蔵品500）。この場合、除却損益は発生しない（残存価額と処分可能見込額が異なる場合は除却損益を計上する）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半（テキスト②－23〜42）\">後半（テキスト②－23〜42）</h4><p class=\"mm-p mm-lead\"><strong>減価償却の記帳方法（第4節・例題15）</strong></p><ul class=\"mm-ul\"><li>直接法（固定資産を直接減額）と間接法（減価償却累計額を別建て）は、帳簿上は選択適用。</li><li>例題15は「これまで直接法で記帳してきたものを間接法に直す」問題。前TBの金額は累計額控除後の簿価なので、まず <strong>取得原価を方程式で推定する</strong> のがポイント：<ul class=\"mm-ul\"><li>建物：X － X×0.9÷40年×7年 ＝ 33,700,000 → X ＝ 40,000,000。当期償却費 40,000,000×0.9÷40 ＝ 900,000、当期末累計額 7,200,000、期末簿価 32,800,000。</li><li>備品：X × (1－0.369)² ＝ 3,185,288 → X ＝ 8,000,000。当期償却費は <strong>期首簿価</strong> × 率 ＝ 3,185,288 × 0.369 ≒ 1,175,371（取得原価に率を掛けるのは誤り）。当期末累計額 5,990,083、期末簿価 2,009,917。</li><li>当期の減価償却費合計 ＝ 900,000 ＋ 1,175,371 ＝ 2,075,371。</li></ul></li></ul><p class=\"mm-p mm-lead\"><strong>減価償却累計額のBS表示（第5節）</strong></p><ul class=\"mm-ul\"><li>原則は <strong>間接法</strong>（各科目ごとに取得原価から累計額を控除する形式で表示）。容認の表示（一括控除、または簿価のみ表示）でも、注記等で累計額の明示は必須。</li><li>理由：累計額は「固定資産を買い直すための内部留保（貯金）がどれだけ溜まったか」を示す指標だから、投資家に明らかにする必要がある。</li></ul><p class=\"mm-p mm-lead\"><strong>期中売却（第6節・例題16）</strong></p><ul class=\"mm-ul\"><li>手順：① 売却時までの減価償却費を月割で計上 → ② 売却時点の簿価と売却価額を比べて売却損益。</li><li>例題16：建物200,000（40年・残存10％・定額法）を期首から6か月で売却。月割償却費 200,000×0.9÷40×6/12 ＝ 2,250、売却時点簿価 ＝ 200,000 － 54,000 － 2,250 ＝ 143,750、売却価額140,000 → 固定資産売却損 3,750（特別損失）。仕訳はまとめて一発で切る。</li></ul><p class=\"mm-p mm-lead\"><strong>期中除却（例題17）</strong></p><ul class=\"mm-ul\"><li>売却との違い：除却は物が会社からなくなるわけではなく「使わなくなる」だけ。だから対価は現金ではなく <strong>貯蔵品</strong>（BSではその他流動資産）で受ける。</li><li>例題17：機械200,000、除却時までの月割償却費13,500、除却時点簿価60,500、見積処分可能価額20,000を貯蔵品とし、差額は固定資産除却損 40,500（特別損失）。</li></ul><p class=\"mm-p mm-lead\"><strong>火災（例題18〜20）</strong></p><ul class=\"mm-ul\"><li>火災で資産が消えたら、簿価を仮勘定 <strong>「火災未決算」</strong> に置く（第1回の現金過不足と同じ発想）。保険金が確定したら未決算を消して未収金にし、差額を処理する。</li><li>例題18：簿価4,160 ＜ 保険契約額5,000 → 全額を火災未決算に。保険金4,800で確定 → 差額は <strong>保険差益 640（特別利益）</strong>。</li><li>例題19：簿価2,600 ＞ 保険契約額2,000 → 未決算に置けるのは2,000までで、カバーできない600は発生時点で <strong>火災損失</strong>（特別損失）として確定させる。その後、保険金1,800で確定 → さらに火災損失200。</li><li>例題20：後片付費用500は火災未決算に加算（損失の増加要因）、廃材300は貯蔵品として未決算から減額（損失の減少要因）→ 火災未決算 ＝ 2,600 ＋ 500 － 300 ＝ 2,800。</li><li>科目の使い分け：得をしたのは保険のおかげ → 「保険」差益。損をしたのは火災のせい → 「火災」損失。「保険損失」という科目は存在しない。</li></ul><p class=\"mm-p mm-lead\"><strong>耐用年数の変更（第7節・例題21）</strong></p><ul class=\"mm-ul\"><li>会計上の見積りの変更なので、過去の償却は修正せず、変更時点の残存要償却額を変更後の残存耐用年数で割り直すだけ。</li><li>例題21（機械1,000,000、残存10％、10年定額、4年経過・累計額360,000、耐用年数を6年に短縮）：<ul class=\"mm-ul\"><li><strong>期首に変更</strong>した場合：残存要償却額 ＝ 1,000,000×0.9 － 360,000 ＝ 540,000 を、変更後の残存耐用年数2年（6年－4年）で割る → 当期償却費 270,000。</li><li><strong>期末に変更</strong>した場合：当期は変更前のまま 1,000,000×0.9÷10 ＝ 90,000。変更の影響が出るのは翌期から（引っかけパターン）。</li></ul></li></ul><p class=\"mm-p mm-lead\"><strong>減価償却方法の変更（第8節・例題23→例題22の順で解説）</strong></p><ul class=\"mm-ul\"><li>こちらも遡及修正なし。指示がない限り期首に変更されたものとして処理する。</li><li><strong>定率法 → 定額法</strong>（例題23）：残存要償却額 ＝ 20,000,000×0.9 － 6,382,890 ＝ 11,617,110 を残存耐用年数25年で均等割り → 464,684。定額法では残存価額は償却しないので、「残存を除いた面積」を均等に割る。</li><li><strong>定額法 → 定率法</strong>（例題22）：期首簿価（残存込み）× 新しい償却率 ＝ (6,000,000 － 2,160,000) × 0.319 ＝ 1,224,960。定率法は「残存込みの簿価全体に率を掛ける」ので、対象になる面積が定額法への変更と異なる。</li></ul><p class=\"mm-p mm-lead\"><strong>資本的支出と収益的支出（第9節・例題24）</strong></p><ul class=\"mm-ul\"><li>資本的支出 ＝ 価値を高める・耐用年数を延ばす支出（非常階段の取付け、増築など「物理的に何かを付け加える」大規模改修）→ 資産に計上して償却。収益的支出 ＝ 現状維持の支出（壁の塗替え、雨漏り修理など小規模なもの）→ 修繕費（販管費）。</li><li>同時に行って合計額しか分からない場合は、まず按分から始める。例題24：支出200,000で耐用年数が2年延長（従来の残存年数6年）→ 按分基準は「6年：2年」。収益的支出 ＝ 200,000 × 6/8 ＝ 150,000、資本的支出 ＝ 200,000 × 2/8 ＝ 50,000。</li><li>その後の減価償却費：要償却額 ＝ (1,000,000 ＋ 50,000) × 0.9 － 360,000 ＝ 585,000 を、資本的支出後の残存年数8年（6＋2）で割る → 73,125。</li><li>資本的支出部分に残存価額（10％）を認めるかどうかは問題文の指示で変わる。認めない指示の場合は要償却額が590,000になり、償却費は73,750になる。</li><li>講義の最後に恒例の「マスターイングリッシュ」（有形固定資産＝PP&amp;E、建設仮勘定＝Construction in Progress など英訳の確認）があった。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点・間違えやすい点\">3. 植田講師が強調した点・間違えやすい点</h3><ul class=\"mm-ul\"><li>有形固定資産は「取得・減価償却・売却」の3場面で整理すること。</li><li>付随費用かどうかは感覚ではなく「本体と切っても切り離せないか」で判断する。</li><li>買換は、指示がなければ「値引を把握する方法」（実質で考える）。仕訳を2つに分けて切ることに躊躇しなくてよい。</li><li>交換は、同種＝投資の継続（簿価引継ぎ・損益なし）、異種＝投資の清算（時価・損益認識）の対比で押さえる。贈与は渡したものがないので、もらった資産の時価が基準になる。</li><li>自家建設の稼働前利息は、指示がなければ原則（費用処理）。取得原価に入れるのは容認で、指示があるときだけ。</li><li>200％定率法は償却保証額との比較と改定償却率への切替えが最大の山場。裏技として、改定償却率の逆数 ≒ 切替え後の残り年数（0.334なら残り3年）なので、それまでは改定償却率を無視できる。</li><li>生産高比例法で「期中購入だから月割する」誤りへの警告（利用量に織り込み済み）。</li><li>旧定率法では0.9を掛けない（率に織り込み済み）。定額法との混同注意。</li><li>例題15のポイントは取得原価の推定（Xと置く）。定率法の当期償却費は取得原価ではなく期首簿価×率（講師自身が言い間違えて訂正した箇所）。</li><li>BS表示は原則間接法。累計額＝再投資のための貯金、という意味づけで理解する。</li><li>売却と除却の違い：物がなくなり現金に変わるのが売却、物は残って貯蔵品になるのが除却。</li><li>火災の科目は「保険差益」と「火災損失」。得は保険のおかげ、損は火災のせい、という命名の理屈で覚える。</li><li>耐用年数の「期末変更」は引っかけ。当期の償却費は変わらない。</li><li>耐用年数変更・方法変更・資本的支出はいずれも、式の暗記ではなく紙下書き（長方形の面積＝残存要償却額）で処理する。</li><li>資本周りの論点では、資本的支出部分への残存価額の指示を必ず確認する。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><p class=\"mm-p\">財務会計論（計算）テキスト1 第2章「有形固定資産」（短答：★★★／論文：☆☆☆）</p><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>講義範囲</th><th>テキストの節</th><th>ページ</th></tr></thead><tbody><tr><td>前半：総論</td><td>第1節 総論</td><td>②－1</td></tr><tr><td>前半：購入・買換・一括購入・交換・贈与・現物出資・自家建設</td><td>第2節 取得の形態及び取得原価</td><td>②－2〜12</td></tr><tr><td>前半：定額・定率（旧／200％）・生産高比例・級数・総合償却</td><td>第3節 減価償却方法</td><td>②－13〜22</td></tr><tr><td>後半：直接法・間接法（例題15）</td><td>第4節 減価償却の記帳方法</td><td>②－23〜26</td></tr><tr><td>後半：BS表示</td><td>第5節 減価償却累計額の貸借対照表の表示</td><td>②－27</td></tr><tr><td>後半：売却・除却・火災</td><td>第6節 期中売却(除却)・火災</td><td>②－29〜35</td></tr><tr><td>後半：耐用年数の変更</td><td>第7節 耐用年数の変更</td><td>②－37〜38</td></tr><tr><td>後半：減価償却方法の変更</td><td>第8節 減価償却方法の変更</td><td>②－39〜40</td></tr><tr><td>後半：資本的支出と収益的支出</td><td>第9節 資本的支出と収益的支出</td><td>②－41〜42</td></tr><tr><td>（今回未収録・次回範囲）</td><td>第10節 圧縮記帳（例題25・26）</td><td>②－43〜</td></tr></tbody></table></div><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 取得原価の算定ができるか：購入代価＋付随費用－値引（例題1）、一括購入の時価按分と新築目的の全額土地（例題3）</li><li class=\"mm-check\">☐ 買換の2方法を、指示の有無で使い分けられるか（例題2）</li><li class=\"mm-check\">☐ 交換の同種／異種と、贈与・現物出資の取得原価の決め方を説明できるか（例題4〜6）</li><li class=\"mm-check\">☐ 自家建設の稼働前利息について、原則と容認の違いを言えるか（例題7）</li><li class=\"mm-check\">☐ 200％定率法を最終期まで計算できるか：保証額との比較 → 改定償却率への切替え → 備忘価額1円（例題10）</li><li class=\"mm-check\">☐ 売却・除却・火災の仕訳を、月割償却から損益・未決算の処理まで一気に切れるか（例題16〜20）</li><li class=\"mm-check\">☐ 変更3点セット（耐用年数・償却方法・資本的支出）を紙下書きの面積で解けるか（例題21〜24）</li></ul><hr class=\"mm-hr\"><p class=\"mm-p\">注記：文字起こしの単位表記（「万円」と「円」の混同など）は、テキストの例題と照合してすべて円単位に統一した。後半冒頭の監査実務に関する雑談（ヒルトンの監査エピソード等）は学習内容ではないため割愛した。</p>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">第2回の続きとして、まず第2章のやり残し「圧縮記帳」を片づけ、固定資産の残り（無形固定資産・投資その他の資産・繰延資産＝第3章）、引当金（第4章）、最後に経過勘定（第8章）までを一気に進めた回。山場は圧縮記帳の仕訳と、賞与引当金まわり（例題2・3・4）の「予想なら引当金、確定したら未払い」という区別。講師自身も締めで「今日のポイントは圧縮記帳と賞与絡み」と明言している。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）\">前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）</h4><p class=\"mm-p mm-lead\"><strong>圧縮記帳（例題25・26、いずれも直接減額方式）</strong></p><ul class=\"mm-ul\"><li>圧縮記帳とは、国庫補助金・工事負担金・保険金などを受け入れて固定資産を取得したとき、受入益（特別利益）と同額の固定資産圧縮損（特別損失）を計上し、取得原価をその分だけ圧縮（減額）する処理。</li><li>例題25（国庫補助金、単位：円）:<ul class=\"mm-ul\"><li>補助金受入時:（借）現金預金 6,000 （貸）国庫補助金受贈益 6,000 ※受贈益はPLの特別利益</li><li>建物取得時:（借）建物 9,000 （貸）現金預金 9,000</li><li>圧縮記帳:（借）固定資産圧縮損 6,000 （貸）建物 6,000 → 圧縮後の取得原価は 9,000－6,000＝3,000</li><li>減価償却: 3,000 ÷ 耐用年数3年（残存価額ゼロ・定額法）＝ 1,000／年</li></ul></li><li>比較表（例題25の数値＋毎期その他の収益5,000、税率40%）で効果を確認:<ul class=\"mm-ul\"><li>圧縮しない場合: 初年度に受贈益6,000へ課税（法人税2,400）、翌年以降は償却費3,000で各年800 → 4年合計 4,800</li><li>圧縮した場合: 初年度は受贈益と圧縮損が相殺されて課税ゼロ、その代わり償却費が1,000に減るため翌年以降は各年1,600 → 4年合計 4,800</li><li>つまり合計税額は同額で、変わるのは「いつ払うか」だけ。免税ではなく<strong>課税の繰延べ</strong>。</li></ul></li><li>例題26（保険差益、単位：円）: 焼失した店舗（取得原価8,000、減価償却累計額3,840、簿価4,160）が保険金4,800を受け取り、保険差益 4,800－4,160＝640 が発生。新店舗10,000を取得し、（借）固定資産圧縮損 640 （貸）建物 640 と圧縮 → 翌期以降の償却は圧縮後の 10,000－640＝9,360 をベースに行う。</li><li>あわせて財務諸表のひな形を再確認: 受贈益・保険差益は特別利益、圧縮損は特別損失。固定資産はB/Sで有形・無形・投資その他の資産に中区分される。</li></ul><p class=\"mm-p mm-lead\"><strong>無形固定資産（第3章第1節）</strong></p><ul class=\"mm-ul\"><li>対象として押さえるのは5つ: 特許権、鉱業権、電話加入権、のれん、ソフトウェア。「目に見えない」ことが本質。</li><li>償却の原則は有形との対比で3点: ①残存価額はゼロ、②定額法のみ、③直接法（累計額勘定を使わず資産を直接減らす）。理由は、目に見えないので均等に価値が減ると仮定するのが平和であること、再投資を前提にしない（使い切ったら終わり）こと。</li><li>例外2つ: 鉱業権は生産高比例法によることも可（埋蔵量と採掘量が分かるため）。電話加入権は価値が減らないので償却しない。</li><li>のれん: 償却期間は最長20年（問題文に「最長償却期間で償却」とあれば20年で割る）。</li><li>のれんの例題（例題1）: ×5年3月1日にB社を吸収合併し現金32,500を支払い。受け入れた資産・負債は<strong>時価</strong>で評価する（土地は簿価ではなく時価に置き換える）のが注意点で、受入純資産額は31,000。差額 32,500－31,000＝1,500 がのれん（超過収益力への支払い＝将来キャッシュへの期待分）。5年償却の指示により当期は3月の1ヶ月分のみ: 1,500÷5年×1/12＝25 を直接法で償却し、期末のB/S計上額は1,475。</li></ul><p class=\"mm-p mm-lead\"><strong>繰延資産（第3章第3節）</strong></p><ul class=\"mm-ul\"><li>繰延資産にできるのは<strong>5項目の限定列挙</strong>: 株式交付費、社債発行費等（新株予約権発行費を含む）、創立費、開業費、開発費。本来はいずれも費用だが、将来の収益と対応させるため資産計上（繰延べ）が<strong>容認</strong>されているにすぎない（原則は費用）。</li><li>繰延べが認められるのは、支出によって将来の収益増が見込める場合だけ。株式交付費でも、増資（第三者割当等）の印刷代は繰延OKだが、<strong>株式分割・株式無償割当ての印刷代は繰延不可</strong>（企業に入るお金が増えず将来収益も増えないため、そのまま費用処理）。開発費も、特別プロジェクトに係るものは可だが、経常的な開発費（市場調査のようなもの）は費用処理のみ。</li><li>5項目に限定される理由: 何でも繰延べを認めると、接待交際費や広告宣伝費まで資産計上して当期の費用を浮かせる操作が可能になってしまうため。5項目以外は将来収益との対応が明らかでない。</li><li>償却期間の覚え方（講師の語呂）: 「漢字5文字のものは3年、漢字3文字のものは5年」。株式交付費・新株予約権発行費は3年以内、創立費・開業費・開発費は5年以内。ただし<strong>社債発行費等は社債の償還期間</strong>で償却する（原則は利息法、定額法も容認）。償却は残存価額ゼロ・定額法・直接法で、月割計算する。</li><li>償却費のPL表示は原則として営業外費用。ただし開業費は販管費とすることも認められ、開発費は状況により売上原価・販管費になる（詳しくは財理で扱う、と講師）。</li><li>例題3（単位：円）: 前TBの残高は直接法のため「償却控除後の金額」であり、まず残存償却期間を逆算するのが型。<ul class=\"mm-ul\"><li>開発費: ×1年4月1日に600,000を支出、5年償却。前TB 240,000 は3年経過時点の残高（残り2年分）→ 当期償却は 600,000÷5年＝120,000、期末残高120,000</li><li>株式交付費: ×4年1月1日支出、3年（36ヶ月）償却。前TB 495,000 は3ヶ月償却済みで残り33ヶ月分 → 当期償却は 495,000×12ヶ月/33ヶ月＝180,000、期末残高315,000</li></ul></li><li>例題4（単位：円）: 株式交付費の前TB 260,000 は内訳が分かれる。<ul class=\"mm-ul\"><li>第三者割当増資分 180,000（×4年6月1日支出）: 繰延OK。3年償却、当期10ヶ月分 → 180,000×10/36＝50,000 を償却、期末残高130,000</li><li>無償割当増資分 80,000（×5年2月1日支出）: 繰延不可 → 費用処理（B/Sに残らない）</li><li>社債発行費等 前TB 120,000（×4年10月1日支出、社債の償還期間5年＝60ヶ月）: 当期6ヶ月分 → 120,000×6/60＝12,000 を償却、期末残高108,000</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）\">後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）</h4><p class=\"mm-p mm-lead\"><strong>引当金 総論（第4章第1節）</strong></p><ul class=\"mm-ul\"><li>引当金は繰延資産と違い<strong>限定列挙ではない</strong>。将来の特定の損失・費用に備えるもので、要件を満たせば計上でき、実務では業種ごとに多様な引当金がある（講師の実務例: ポイント引当金、保証部品を抱える滞留在庫引当金など）。受験では「将来の損に備える」という軸を作ることが目的。</li><li>B/S表示の区別が重要:<ul class=\"mm-ul\"><li><strong>評価性引当金</strong>は貸倒引当金だけ。売掛金等の資産から控除する形で表示し、負債に載ることは絶対にない。</li><li>それ以外は<strong>負債性引当金</strong>として負債の部へ。退職給付引当金・特別修繕引当金（数年に一度の大修繕に備えるもの）は固定負債、その他は原則として流動負債。</li></ul></li></ul><p class=\"mm-p mm-lead\"><strong>個別の引当金（第4章第2〜6節）</strong></p><ul class=\"mm-ul\"><li>例題1 修繕引当金: 決算時に翌期の修繕に備えて （借）修繕引当金繰入額 5,000 （貸）修繕引当金 5,000（流動負債）。翌期に修繕を実施したら引当金を取り崩して支払う。</li><li>例題2 賞与引当金（従業員賞与、単位：円）: 支給対象期間（査定期間）と会計期間がずれるのがミソ。夏の賞与は対象期間12月1日〜5月31日、6月15日支給。<ul class=\"mm-ul\"><li>前期末（3月31日）: 支給見込額300,000のうち当期に属する4ヶ月分を繰入: 300,000×4/6＝200,000 （借）賞与引当金繰入額 （貸）賞与引当金</li><li>支給時（6月15日）: 引当金200,000を取り崩し、当期に属する2ヶ月分100,000は賞与（費用）として、現金預金300,000を支払う</li><li>冬の賞与（対象期間6月1日〜11月30日、12月15日支給330,000）は全期間が当期に属するので引当金は使わず全額を賞与（費用）に計上</li><li>当期末: 翌夏の見込額360,000×4/6＝240,000 を繰入</li><li>結果として当期のPLには 賞与 430,000（100,000＋330,000、販管費）＋ 賞与引当金繰入額 240,000 が載り、ぴったり1年分の費用になる。決算整理後の試算表まで作れることが目標、と講師。</li></ul></li><li>例題4 役員賞与引当金（単位：千円）: 役員賞与は株主総会で決まるため、支給対象期間＝会計期間となり、従業員賞与のような月数按分はしない。決算時に見込額200で （借）役員賞与引当金繰入額 200 （貸）役員賞与引当金 200、株主総会時は仕訳なし、支給時に引当金を取り崩して現金預金200を支払う。</li><li>例題3 年俸制（単位：円）: 年俸制では賞与額が<strong>確定</strong>しているため引当金ではなく<strong>未払賞与</strong>（経過勘定）で処理するのが最大のポイント。<ul class=\"mm-ul\"><li>月給換算の出し方: 年俸 ÷ 16ヶ月（月給12ヶ月＋賞与2ヶ月×2回）。当期の年俸105,600 → 月給6,600、1回の賞与は 6,600×2＝13,200</li><li>当期の決算整理仕訳（テキストの設問）: 翌夏の賞与13,200のうち当期に属する4ヶ月分 → （借）賞与 8,800 （貸）未払賞与 8,800</li><li>講師は例題が「片手落ち」だとして全体像を補足: 前期の年俸96,000 → 月給6,000、前期末の未払賞与は夏賞与12,000×4/6＝8,000（期首に振戻し）。当期の給与（基本給）は 6,000×2ヶ月＋6,600×10ヶ月＝78,000、当期の賞与費用は 4,000（前期未払のうち当期帰属分）＋13,200（冬）＋8,800（期末未払）＝26,000 で1年分になる</li></ul></li><li>例題5 製品保証引当金: 製品売上15,000,000円に対し2%を見積もり （借）製品保証引当金繰入額 300,000 （貸）製品保証引当金 300,000。翌期に実際に修理代を支払った分（例題では300,000）は引当金を取り崩す。</li><li>例題6 債務保証損失引当金: 保証人になっただけでは注記で足りるが、債務者の財政状態が著しく悪化し保証債務を履行する可能性が高くなったら引当金に「ランクアップ」する。例題では乙社の借入金12,000円の全額を （借）債務保証損失引当金繰入額 12,000 （貸）債務保証損失引当金 12,000。</li></ul><p class=\"mm-p mm-lead\"><strong>経過勘定（第8章第1節）</strong></p><ul class=\"mm-ul\"><li>解き方のコツは「PLに着目する」こと。当期のPLが正しくなるよう費用・収益を調整し、相手勘定をB/Sに計上する。</li><li>例題1 前払費用: 保険料12,000（7月1日に1年分を前払い）→ 決算で翌期分3ヶ月 3,000 を前払保険料（資産）へ振替。</li><li>例題2 前受収益: 受取地代9,000（2月1日に6ヶ月分を受領）→ 翌期分4ヶ月 9,000×4/6＝6,000 を前受地代（負債）へ振替。</li><li>例題3 未払費用: 家賃は月額5,000（12月1日から賃借、契約終了時に一括払い）→ 未経過でなく未払いの4ヶ月分 20,000 を未払家賃（負債）に計上し、支払家賃をPLに立てる。</li><li>例題4 未収収益: 貸付金の利息（元金500,000、年利6%、受取は元金返済時）→ 4ヶ月分 500,000×6%×4/12＝10,000 を未収利息（資産）に計上。</li><li>覚え方: 「前」がつくものはPLと同じ側（前払費用は資産＝借方、前受収益は負債＝貸方）、「未」がつくものはPLと逆側（未収収益は資産、未払費用は負債）。</li><li>4項目のうち<strong>前払費用だけに長短分類</strong>がある（財理で学習済みの論点）。</li></ul><p class=\"mm-p mm-lead\"><strong>投資その他の資産（第3章第2節）</strong></p><ul class=\"mm-ul\"><li>経過勘定が分かると戻ってこれる、と後回しにされていた論点。具体例は関係会社株式、投資有価証券、長期貸付金、長期性預金、長期前払費用など。</li><li>長期貸付金・長期性預金が固定資産（投資その他の資産）に入る理由: 貸付金・預金は本業ではないので正常営業循環基準から外れ、1年基準で1年超のものが固定になる、という2ステップ。</li><li>例題2 長期前払費用（単位：円）: 前TBの保険料24,000は×5年7月1日に2年分を前払いしたもの。当期に属するのは9ヶ月分だけなので、払いすぎの15ヶ月分15,000をPLから消去し、決算日から12ヶ月以内の12,000は前払保険料（流動資産）、それを超える3ヶ月分3,000は長期前払保険料（固定資産＝投資その他の資産）に振り替える。</li></ul><p class=\"mm-p mm-lead\"><strong>締め（マスターイングリッシュ）</strong></p><ul class=\"mm-ul\"><li>英単語も会計処理とリンクさせて確認: 無形・繰延資産の償却は amortization（有形の depreciation と対比）。引当金は provision だが、貸倒引当金だけは資産の評価勘定なので allowance になる、という区別も表示の話と対応している。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li><strong>圧縮記帳は免税ではない</strong>。税金の合計額は変わらず、課税が繰り延べられるだけ。ただし設備投資の初年度は売上が立たず納税資金がないので、初年度の課税をゼロにできること自体が企業にとって大きなメリットになる、と繰り返し説明。</li><li>問題文に「直接減額方式」とあったら、圧縮損の貸方は建物などの固定資産そのものにする。もう一つの方法である積立金方式は将来（税効果会計などの後）で扱う。</li><li>引当金は限定列挙ではない。要件を満たせば実務では無数にありうるもので、「テキストに書いてある通りでないとダメ」という発想ではプロになれない。基礎の軸を今作ることが大事、と強調。</li><li>賞与の例題2・3・4が引当金の山場で「本気出して」と明言。最大のポイントは<strong>「予想なら引当金、確定したら未払い」</strong>。年俸制は確定しているから未払賞与になる。</li><li>引っかけ注意: もし支給対象期間が会計期間とぴったり重なって決算日に確定していたら、それも未払賞与であり、引当金はゼロになる。短答で「引当金の金額を求めなさい」という問題でこの引っかけが出たことがある、と講師。</li><li>役員賞与は株主が決めるものなので支給対象期間＝会計期間。月数按分はしない点が従業員賞与との違い。</li><li>貸倒引当金が負債の部に載ることは「絶対ない」。評価性引当金として資産から控除する表示を徹底するよう注意。</li><li>繰延資産は5項目でも原則は費用であり、資産計上は容認にすぎない点を何度も念押し。</li><li>経過勘定は「PLに着目するのがコツ」。前払費用だけ長短分類がある点も改めて確認するよう指示。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><p class=\"mm-p\">対応テキストは財務会計論（計算）テキスト1。</p><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>講義内容</th><th>テキスト対応</th></tr></thead><tbody><tr><td>圧縮記帳（例題25・26）</td><td>第2章 有形固定資産 第10節 圧縮記帳（②－43～47）</td></tr><tr><td>無形固定資産（のれん例題1）</td><td>第3章 第1節 無形固定資産（③－1～4）</td></tr><tr><td>投資その他の資産（例題2 長期前払費用）</td><td>第3章 第2節 投資その他の資産（③－5～6）</td></tr><tr><td>繰延資産（例題3・4）</td><td>第3章 第3節 繰延資産（③－7～10）</td></tr><tr><td>引当金 総論・修繕引当金（例題1）</td><td>第4章 第1節 総論（④－1）、第2節 修繕引当金（④－2）</td></tr><tr><td>賞与引当金（例題2）・年俸制（例題3）</td><td>第4章 第3節 賞与引当金（④－3～6）</td></tr><tr><td>役員賞与引当金（例題4）</td><td>第4章 第4節 役員賞与引当金（④－7～8）</td></tr><tr><td>製品保証引当金（例題5）</td><td>第4章 第5節 製品保証引当金（④－9）</td></tr><tr><td>債務保証損失引当金（例題6）</td><td>第4章 第6節 債務保証損失引当金（④－11～12）</td></tr><tr><td>経過勘定（例題1～4）</td><td>第8章 第1節 経過勘定（⑧－1～）</td></tr></tbody></table></div><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 例題25・26を、受贈益・保険差益と同額の圧縮損を計上し、圧縮後の取得原価で償却する流れで仕訳できるか</li><li class=\"mm-check\">☐ 圧縮記帳が「免税ではなく課税の繰延べ」であることを、税額の合計が変わらない比較表の数字で説明できるか</li><li class=\"mm-check\">☐ 無形固定資産の原則（残存価額ゼロ・定額法・直接法）と例外（鉱業権は生産高比例法可、電話加入権は償却しない、のれんは20年以内）を有形と対比して言えるか</li><li class=\"mm-check\">☐ のれんの算定（支払額－時価評価した受入純資産額）と、期中合併の月割償却ができるか</li><li class=\"mm-check\">☐ 繰延資産の5項目と償却期間（株式交付費3年、社債発行費等は社債の償還期間、創立費・開業費・開発費5年）を言え、株式分割・無償割当てが繰延不可の理由を説明できるか</li><li class=\"mm-check\">☐ 繰延資産の例題3・4のように、前TB残高から残存償却月数を逆算して当期償却額を出せるか</li><li class=\"mm-check\">☐ 賞与引当金（対象期間の経過月数で按分）、年俸制（未払賞与で処理）、役員賞与（按分せず見込額をそのまま繰入）の3パターンを区別して仕訳できるか</li><li class=\"mm-check\">☐ 経過勘定4項目を「PLに着目」して仕訳でき、前払費用だけ長短分類があり長期分は投資その他の資産に入ることを説明できるか</li></ul><hr class=\"mm-hr\"><p class=\"mm-p\">メモ作成にあたって: 金額・数字はテキストの例題（例題25・26、第3章例題1～4、第4章例題1～6、第8章例題1～4）と照合済み。前半・後半のファイルは内容の進行どおり（前半＝圧縮記帳・無形・繰延資産、後半＝引当金・経過勘定・投資その他の資産）だった。</p>", "<p class=\"mm-p\">対象テキスト：財務会計論（計算）テキスト1 第5章「商品売買・棚卸資産」（短答：★★★）音声：前半59分＋後半88分（自動文字起こしからの要約。金額はテキストの例題で照合済み）</p><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">商品売買の会計処理を一通り学ぶ回。三分法による売上原価の算定を土台に、仕入にまつわる調整項目（付随費用、仕入戻し・値引・割戻、仕入割引）、期末商品の評価（評価方法4つ、棚卸減耗・商品評価損、判定のグルーピング）、他勘定振替高を押さえ、最後の本命として売価還元法を扱う。通底する技術は「商品ボックス」の紙下書きで、下書き→仕訳→P/L・B/Sまで落とし込めることがゴールとされた。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半\">前半</h4><p class=\"mm-p mm-lead\"><strong>導入：商品ボックスと売上原価の算定（例題1）</strong></p><ul class=\"mm-ul\"><li>商品ボックスは「左から入って（期首＋仕入）、右へ出て（売上原価）、右下に残る（期末商品）」という倉庫のイメージ。原価計算・管理会計でも使う図なので手が勝手に動くまで慣れること。</li><li>例題1：期首商品20,000＋当期仕入120,000−期末商品10,000＝売上原価130,000。売上高200,000−130,000＝売上総利益70,000。</li><li>決算整理仕訳「しーくりくりしー」で、期中の仕入勘定（120,000）を売上原価に修正する：<ul class=\"mm-ul\"><li>（借）仕入 20,000 （貸）繰越商品 20,000 …期首商品を仕入に振替</li><li>（借）繰越商品 10,000 （貸）仕入 10,000 …期末商品を繰越商品に振替</li><li>結果、仕入勘定＝売上原価130,000、B/Sの繰越商品は期末の10,000だけが残る。</li></ul></li></ul><p class=\"mm-p mm-lead\"><strong>三分法</strong></p><ul class=\"mm-ul\"><li>商品売買を「繰越商品（資産）」「仕入（費用）」「売上（収益）」の3勘定で記入する方法だから三分法。</li><li>ポイントは、期中に商品を買っても売っても繰越商品勘定は動かさないこと。期末に上記の整理仕訳で一括修正する。</li></ul><p class=\"mm-p mm-lead\"><strong>商品売買に係る付随費用（仕入諸掛）</strong></p><ul class=\"mm-ul\"><li>引取運賃・関税などの付随費用は商品と切り離せないため、取得原価に含める（＝仕入に足し込む）。例：ワイン本体100円＋関税10円＝110円で仕入計上。</li><li>この「借方科目に付随費用を足し込む」発想は建物・土地・有価証券でも共通。</li><li>逆に、売上側で当社が発送運賃を負担しても売上高と相殺しない（総額主義・総額表示）。P/L原則の3つ（総額表示、費用収益対応、区分表示）は即答できるように、との注意あり。</li></ul><p class=\"mm-p mm-lead\"><strong>仕入戻し・仕入値引・仕入割戻</strong></p><ul class=\"mm-ul\"><li>区別の例え：不良品を返品する＝戻し／「買ってくれてありがとう」の一律値下げ＝値引／「たくさん買ってくれてありがとう」の大量購入特典＝割戻。</li><li>いずれも仕入の逆仕訳（買掛金を減らし、仕入を減らす）で、当期商品純仕入高＝総仕入高−戻し−値引−割戻。</li><li>例題2：仕入120,000−戻し3,000−値引2,000−割戻2,000＝当期商品純仕入高113,000。残高試算表に各勘定の残高が残っていても、P/L表示では仕入から控除する。</li></ul><p class=\"mm-p mm-lead\"><strong>仕入割引</strong></p><ul class=\"mm-ul\"><li>早期決済による割引。例：買掛金10,000を9,400で決済 →（借）買掛金 10,000 （貸）現金 9,400／仕入割引 600。</li><li>差額600は利子と同じ性質（掛代金には支払期日までの利息が含まれている）であり、財務活動による利益なので<strong>営業外収益</strong>に計上する。</li><li>対比：戻し・値引・割戻は本業＝営業活動だから仕入から控除して売上総利益に影響させる。割引は財務活動だから営業外。この「営業活動か財務活動か」が表示区分の分かれ目。</li></ul><p class=\"mm-p\"><strong>期末帳簿棚卸高の算定――評価方法4つ（例題3）</strong>共通資料：期首 @90×200個、6/1仕入 @100×200個、10/1仕入 @120×400個、7/1に300個を売価@200で売上（利用可能合計 86,000円／800個、期末帳簿数量500個）。</p><ul class=\"mm-ul\"><li>先入先出法：期末＝直近の単価から構成 → @120×400＋@100×100＝58,000。売上原価＝86,000−58,000＝28,000、売上総利益32,000。</li><li>移動平均法：払出の都度平均する。7/1払出単価＝(90×200＋100×200)÷400＝@95 → 売上原価28,500。期末単価＝(95×100＋120×400)÷500＝@115 → 期末57,500、売上総利益31,500。</li><li>総平均法：単価＝86,000÷800個＝@107.5 → 売上原価32,250、期末53,750、売上総利益27,750。</li><li>最終仕入原価法：期末の全数を最終仕入単価で評価 → 500×@120＝60,000、売上原価26,000、売上総利益34,000。</li><li>最終仕入原価法は先入先出法の簡便法。期末数量が最終仕入数量（400個）以内なら両者は一致する。本問では期末500個が400個を超えたため、超えた100個分×単価差20円＝2,000円だけ、期末棚卸高が先入先出法より大きく（売上原価が小さく）なる。</li></ul><p class=\"mm-p mm-lead\"><strong>棚卸減耗費の単価（例題4）</strong></p><ul class=\"mm-ul\"><li>帳簿20個・実地18個（減耗2個）のケースで、減耗分をどの単価で費用化するか。</li><li>先入先出法では、減耗分（盗難等で失われた分）も「古い単価のものから出ていった」と考える。テキストの例では @100×2個＝200。</li><li>移動平均法・総平均法・最終仕入原価法は単価が1つに丸められるので、減耗の単価はそもそも論点にならない。先入先出法だけが論点になる。</li></ul><p class=\"mm-p mm-lead\"><strong>他勘定振替高</strong></p><ul class=\"mm-ul\"><li>売れたわけではないのに商品が減る場合は、売上原価に含めず、原因に応じた勘定へ仕入から振り替える：<ul class=\"mm-ul\"><li>見本品として使用 1,000 →（借）見本品費（販管費）1,000 （貸）仕入 1,000</li><li>自家消費 → 消耗品費へ振替</li><li>火災で焼失 → 火災損失へ振替</li></ul></li><li>費用の総額は変わらないが、売上原価から外れる分だけ売上総利益は変わる（増える）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半\">後半</h4><p class=\"mm-p mm-lead\"><strong>期末商品の評価――2種類の減少（例題5）</strong></p><ul class=\"mm-ul\"><li>期末の商品には「物がなくなる」（棚卸減耗）と「価値がなくなる」（商品評価損＝収益性の低下）の2つの問題がある。</li><li>紙下書きの区切り方が重要：まず減耗で数量が減り、<strong>残った数量についてだけ</strong>価値の低下をみる（ボックスを単純なT字で区切らない）。</li><li>正味売却価額＝売価−見積追加製造原価−見積販売直接経費。<strong>間接経費は引かない</strong>（商品1個との個別対応関係がないため）。講義の例：売価130−アフターコスト（販売直接経費等）34＝96。財理で学んだ正味実現可能価額と同じ概念。</li><li>例題5：帳簿250個@98＝24,500、実地240個。<ul class=\"mm-ul\"><li>棚卸減耗費＝10個×@98＝980</li><li>商品評価損＝240個×(@98−@96)＝480</li><li>商品（B/S計上額）＝24,500−980−480＝23,040</li></ul></li><li>なお商品評価損は時価評価ではない。正味売却価額が取得原価を上回っても評価益は計上せず、下がったときだけ損を認識する。</li></ul><p class=\"mm-p mm-lead\"><strong>P/LとB/Sで期末商品の金額が違う理由</strong></p><ul class=\"mm-ul\"><li>P/Lの期末商品はボックスの「外枠」＝期末帳簿棚卸高で表示する。減耗費・評価損を含まない「純粋な売上原価」を先に示すため。</li><li>B/Sの商品は「内側」＝帳簿棚卸高−棚卸減耗費−商品評価損。実際に価値がある分だけを資産計上する。</li><li>決算整理仕訳でも、一旦外枠で「しーくりくりしー」をした後、繰越商品から減耗費・評価損を減らす、という順序になる。</li></ul><p class=\"mm-p mm-lead\"><strong>表示区分：商品評価損と棚卸減耗費</strong></p><ul class=\"mm-ul\"><li><strong>商品評価損は、問題文に指示がなくても原則として売上原価</strong>の区分。理由：正味売却価額の低下は将来の赤字販売（売上総利益のマイナス）を先取りするものだから。例外は、製造原価に含める場合（工場の材料等）と、火災など異常な原因による場合（特別損失）。</li><li><strong>棚卸減耗費は問題文の指示に従う</strong>。原価性の有無で区分が変わるため：<ul class=\"mm-ul\"><li>原価性あり（毎期経常的に起きる蒸発・盗難など）→ 売上原価 または 販売費</li><li>原価性なし（火災などの異常な原因）→ 営業外費用（少額）または 特別損失（多額）。この場合は勘定名も「棚卸減耗<strong>損</strong>」になる。</li></ul></li><li>例題6：帳簿120個@60、実地105個（減耗15個）。うち原価性のある10個分＝棚卸減耗費600（本問の指示では販売費）、原価性のない5個分＝棚卸減耗損300（特別損失）とに分ける。商品評価損は、実地105個のうち100個が正味売却価額@57 → (60−57)×100＝300、品質低下品5個が@20 → (60−20)×5＝200、合計500（原則どおり売上原価）。</li></ul><p class=\"mm-p mm-lead\"><strong>判定のグルーピング（商品の評価の適用基準）</strong></p><ul class=\"mm-ul\"><li>原則は種類別（商品ごと）に原価と正味売却価額を比較。グループ別（種類をまとめたグループ単位の比較）も容認される。</li><li>テキスト例題7：種類別だと A（−30）と C（−10）で評価損40。グループ別だと甲グループ（A＋B）は原価210・正味185で評価損25、乙グループ（C＋D）は正味が原価を上回り評価損なし、合計25。</li><li>グループ別では値上がり分と相殺されるため、<strong>商品評価損は必ず種類別以下になる</strong>。</li></ul><p class=\"mm-p mm-lead\"><strong>売価還元法（例題10を中心に）</strong></p><ul class=\"mm-ul\"><li>採用場面：取扱商品の種類が多数の業種（コンビニ・スーパー等）。種類ごとに商品有高帳を記録できないので、売価で管理し、原価率を掛けて原価を推定する。</li><li>紙下書きは「中が原価・外が売価」のボックス。押さえる金額は4つ（帳簿の売価・原価、実地の売価・原価）。</li><li>例題10の数値：期首商品 原価72,000・売価105,000／当期仕入 原価684,000・原価値入額261,000／値上・値下を反映した売価合計1,050,000／原価合計756,000／売上高954,000／実地棚卸高（売価）91,500。<ul class=\"mm-ul\"><li>売価還元平均原価法の原価率＝756,000÷1,050,000＝<strong>72％</strong>（値下を考慮した率）</li><li>期末帳簿棚卸高（売価）＝1,050,000−954,000＝96,000 →（原価）96,000×72％＝69,120</li><li>実地棚卸高（原価）＝91,500×72％＝65,880</li><li>棚卸減耗費＝(96,000−91,500)×72％＝<strong>3,240</strong></li><li>売価還元低価法の原価率＝756,000÷1,080,000＝<strong>70％</strong>（値下額・値下取消額を売価の分母から除いて計算）</li><li>商品評価損＝65,880−91,500×70％(＝64,050)＝<strong>1,830</strong>（＝実地売価×率の差2％でも出せる。値下を織り込むかどうかによる率の差2％を、収益性の低下と推定するのが低価法の発想）</li><li>商品（B/S計上額）＝64,050</li><li>P/L：純粋な売上原価＝756,000−69,120＝686,880。本問の指示により棚卸減耗費・商品評価損を売上原価に加算 → 売上原価691,950、売上総利益＝954,000−691,950＝262,050。</li></ul></li><li>例題9（アレンジ）：実地の低価（B/S計上額）64,000が問題文で直接与えられる。商品評価損＝65,880−64,000＝1,880。率の差による推定が不要な分、例題10より簡単。</li><li>例題11（売価還元低価法・商品評価損を認識しない方法）：最初から低価法原価率70％だけで割り戻す。帳簿（低価）＝96,000×70％＝67,200、棚卸減耗費＝67,200−64,050＝3,150。商品評価損は別科目で出さず、差額で求まる売上原価（688,800）の中に含まれる。費用合計691,950・売上総利益262,050・B/S商品64,050は例題10と完全一致する。違いは「評価損を勘定科目として出すか、売上原価に含めるか」だけ。</li><li>整理：売価還元法は、原価率を1つだけ使う<strong>原価法（売価還元平均原価法）</strong>と、原価率を2つ使う<strong>低価法</strong>に分かれ、低価法はさらに「評価損を別科目で認識する方法」と「売上原価に含める方法」に分かれる。</li></ul><p class=\"mm-p mm-lead\"><strong>マスタリングリッシュ（講義独自コンテンツ）</strong></p><ul class=\"mm-ul\"><li>P/L科目の英語18項目を確認：売上高 Sales／Revenue、期首棚卸資産 Beginning Inventory、期末棚卸資産 Ending Inventory、仕入戻し Purchase Returns、仕入値引 Purchase Allowances、仕入割戻 Purchase Rebates、仕入割引 Purchase Discounts、売上原価 Cost of Goods Sold（COGS）、商品評価損 Inventory Valuation Losses、棚卸減耗費 Inventory Shrinkage Expenses（異常な場合は Losses）、他勘定振替高 Transfer to Other Account、売上総利益 Gross Profit、販売費及び一般管理費 SG&amp;A、営業利益 Operating Profit、営業外収益 Non-Operating Income、営業外費用 Non-Operating Expenses、経常利益 Ordinary Profit、特別利益・特別損失 Extraordinary Gains／Losses、法人税等 Income Taxes、当期純利益 Net Income。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点・注意コメント\">3. 植田講師が強調した点・注意コメント</h3><ul class=\"mm-ul\"><li><strong>「下書きや仕訳が書けても点数にならない。P/L（とB/S）が書けて初めて点数になる」</strong>――前半・後半を通じて繰り返し強調された、この回全体の行動指針。</li><li>商品ボックスの下書きは、管理会計のレギュラー講義でも使う図。「手が勝手に動く」まで慣れること。</li><li>電卓のメモリーキー（M＋／リコールメモリー）は必ず使いこなすこと。「メモリを使えないと会計師になれません」とまで言及。計算前にクリアオールしてメモリーを消す習慣も注意された。</li><li>売価還元法は<strong>「今日のメインディッシュ」「今日一番大事な論点」</strong>。例題10を軸にしっかり練習し、例題10ができれば例題9・11（アレンジ版）もできる、という位置づけ。</li><li>商品評価損は<strong>「指示がなくても原則・売上原価」</strong>。心に残してほしいと繰り返し。一方で棚卸減耗費は、原価性の有無が問題文を読まないと分からないので<strong>指示に従う</strong>。この対比が試験対策上の要点。</li><li>P/Lの期末商品＝外枠、B/S＝内側という使い分けは、丸暗記ではなく理由（純粋な売上原価を投資家に見せるため）で理解すること。</li><li>正味売却価額の計算で間接経費まで売価から引くのは誤り。また、減耗→評価損の順で面積を区切る図の書き方についても、ケアレスミスをやめるよう注意があった。</li><li>最終仕入原価法は「先入先出法の簡便法」。期末数量と最終仕入数量の大小関係で、両者が一致するか・いくらずれるかが決まる（本問のズレ2,000円＝100個×20円）。</li><li>仕入割引と仕入戻し・値引・割戻は色分けして区別すること。前者は財務活動（営業外収益）、後者は営業活動（仕入控除）。</li><li>グループ別判定では商品評価損が必ず小さくなる点は、理論でも問われうるとコメントされた。</li><li>財理の復習喚起：P/L原則の3つ（総額表示・費用収益対応・区分表示）が即答できない人は理論を復習しておくこと。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所（財務テキスト1 第5章）\">4. テキスト対応箇所（財務テキスト1 第5章）</h3><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>講義の内容</th><th>テキスト第5章</th></tr></thead><tbody><tr><td>売上総利益・売上原価の算定、商品ボックス、「しーくりくりしー」</td><td>第1節 売上総利益と売上原価の算定</td></tr><tr><td>三分法の意義と期中処理</td><td>第2節 三分法</td></tr><tr><td>付随費用（仕入諸掛）を取得原価に含める処理</td><td>第3節 商品売買に係る付随費用</td></tr><tr><td>仕入戻し・仕入値引・仕入割戻、当期商品純仕入高</td><td>第4節 仕入戻し・仕入値引・仕入割戻</td></tr><tr><td>仕入割引（営業外収益）</td><td>第5節 仕入割引</td></tr><tr><td>期末帳簿棚卸高の算定（先入先出法・移動平均法・総平均法・最終仕入原価法）、棚卸減耗費の単価</td><td>第6節 期末商品の評価（2・3(1)）</td></tr><tr><td>棚卸減耗・商品評価損、正味売却価額、表示区分</td><td>第6節 期末商品の評価（1・3）</td></tr><tr><td>種類別／グループ別の判定</td><td>第6節 4．商品の評価の適用基準</td></tr><tr><td>他勘定振替高（見本品・自家消費・火災）</td><td>第7節 他勘定振替高</td></tr><tr><td>売価還元平均原価法・売価還元低価法</td><td>第8節 売価還元法</td></tr></tbody></table></div><ul class=\"mm-ul\"><li>進行順の違い：講義は第7節（他勘定振替高）を前半の最後に前倒しで扱い、第6節の後半部分（棚卸減耗・商品評価損・グルーピング）と第8節（売価還元法）を後半で扱った。</li><li><strong>テキストにあって、この講義では触れられていない点</strong>（文字起こしで確認した範囲）：<ul class=\"mm-ul\"><li>個別法（第6節の期末帳簿棚卸高の算定方法の一つ。講義で扱ったのは上記4方法のみ）</li><li>付随費用を独立の勘定を用いて処理する場合（第3節3。講義では「仕入に含める」処理のみ）</li></ul></li><li>マスタリングリッシュ（P/L科目の英語）は講義独自のコンテンツで、第5章テキストには対応箇所がない。</li><li>（文字起こし不鮮明）例題5の売上高の金額は文字起こしから確定できなかったため、本メモでは例題5について下書きの構成要素（24,500／980／480／B/S 23,040）のみ記載した。また後半冒頭の監査実務エピソードに登場する会社名等の固有名詞は文字起こしが崩れており特定できない（学習内容ではないため要約では割愛）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 商品ボックスを書いて、例題1の売上原価・売上総利益と「しーくりくりしー」の決算整理仕訳2本を再現できる</li><li class=\"mm-check\">☐ 付随費用は仕入（取得原価）に含める／売上側の発送費負担は総額表示で売上と相殺しない、を理由つきで説明できる</li><li class=\"mm-check\">☐ 仕入戻し・値引・割戻（仕入控除）と仕入割引（営業外収益）の違いを、「営業活動か財務活動か」で説明できる</li><li class=\"mm-check\">☐ 例題3の共通資料で、4方法それぞれの期末帳簿棚卸高と売上原価を下書きから出せる。最終仕入原価法と先入先出法の差額2,000円の理由（100個×単価差20円）を説明できる</li><li class=\"mm-check\">☐ 棚卸減耗費の単価は評価方法によって違い、先入先出法では古い単価で費用化することを例題4で確認できる</li><li class=\"mm-check\">☐ 例題5・6で減耗費と評価損を紙下書き（外枠・内側）に落とし、P/Lの期末商品（外枠）とB/Sの商品（内側）を区別して書ける。「商品評価損＝指示がなくても原則・売上原価」「棚卸減耗費＝問題文の指示に従う」を即答できる</li><li class=\"mm-check\">☐ 他勘定振替高（見本品費・消耗品費・火災損失）の仕訳と、売上原価に入れない理由を説明できる</li><li class=\"mm-check\">☐ 売価還元法の例題10で、2つの原価率（72％・70％）から棚卸減耗費3,240・商品評価損1,830・B/S商品64,050・売上総利益262,050まで一気に計算できる。例題9（B/S価額が指示される）・例題11（評価損を認識しない）との違いを説明できる</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">テキスト1 第6章「本支店会計」を扱った回（財計はテキスト1に戻る。残っていた論点の処理）。法人格は1つだが実質は本店と支店の2者がいる、という出発点から、①仕訳の切り方（まず会社全体で考え、次に本店・支店にばらして相手の名前を書き合う）、②照合勘定と未達の処理（例題1・2）、③合算後の相殺と内部利益の控除（例題3）、④支店の期末商品の評価は内部利益控除後の金額で（例題4）、⑤支店が複数ある場合の支店独立会計制度（例題5問1・例題6）と本店集中会計制度（例題5問2・例題7）までを一気に通した。解法の型は「未達を決算整理仕訳で切って前TBにメモし、照合勘定の一致を確認する」→「商品BOXの紙下書き（本店・支店別、支店は仕入先別に分ける）」→「内部利益の戻入・控除を調整して合併売上総利益を出す」の3段階。締めはMaster English。宿題は個別問題集6-1〜6。なお、本支店会計のテキスト照合は未実施（テキスト1・2巻が手元にないため）。以下、数値はすべて講義（文字起こし）の数値のまま記載する。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）\">前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）</h4><p class=\"mm-p mm-lead\"><strong>導入の雑談（前半冒頭）</strong></p><ul class=\"mm-ul\"><li>大谷翔平選手の話題と、講師がハマっているネコミームの話。CPAのショート動画の編集直後、頭に「にゃん」が残ったまま自宅のドアを開けて妻に「行ってきにゃーす」と言ってしまい、マンションの廊下で隣家の外国人と目が合ってしまった、というアクシデント談。「二人いる」という繋ぎで本支店会計（本店と支店）に入った。</li></ul><p class=\"mm-p mm-lead\"><strong>大前提：法人格は1つ、実質は2者（テキスト5ページ）</strong></p><ul class=\"mm-ul\"><li>連結（親会社・子会社）なら法人格は2つだが、本支店会計は法人格は1つで、その中に本店と支店がある。だからこそ、まず「1社として」考えられる。</li></ul><p class=\"mm-p mm-lead\"><strong>仕訳のコツ：2ステップ（テキスト5〜6ページの5取引）</strong></p><ul class=\"mm-ul\"><li>ステップ1：まず会社全体（1社）として仕訳を切る。例：本店が支店に現金4,000を送金 → 会社全体では自分の金庫から別の金庫へ移しただけなので「仕訳なし」（事実上は現金△4,000と現金＋4,000）。</li><li>ステップ2：その仕訳を本店分と支店分にばらし、相手勘定にお互いの名前を書き合う。送金なら本店は（借）支店4,000／（貸）現金4,000、支店は（借）現金4,000／（貸）本店4,000。</li><li>同じ型で処理した残り4取引：②支店が本店の売掛金を現金回収（本店：売掛金を消す側、支店：現金が入る側）、③支店が本店の買掛金を現金で支払う、④本店が支店の営業費を現金で支払う、⑤本店が支店の売上代金を現金で受け取る。いずれも「現金は誰の金庫か」「元の債権・債務・費用は誰のものか」で振り分け、相手勘定に相手の名前を書く。</li></ul><p class=\"mm-p mm-lead\"><strong>照合勘定（テキスト3ページ・6ページ）</strong></p><ul class=\"mm-ul\"><li>お互いの名前を書き合った勘定（本店における「支店」勘定、支店における「本店」勘定）を照合勘定という。5取引を累計すると本店の支店勘定は借方3,000、支店の本店勘定は貸方3,000と、<strong>貸借逆側で必ず一致</strong>する。売掛金と買掛金が一致するのと同じで、支店勘定は社内的な売掛金、本店勘定は社内的な買掛金と捉えるとよい。</li></ul><p class=\"mm-p mm-lead\"><strong>商品売買でも同じ（テキスト7ページ）</strong></p><ul class=\"mm-ul\"><li>本店が外部から1,000で仕入れ、支店に1,200で売る取引。本店は外部売上と区別するため売上ではなく「支店売上」、売掛金ではなく「支店」（照合勘定）を使う。支店は仕入ではなく「本店仕入」、買掛金ではなく「本店」を使う。簿記3級の売掛金・売上／仕入・買掛金の形そのもの。</li><li>照合勘定は2種類ある：BSの照合（支店勘定1,200と本店勘定1,200）と、PLの照合（支店売上1,200と本店仕入1,200）。どちらも貸借逆で一致する。</li></ul><p class=\"mm-p mm-lead\"><strong>未達（テキスト8ページ）</strong></p><ul class=\"mm-ul\"><li>一致するはずの照合勘定がずれている＝片方だけが仕訳を切っている未達がある。典型は商品の輸送中：決算日3月31日に本店が発送済みでも、支店への到着が4月1〜2日になるタイムラグ。</li><li>処理は「未達側において、届いたとみなして処理する」。支店側で決算整理仕訳として（借）本店仕入／（貸）本店を切り、照合勘定を無理やり一致させに行く。</li></ul><p class=\"mm-p mm-lead\"><strong>例題1：未達の処理（テキスト9ページ）</strong></p><ul class=\"mm-ul\"><li>前TBを見た瞬間に照合勘定がずれている＝未達がある、とひらめくのが入口。資料の未達は4件。</li><li>①本店が支店へ商品を発送したが支店に未達（トラックの中）→ 支店で決算整理：（借）本店仕入／（貸）本店。</li><li>③本店が支店の営業費3,000を立て替えたが支店へ連絡が未達 → 支店で：（借）営業費3,000／（貸）本店3,000。</li><li>②支店が本店の売掛金5,000を回収したが本店に未達 → 本店で：（借）支店5,000／（貸）売掛金5,000。</li><li>④利息の受取りが本店に未達（支店側の利息が本店で未計上）→ 本店で決算整理仕訳を切る。</li><li>4本を前TBにメモすると、支店勘定は借方9,000増、本店勘定は貸方5,000増となり、照合勘定は77,000同士で一致。もう一つの照合勘定（本店仕入は2,000動く）も90,000同士で一致し、未達処理の正しさを自分で確認できる。</li><li>注意点は「どっちに未達か」。支店に未達なら支店で、本店に未達なら本店で仕訳を切る。</li></ul><p class=\"mm-p mm-lead\"><strong>例題2：未達のパズル</strong></p><ul class=\"mm-ul\"><li>前TBがずれており、要因4つのうち1つが金額不明（クエスチョン）になっているパズル型。</li><li>分かる3本（支店に未達の現金受取、本店に未達の売掛金回収、本店に未達の買掛金決済）は先に切り、金額不明の商品仕入の未達（支店に未達：（借）本店仕入？／（貸）本店？）は仕訳の形だけ切っておく。</li><li>前TBへのメモ：支店勘定は＋7,000と△5,000が確定、本店勘定は確定分＋4,000。照合勘定を一致させる差額で、クエスチョン＝2,000と求まる。解き方はこの「仕訳を切る→前TBにメモる→差額で出す」しかないので、落ち着いて丁寧に、が講師の指示。</li></ul><p class=\"mm-p mm-lead\"><strong>全体像：帳簿組織と合算（テキスト2ページ・12ページ）</strong></p><ul class=\"mm-ul\"><li>本店と支店は帳簿組織が別々。本店は本店で、支店は支店で、期中処理＋決算整理（未達のほか、繰延べ・減価償却・貸倒引当金など従来通りの整理もそれぞれ）を行い、それぞれ後TBを作る。</li><li>法人格は1社なので、最後は2つの後TBを合算（がっちゃんこ）する。ただし合算すると身内同士の債権・債務と売上・仕入が両建てでダブつくため、相殺する：BSは支店勘定と本店勘定（例題3では27,000同士）、PLは支店売上と本店仕入（同50,000同士）。ゴールは1つの法人格の合併PL・BS（短答では特に売上総利益をピンポイントで問われる）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：未達→相殺→内部利益の総合例題（テキスト17ページ、解答19〜20ページ）</strong></p><ul class=\"mm-ul\"><li>まず未達：支店に未達の商品について支店で（借）本店仕入2,000／（貸）本店2,000を決算整理で切り、前TBに＋2,000・＋2,000とメモ → 照合勘定は27,000同士、PLの照合も50,000同士で一致。</li><li>紙下書きは商品BOXを3つ書く。本店BOX、支店BOX（支店は外部仕入分と本店仕入分を分けて把握）。</li><li>本店BOX：期首商品30,000、外部仕入120,000、期末商品34,000。売上は外部130,000と支店宛50,000の2つに分ける。支店宛は利益25%付加（100のものを125で販売、×1.25）なので原価は50,000÷1.25＝40,000。外部売上の原価は貸借差額で150,000−74,000＝76,000。</li><li>支店BOX：期首商品20,000（内訳は後で推定）、外部仕入50,000、本店仕入50,000（48,000＋未達2,000。届いたとみなすので未達分も仕入に含める）、外部売上150,000。期末商品は合計21,000で、うち本店仕入分は手元3,000、外部仕入分は差額18,000。</li><li>内部利益の考え方（テキスト13ページ）：本店が外部から1,000で仕入れ支店に1,200で売り、支店が外部に1,500で売れば会社全体の利益は500で問題なし。しかし支店の期末商品に残っている場合、会社全体では外部に売っていないので利益はゼロのはずなのに、本店は200の利益を計上済み。この200が内部利益で、消さなければならない。</li><li>例題3の期末内部利益：期末の本店仕入分は手元3,000＋トラック中の未達2,000＝5,000（問題文の3,000は未達を含まない手元の金額である点に注意）。5,000×0.25÷1.25＝1,000が内部利益。仕訳は（借）繰延内部利益控除1,000（PLの費用）／（貸）繰延内部利益1,000（BSの負債）。負債にするのは、来期にその期末商品が外部へ売れた時点で取り崩して収益（戻入）にするため。</li><li>期首内部利益：同じ仕訳を前期末にもしているはずで、前TBの繰延内部利益600が期首商品に含まれる内部利益。600は原価の20%（25÷125）相当なので、本店仕入分の期首商品は600×5＝3,000と推定でき、支店の期首20,000の内訳は本店分3,000・外部分17,000と確定する。当期はこの600を取り崩し（借）繰延内部利益／（貸）繰延内部利益戻入で利益に戻す。</li><li>合併PLの作り方（講師の型）：内部利益をいったん無視して作り、最後に戻入・控除を加減する。売上130,000＋150,000＝280,000、期首30,000＋17,000＋3,000＝50,000、仕入は外部のみ120,000＋50,000＝170,000（身内の50,000は相殺で無視）、合計220,000、期末34,000＋18,000＋5,000（未達分を足し忘れない）＝57,000、売上原価163,000、売上総利益のベース117,000。これに＋戻入600、△控除1,000をして売上総利益116,600（テキストの印刷と一致）。</li><li>BSの商品は純額表示：期末商品57,000−内部利益1,000＝56,000。</li><li>ショートカット：売上原価163,000は3つのBOXの貸借差額の合計（本店外部分76,000＋本店の支店宛分40,000＋支店分47,000。支店分は外部分49,000と本店仕入分△2,000の合計）として下書きから直接取れる。280,000−163,000＋600−1,000＝116,600が電卓だけで出る。</li><li>手順の確認（講師の締め）：問題文から未達を整理し仕訳を切る→前TBにメモして照合勘定の一致を確認→紙下書き（商品BOX）を書く→内部利益を把握→売上総利益を出す。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）\">後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）</h4><p class=\"mm-p mm-lead\"><strong>導入の雑談（後半冒頭）</strong></p><ul class=\"mm-ul\"><li>講師の好きな曲の歌詞に寄せて、「好きなことを続けることは楽しいだけじゃない」という話。会計士として独立した自身の体験、コロナ禍にタクシー運転手への助言（飲食店の時短協力金は決算書等の証明で1日3万円、月90万円）から10件の紹介につながった話、ジムの脱衣所での出会いの話を経て、「勉強も事業（講義）を聞くのは楽しくても、問題を解く復習はしんどい。それでも続けて積み重ねてほしい」というメッセージ。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：支店の期末商品の評価（テキスト21ページ）</strong></p><ul class=\"mm-ul\"><li>紙下書きは例題3と同じ商品BOX。本店BOX：期首商品21,000、外部仕入276,000、期末商品350個×50円＝17,500、外部売上260,000、支店売上128,400。支店への利益付加は20%（×1.2）なので支店売上の原価は128,400÷1.2＝107,000、本店の外部売上原価は貸借差額で172,500。</li><li>支店BOX：期首商品9,600、外部仕入はなく本店仕入128,400のみ（照合勘定は一致、未達なし）、外部売上150,000。期末商品は帳簿数量200個・実地数量180個、単価60円。</li><li>期首内部利益は前TBの繰延内部利益1,600（9,600×0.2÷1.2＝1,600と検算できる）。</li><li>この回のポイント：<strong>棚卸減耗損・商品評価損は内部利益控除後の金額で計算する</strong>。支店の期末単価60円は1.2倍後の金額なので原価は60÷1.2＝50円、内部利益は10円×200個＝2,000（期末の控除額）。棚卸減耗損は50円×（200−180）個＝1,000。商品評価損は原価50円から49円への切下げで1円×180個（実地数量）＝180。本店分にも商品評価損350があり、評価損は合計530。</li><li>合併PL（内部利益を無視して作り最後に調整する型）：売上260,000＋150,000＝410,000、期首21,000＋9,600＝30,600、仕入は外部276,000のみ（本店仕入は相殺）で合計306,600、期末商品は内部利益を無視して350×50＋200×60＝29,500、売上原価のベース277,100、売上総利益のベース132,900。ここに＋期首戻入1,600、△期末控除2,000、△棚卸減耗損1,000、△商品評価損180・350（問題文の指示で棚減・評価損は売上原価に区分する）をして、売上総利益130,970（テキストの印刷と一致）。</li><li>売上原価277,100は下書きから直接取る練習もした（172,500＋107,000−2,400＝277,100）。</li></ul><p class=\"mm-p mm-lead\"><strong>2つの会計制度（テキスト1ページ下段）</strong></p><ul class=\"mm-ul\"><li>支店が1つの場合も複数の場合も、処理は2通り：本店集中会計制度と支店独立会計制度。</li><li>ここまで（テキスト3〜22ページ）やってきたのは、支店1つ・支店独立会計制度。本店と支店が別々に帳簿を持ち、それぞれ未達処理と後TBを作って合算する方式。</li><li>本店集中会計制度は帳簿が本店に1つしかなく、実質は通常の1社と同じなので、支店が1つなら試験に出ない。意味が出てくるのは支店が複数の場合で、それが例題7。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：支店間取引（独立と集中の前座）</strong></p><ul class=\"mm-ul\"><li>設定：本店は無関係で、A支店がB支店へ商品を送った取引。</li><li>問1 支店分散会計制度（＝支店独立会計制度）：本店は何もしていないので本店は仕訳なし。Aは（借）B支店／（貸）B支店売上、Bは（借）A支店仕入／（貸）A支店と、取引相手の名前を書き合うだけ。22ページまでと全く同じ。</li><li>問2 本店集中会計制度：本店には支店を束ねる管理責任があるため、「本店を経由したとみなす（擬制する）」。実際はA→Bでも、Aが本店に売り、本店がBに売ったとみなして、A・本店・Bそれぞれに売掛金・売上／仕入・買掛金型の仕訳が立つ。本店が何もしていないのにしたかのように仕訳を切る点が、支店1つでは出てこなかった支店複数独特の論点。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：支店複数・支店独立会計制度（この回の最難例題）</strong></p><ul class=\"mm-ul\"><li>商品が2種類あるのが難しさの源泉：Xは本店が外部から仕入れる商品、YはA支店が外部から仕入れる商品。紙下書きは本店・A支店・B支店の3つの商品BOX。</li><li>A支店BOX：期首800、外部仕入（Y）4,000、売上は外部・本店宛・B宛の3つに分ける。本店宛・B宛は各1,100（利益付加10%、×1.1）で原価は各1,000、外部売上は3,000で原価は貸借差額2,400、期末400。</li><li>本店BOX：外部仕入（X）3,000、A支店仕入1,100（Y、原価1,000でAとつながる）、売上は外部5,000とB宛500に分ける。B宛は利益付加20%（×1.2）で原価は500÷1.2＝416.66…と割り切れない（合計で処理する）。期末はX500・Y440。</li><li>照合勘定のズレと未達：AのB支店売上1,100に対しBのA支店仕入は990しかなく、資料（4）の通りBに110未達。Bで決算整理：（借）A支店仕入110／（貸）A支店110を切り前TBにメモすると、6本の照合勘定がすべて一致する。</li><li>B支店BOX：期首450、本店仕入500（X）、A支店仕入990＋未達110＝1,100（Y）、外部売上2,000、期末はX360・Y110。ただしYの期末110は未達を含まない手元の金額なので、未達110を自分で足して220で把握する（足し忘れ注意は例題3と同じ）。</li><li>内部利益：繰延内部利益の決算整理は合算後に本店が全社分をまとめて行うため、前TBの繰延内部利益100は全社分の期首内部利益（Aの期首800は外部仕入のみで内部利益は乗っていない。本店分・B分に対するもの。便宜上、下書きでは1か所に100と書く）。期末内部利益は、本店のY分440×0.1÷1.1＝40、BのX分360×0.2÷1.2＝60、BのY分220×0.1÷1.1＝20で合計120。</li><li>合併PL：売上は外部のみ3,000＋5,000＋2,000＝10,000、期首800＋1,000＋450＝2,250（内部利益は無視）、仕入は外部のみ4,000＋3,000＝7,000で合計9,250、期末は400＋500＋440＋360＋110＋110＝1,920、売上原価7,330、売上総利益のベース2,670。＋戻入100、△控除120で売上総利益2,650（テキストの印刷と一致）。売上原価7,330も3つのBOXの貸借差額（ピンクの相殺部分は無視）から直接取れる。</li><li>講師の難易度評価：例題6は今日の例題で一番ややこしい。短答で売上総利益を求める形で出ても、解けなくても受かるレベルで、捨てる人も多い。落ち着いて下書きを書くことが全て。</li></ul><p class=\"mm-p mm-lead\"><strong>例題7：支店複数・本店集中会計制度（テキスト24ページ、28ページ）</strong></p><ul class=\"mm-ul\"><li>下書きは講師が書いてきたものが動画下のPDFファイルで配布されており、それを見ながら進めた。商品は1種類のみなので例題6よりは簡単、という位置づけ。</li><li>未達：A支店からB支店へ発送した商品は、本店集中では「Aは処理済み、本店とBが未達」になる。24ページ下の通りに本店とBの決算整理仕訳（110）を切り、前TBの6か所にメモすると照合勘定が一致する。</li><li>ポイントは繰り返しになるが、AはBに直接売ったのではなく、本店を経由してBに行ったと考えること。未達110を下書きの黄色部分に入れるのを忘れない。利益付加は10%。</li><li>合併PL：売上4,000＋3,000＝7,000、期首500＋440＝940、仕入は相殺後に残るAの外部仕入5,000のみ、期末300＋330＝630、売上原価5,310。これに内部利益の戻入＋40、控除△30をして売上総利益1,700。売上原価5,310は下書きの青部分から直接取ることもできる。</li></ul><p class=\"mm-p mm-lead\"><strong>締め：Master English（本支店会計）</strong></p><ul class=\"mm-ul\"><li>本支店会計の処理は日本特有の部分が多く（海外では本支店があっても1社として考え、内部のPL項目を立てずInventory Transfer＝在庫の振替で処理する）、単語は少なめ。</li><li>単語：Branch Accounting（本支店会計）、Head Office（本店）、Branch／Branch Office（支店）、Purchases from Head Office（本店仕入）、Sales to Branch（支店売上）。この型でSales to Head Office（本店売上）、Purchases from Branch（支店仕入）も作れる。Inter-branch Transactions（内部取引。造語に近く、本家は連結のInter-company Transactions）、Unrealized Inter-branch Profit（内部利益＝未実現利益）、In Transit（未達。Goods in Transit＝商品未達、Cash in Transit＝現金未達）。</li><li>センテンス：企業会計原則注解11（内部利益の消去）の英訳。内部利益は合併PLから除去される。除去の方法は、売上から内部売上を控除し、仕入から内部仕入を控除し、期末棚卸高からそこに含まれる内部利益の額を控除することによる（deduct A from B＝BからAを除く、の型で読む）。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>仕訳の型は2ステップ固定：まず会社全体（1社）として仕訳を切り、次に本店・支店にばらして相手勘定にお互いの名前を書き合う。ゆっくりでいいので、まずこの型で切れるようになること。</li><li>照合勘定は貸借逆で必ず一致する。一致していなければ未達がある、という逆向きの使い方（前TBを見た瞬間に未達をひらめく、例題2のようなパズルを差額で解く）が試験の形。</li><li>未達は本支店会計が出れば必ず出題される。決算整理で「未達側で、届いたとみなして」仕訳を切り、前TBにメモして照合勘定の一致で自己確認する。どっちに未達かを取り違えないこと。</li><li>紙下書き（商品BOX）が本支店会計の型。本店・支店別に書き、支店は外部仕入分と本店仕入分を分ける。期末商品の金額は未達分を含まない手元の金額で与えられることが多いので、トラック中の未達分を自分で足すのを忘れないこと（例題3・6共通の注意）。</li><li>内部利益は「外部に売れていないのに本店が計上してしまった利益」。期末分は繰延内部利益控除（PL費用）／繰延内部利益（BS負債）で消し、期首分は戻入で利益に戻す。合併PLは内部利益を無視して作ってから戻入・控除を加減する方が分かりやすく、売上総利益さえ出ればよい（PLの体裁は問われない）。</li><li>期首内部利益の推定：前TBの繰延内部利益から、付加率で割り戻して期首商品の内訳（本店仕入分・外部分）を確定させるのが例題3・6の処理の核。</li><li>棚卸減耗損・商品評価損は内部利益控除後の金額（原価）で計算する（例題4のポイント）。付加後の単価のまま計算しないこと。</li><li>支店独立と本店集中の判別：帳簿が別々＝独立（分散）。集中は支店間取引を本店経由とみなす擬制が入る。支店が1つなら集中は出ない。</li><li>例題6（商品2種類・支店複数・独立）は最難で、解けなくても受かるレベル。逆に例題7（商品1種類・集中）は練習すれば取れる範囲。</li><li>本支店会計は未達の仕訳を正確に・速く切れるかが勝負で、繰り返しでスピードと正確性を上げる論点だという締め。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（計算）テキスト1 第6章「本支店会計」。講義中の言及ページ：2ページ（全体像・帳簿組織）、3ページ（照合勘定）、5〜6ページ（仕訳の切り方の5取引）、7ページ（商品売買）、8ページ（未達）、9ページ（例題1）、12ページ（相殺）、13ページ（内部利益）、17ページ（例題3。解答・合併PLBSは19〜20ページ）、21ページ（例題4）、24ページ（例題7の未達仕訳）、26ページ（例題6の下書き）、28ページ（例題7の下書き。動画下にPDFでも配布）。テキスト3〜22ページ分は支店1つ・支店独立会計制度の範囲と講師が整理した。</li><li>例題は1〜7をすべて扱った（前半：例題1 未達、例題2 未達のパズル、例題3 未達・相殺・内部利益の総合。後半：例題4 期末商品の評価、例題5 支店間取引の独立・集中、例題6 支店複数・独立、例題7 支店複数・集中）。</li><li>本支店会計のテキスト照合は未実施（テキスト1・2巻が手元にないため）。上記の対応はすべて講義（文字起こし）の中で講師が言及した章・ページ・例題番号のみに基づく。</li><li>宿題：個別計算問題集 6-1〜6（edulio確認済み）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 法人格は1つ・実質2者という前提から、「まず1社として仕訳→本店・支店にばらして相手の名前を書き合う」2ステップで基本5取引の仕訳が切れる</li><li class=\"mm-check\">☐ 照合勘定（本店の支店勘定・支店の本店勘定）は貸借逆で必ず一致すること、BSの照合とPLの照合（支店売上・本店仕入）の2種類があることを言える</li><li class=\"mm-check\">☐ 前TBで照合勘定がずれていたら未達があると判断し、「未達側で届いたとみなす」決算整理仕訳が切れる（例題1型：営業費3,000の立替未達、売掛金5,000の回収未達を含む4件）</li><li class=\"mm-check\">☐ 未達処理後に前TBへメモし、照合勘定の一致（例題1では77,000同士・90,000同士）で自己確認できる</li><li class=\"mm-check\">☐ 金額不明の未達を、確定分の仕訳を切ったうえで照合勘定を一致させる差額から求められる（例題2型：答え2,000）</li><li class=\"mm-check\">☐ 合算後の相殺（BSの支店勘定・本店勘定、PLの支店売上・本店仕入）ができる（例題3型：27,000同士・50,000同士）</li><li class=\"mm-check\">☐ 商品BOXの紙下書き（本店BOX＋支店BOXは仕入先別）が書け、付加率で原価を割り戻せる（25%付加なら÷1.25、20%付加なら÷1.2）</li><li class=\"mm-check\">☐ 期末商品の金額に未達分（トラック中）を足してから内部利益を計算できる（例題3型：3,000＋2,000＝5,000、内部利益1,000）</li><li class=\"mm-check\">☐ 内部利益の仕訳（期末：繰延内部利益控除／繰延内部利益、期首：繰延内部利益／繰延内部利益戻入）と、負債に繰り延べる理由（来期に売れたら戻す）を言える</li><li class=\"mm-check\">☐ 前TBの繰延内部利益から期首商品の内訳を推定できる（例題3型：600×5＝3,000が本店仕入分、残り17,000が外部分）</li><li class=\"mm-check\">☐ 内部利益を無視して合併PLを作り、戻入・控除を加減して売上総利益を出せる（例題3型：117,000＋600−1,000＝116,600）。BOXの貸借差額の合計から売上原価163,000を直接取るショートカットも使える</li><li class=\"mm-check\">☐ BSの商品は内部利益控除後の純額で表示することを言える（例題3型：57,000−1,000＝56,000）</li><li class=\"mm-check\">☐ 棚卸減耗損・商品評価損は内部利益控除後の原価で計算できる（例題4型：60円÷1.2＝50円、棚減1,000、評価損180、本店分と合わせて評価損530、売上総利益130,970）</li><li class=\"mm-check\">☐ 支店独立会計制度と本店集中会計制度の違い（帳簿が別々か、本店経由とみなす擬制か）を言え、支店1つなら集中は出ないことを押さえた</li><li class=\"mm-check\">☐ 支店間取引で、独立なら本店は仕訳なし・支店同士で相手の名前を書き合い、集中なら本店を経由したとみなして仕訳を立てる、と使い分けられる（例題5型）</li><li class=\"mm-check\">☐ 例題6型（商品X・Y、3つのBOX、Bへの未達110、期末内部利益40・60・20＝120、売上総利益2,650）の流れを下書きから再現できる。最難例題であり、本番で捨てる判断もあり得ることを含めて</li><li class=\"mm-check\">☐ 例題7型（本店集中・商品1種類、本店とBが未達110、売上総利益1,700）を下書き（配布PDF）を見ながら再現できる</li><li class=\"mm-check\">☐ Master English：Branch Accounting、Purchases from Head Office、Sales to Branch、Unrealized Inter-branch Profit、In Transit（Goods／Cash in Transit）と、注解11の内部利益消去の文（売上・仕入・期末棚卸高からの控除）を読める</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">有価証券の入口回。保有目的による4分類（売買目的／満期保有目的の債券／子会社・関連会社株式／その他有価証券）を軸に、取得・売却・保有収益の基本処理から、各分類の期末評価（売買目的＝時価評価、満期保有＝償却原価法、その他＝時価＋純資産直入）までを一巡した。減損処理（テキスト第6節）は扱わず、次回に有価証券の続きから入る。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半（約61分）\">前半（約61分）</h4><ul class=\"mm-ul\"><li><strong>冒頭の進路アドバイス</strong>：簿記1級は会計士試験の範囲の6〜7割をカバーするので、目標試験の半年ほど前に受けておくとよい、という話から開始。</li><li><strong>有価証券の取得（第2節）</strong></li><li>取得原価＝購入代価＋付随費用。付随費用（証券会社への購入手数料）は取得原価に含めるのが原則で、別行で「支払手数料」にしてはいけない。株式10,000＋手数料500 →（借）有価証券 10,500／（貸）現金預金 10,500。</li><li>ただし、その他有価証券・満期保有目的では付随費用の取扱いが異なる場合があるため、テキストp.10の確認を講師が指示した。</li><li><strong>認識方法</strong>：約定日基準（原則）と修正受渡日基準（容認）。3/30契約50,000、3/31時価51,000、4/2受渡、4/5支払。</li><li>約定日基準：契約日に有価証券を認識し、決算日に評価益1,000を損益に計上。根拠は、契約締結の段階から時価変動リスクを負うこと。</li><li>修正受渡日基準：決算日には評価差額のみを認識し、本体の認識は受渡日に行う。問題点は、B/Sの有価証券と金庫の現物（受渡前はまだ無い）がずれること。指示がなければ原則の約定日基準。</li><li><strong>贈与</strong>：時価を取得原価とし、受贈益は特別利益。（借）有価証券 13,500／（貸）有価証券受贈益 13,500。</li><li><strong>有価証券の売却（第3節）</strong></li><li>売却原価は移動平均法で算定。20株@1,200＋10株@1,800 → 平均単価@1,400。10株を@2,000で売却 → 売却原価14,000、売却益6,000（営業外収益）。講師は電卓のメモリー機能を使った平均単価の出し方も実演。</li><li><strong>売却手数料</strong>は選択適用：①売却手数料を「支払手数料」で総額表示する方法、②「有価証券売却損益」に含めて純額表示する方法。簿価48,000を50,000で売却・手数料500 → ①売却益2,000と支払手数料500、②売却益1,500。</li><li><strong>保有に伴う収益（第4節）</strong></li><li>配当金領収証を受け取ったら「受取配当金」（営業外収益）。</li><li>社債の利息は「有価証券利息」（営業外収益）。貸付金の「受取利息」と区別する。いずれもPLでは「受取利息及び配当金」として合わせて表示されることが多い。</li><li><strong>期末評価①：売買目的有価証券（第5節1）</strong></li><li>時価評価し、評価差額は当期の損益へ。処理方式は<strong>洗替方式と切放方式（テキスト表記）の選択適用</strong>。</li><li>取得原価10,000 → 前期末時価12,000 → 当期末時価13,000。</li><li>洗替方式：当期は期首に前期の評価益2,000を戻し入れてから当期評価益3,000を計上 → PLへの影響は純額1,000の益。</li><li>切放方式：前期末時価を帳簿価額として引き継ぎ、差額1,000の益のみ計上。</li><li>両方式ともPLへの影響は同じ。前T/Bに有価証券評価損益が残っていれば洗替方式と見分ける。</li><li>当期に売却価額13,000で売却した場合：洗替方式は売却益3,000＋期首戻入の評価損2,000で純額1,000、切放方式は前期末時価12,000を基準に売却益1,000。売却損益と評価損益を合わせたものは「有価証券運用損益」とも呼ばれる。</li><li><strong>期末評価の全体像と子会社・関連会社株式（第5節3）</strong></li><li>4分類の確認：売買目的（株式・社債とも可）／満期保有目的の債券（社債のみ。株式に期間の概念はない）／子会社・関連会社株式（株式のみ。議決権50%超＝子会社＝支配、20%以上＝関連会社＝重要な影響力）／その他有価証券（上の3分類に当てはまらない「崩れ」。例：20%未満の相互保有）。</li><li>子会社・関連会社株式は<strong>時価評価せず取得原価のまま</strong>。B/Sでは投資その他の資産に「関係会社株式」と表示。子会社株式80,000＋関連会社株式60,000＝140,000。問題文の時価（95,000・62,000）はダミーで使わない。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半（約99分）\">後半（約99分）</h4><p class=\"mm-p\">※冒頭約13分は講師の雑談（酒・料理の話）で、講義内容ではない。</p><ul class=\"mm-ul\"><li><strong>期末評価②：満期保有目的の債券と償却原価法（第5節2）</strong></li><li>額面と発行価格（取得原価）の差額は「金利の調整」。問題文には償却原価法を適用する旨の指示がほぼ必ず出る。</li><li>利息は2種類：クーポン利息（額面×利率。発行価格に利率をかけてはいけない）と償却利息。償却原価法は減価償却の逆の発想で、額面より安く買った分を期間にわたって簿価に足し戻していく。</li><li><strong>具体例（テキストp.15〜16）</strong>：額面10,000・発行価格9,400・利率年2%（半年クーポン100）・償還期間2年・実効利子率年5.2%。</li><li>定額法（容認・単利）：差額600÷2年＝年償却300。1年後のB/S価額9,700。PLの有価証券利息＝クーポン100＋100＋償却300＝500。償却は現金ではなく有価証券勘定を増やす（満期に額面として受け取る分だから）。</li><li>利息法（原則・複利）：半年ごとに 9,400×2.6%＝244 → 償却144 → 簿価9,544。次に248 → 償却148 → 9,692。次に252 → 償却152 → 9,844。最終期は差額156で10,000に一致。償却額が少しずつ増えていく（逓増する）のが特徴。1年目のPLは244＋248＝492。</li><li><strong>仕訳のタイミングの違い</strong>：利息法は利払日の期中仕訳でクーポンと償却を両方認識する（決算整理はない）。定額法は期中ではクーポンのみ認識し、償却は決算整理で行う（前T/Bにはクーポン分だけが載る）。</li><li>額面100,000・取得95,000・利率年3%（半年クーポン1,500）・5年・実効利子率年4.1%。</li><li>利息法：95,000×2.05%＝1,948 → 償却448 → 95,448。次は1,957 → 償却457 → 95,905。1年目の有価証券利息は1,948＋1,957＝3,905。</li><li>定額法：年償却1,000（5,000÷5年）。有価証券利息＝1,500＋1,500＋1,000＝4,000、B/S価額96,000。</li><li>利払日と決算日がずれる場合（テキストp.53〜54）：7/1取得・決算3/31・利払6月末と12月末。額面100,000・取得94,000・差額6,000・半年クーポン1,500・4年・実効利子率年4.66%。</li><li>利息法：12/31に有価証券利息2,190（94,000×2.33%）＝クーポン1,500＋償却690。次の半年分は（94,000＋690）×2.33%≒2,206で償却706、その3ヶ月分として償却353を決算整理で計上。</li><li>決算日の未収利息750（クーポン3ヶ月分）は現金ではなく「未収有価証券利息」で認識する。これが通常の利払日処理との唯一の違い。</li><li>結果（利息法）：B/Sの投資有価証券＝94,000＋690＋353＝95,043、PLの有価証券利息＝750＋1,500＋690＋353＝3,293。</li><li>定額法：償却＝6,000÷48ヶ月×9ヶ月＝1,125、B/S価額95,125、PL＝1,125＋1,500＋750＝3,375。</li><li>解き方のコツ：まず利払日ベースで償却額を出し、決算日の位置にスラッシュを入れて月割りする。</li><li><strong>期末評価③：その他有価証券（第5節4）</strong></li><li>時価評価するが、評価差額は損益に入れず純資産の部へ（その他有価証券評価差額金）。金融投資の性質に立ち返り、B/S価額は4分類を通じて次のとおり：売買目的＝時価、関係会社株式＝取得原価、満期保有＝償却原価、その他＝時価。</li><li><strong>全部純資産直入法（原則）</strong>：A社株式 80,000→95,000（+15,000）、B社株式 60,000→56,000（−4,000）。値上がり・値下がりとも評価差額金としてB/Sに計上（PLには入れない）。</li><li><strong>部分純資産直入法（容認・保守主義の発想）</strong>：値上がり分は評価差額金（B/S）へ、値下がり分は評価損としてPLへ。</li><li>翌期の評価は<strong>必ず洗替方式</strong>（売買目的のような切放方式との選択適用ではない）。翌期は取得原価（A 80,000・B 60,000）に戻してから再評価する。</li><li>社債をその他有価証券として保有する場合（満期保有の「崩れ」）：額面100,000・取得95,000・利率年3%・5年・定額法。まず償却原価法で96,000まで処理し（有価証券利息＝1,500＋1,500＋1,000）、そのうえで時価96,200に評価して差額200を全部純資産直入法でB/Sへ。B/S価額は償却原価ではなく時価96,200。</li><li><strong>締め：マスターイングリッシュ</strong>：有価証券まわりの勘定科目・概念18項目の英訳確認（例：売買目的＝Trading Securities、満期保有目的＝Held to Maturity Securities、その他有価証券＝Available for Sale Securities、償却原価法＝Amortized Cost Method、利息法＝Effective Interest Method、定額法＝Straight Line Method）。講師いわく、IFRSでは部分純資産直入法は認められておらず全部のみ。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>取得時の手数料を「支払手数料」の別行にするのはダメ。付随費用は取得原価に含めるのが原則。</li><li>洗替方式で一番多いミスは、期首の戻入（前期の評価損益の振戻し）を忘れること。で繰り返し注意。</li><li>満期保有目的の債券で問題文に時価が与えられていても、それはダミー。満期保有は絶対に時価評価しない。逆に、その他有価証券で時価が与えられたら必ず時価評価する。の前後に繰り返し強調。</li><li>子会社・関連会社株式も時価はダミー。時価評価せず取得原価のまま置く。</li><li>クーポン利息は額面×利率で計算する。発行価格（取得原価）に利率をかけてはいけない。</li><li>償却原価法の指示（「差額は金利の調整と認められる」等）は問題文にほぼ100%出るので、指示の有無をまず確認する。</li><li>その他有価証券の翌期評価は必ず洗替方式。売買目的の「選択適用」と混同しない。</li><li>期ずれ（例題25）の短答では、「流動資産合計」のような聞かれ方をすると未収有価証券利息750を漏らしやすいので注意。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><p class=\"mm-p\">財務会計論（計算）テキスト② 第9章「有価証券Ⅰ（金融商品会計）」に対応。</p><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>講義内容</th><th>テキスト</th></tr></thead><tbody><tr><td>有価証券の分類（4分類）</td><td>第1節</td></tr><tr><td>取得（付随費用・認識方法・贈与）</td><td>第2節（例題1〜3）</td></tr><tr><td>売却（移動平均法・売却手数料）</td><td>第3節（例題4・5）</td></tr><tr><td>保有に伴う収益（受取配当金・有価証券利息）</td><td>第4節（例題6・7）</td></tr><tr><td>期末評価：売買目的（洗替方式・切放方式）</td><td>第5節1（例題8・9）</td></tr><tr><td>期末評価：子会社・関連会社株式</td><td>第5節3（例題11）</td></tr><tr><td>期末評価：満期保有目的の債券（償却原価法）</td><td>第5節2（具体例p.15〜16、例題10、例題25）</td></tr><tr><td>期末評価：その他有価証券（全部・部分純資産直入法、社債の場合）</td><td>第5節4（例題12〜14）</td></tr><tr><td>減損処理</td><td>第6節（今回の講義では未扱い・次回以降）</td></tr></tbody></table></div><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li>[] 例題1：付随費用を取得原価に含める仕訳を、手数料を別行にせず書けるか</li><li>[] 例題2：約定日基準と修正受渡日基準で、決算日をまたぐ場合の仕訳の違いを説明できるか</li><li>[] 例題4：移動平均法で平均単価と売却損益を計算できるか／例題5：売却手数料の2つの処理（選択適用）を使い分けられるか</li><li>[] 例題8・9：洗替方式で期首の戻入を忘れずに処理し、切放方式とのPL影響が一致することを確認できるか</li><li>[] 例題11：子会社・関連会社株式は時価を無視して取得原価で「関係会社株式」と表示できるか</li><li>[] 具体例・例題10：利息法（逓増する償却額）と定額法の計算手順と、仕訳タイミング（利息法＝期中、定額法＝決算整理）の違いを再現できるか</li><li>[] 例題25：利払日と決算日がずれる場合に、利払日ベースで償却を出してから月割りし、未収有価証券利息を計上できるか</li><li>[] 例題12〜14：その他有価証券の全部・部分純資産直入法の違いと、翌期は必ず洗替方式であること、社債の場合は償却原価→時価の2段処理になることを説明できるか</li></ul><hr class=\"mm-hr\"><p class=\"mm-p\">※作成方法：講義MP3の自動文字起こしを、テキスト②第9章の例題・具体例と金額照合のうえ要約。文字起こしで「切り離し方式」とされていた箇所は、テキスト表記の「切放方式」に統一した。利息法の基本例で1年目の有価証券利息は、テキストの内訳（244＋248）に基づき492とした。</p>", "<ul class=\"mm-ul\"><li>出典：CPA会計学院 Web講義（財務会計論・計算 レギュラー講義 第6回、サイト表記「財務第12回（計算第6回）_有価証券②,手形,貸引①」）の公式MP3音声（前半82分＋後半77分）を自動文字起こしし、テキストと照合して要約したもの。</li><li>対応テキスト：財務会計論（計算）テキスト② 第9章Ⅰ・第10章・第12章Ⅰ／Ⅱ。</li><li>前半・後半のファイルは内容の進行どおり（前半＝第9章Ⅰの続き、後半＝第10章・第12章）。</li></ul><h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">前半は第5回の続きとして、第9章Ⅰ「有価証券Ⅰ」の後半4論点（減損処理・株式分割／併合・端数利息・保有目的区分の変更）を扱う。後半は第10章「手形取引」（為替手形・裏書／割引・不渡手形）と第12章「貸倒引当金」（債権の3区分と見積方法、先にⅡを実施し、続いてⅠの基礎：設定・表示・貸倒時の処理）を扱う。第11章「債権債務」は今回まるごとスキップされ、後日扱われる。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）\">前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）</h4><h5 class=\"mm-h4\" data-sec=\"(1) 有価証券の減損処理（第6節、例題15）\">(1) 有価証券の減損処理（第6節、例題15）</h5><ul class=\"mm-ul\"><li>対象は「売買目的以外の、時価のある有価証券」（満期保有目的の債券・子会社株式・関連会社株式・その他有価証券）。売買目的は毎期時価評価して差額を損益にしているため、減損の適用自体がない。</li><li>要件：時価が「著しく下落」（問題上は原則50％以上下落）し、かつ回復する見込みがない<strong>又は不明</strong>の場合に減損する。</li><li>処理：時価をもって貸借対照表価額とし、評価差額は当期の損失（特別損失、「投資有価証券評価損」等）として処理する（切放方式＝翌期首の洗替なし）。全部純資産直入法を採用していても、減損分は評価差額金（純資産）ではなくP/Lに落ちる点が核心。</li><li>例題15（その他有価証券、A社株式）：取得原価80,000円 → 第1期末時価38,000円（52.5％下落・回復見込み不明）→ 減損42,000円を特別損失に計上し、帳簿価額は38,000円に切り下がる。第2期末時価40,000円 → 減損後の帳簿価額38,000円を基準に評価し、差額＋2,000円をその他有価証券評価差額金（純資産）に計上（減損後は、減損後の帳簿価額に基づいて通常の評価を行う。また、減損後は償却原価法を適用しない）。</li></ul><h5 class=\"mm-h4\" data-sec=\"(2) 株式分割・株式併合（第7節、例題16・17）\">(2) 株式分割・株式併合（第7節、例題16・17）</h5><ul class=\"mm-ul\"><li>分割・併合のいずれも<strong>仕訳はなし</strong>。時価総額（＝取得原価総額）は変わらず、株数と1株あたり単価だけが比率で変わる。以後の売却・期末評価は修正後の新単価で行う。</li><li>例題16（分割）：取得6,180,000円（4,000株＠1,545円）→ 1株を1.25株に分割 → 5,000株・修正単価＠1,236円。うち3,000株を＠1,200円（3,600,000円）で売却 → 売却損108,000円（簿価3,708,000円との差）。残り2,000株は期末時価＠1,240円で評価 → 評価益8,000円（（1,240－1,236）×2,000株）。</li><li>例題17（併合）：取得6,400,000円（4,000株＠1,600円）→ 2株を1株に併合 → 2,000株・修正単価＠3,200円。期末時価＠4,000円 → 評価益1,600,000円（（4,000－3,200）×2,000株）。</li></ul><h5 class=\"mm-h4\" data-sec=\"(3) 端数利息（第8節、例題18・19・20）\">(3) 端数利息（第8節、例題18・19・20）</h5><ul class=\"mm-ul\"><li>端数利息とは、前回利払日の翌日から売買日までの利息相当額。売手が保有期間分の利息を受け取れるよう、買手が立替えて支払う調整額であり、<strong>付随費用ではない</strong>（買手の取得原価に含めない）。</li><li><strong>裸相場</strong>＝元本のみの価格、<strong>経過相場（建値相場）</strong>＝端数利息込みの受渡価格。売却損益は裸相場と帳簿価額の差で計算する。</li><li>計算は原則<strong>日割</strong>（1年365日）。問題の指示があれば月割。</li><li>例題18（売手側）：額面2,000,000円・帳簿価額1,940,000円の社債（年利7.3％、利払日6月末・12月末）を7月30日に裸相場1,960,000円で売却。端数利息＝2,000,000×7.3％×30日/365日＝12,000円。仕訳：（借）現金預金1,972,000 （貸）有価証券1,940,000・有価証券売却損益（益）20,000・有価証券利息12,000。</li><li>例題19（買手側）：同じ社債を経過相場1,972,000円で購入。仕訳：（借）有価証券1,960,000・有価証券利息12,000 （貸）現金預金1,972,000。買手側で有価証券利息が<strong>借方</strong>に立つ形が特徴。次の利払日に半年分クーポン73,000円を受け取るため、買手の当期の利息は差引61,000円（保有期間分のみ）になる。</li><li>例題20（償却原価法あり・売買両サイド）：A社が額面3,000,000円の社債を2,880,000円で取得（その他有価証券）。差額120,000円を定額法（償還期間5年）で償却し、保有9か月分18,000円を計上 → 売却時償却原価2,898,000円。12月31日に裸相場2,903,100円で売却：端数利息37,500円（月割3か月分）→ 売却益5,100円、受取総額2,940,600円。買手B社：取得原価は2,903,100円（端数利息37,500円は別建てで借方・有価証券利息）、残存51か月に対する期末までの3か月分の償却5,700円 → 償却原価2,908,800円。期末時価2,910,000円 → 評価差額金1,200円（純資産）。B社のP/Lの有価証券利息は5,700＋37,500＝43,200円。</li></ul><h5 class=\"mm-h4\" data-sec=\"(4) 保有目的区分の変更（第9節、例題21〜25）\">(4) 保有目的区分の変更（第9節、例題21〜25）</h5><ul class=\"mm-ul\"><li>大原則：<strong>振替価格も、差額の会計処理も、「変更前」の区分の評価・科目に準じる</strong>（変更日までは変更前区分として保有していたため）。</li><li><strong>変更後に満期保有目的の債券とすることはできない</strong>（取得時点で満期まで保有する意図と能力がある場合にのみ認められる区分だから）。</li><li>個別パターン（テキストp.44の具体例：取得原価36,000円・変更時時価37,000円）：<ol class=\"mm-ol\"><li>売買目的 → その他：時価37,000円で振替、差額1,000円は有価証券評価損益（P/L）。</li><li>売買目的 → 子会社株式等（株式の場合）：時価で振替、差額はP/L。</li><li>満期保有目的 → 売買目的／その他：変更直前まで償却原価法を適用したうえで、<strong>帳簿価額（償却原価）で振替</strong>、差額は出ない。</li><li>子会社・関連会社株式 → 売買目的／その他：取得原価のまま振替、差額なし。なお、債券を子会社・関連会社株式の区分へ変更することはできない（株式しかなれない）。</li></ol></li><li>例外：<ol class=\"mm-ol\"><li>その他 → 売買目的：振替価格は時価だが、差額は評価差額金（純資産）ではなく<strong>P/L</strong>（「投資有価証券評価損益」）に計上する。頻繁な売買の結果として生じた変更であり、差額は売買損益的な性質を持つため（変更後の区分に従う例外）。</li><li>その他 → 子会社・関連会社株式：買い増しによる変更は資本取引の性質を持つため、P/Lを出さないよう<strong>帳簿価額（取得原価）で振替</strong>、差額なし。</li><li>例外の例外：6でも、<strong>部分純資産直入法を採用し、かつ前期末に評価損（投資有価証券評価損益）を計上していた</strong>場合に限り、<strong>前期末の時価で振替</strong>する。前期の評価損は期首の洗替で戻入益としてP/Lに戻るため、振替時に同額の評価損をP/Lに出して相殺し、P/Lへの影響をゼロにする仕組み。前期末が評価益だった場合は6に戻る（戻入損は消す必要がない）。</li></ol></li><li>罰則規定：満期保有目的の債券の一部を変更・償還前に売却した場合は、残りのすべての満期保有目的の債券についても変更があったものとみなし、売買目的又はその他にしなければならない。</li><li>例題21（売買→その他）：取得35,000円 → 変更時時価36,000円で振替（差額1,000円はP/L）→ 期末時価38,000円 → その他有価証券として評価差額金2,000円（純資産）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半（第10章 手形取引 → 第12章 貸倒引当金）\">後半（第10章 手形取引 → 第12章 貸倒引当金）</h4><h5 class=\"mm-h4\" data-sec=\"(5) 為替手形（第10章 第1節、p.5の三角形の図）\">(5) 為替手形（第10章 第1節、p.5の三角形の図）</h5><ul class=\"mm-ul\"><li>三者：<strong>振出人</strong>（A社）・<strong>名宛人＝支払人</strong>（C社）・<strong>指図人＝受取人</strong>（B社）。振出人は、自分の売掛金（対C社）と買掛金（対B社）を相殺するだけの仕訳で、キャッシュは動かない。名宛人は買掛金を支払手形に、指図人は売掛金を受取手形に振り替える。</li><li>約束手形との違い：約束手形は振出人自身が支払人であり、指図人という概念がない。</li></ul><h5 class=\"mm-h4\" data-sec=\"(6) 手形の転売：裏書譲渡と割引（例題2・3）\">(6) 手形の転売：裏書譲渡と割引（例題2・3）</h5><ul class=\"mm-ul\"><li>裏書譲渡（例題2）：A社から受け取った受取手形5,000円を、B社への買掛金5,000円の支払いに裏書譲渡 →（借）買掛金5,000 （貸）受取手形5,000。満期日に決済されても仕訳なし。</li><li>割引（例題3）：額面2,000円の手形を銀行で割り引き、割引料50円を差し引かれて1,950円が当座預金に入金 →（借）当座預金1,950・手形売却損50 （貸）受取手形2,000。満期日に決済されても仕訳なし。</li><li>例題4：自分が振り出した約束手形が裏書で回って自分の元に戻ってきたら、受取手形にはせず<strong>支払手形を借方で消す</strong> →（借）支払手形10,000 （貸）売掛金10,000（第1回の自己振出小切手と同じ考え方）。</li></ul><h5 class=\"mm-h4\" data-sec=\"(7) 営業外の手形・金融手形（例題6・7）\">(7) 営業外の手形・金融手形（例題6・7）</h5><ul class=\"mm-ul\"><li>本業以外の取引の手形は「営業外受取手形」「営業外支払手形」の科目を使う（例題6：土地の売却代金65,000円 → 営業外受取手形（帳簿価額55,000円との差10,000円は土地売却益）；車両の購入代金35,000円 → 営業外支払手形）。本業の受取手形・支払手形は正常営業循環基準で常に流動だが、営業外のものは<strong>ワンイヤールール</strong>が適用され、満期まで1年超なら固定に表示される。</li><li>金融手形（例題7）：借用証書の代わりに手形を用いる金銭貸借（手形貸付金・手形借入金30,000円）。証書作成が不要で譲渡しやすいのがメリット。営業外の性格を持つためワンイヤールールが適用される。</li></ul><h5 class=\"mm-h4\" data-sec=\"(8) 手形の不渡り（第10章 第2節、例題8・9・10）\">(8) 手形の不渡り（第10章 第2節、例題8・9・10）</h5><ul class=\"mm-ul\"><li>裏書・割引後に支払人が不渡りを出すと、譲渡先（裏書先・割引銀行）から立替払いを求められる（遡求の関係）。立て替えた金額は直ちに損失にせず、<strong>「不渡手形」として資産に計上</strong>し、回収できれば消去、回収不能なら貸倒損失へ振り替える。</li><li>例題8（自分が保有する手形の不渡り）：商品5,000円の約束手形が不渡り。負担した支払拒絶証書作成費用200円も不渡手形に上乗せ → 不渡手形5,200円。</li><li>例題9（裏書後の不渡り）：買戻し5,000円を支払って不渡手形に計上 → 後日、振出人から手形代金5,000円＋延滞利息100円＝5,100円を回収（差額は受取利息）。</li><li>例題10（割引後の不渡り）：銀行へ買戻し2,000円を支払って不渡手形に計上 → 回収できず貸倒損失2,000円（引当金は設定されていない前提）。</li></ul><h5 class=\"mm-h4\" data-sec=\"(9) 債権の3区分と貸倒見積高の算定（第12章Ⅱ、講義ではⅠより先に実施）\">(9) 債権の3区分と貸倒見積高の算定（第12章Ⅱ、講義ではⅠより先に実施）</h5><ul class=\"mm-ul\"><li><strong>一般債権</strong>：貸倒実績率法。過去の実績率を期末債権残高に掛ける（実績がなければ0％もありうる）。</li><li><strong>貸倒懸念債権</strong>：財務内容評価法＝（債権額 － 担保の処分見込額等）× 回収不能見込率。ほかにキャッシュ・フロー見積法があるが、今回は扱わない（テキスト例題4は後日）。<ul class=\"mm-ul\"><li>例題3：貸付金300,000円、担保（土地）の<strong>当期末時価</strong>100,000円（貸付時の時価80,000円ではない）、設定率40％ →（300,000－100,000）×40％＝80,000円。</li></ul></li><li><strong>破産更生債権等</strong>：財務内容評価法により、（債権額 － 担保の処分見込額等）の<strong>全額（100％）</strong>を引き当てる。あわせて勘定科目を「破産更生債権等」に振り替え、B/Sは原則<strong>固定資産（投資その他の資産）</strong>に表示する。<ul class=\"mm-ul\"><li>例題5：貸付金300,000円 → 破産更生債権等300,000円に振替、（300,000－担保の当期末時価100,000）＝200,000円を全額引当。</li></ul></li><li>懸念債権と破産更生債権等の違いは2点：①率を掛ける（期待値）か100％か、②科目振替と流動→固定の表示変更を行うか否か。</li><li>総合問題（例題6）：一般債権（売掛金70,000円＋貸付金120,000円＝190,000円）×3％＝5,700円から、既設定の貸倒引当金残高1,000円（すべて一般債権に対するもの）を差し引いた<strong>繰入額4,700円</strong>（差額補充法）。貸倒懸念債権：売掛金30,000円×50％＝15,000円。破産更生債権等：貸付金80,000円 － 保証による回収見込額10,000円＝70,000円全額。貸倒実績率を自分で算定する例題1・2は後日扱う。</li></ul><h5 class=\"mm-h4\" data-sec=\"(10) 貸倒引当金の基礎（第12章Ⅰ）\">(10) 貸倒引当金の基礎（第12章Ⅰ）</h5><ul class=\"mm-ul\"><li>設定は差額補充法がベース：期末に必要額を見積り、前T/Bの既設定残高を差し引いた差額だけを繰り入れる（既設定残高を引くことを忘れない）。</li><li>B/S表示：原則として各債権から個別に控除して表示する（棚卸資産の評価損の表示と同じ考え方。例外として一括控除表示や注記も認められる）。</li><li>P/L表示の区分：繰入額は、<strong>営業債権（売掛金）に対する分は販売費及び一般管理費</strong>、<strong>営業外債権（貸付金）に対する分は営業外費用</strong>。<ul class=\"mm-ul\"><li>例題2：売掛金100,000円×2％＝2,000円 → 販管費；貸付金200,000円×3％＝6,000円 → 営業外費用。</li><li>例題3：合算で3％と与えられたら、繰入総額（100,000＋200,000）×3％＝9,000円を元本比1：2で按分 → 販管費3,000円・営業外費用6,000円。</li></ul></li><li>設定対象は相殺後の純額（第2節、例題4）：同一相手先に債権と債務が両方ある場合、設定対象は差引後の金額。A社：売掛金100,000円－買掛金30,000円＝70,000円が対象。債権20,000円・債務30,000円なら対象は0（マイナスにはしない）。相手先が異なる債権・債務は相殺できない。</li><li>貸倒時の処理（第3節、例題5〜8）— 時系列の4パターン：<ol class=\"mm-ol\"><li>例題5：当期に発生した売掛金1,000円が当期中に貸倒れ → 引当金はまだ設定されていないので取り崩せず、（借）貸倒損失1,000 （貸）売掛金1,000。</li><li>例題6：前期に発生した売掛金2,000円が当期に貸倒れ → 前期末に設定済みの引当金を取り崩す。引当金残高3,000円なら全額取崩しのみ。残高1,000円しかなければ、取崩し1,000円＋不足分1,000円は貸倒損失。</li><li>例題7：前期に貸倒処理した債権が当期に回収できた → 償却債権取立益（利益）として処理する（前期の仕訳は決算をまたぐため取り消せない）。</li><li>例題8：当期に貸倒処理した債権が当期中に回収できた → 貸倒時の仕訳そのものを取り消す（逆仕訳）。</li></ol></li><li>講義の最後には、今回の範囲の勘定科目・概念の英語表現（受取手形＝Notes receivable、売掛金＝Accounts receivable、不渡手形＝Dishonored note、株式分割＝Stock split 等）のコーナーがあった。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li><strong>減損は「回復見込みが不明」でも必要</strong>：見込みが「ある」場合だけが例外で、不明なら減損する、という線引きを強調。</li><li><strong>端数利息は、問題文が裸相場か経過相場かで売却損益が変わる</strong>：どちらで与えられているかを必ず確認すること。また、慣れるまでは下書きだけで済ませず、きちんと仕訳まで切ること。</li><li><strong>区分変更はp.44〜45のサマリー表が理解できれば例題21〜25は解ける</strong>：大原則（変更前に準じる）と2つの例外（その他→売買目的、その他→子会社株式等）、さらにその例外の例外（部分純資産直入法＋前期末評価損のときだけ前期末時価）の整理が山場。</li><li><strong>為替手形は三角形の図の位置を固定して書く</strong>（上＝振出人、右＝名宛人、左＝指図人）。位置さえ固定すれば各当事者の仕訳を間違えない。</li><li><strong>不渡りで立て替えた金額は、すぐに損失にしない</strong>：まず不渡手形として資産に立て、回収の可否が決まってから処理する。</li><li><strong>貸倒引当金は差額補充法</strong>：既設定残高を差し引くことを忘れないこと。繰入額のP/L区分（営業債権分は販管費、営業外債権分は営業外費用）の使い分けも含む。</li><li><strong>第12章Ⅰの例題5〜8は貸倒れの時系列パターンを1つにまとめたもの</strong>：テキストp.8下のまとめで押さえておくよう指示があった。</li><li><strong>今回扱わなかった範囲の明示</strong>：第11章はまるごと後回し。第12章Ⅱの実績率算定（例題1・2）とキャッシュ・フロー見積法（例題4）も後日。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所（財務会計論（計算）テキスト②）\">4. テキスト対応箇所（財務会計論（計算）テキスト②）</h3><div class=\"mm-tablewrap\"><table class=\"mm-table\"><thead><tr><th>講義パート</th><th>テキスト箇所</th></tr></thead><tbody><tr><td>前半(1) 減損処理</td><td>第9章Ⅰ 第6節「減損処理（時価のある有価証券）」（⑨Ⅰ-28〜）</td></tr><tr><td>前半(2) 株式分割・株式併合</td><td>第9章Ⅰ 第7節「株式分割及び株式併合」（⑨Ⅰ-31〜）</td></tr><tr><td>前半(3) 端数利息</td><td>第9章Ⅰ 第8節「端数利息」（⑨Ⅰ-35〜）</td></tr><tr><td>前半(4) 保有目的区分の変更</td><td>第9章Ⅰ 第9節「保有目的区分の変更」（⑨Ⅰ-43〜、サマリー表と具体例は⑨Ⅰ-44〜45）</td></tr><tr><td>後半(5)〜(7) 為替手形・裏書／割引・営業外手形</td><td>第10章 第1節「手形」（⑩-1〜）</td></tr><tr><td>後半(8) 手形の不渡り</td><td>第10章 第2節「手形の不渡り」（⑩-9〜）</td></tr><tr><td>後半(9) 債権の3区分と見積高の算定</td><td>第12章Ⅱ 第1節「貸倒見積高の算定」（⑫Ⅱ-1〜）</td></tr><tr><td>後半(10) 貸倒引当金の基礎</td><td>第12章Ⅰ 第1節「貸倒引当金」（⑫Ⅰ-1〜）、第2節「同一企業に対して債権と債務を有している場合」（⑫Ⅰ-5〜）、第3節「貸倒時の処理等」（⑫Ⅰ-7〜）</td></tr><tr><td>（今回スキップ）</td><td>第11章「債権債務」（電子記録債権・金融資産の譲渡・現先取引・ゴルフ会員権）、第9章Ⅱ「有価証券Ⅱ」、第9章Ⅰ 第10節「償却原価法（利払日と決算日が異なる場合）」</td></tr></tbody></table></div><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 減損処理：全部純資産直入法でも減損分はP/L（特別損失）に落ち、切離法（切放方式）で翌期の洗替がないこと、減損後の帳簿価額を基準に翌期の評価を行うことを例題15の数字（80,000→38,000→40,000）で追えるか。</li><li class=\"mm-check\">☐ 株式分割・併合：仕訳なし・総額不変・単価のみ修正、という処理と、修正単価での売却・期末評価（例題16：＠1,236円、例題17：＠3,200円）を計算できるか。</li><li class=\"mm-check\">☐ 端数利息：裸相場と経過相場の見分け、売手側・買手側の仕訳（買手は有価証券利息が借方）、償却原価法と組み合わさった例題20を通しで処理できるか。</li><li class=\"mm-check\">☐ 保有目的区分の変更：大原則（変更前の科目・評価に準じる）と、例外2つ（その他→売買目的は差額P/L、その他→子会社株式等は簿価振替）、例外の例外（部分純資産直入法＋前期末評価損なら前期末時価）の6パターン＋αを表で再現できるか。「満期保有目的への変更は不可」もセットで。</li><li class=\"mm-check\">☐ 為替手形：三角形の図（振出人・名宛人・指図人）を描いて、三者それぞれの仕訳を書けるか。裏書・割引の仕訳と「決済時は仕訳なし」も含む。</li><li class=\"mm-check\">☐ 不渡手形：不渡手形への振替（拒絶証書作成費用も上乗せ）、買戻し、回収時・回収不能時の処理を例題8・9・10で追えるか。</li><li class=\"mm-check\">☐ 貸倒見積高：債権3区分 × 見積方法（一般＝実績率法、懸念＝財務内容評価法、破産更生＝回収見込額控除後の全額）の対応と、破産更生債権等の科目振替・固定資産表示を言えるか。担保は当期末時価で評価する点も含む。</li><li class=\"mm-check\">☐ 貸倒引当金の基礎：差額補充法の計算（例題6の繰入額4,700円の出し方）、繰入額のP/L区分（販管費／営業外費用、合算率は元本比で按分）、同一相手先との相殺（下限0)、貸倒時の4パターン（例題5〜8）を区別できるか。</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">前半は新リース会計の借手処理の基本（第14章Ⅰ）。割引現在価値の考え方から入り、リース開始日に使用権資産とリース負債を両建てで認識し、その後は「負債＝利息法の階段下書き」「資産＝定額償却」という2本の処理を並行させる型を、例題1〜6で固めた。後半は第15章で、研究開発費は発生時費用処理が原則であること、ソフトウェアは目的別（市場販売目的／自社利用目的）に資産計上の可否と償却方法が決まることを扱った。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半：リース会計Ⅰ（第14章Ⅰ）\">前半：リース会計Ⅰ（第14章Ⅰ）</h4><p class=\"mm-p mm-lead\"><strong>導入：貨幣の時間価値と割引現在価値</strong></p><ul class=\"mm-ul\"><li>将来キャッシュを割引率で割り引いた現在価値（Present Value）が「ものの理論値」になる。</li><li>数値例：毎年24,000円を4年間受け取る権利、割引率3％ → 24,000÷1.03 ＋ 24,000÷1.03² ＋ 24,000÷1.03³ ＋ 24,000÷1.03⁴ ＝ 89,210円。電卓はGT（グランドトータル）ボタンで一気に合計する。</li><li>現価係数：1÷(1＋r)ⁿ の値（3％なら1年0.9709、2年0.9426、3年0.9151、4年0.8885）。年金現価係数は現価係数の累積（3％・4年＝3.7171）で、毎期同額のキャッシュなら「年額×年金現価係数」で現在価値が一発で出る。</li><li>両方の係数が与えられ答えがずれる場合は、年金現価係数を優先する（四捨五入の回数が少なく正確なため）。年金現価係数を使う場合は手順が逆になる：まず各期末残高を係数で先に確定し、差額から元本返済額、最後に支払利息を差額で出す。</li></ul><p class=\"mm-p mm-lead\"><strong>リース開始日の処理（例題1）</strong></p><ul class=\"mm-ul\"><li>借手は開始日に（借）使用権資産／（貸）リース負債 を同額計上する、資産・負債両建ての仕訳。</li><li>金額は負債側から決める。リース負債は契約で決まったリース料総額の割引現在価値で直接算定できるが、使用権資産の価値は直接算定できないため、リース負債をベースに推定する。</li><li>割引率の優先順位：①貸手の計算利子率（知り得る場合に優先）→ ②借手の追加借入利子率（通常はこちら。貸手は自社の儲け率を教えてくれないため）。</li><li>例題1：月額2,000円×12＝年24,000円、リース期間4年、追加借入利子率3％ → リース負債＝使用権資産＝89,210円。</li></ul><p class=\"mm-p mm-lead\"><strong>負債側の処理：階段状の紙下書き（利息法）</strong></p><ul class=\"mm-ul\"><li>毎期：支払利息 ＝ 期首リース負債残高 × 割引率。リース料 － 支払利息 ＝ 元本返済額。残高を階段状に減らしていく下書きが講師推奨の型。</li><li>例題1の推移：89,210 →（利息2,676・元本21,324）→ 67,886 →（利息2,037・元本21,963）→ 45,923 →（利息1,378・元本22,622）→ 23,301 →（最終年は残高23,301を全額元本とし、利息は差額699）→ 0。最終年は残高×利率で計算すると四捨五入でずれることがあるため、利息を差額で出す。</li><li>資産側：使用権資産は定額法で償却。例題1は所有権移転条項なしなのでリース期間4年・残存ゼロ：89,210÷4 ＝ 22,303円/年。</li><li>1年目の費用合計 ＝ 支払利息2,676 ＋ 減価償却費22,303 ＝ 24,979円。使用権資産の期末簿価 ＝ 89,210 － 22,303 ＝ 66,907円。</li><li>BS表示：当期末残高67,886のうち、1年以内に返済される元本21,963円が流動負債、45,923円が固定負債。流動・固定の区分も階段下書きから読み取れる。</li></ul><p class=\"mm-p mm-lead\"><strong>例題2：開始日キャッシュと所有権移転条項</strong></p><ul class=\"mm-ul\"><li>開始日までに払う頭金・据付費用等は使用権資産に上乗せし、リース・インセンティブ（貸手負担分）は控除する：リース負債89,210 ＋ 頭金5,500 ＋ 据付費用5,000 － インセンティブ1,500（据付費用の30％）＝ 使用権資産98,210円。負債側の下書きは例題1と同一。</li><li>所有権移転条項がある場合、使用権資産は「自分の資産と同じもの」として扱う：償却はリース期間ではなく経済的耐用年数（例題2は5年）で行い、残存価額も問題の指示に従う（例題2は定額法・残存ゼロ）。移転条項なしの場合はリース期間・残存ゼロ（特許権のような無形資産の感覚）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：割安購入選択権</strong></p><ul class=\"mm-ul\"><li>行使が合理的に確実な割安購入選択権の行使価額は、最終年のリース料に上乗せして現在価値を計算する：24,000円×3年分 ＋（24,000＋9,600）円の4年目割引 → リース負債＝使用権資産＝97,740円。</li><li>階段下書き：97,740 →（利息2,932・元本21,068）→ 76,672 →（利息2,300・元本21,700）→ 54,972 →（利息1,649・元本22,351）→ 32,621 → 最終年はリース料24,000のうち元本23,021・利息979を返済し、残った9,600円のリース負債はオプション行使時に9,600円を支払って消滅させる。</li><li>償却：自分のものになる資産なので経済的耐用年数6年・残存価額10％（問題の指示）で定額償却する。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：残価保証</strong></p><ul class=\"mm-ul\"><li>残価保証とは、リース終了時に原資産の価値が保証価額を下回れば借手が差額を現金で補填する条項。借手による支払見込額を最終年のキャッシュに含めて現在価値を計算する。</li><li>例題4：保証価額18,000円に対し支払見込額9,600円 → 最終年は24,000＋9,600＝33,600円となり、数値は例題3と同一（PV 97,740円、下書きも同じ）。</li><li>所有権は移転しない前提なので、償却はリース期間4年・残存ゼロ。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：半年払い</strong></p><ul class=\"mm-ul\"><li>支払間隔に合わせて期間と利率を読み替える：月額3,600円×6か月＝21,600円を半年ごとに6回（リース期間3年）、年率8％ → 半年4％。</li><li>PV ＝ 21,600円を4％で6回割り引いた合計 113,230円。階段は半年ごとに6段減る。</li><li>BS表示（1年経過時点、残高78,405円）：1年以内の元本返済額 18,464＋19,202 ＝ 37,666円が流動負債、40,739円が固定負債。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：前払い</strong></p><ul class=\"mm-ul\"><li>契約時に即払う1回目は割り引かない：年80,400円（月額6,700円×12）×4年、3％ → PV ＝ 80,400 ＋ 80,400÷1.03 ＋ 80,400÷1.03² ＋ 80,400÷1.03³ ＝ 307,820円。</li><li>開始日に払う80,400円は全額元本（借りた当日に返す分に利息は付かない）→ 残高227,420円。翌年4月1日の支払80,400円は利息6,823（227,420×3％）＋元本73,577に分解され、残高は153,843円になる。</li><li>当期末（×2年3月31日）の表示：リース負債は流動73,577円・固定153,843円。これに加え、当期に発生したが翌日（4月1日）に払う利息6,823円が未払利息として流動負債に立つ。「流動負債合計」を問われたらこの未払利息を足し忘れないこと。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半：研究開発費・ソフトウェア（第15章）\">後半：研究開発費・ソフトウェア（第15章）</h4><p class=\"mm-p\">※後半ファイルは講師の都合で別日に収録されたもの（講義冒頭で明言）。内容の連続性に問題はない。</p><p class=\"mm-p mm-lead\"><strong>研究開発費（第1節）</strong></p><ul class=\"mm-ul\"><li>「研究」と「開発」の区別がすべての出発点（在理の繰延資産で学んだ話と全く同じ）。研究は新製品・新技術のような新しい知識の探求で、将来の売上がまだ見込めない（雲を掴むような話）。売上と対応させることができないので、研究開発費は発生時に一発で費用処理し、資産計上はできない。</li><li>開発は、既存製品のアレンジ、新経営組織の採用、資源の開発、市場の開拓など、将来の売上が見えている段階のもの。原則は費用処理だが、繰延資産（開発費）として資産計上し、5年で償却して売上と対応させることが容認される。なお「新技術の採用」は、ゼロから使う場合は研究開発費、既にある技術をそのまま使う場合は開発費に分かれる。</li><li>研究開発費の中身は、研究にかかった材料費＋労務費＋経費の総称。研究開発費の総額は注記事項になる（企業の将来を占う重要情報として投資家に示すため）。表示は通常は販管費だが、製造現場で研究開発活動が行われる場合は当期製造費用への算入も容認される。</li><li>他の目的に使用できない固定資産（例題1）：研究にしか使えない機械は資産ではない。例題1では機械装置8,000円（他の目的に使用不可）＋原材料3,000円＋人件費5,000円の全額16,000円が研究開発費になる。講師の実務談でも、研究専用に買った車両を資産計上していた会社に、費用処理へ修正してもらったことがあるという。</li><li>転用できる固定資産（例題2）：研究終了後に他の目的へ転用できる備品は資産計上する。備品60,000円（耐用年数5年・残存ゼロ・定額法）は資産計上し、取得時の研究開発費は原材料20,000円＋人件費20,000円＝40,000円。研究に使っている期間は、減価償却費ではなく研究開発費として処理する（決算整理で60,000÷5年＝12,000円を研究開発費に振り替える）。研究が終われば通常の減価償却費に戻る。</li><li>市場の開拓のための特別な支出（例題1(2)の10,000円）：プロジェクト性の支出で売上が近いため開発費の話になる。原則は費用処理で、繰延資産として計上するかどうかは問題の指示に従う（例題では計上の指示がないため費用処理）。</li></ul><p class=\"mm-p mm-lead\"><strong>ソフトウェア（第2節）</strong></p><ul class=\"mm-ul\"><li>ソフトウェアは制作目的で分類し、処理が決まる。研究開発目的（研究専用の分析ソフト等）は研究開発費として発生時費用処理。受注制作目的（オーダーメイド）は工事契約に準じて処理する（詳しくは収益認識の単元で扱うため今回は概要のみ）。今回の本題は市場販売目的と自社利用目的。判断の軸は一貫して「将来の売上（収益）と対応するかどうか」。</li><li>研究開発目的以外のソフトウェアの制作費でも、研究開発に該当する部分は研究開発費として処理する。</li></ul><p class=\"mm-p mm-lead\"><strong>市場販売目的のソフトウェア：制作費の分類（例題3）</strong></p><ul class=\"mm-ul\"><li>ゲームソフトを例に時系列で整理する。最初に製品化された製品マスターが完成するまでの制作費は研究開発費（まだ売上が遠い研究段階。試作品の制作費など）。</li><li>製品マスター完成後の改良・強化に要した費用は、ソフトウェアとして資産計上する（無形固定資産。売上が見えてきた段階の支出だから）。</li><li>製品マスターの著しい改良（大幅な作り直し）に要した費用は研究開発費に戻る（再び研究段階の話になるから）。</li><li>機能維持に要した費用（バグ取り、ウィルス防止等の修繕・維持・保全）は発生時の費用（維持費）として処理する。研究開発費ではないので注記の対象にもならない。同じ費用でも、注記する研究開発費か、注記しない維持費かは全然違う、と講師が強調した。</li><li>販売過程での複写・パッケージ等の原価は製造原価として処理し、売れれば売上原価に、期末に残れば棚卸資産になる。</li><li>例題3：製品マスター完成までの制作費10,000円→研究開発費、操作性の向上等のための費用3,000円→資産計上、機能の大幅な改良7,000円→研究開発費、バグ取り等2,000円→維持費。よって無形固定資産として計上される金額は3,000円、費用の合計額は19,000円（うち研究開発費は17,000円）。</li></ul><p class=\"mm-p mm-lead\"><strong>市場販売目的のソフトウェア：償却（例題4〜6）</strong></p><ul class=\"mm-ul\"><li>資産計上したソフトウェアの償却期間は原則3年以内。毎期の償却額は、①見込販売数量（または見込販売収益）に基づく額＝前期末の未償却残高×（当期の実績÷当期首における見込総量）と、②均等配分額＝前期末の未償却残高÷残存有効期間、のうち大きい方。均等配分額が下限になるのは、売れなかったからといって償却ゼロでは粉飾的になるためで、基準の文言は「毎期の償却額は均等配分額を下回ってはならない」。覚え方の型は「期首分の実」（分母は期首時点の見込み、分子は当期の実績）。</li><li>仕訳は（借）ソフトウェア償却／（貸）ソフトウェアと直接減額する（無形固定資産なので償却累計額は使わない）。PLの表示は売上原価（売上と個別的に対応するため）。</li><li>例題4（取得原価300,000円・3年・見込販売数量は合計2,000個＝×1年度900個、×2年度400個、×3年度700個）：問1（数量ベース）×1年度は300,000×900/2,000＝135,000円（均等100,000円より大）で残高165,000円。×2年度は数量ベース165,000×400/1,100＝60,000円＜均等82,500円なので82,500円で残高82,500円。×3年度は残高全額82,500円。</li><li>例題4・問2（収益ベース。見込販売収益は×1年度225,000円、×2年度88,000円、×3年度140,000円、合計453,000円）：×1年度は300,000×225,000/453,000＝149,007円で残高150,993円。×2年度は収益ベース150,993×88,000/228,000＝58,278円＜均等75,497円なので75,497円で残高75,496円。×3年度は残高全額75,496円。</li><li>見積変更の扱い（例題5）：当期首（前期末）に変更した場合は、当期から変更後の見込みを分母に使う。問1は×1年度末に見直して残りの見込が900個（×2年度300個・×3年度600個）になったケースで、×2年度の数量ベースは165,000×300/900＝55,000円＜均等82,500円となり償却額は82,500円。当期末に変更した場合は当期の計算に影響しない。問2は×2年度末の見直しなので、×2年度は変更前の分母1,100個のままで、165,000×300/1,100＝45,000円＜均等82,500円となり償却額は82,500円。減価償却の耐用年数変更（期首変更なら当期から反映、期末変更なら翌期から）と同じ考え方。</li><li>各期末の未償却残高と翌期以降の見込販売収益の比較（例題6）：通常の償却をした後の未償却残高が翌期以降の見込販売収益を上回っていたら、超過額を当期に一時の費用又は損失として前倒しで落とす（商品評価損と同じ発想）。取得原価120,000円・見込数量合計2,000個の例では、×1年度は数量ベース120,000×800/2,000＝48,000円（均等40,000円より大）で残高72,000円。×1年度末の見直しで残りの見込が900個に変わり、×2年度は72,000×600/900＝48,000円（均等36,000円より大）で残高24,000円。ところが×3年度の見込販売収益は21,000円しかないため、超過した3,000円を追加で償却する。×2年度のソフトウェア償却は合計51,000円、×3年度は21,000円になる。</li></ul><p class=\"mm-p mm-lead\"><strong>自社利用目的のソフトウェア（例題7・8）</strong></p><ul class=\"mm-ul\"><li>将来の収益獲得または費用削減が確実であると認められる場合に、無形固定資産として資産計上しなければならない（会計ソフトによる人件費の削減、ネット予約システムによる集客など）。確実でなければ取得時に費用処理する、オール・オア・ナッシングの判断になる。</li><li>償却は原則5年以内の定額法。PLの表示は販管費（売上と1対1で対応するのではなく期間的対応だから。市場販売目的の売上原価表示と対比）。市場販売目的の3年より長めなのも対比ポイント。</li><li>導入費用の扱い（例題7）：購入したソフトウェアを使うために不可欠な設定作業費や自社仕様への付随的な修正作業費は、有形固定資産の付随費用と同様に取得価額に含める。一方、旧システムのデータをコンバートするための費用や、操作をトレーニングするための費用は不可欠とはいえないので、発生した事業年度の費用とする。例題7では購入代価116,000円＋設定作業費4,000円＝資産計上額120,000円（データコンバート費用3,000円とトレーニング費用2,000円は費用）。</li><li>残存利用可能期間の見直し（例題8）：取得価額120,000円・当初5年・定額法で、×1年度の償却額は24,000円、残高は96,000円。問1（×1年度末に見直し、×2年度を含めた残存期間が3年と判明＝×2年度の期首変更にあたる）では、×2年度から変更後の期間で割り、96,000÷3年＝32,000円。問2（×2年度末に見直し＝期末変更）では、×2年度は変更前の残存期間4年のままで、96,000÷4年＝24,000円（影響は翌期以降）。市場販売目的の見積変更と全く同じ期首・期末の区別が効く。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><p class=\"mm-p mm-lead\"><strong>前半（リース）</strong></p><ul class=\"mm-ul\"><li>金額は負債側から決めるのが大原則で、講義中に何度も繰り返された。リース負債は契約書のリース料から割引現在価値で直接算定できるが、使用権資産の価値は直接算定できない（目に見えない権利だから）ため、負債をベースに推定するしかない。</li><li>所有権移転条項の有無は問題文で必ず確認すること。見落とすと償却期間・残存価額を誤り、減価償却費を間違える。</li><li>割安購入選択権と残価保証は、どちらも最終年のキャッシュに上乗せ（例題3・4とも9,600円）して現在価値を出すのを忘れないこと。最終年の階段下書きは、残った負債を行使価額の支払いで消すなど通常と違う形になる点も注意。</li><li>前払い（例題6）は今回初めて出てきた論点で、開始日に払う1回目は割り引かない。また期末時点で翌日に支払う利息相当額6,823円が未払利息として流動負債に立つため、「流動負債合計」を問われたらこれを足し忘れる人が多いと警告された。</li><li>計算は電卓のグランドトータル（GT）を必ず使うこと（スピードが全然違う）。現価係数と年金現価係数の両方が与えられたら年金現価係数を優先する（前半の項参照）。</li></ul><p class=\"mm-p mm-lead\"><strong>後半（研究開発費・ソフトウェア）</strong></p><ul class=\"mm-ul\"><li>市場販売目的のソフトウェアの方が、自社利用目的より出題可能性が高い。論点が多く、特に例題3の分類で資産計上額が決まらないと、その後の3年償却の下書きに持ち込めない。</li><li>機能維持費は研究開発費ではない。同じPLの費用でも、注記される研究開発費と注記されない維持費では扱いが全然違う。</li><li>償却額は「大きい方」と丸暗記するのではなく、「毎期の償却額は均等配分額を下回ってはならない」という基準の文言で押さえること。下書きでは割合の形（○分の○）まで書いておくと、計算すべき方だけ電卓を叩けて速くなる。</li><li>見積変更は「期首分の実」がすべて。期首変更なら当期の分母から変更後の見込み、期末変更は当期に影響なし（市場販売目的・自社利用目的のどちらでも同じ）。</li><li>例題6の超過額3,000円の前倒しは、問題文に指示がなくても自分で気づいて処理する論点で、本試験で狙われる。各期末に「未償却残高と翌期以降の見込販売収益を比べる癖」をつけるよう強く言われた。なお、この3,000円部分のPL区分（営業外費用か特別損失か）には規定がなく、問われるのはソフトウェア償却の合計51,000円の方だという。</li><li>後半全体を貫く姿勢として、丸暗記ではなく「将来の売上（収益）と対応するかどうか」で資産計上・費用処理・維持費を判断すること。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>前半：『財務会計論(計算)_テキスト_3_2027-2028_訂正反映版』第14章Ⅰ「リース会計Ⅰ」。第1節「リースの概略」（⑭Ⅰ－1〜）、第2節「借手側の会計処理(基本)」が今回の範囲で、例題1〜6は同章の例題に対応する。</li><li>後半：同テキスト第15章「研究開発費・ソフトウェア」。第1節「研究開発費」は⑮－1〜2（例題1・2）。第2節「ソフトウェア」は⑮－3〜18で、内訳は次のとおり。ソフトウェアの分類と市場販売目的の制作費の処理が⑮－3〜4（例題3）、償却方法・償却期間・表示区分が⑮－5〜7（例題4）、見込販売数量(収益)を変更した場合が⑮－8〜12（例題5）、各期末の未償却残高が翌期以降の見込販売収益を上回る場合が⑮－13〜14（例題6）、自社利用目的のソフトウェア（資産計上の要件・導入費用・償却・期間変更）が⑮－15〜18（例題7・8）。</li><li>受注制作目的のソフトウェア（工事契約に準じた処理）は今回の講義では概要のみで、詳しくは収益認識の単元で扱うと講師が予告した。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ リース開始日に、金額を負債側（リース料総額の割引現在価値）から決めて使用権資産とリース負債を両建て計上する流れを説明できる</li><li class=\"mm-check\">☐ 所有権移転条項の有無によって使用権資産の償却期間・残存価額がどう変わるか言える</li><li class=\"mm-check\">☐ 割安購入選択権・残価保証がある場合に、最終年のキャッシュへの上乗せと最終年の階段下書きの処理ができる</li><li class=\"mm-check\">☐ 前払いリースで、開始日に割り引かない1回目の扱いと、期末の未払利息まで含めた流動・固定のBS表示ができる</li><li class=\"mm-check\">☐ 他の目的に使用できない固定資産（全額研究開発費）と転用できる固定資産（資産計上し、研究期間中は償却相当額を研究開発費に振替）の区別ができる</li><li class=\"mm-check\">☐ 市場販売目的ソフトウェアの制作費を、研究開発費／資産計上／維持費に正しく分類できる（例題3型）</li><li class=\"mm-check\">☐ 市場販売目的の償却の下書きを、数量・収益ベースと均等配分額の比較、期首・期末の見積変更、期末残高と翌期以降の見込収益の比較まで含めて再現できる</li><li class=\"mm-check\">☐ 自社利用目的ソフトウェアの取得価額（設定・修正作業費は含む、データコンバート・トレーニング費用は含まない）と、5年定額・販管費表示を言える</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">テキスト3 第16章Ⅰ「減損会計Ⅰ」を通しで扱った回。前半は減損処理の基本プロセス（グルーピング→兆候→認識→測定の流れ、将来キャッシュ・フローの見積方法、見積値から乖離するリスクの反映方法）までを例題1〜6で固め、後半は共用資産とのれんという応用論点を、原則法・例外法の2×2＝4パターン（例題7〜10）で整理した。最後に次回の税効果会計への橋渡しとして、第17章Ⅰの税金（法人税等の表示と中間納付）を先行して処理し、締めにIAS 36のMaster Englishを確認した。宿題は個別問題集16-1〜16-7。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）\">前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）</h4><p class=\"mm-p mm-lead\"><strong>導入：減損とは何か</strong></p><ul class=\"mm-ul\"><li>キーワードは「資産の収益性の低下」。帳簿価額100億円の機械が将来キャッシュ80億円しか生まないと分かったら、回収できない20億円を将来ではなく「今」の損失に落とす。これが減損。</li><li>すでに赤字の会社にさらなる損失計上を迫るシビアな基準であり、上場会社では会計士が「減損損失を計上してください」と言わなければならない場面がある、という実務の重さの話から入った。</li><li>横軸の視点：将来の収益性が低下したら今のうちに損を落とす発想は、商品評価損やソフトウェアの収益性低下による追加償却と同じ。理論第21章の表で、棚卸資産・その他有価証券・売掛金（貸倒引当金）・固定資産（減損）に同じロジックが通っている。</li></ul><p class=\"mm-p mm-lead\"><strong>STEP0：グルーピング</strong></p><ul class=\"mm-ul\"><li>減損は資産グループごとに行う。グルーピングとは「他の資産グループのキャッシュ・フローから概ね独立したキャッシュ・フローを生み出す最小の単位」で区切ること。キーワードは「独立」と「最小」。</li><li>例：アパレル会社DIESELなら店舗単位（六本木店の土地・建物・備品で1グループ）。店舗未満（棚ひとつ）には区切れないし、店舗ごとにお客が来るので独立している。</li></ul><p class=\"mm-p mm-lead\"><strong>3ステップの全体像（兆候→認識→測定）</strong></p><ul class=\"mm-ul\"><li>STEP1 兆候：雰囲気がやばそうかを見る。STEP2 認識：本当にやばいか判定する。STEP3 測定：実際に減損損失をPLの特別損失に落とす。各ステップでセーフなら検討終了で、何もしない。</li><li>計算問題では兆候の有無を自分で判定させることは基本なく、問題文が「減損の兆候が見られる」と教えてくれる。兆候の4類型（①営業損益が継続してマイナスになるなど収益性の低下、②回収可能性の低下、③市場価格の著しい低下、④経営環境の著しい悪化）は理論で押さえる。</li></ul><p class=\"mm-p mm-lead\"><strong>STEP2 認識：割引前で比べる</strong></p><ul class=\"mm-ul\"><li>判定は「割引前将来キャッシュ・フローの総額 ＜ 帳簿価額」なら認識する。</li><li>割引前は現在価値より金額が大きいはずのもの。それが帳簿価額を下回るなら「確実にやばい」からこそ、より厳しい次のステップに進む、という理屈で理解する。</li></ul><p class=\"mm-p mm-lead\"><strong>STEP3 測定：回収可能価額まで切り下げる</strong></p><ul class=\"mm-ul\"><li>減損損失 ＝ 帳簿価額 − 回収可能価額。帳簿価額は取得原価ではなく減価償却累計額を控除した後の金額。</li><li>回収可能価額 ＝ 正味売却価額と使用価値のうち高い方。<ul class=\"mm-ul\"><li>正味売却価額 ＝ 時価 − 処分費用見込額（「今すぐ売る」場合の正味の手取り）。</li><li>使用価値 ＝ 将来キャッシュ・フローの現在価値（「我慢して使い続ける」場合の価値）。</li></ul></li><li>「高い方」になるのは暗記ではなく、売るか使うかどちらかしかできない中で合理的な経営者は得な方を選ぶから。講師の数値例：正味売却価額800（850−50）vs 使用価値746（300×3年・割引率10%）→ 回収可能価額は800、帳簿価額1,000との差200が減損損失。</li><li>例題1：帳簿価額700千円の機械について減損損失200千円を計上し、PLの特別損失に表示する、という基本形。</li></ul><p class=\"mm-p mm-lead\"><strong>例題2：3ステップを通す標準例題</strong></p><ul class=\"mm-ul\"><li>帳簿価額750,000円（取得原価1,000,000 − 減価償却累計額250,000）。</li><li>STEP2：割引前CF ＝ 100,000×5年 ＋ 処分収入20,000 ＝ 520,000円 ＜ 750,000円 → 認識する。</li><li>STEP3：使用価値412,883円（割引率8%。最終年だけ100,000＋20,000＝120,000）、正味売却価額142,500円（150,000 − 7,500）→ 回収可能価額412,883円、減損損失337,117円。</li><li>電卓操作（GTとメモリープラスで1年ずつ割り引いて積み上げる）を実演し、このスピードでできるよう求められた。</li><li>注意の核心：STEP2では割引「前」、STEP3では割引「後」（現在価値）を使う。ここを取り違えない。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：グループ内への配分</strong></p><ul class=\"mm-ul\"><li>1グループ（土地300円・建物160円・構築物75円、合計535円）の減損損失255円（回収可能価額280円）は、原則として帳簿価額に基づく比例配分等の合理的方法で各構成資産に配分する → 土地143円・建物76円・構築物36円。</li><li>イメージはゴルフ場（土地＝コース、建物＝クラブハウス、構築物＝カート道）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：減損処理後の会計処理</strong></p><ul class=\"mm-ul\"><li>減損後は、切り下げ後の帳簿価額を基礎に減価償却する。建物800,000円・残存10%・定額法5年の例では、償却対象は 800,000×0.9 − 288,000（期首累計額）− 102,000（減損損失）＝ 330,000円となり、残存耐用年数3年で割って翌期の減価償却費は110,000円。講師は面積図（取得原価を償却済・減損・残存に色分け）で把握する方法を示した。</li><li><strong>戻入れは行わない</strong>。3ステップを経て慎重に認識した損失は将来キャッシュの回復が見込めないものとして扱う（確実性基準）ためで、切離し法のみ。洗替法が可能な商品評価損（経済性基準）との対比、IFRSでは戻入れが認められる点にも触れた。</li></ul><p class=\"mm-p mm-lead\"><strong>表示</strong></p><ul class=\"mm-ul\"><li>PL：減損損失は特別損失。</li><li>BS：直接減額方式が原則。減価償却累計額は計画的・規則的な配分の結果だから間接控除、減損は突発的な価値下落だから直接減額、という性質の違いで説明された（間接控除方式も容認される）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：将来キャッシュ・フローの見積方法</strong></p><ul class=\"mm-ul\"><li>見積りには最頻値法（一番可能性の高い金額）と期待値法（確率加重平均）があり、両者は選択適用。どちらが原則という上下はなく、問題の指示に従う。</li><li>問1（最頻値）：年CF 10,000円×3年。割引前30,000円 ＜ 帳簿価額55,000円 → 認識。使用価値27,232円（5%）＞ 正味売却価額15,000円 → 減損損失27,768円。</li><li>問2（期待値）：年CF ＝ 11,000×30% ＋ 10,000×60% ＋ 8,000×10% ＝ 10,100円。使用価値27,505円 → 減損損失27,495円。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：見積値から乖離するリスクの反映</strong></p><ul class=\"mm-ul\"><li>将来CFが見積りより少なくなるリスクは、使用価値を下げる形で反映する。方法は2つ：①CFそのものを引き下げる（分子に反映）、②割引率を引き上げる（分母に反映）。<strong>どちらか一方だけ</strong>で、二重に反映してはいけない。</li><li>STEP2の認識判定にはリスクを反映しない（割引前CF 20,000円 ＜ 帳簿価額30,000円 → 認識）。</li><li>問1（CFに反映）：リスク反映後CF（1年後9,500円・2年後8,540円）を無リスク割引率1%で割り引く → 使用価値17,778円、減損損失12,222円。</li><li>問2（割引率に反映）：見積CFのまま、リスクを反映した割引率8%で割り引く → 使用価値17,833円、減損損失12,167円。</li><li>与えられた法定実効税率30%はダミー資料。帳簿価額が税引前の金額だから、比べる将来CFも割引率も税引前で統一する（税引後のCFに0.7を掛けるようなことはしない）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半：共用資産・のれん（第16章Ⅰ 第7・8節）と税金の導入\">後半：共用資産・のれん（第16章Ⅰ 第7・8節）と税金の導入</h4><p class=\"mm-p mm-lead\"><strong>導入の体験談</strong></p><ul class=\"mm-ul\"><li>後半冒頭は丸紅グループの子会社ゴルフ場での仕事の話。その仕事は厳密には監査ではなくAUP（合意された手続）で、親会社と合意した特定の勘定科目だけをチェックする業務だという区別が説明された（本編の共用資産＝クラブハウス等のイメージづけ）。</li></ul><p class=\"mm-p mm-lead\"><strong>共用資産とは</strong></p><ul class=\"mm-ul\"><li>本社建物や研究施設のように、それ自体はキャッシュを生まないが、会社全体のキャッシュ生成に寄与する資産（例：DIESELの本社、南青山の展示ギャラリー）。単独ではSTEP2の判定ができないのがポイント。</li></ul><p class=\"mm-p mm-lead\"><strong>例題7：共用資産の原則法</strong></p><ul class=\"mm-ul\"><li>手順：まず各資産グループ単独で兆候・認識・測定を行い、次に共用資産を含む「より大きな単位」で判定する。大きな単位で損失が増えた分（増加額）の処理が核心。</li><li>共通データ：A100円・B150円・C210円・共用資産100円（合計560円）、共用資産の正味売却価額60円。</li><li>問3（講師が最重要・頻出として最初に詳解）：C単独の減損損失90円（210→回収可能価額120）。大きな単位では全体損失200円（560→360）で増加額110円。増加額はまず共用資産に負担させるが、限度は帳簿価額−正味売却価額＝40円。残り70円は、すでに回収可能価額まで切り下げ済みのCには配分せず、A・Bに帳簿価額比率で配分（A28円・B42円）。</li><li>問1：増加額40円は全額共用資産へ（全体損失130円＝C90＋共用40）。A・Bへの配分はなし。</li><li>問2：単独ではどのグループも認識しないが、大きな単位で全体損失200円。増加額200円のうち共用資産へ40円、残り160円はA・B・Cに帳簿価額比率で配分（A35円・B52円・C73円）。</li><li>問4：配分の基礎が「帳簿価額」ではなく「帳簿価額−回収可能価額」の差額比率に変わる（A20円・B50円）。配分の仕方は問題の指示で決まる。</li></ul><p class=\"mm-p mm-lead\"><strong>例題8：共用資産の例外法</strong></p><ul class=\"mm-ul\"><li>共用資産100円を配分基準（A20%・B30%・C50%）で各グループに配分してから判定する方法。配分後の帳簿価額はA120円・B180円・C260円。</li><li>Bは割引前CF170円で減損損失80円、Cは割引前CF210円で減損損失120円。</li><li>各グループの損失は、そのグループの構成要素（本体と共用資産の配分額）の帳簿価額比率で分け直す：B分80円 → B本体67円・共用資産13円、C分120円 → C本体97円・共用資産23円。共用資産の減損は合計36円で、減損後の共用資産は64円。</li><li>原則法との対比（講師の整理）：原則法は共用資産が一気に回収可能価額まで切り下がる（まず共用資産が悪いと考える）。例外法は配分された分だけが少しずつ減る（虫食い的）。見分けのキーワードは「より大きな単位」→ 原則法、「配分」→ 例外法。</li></ul><p class=\"mm-p mm-lead\"><strong>のれんの下準備</strong></p><ul class=\"mm-ul\"><li>会社全体ののれんは、まず各事業に配分する。配分は認識時点の各事業の時価比（事業I 400円：事業II 600円）で、のれん200円 → 事業I 80円・事業II 120円。講師はソニーの企業買収とプレステ事業の例えで説明した。以下の判定は事業Iの単位（A100・B200・C120＋のれん80＝500円）で行う。</li></ul><p class=\"mm-p mm-lead\"><strong>例題9：のれんの原則法</strong></p><ul class=\"mm-ul\"><li>共用資産の原則法と下書きは同じ。決定的な違いは増加額の配分限度：のれんは売却できず回収可能価額が実質0なので、限度はのれんの帳簿価額全額（80円）。共用資産は有形で価値が残る（回収可能価額60円までしか落とさない）が、のれんは無形で0まで落ちる。</li><li>問3（詳解）：C単独の損失50円、大きな単位の全体損失150円、増加額100円 → のれんへ80円、残り20円はCを除くA・Bに帳簿価額比率で配分（A7円・B13円）。</li><li>問1：増加額70円は全額のれんへ。のれんの残高は事業I 10円＋事業II 120円＝130円（無傷の事業II分と合わせる聞かれ方に注意）。</li><li>問2：増加額150円 → のれん80円＋残り70円をA・B・Cに帳簿価額比率（A17円・B33円・C20円）。</li><li>問4：増加額110円 → のれん80円＋残り30円を差額比率でA10円・B20円。</li></ul><p class=\"mm-p mm-lead\"><strong>例題10：のれんの例外法</strong></p><ul class=\"mm-ul\"><li>事業Iののれん80円を A16円・B24円・C40円と配分し、配分後の帳簿価額（A116円・B224円・C160円）で判定する点は共用資産の例外法と同じ。</li><li>決定的な違いは損失の分け方：比率配分ではなく、<strong>まずのれんに優先的に負担させ、残りを本体へ</strong>。Bの損失19円は全額のれんへ、Cの損失90円はのれん40円（配分額が上限）＋C本体50円。のれんの減損合計59円、残高は事業I 21円＋事業II 120円＝141円。</li><li>「のれんは雲みたいなものだから優先的に消す」という講師の表現が結論。</li></ul><p class=\"mm-p mm-lead\"><strong>第17章Ⅰ：税金の先行処理（次回への橋渡し）</strong></p><ul class=\"mm-ul\"><li>法人税・住民税・事業税は利益に連動する税金なので、PLの税引前当期純利益の下に表示する。固定資産税・印紙税のように利益と無関係に課される税金は、販管費の租税公課に表示する（例題1）。</li><li>法人税等は中間納付がある（例題2）：期中の中間納付40,000円は暫定額なので仮払金で処理し、期末に確定額100,000円が決まれば仮払金を消し、残額60,000円を未払法人税等としてBSに計上する。PLに載るのは確定額100,000円。納付は決算日から2か月以内。</li></ul><p class=\"mm-p mm-lead\"><strong>締め：Master English（IAS 36）</strong></p><ul class=\"mm-ul\"><li>単語：impairment loss、indication / recognition / measurement of impairment、undiscounted future cash flows、value in use、net realizable value、recoverable amount、corporate assets、goodwill。</li><li>基準の文：企業は各報告期間末に減損の兆候があるか評価すること、回収可能価額が帳簿価額を下回る場合に限り（if and only if）帳簿価額を回収可能価額まで減額すること、回収可能価額とは処分費用控除後の公正価値と使用価値の高い方であること。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>「兆候・認識・測定」の3ステップは繰り返し唱えさせた最重要の骨格。特にSTEP2は割引前、STEP3は割引後（現在価値）という使い分けを取り違えないこと。</li><li>回収可能価額が「高い方」になる理由は暗記ではなく経営合理性（売るか使うか、得な方を選ぶ）で理解すれば忘れない、という指導。</li><li>例題7（共用資産の原則法）と例題9（のれんの原則法）の問3が頻出の標準形。まず問3を完璧にするよう指示があった。</li><li>STEP3の計算は「紙下書き」（各グループの帳簿価額→回収可能価額→減損額と、増加額の配分先を表にする）で整理するのが講師の型。ケアレスミス防止とスピードの両面で推奨された。</li><li>共用資産とのれんの違いは「有形か無形か」の一点に集約される。のれんの回収可能価額は0で、原則法の配分限度（帳簿価額全額）も例外法の優先負担もここから来る。</li><li>のれんの例外法だけ損失の分け方が違う（比率配分ではなくのれん優先）。共用資産の例外法と混同しないこと。</li><li>リスクの反映は分子か分母のどちらか一方のみ（二重反映は×）。税率30%はダミーで、税引前で統一する。</li><li>割引計算の電卓スピードも要求された（例題2でGT・メモリー操作を反復）。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（計算）テキスト3 第16章Ⅰ「減損会計Ⅰ」（⑯I－1〜）：第1節 総論、第2節 減損処理のプロセス、第3節 減損処理後の会計処理、第4節 財務諸表の表示、第5節 将来キャッシュ・フローの算定方法、第6節 乖離リスクの反映、第7節 共用資産、第8節 のれん。例題1〜10をすべて扱った。</li><li>後半の最後に第17章Ⅰ「税金」の導入部（例題1・2）にも触れた。次回は税効果会計に集中する予告。</li><li>宿題：個別計算問題集 16-1〜16-7（edulio確認済み）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 減損の3ステップ（兆候→認識→測定）を、STEP2は割引前将来CF・STEP3は現在価値で比べる違いとあわせて説明できる</li><li class=\"mm-check\">☐ グルーピングの定義（概ね独立したCFを生み出す最小の単位）を言える</li><li class=\"mm-check\">☐ 回収可能価額＝正味売却価額と使用価値の高い方、となる理由を経営合理性から説明できる</li><li class=\"mm-check\">☐ 例題2型の計算（帳簿価額750,000→減損損失337,117）を電卓で再現できる</li><li class=\"mm-check\">☐ グループの減損損失を帳簿価額比率で構成資産に配分できる（例題3型）</li><li class=\"mm-check\">☐ 減損後の減価償却（切り下げ後の帳簿価額÷残存耐用年数）と、戻入れを行わない理由を言える</li><li class=\"mm-check\">☐ 表示（PLは特別損失、BSは直接減額が原則）を言える</li><li class=\"mm-check\">☐ 最頻値法と期待値法は選択適用で、問題の指示に従うことを押さえた（例題5型）</li><li class=\"mm-check\">☐ リスクの反映はCFか割引率のどちらか一方のみ・STEP2では反映しない・税引前で統一、の3点を言える（例題6型）</li><li class=\"mm-check\">☐ 共用資産の原則法で、増加額を共用資産（限度＝帳簿価額−正味売却価額）→各グループの順に配分でき、切り下げ済みのグループに配分しない処理ができる（例題7・問3型）</li><li class=\"mm-check\">☐ 共用資産の例外法で、配分後の帳簿価額で判定し、損失を本体と共用資産配分額に分け直せる（例題8型）</li><li class=\"mm-check\">☐ のれんの原則法で、増加額の配分限度がのれんの帳簿価額全額になる理由（回収可能価額0）を言える（例題9・問3型）</li><li class=\"mm-check\">☐ のれんの例外法で、損失を比率配分ではなく「のれん優先・残りを本体」で処理できる（例題10型）</li><li class=\"mm-check\">☐ 「より大きな単位」→原則法、「配分」→例外法という問題文のキーワードで4パターンを判別できる</li><li class=\"mm-check\">☐ 法人税等と租税公課の表示区分、中間納付（仮払金）→確定（未払法人税等）の仕訳を言える</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">テキスト3 第17章Ⅰ「税金及び税効果会計Ⅰ」を通しで扱った回。前半は税効果会計の仕組みそのもの（会計と税務の世界の違い、税金の前払い＝繰延税金資産・未払い＝繰延税金負債という捉え方）を貸倒引当金の具体例（売上1,000・税率40%）で腹落ちさせたうえで、例題3（棚卸資産の評価損）・例題4（減価償却）・例題5（貸倒引当金）を「紙下書き（T勘定2つ）」で解く型を固めた。後半は例題6（退職給付引当金）・例題7（未払事業税）で同じ型を反復し、永久差異4項目（交際費・寄付金・罰課金・受取配当金＝税効果の対象外）を叩き込んでから、例題8（総合問題）でタックスプルーフ（実効税率の検算）まで踏み込んだ。締めは例題9〜11（その他有価証券の税効果：全部純資産直入法／部分純資産直入法）と表示ルール、Master English。なお第17章Ⅰの第1節「税金」（法人税等の表示・中間納付＝例題1・2）は計算第8回の後半で先行処理済み。宿題は個別問題集17-1〜17-4。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）\">前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）</h4><p class=\"mm-p mm-lead\"><strong>導入の雑談（前半冒頭）</strong></p><ul class=\"mm-ul\"><li>大阪・北新地の会員制バーのマスター（リッツ・カールトン大阪のバーテンダー出身）の話から、自己肯定感と「自分を変える」ことの話。講師は年初から外見を変える努力を始めたという体験談で、本編の税効果とは無関係だが「変わるのに遅すぎることはない」という受験生へのメッセージとして置かれた。</li></ul><p class=\"mm-p mm-lead\"><strong>会計と税務は別の世界（テキスト4〜8ページ）</strong></p><ul class=\"mm-ul\"><li>会計の世界：売上・費用・税引前当期純利益。目的は適正な期間損益計算。税務の世界：益金・損金・課税所得。目的は公平な課税（税金を平等に取ること）。目的が違うから、同じ取引でも金額がずれる。</li><li>申告調整の実態：帳簿が2つあるわけではなく、普段は会計のPLだけがあり、税金申告のときだけ税引前当期純利益に加算調整・減算調整をして課税所得を作る（テキスト⑰Ⅰ－4の表：損金不算入→加算、損金算入→減算、益金不算入→減算、益金算入→加算）。</li></ul><p class=\"mm-p mm-lead\"><strong>なぜ税効果会計が要るのか（貸倒引当金繰入100の例、税率40%）</strong></p><ul class=\"mm-ul\"><li>×1年：会計上は売上1,000から貸倒引当金繰入100を費用計上 → 税引前当期純利益900。本来の法人税等は900×40%＝360のはず。ところが税務上は見積りの繰入を認めず課税所得は1,000のまま → 実際に納める法人税等は400。税引前900と法人税等400が対応しない（PL観点の問題）。</li><li>そこで法人税等調整額▲40を入れて、見かけ上「法人税等400−調整額40＝360」と対応させる。</li><li>×2年：実際に貸倒れが発生。会計上は費用ゼロで税引前1,000、税務上は貸倒れが損金になるので課税所得900・納付360。今度は調整額＋40を入れて対応させる。2年通算では会計利益＝課税所得＝1,900で一致する（＝一時差異は最終的に解消する）。</li><li>BS観点：×1年に多く払った40は「税金の前払い」であり資産。繰延税金資産（DTA）としてBSに載せる。逆のケース（将来加算一時差異）は「税金の未払い」で繰延税金負債（DTL）。</li></ul><p class=\"mm-p mm-lead\"><strong>一時差異の分類（講師の頭の作り方）</strong></p><ul class=\"mm-ul\"><li>将来減算一時差異 → 必ずDTA（100%そうなる）。将来加算一時差異 → 現在に引き直せば現在減算＝税務署が「税金少なくていいよ」と言っている＝未払い → DTL。</li><li>感覚の土台：「会計と税務に差があったら大体は将来減算＝DTA」。税務署は基本「税金を多く払え」と言ってくる側だから。将来加算は後の回で扱うマニアックな4つ程度しかない。</li></ul><p class=\"mm-p mm-lead\"><strong>紙下書き（税効果の型）</strong></p><ul class=\"mm-ul\"><li>前期末と当期末のT勘定を2つ書き、中に一時差異の金額、外に税率を掛けた後のDTA（またはDTL）の金額を書く。BSに載るのは当期末のDTA、法人税等調整額は「前期末DTAと当期末DTAの差」で一発で出る（決算整理仕訳1本で終わる）。</li><li>発生と解消を分けた2本の仕訳（テキスト19ページ下）は分解形にすぎず、実務・試験では差額の1本で切ればよい。</li><li>機械化の技「必殺たすきがけ」：PLに差が出たら反対側に持って行って法人税等調整額、BSに差が出たら反対側に持って行ってDTA／DTL。税率を掛けるのを忘れない。</li><li>T勘定を前期・当期で分けて書く理由は、税効果②で「今年40%・来年30%」のような税率変更に対応するため。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：貸倒引当金（テキスト⑰Ⅰ－19〜20）</strong></p><ul class=\"mm-ul\"><li>×1年：売掛金に貸倒引当金10,000を設定（税務上は全額損金不算入）。DTA＝10,000×40%＝4,000、法人税等調整額4,000（貸方）。</li><li>×2年：対象売掛金のうち8,000が実際に貸倒れ（税務上も損金算入＝差異8,000解消）、期末に差額補充法で9,000を繰入（全額損金不算入＝差異9,000発生）。×2年末の差異は10,000−8,000＋9,000＝11,000 → DTA 4,400。法人税等調整額は差額の400（貸方）で1本の仕訳にまとめる。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：減価償却（テキスト⑰Ⅰ－17〜18）</strong></p><ul class=\"mm-ul\"><li>機械30,000を×1年首に取得。会計上は耐用年数5年（一般的耐用年数ではなく会社固有の事情を反映する個別的耐用年数）、税務上は法定8年。残存10%・定額法。</li><li>会計上の償却費＝30,000×0.9÷5＝5,400/年、税務上＝30,000×0.9÷8＝3,375/年。PLの差2,025がそのままBSの差（帳簿価額の差）にもなる（PLがずれれば相手勘定のBSもずれる）。</li><li>×1年末DTA＝2,025×40%＝810、×2年末は差異が累積して4,050 → DTA 1,620。×2年の法人税等調整額は差の810（貸方）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：棚卸資産の評価損（テキスト⑰Ⅰ－15〜16）</strong></p><ul class=\"mm-ul\"><li>商品10,000について評価損2,000を計上（会計上のみ。税務上は販売・廃棄まで認めない）→ 将来減算一時差異2,000、DTA 800。</li><li>×2年に販売されると会計・税務とも商品はゼロになり差異2,000が解消 → DTAを取り崩し、法人税等調整額800（借方）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）\">後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）</h4><p class=\"mm-p mm-lead\"><strong>冒頭の実務話</strong></p><ul class=\"mm-ul\"><li>鳥山明氏への追悼とドラゴンボールの思い出話の後、実務の税効果の難しさの体験談：経理部でも税効果を理解している人は少なく、監査で会計士自身が税効果仕訳を切らざるを得ない場面がある（監査論の二重責任の原則とは緊張関係にある）。講師が自分で切った仕訳の税率ミスを、決算書を5分眺めただけのパートナー（松本氏）に指摘された話。「仕組みを分かっている人」の目の鋭さの例として語られた。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：退職給付引当金（テキスト⑰Ⅰ－21〜22）</strong></p><ul class=\"mm-ul\"><li>退職給付費用は会計上は発生時に計上するが、税務上は退職一時金の支払時に初めて損金になる → 将来減算一時差異。</li><li>×1年：退職給付費用10,000 → DTA 4,000。×2年：一時金支払2,000（差異解消）、退職給付費用8,000（差異発生）→ ×2年末の引当金は16,000、DTA 6,400、法人税等調整額は差額2,400（貸方）。例題5と全く同じロジック。</li></ul><p class=\"mm-p mm-lead\"><strong>例題7：未払事業税（テキスト⑰Ⅰ－23〜24）</strong></p><ul class=\"mm-ul\"><li>事業税は会計上は決算日（3/31）に未払計上するが、税務上は納付時（決算日から2か月後）に損金になる。タイミングのずれも一時差異。</li><li>前期末：未払事業税3,000 → DTA 1,200。当期末：4,000 → DTA 1,600。法人税等調整額は差額400（貸方）。</li></ul><p class=\"mm-p mm-lead\"><strong>永久差異（税効果の対象外）</strong></p><ul class=\"mm-ul\"><li>一時差異と違い、将来も永遠に解消しない差異。DTAもDTLも計上しない（計上するとBSに一生残り続けておかしい）。項目は4つだけ：①交際費（浪費の抑制。限度あり、例：年800万円超の部分が永久差異）②寄付金（租税回避の排除。限度超の部分）③罰課金（罰の効果を薄めないため。限度なく全額）④受取配当金（配当元の法人で課税済み＝二重課税の排除。全額益金不算入）。</li><li>問題文では一時差異と永久差異は分けて書かれない。4項目を見た瞬間に×を付けて無視できることが条件。</li></ul><p class=\"mm-p mm-lead\"><strong>例題8：総合問題（テキスト⑰Ⅰ－25〜26）＋タックスプルーフ</strong></p><ul class=\"mm-ul\"><li>一時差異：前期末＝未払事業税3,000・貸倒引当金5,000・減価償却費20,000の合計28,000 → DTA 11,200。当期末＝3,600・6,200・18,000・退職給付引当金15,000の合計42,800 → DTA 17,120。法人税等調整額は差額5,920（貸方）。</li><li>永久差異（前期末：交際費500・寄付金700・罰課金400・受取配当金△1,000）は計算から完全に除外する。</li><li>講師の拡張：前期の売上100,000・費用は表の8項目だけと仮定すると税引前当期純利益は71,400、課税所得は一時差異28,000と永久差異純額600（500＋700＋400−1,000）を足し戻して100,000に戻り、法人税等は40,000。ところが（法人税等40,000−法人税等調整額11,200）÷71,400＝40.336%と40%から0.336%ずれる。このズレの正体は永久差異600×40%÷71,400であり、永久差異に税効果を付けないことから生じる必然のズレ。この検算を<strong>タックスプルーフ</strong>といい、実務では入ってすぐやらされる作業だという。</li></ul><p class=\"mm-p mm-lead\"><strong>例題9：その他有価証券①（全部純資産直入法、テキスト⑰Ⅰ－31〜32）</strong></p><ul class=\"mm-ul\"><li>その他有価証券は会計上は時価、税務上は取得原価 → BSだけに差が出てPLに差が出ない唯一のケース。そのため法人税等調整額は使えず、相手勘定はその他有価証券評価差額金になる。</li><li>A社株式：取得原価80,000→時価95,000（評価差益15,000）。将来加算一時差異 → （借）投資有価証券15,000／（貸）繰延税金負債6,000（40%）・その他有価証券評価差額金9,000（60%）。</li><li>B社株式：60,000→56,000（評価差損4,000）。→ （借）繰延税金資産1,600・その他有価証券評価差額金2,400／（貸）投資有価証券4,000。</li><li>判定の近道：BSの差が右（貸方）に出たらDTL、左（借方）に出たらDTA。その他有価証券は洗替法なので翌期首に再振替仕訳（税効果部分も一体で振り戻す）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題9問2：部分純資産直入法</strong></p><ul class=\"mm-ul\"><li>評価差益のAは全部法と同じ。評価差損のBはPLに投資有価証券評価損として差が出るため、通常のたすきがけが使える：（借）投資有価証券評価損益4,000／（貸）投資有価証券4,000 とは別に（借）繰延税金資産1,600／（貸）法人税等調整額1,600。</li><li>注意点：Bの評価損の再振替は時価評価の仕訳だけを戻し、DTA・法人税等調整額の仕訳は期首に戻さない（税効果は決算整理で動くもの）。そのため翌期の期首試算表には前期末DTA 1,600が残って出てくる。</li></ul><p class=\"mm-p mm-lead\"><strong>例題10：その他有価証券②（全部法・評価差益＋2,000、テキスト⑰Ⅰ－33）</strong></p><ul class=\"mm-ul\"><li>他の一時差異（前期末合計28,000→DTA 11,200、当期末合計42,800→DTA 17,120、法人税等調整額5,920）は例題8と同じ。</li><li>その他有価証券：取得原価7,000→時価9,000、評価差益2,000 → DTL 800・その他有価証券評価差額金1,200。この2,000は法人税等調整額を生まないので、紙下書きでは括弧書きにして調整額の計算から外す。BS表示はDTA 17,120とDTL 800を相殺して繰延税金資産16,320。</li></ul><p class=\"mm-p mm-lead\"><strong>例題11：その他有価証券③（部分法・評価差損−2,000、テキスト⑰Ⅰ－34〜35）</strong></p><ul class=\"mm-ul\"><li>数値は例題10と同じだが、その他有価証券は取得原価7,000→時価5,000で評価差損2,000、部分純資産直入法。</li><li>部分法＋評価差損はPLに差が出るため括弧書き不要：評価損2,000を一時差異に含めて当期末の将来減算一時差異は44,800 → DTA 17,920、法人税等調整額6,720（貸方）、投資有価証券評価損2,000。</li><li>判別の型：全部法なら左右どちらでも括弧書き。部分法でも評価差益（右側）なら括弧書き。部分法＋評価差損（左側）のときだけ括弧なしで調整額に含める。</li></ul><p class=\"mm-p mm-lead\"><strong>表示（テキスト⑰Ⅰ－13〜14）</strong></p><ul class=\"mm-ul\"><li>DTAとDTLは相殺して表示する。区分は流動・固定に分けず全て固定（投資その他の資産／固定負債）。解消まで1年超のものが多いため。</li><li>PL：法人税等調整額は法人税，住民税及び事業税の下に表示し、貸方残高（費用を減らす側）のときだけ△を付ける（借方なら何も付けない）。</li></ul><p class=\"mm-p mm-lead\"><strong>まとめ（13ページのサマリー）</strong></p><ul class=\"mm-ul\"><li>基本は「大体DTA」。例外的にDTLになるのは、その他有価証券の評価差益と前払年金費用（退職給付引当金の借方バージョン＝引当金の逆）。本当に暗記が要るDTLは今後の回の2つ（圧縮積立金・特別償却準備金）だけ、という整理。</li></ul><p class=\"mm-p mm-lead\"><strong>Master English（税金・税効果）</strong></p><ul class=\"mm-ul\"><li>Taxes and Dues（租税公課）、Income Taxes Payable（未払法人税等）、Prepaid Income Taxes（仮払法人税等。仮払でも内訳が法人税と分かりきっている場合はSuspense PaymentsではなくPrepaidを使う）、Accounting for Income Taxes（税効果会計）、Deductible Temporary Difference（将来減算一時差異）、Taxable Temporary Difference（将来加算一時差異）、Deferred Tax Assets／Deferred Tax Liabilities、Income Taxes - Deferred（法人税等調整額）。</li><li>センテンス：将来減算一時差異が生じた年度にDTAを認識し法人税等調整額を貸方に計上すること、DTA・DTLは財務報告目的の帳簿価額と税務目的の金額との間の一時差異に対して認識されること（年次報告書の定型文）。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>8ページの仕組み（税引前と法人税等が対応しないから調整額を入れる／DTAは税金の前払い、DTLは未払い）を一度腹落ちさせることが最優先。解くときは仕組みを考えず紙下書きで機械的に処理する。</li><li>「将来減算なら必ずDTA」。そして実感として「差があったら大体DTA」。税務署は多く払えと言ってくる側、という感覚で持つ。</li><li>紙下書き（前期末・当期末のT勘定2つ、中＝一時差異、外＝税率適用後のDTA）を使いこなすこと。問われるのは「BSのDTAはいくらか」「PLの法人税等調整額はいくらか」のどちらか（または両方）で、下書きから両方一発で取れる。</li><li>仕訳は発生・解消に分けた2本ではなく、差額1本で切るのが正解の形。</li><li>永久差異は4項目（交際費・寄付金・罰課金・受取配当金）だけ。問題に出た瞬間に×を付けて無視する。</li><li>その他有価証券の紙下書きの括弧書きルール（全部法＝常時括弧／部分法＝評価差益は括弧、評価差損は括弧なし）がこの回の下書きの肝。</li><li>その他有価証券でPLに差が出ない理由（BSだけがずれる）から、相手勘定が法人税等調整額ではなく評価差額金になることを理解する。</li><li>タックスプルーフは実務で必ずやる分析。永久差異があると実効税率は法定税率から必ずずれる、そのズレを説明できることが検算になる。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（計算）テキスト3 第17章Ⅰ「税金及び税効果会計Ⅰ」（⑰Ⅰ－1〜）：第1節 税金（第8回で先行処理済み。例題1・2）、第2節 税効果会計（意義・必要性の具体例2つ・一時差異と永久差異・表示）、第3節 将来減算一時差異（繰延税金資産）が生じる場合（例題3 棚卸資産の評価損、例題4 減価償却、例題5 貸倒引当金、例題6 退職給付引当金、例題7 未払事業税、例題8 総合問題）、第4節 その他有価証券（例題9〜11）。例題1〜11をすべて扱った。</li><li>第17章Ⅱ（将来加算一時差異・税率変更・繰越欠損金・回収可能性・資産除去債務の税効果）は「税効果②」として後続の回で扱う。</li><li>宿題：個別計算問題集 17-1〜17-4（edulio確認済み）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 会計（適正な期間損益計算）と税務（公平な課税）で目的が違うため金額がずれること、申告調整（加算・減算）は税引前当期純利益への調整であることを説明できる</li><li class=\"mm-check\">☐ 貸倒引当金繰入100・売上1,000・税率40%の例で、法人税等調整額▲40（×1年）・＋40（×2年）が入る理由をPL・BS両面から説明できる</li><li class=\"mm-check\">☐ 将来減算一時差異→DTA、将来加算一時差異→DTLの判定を「前払い／未払い」の感覚で言える</li><li class=\"mm-check\">☐ 紙下書き（前期末・当期末のT勘定、中＝一時差異、外＝DTA）を書いて、BSのDTAとPLの法人税等調整額を差額1本の仕訳で出せる</li><li class=\"mm-check\">☐ 必殺たすきがけ（PLの差→法人税等調整額、BSの差→DTA／DTL）を使える</li><li class=\"mm-check\">☐ 例題5型（貸倒引当金10,000→8,000貸倒・9,000繰入で期末差異11,000、DTA 4,400、調整額400）を再現できる</li><li class=\"mm-check\">☐ 例題4型（取得原価30,000・会計5年／税務8年・残存10%で年差2,025、DTA 810→1,620）を再現できる</li><li class=\"mm-check\">☐ 例題3型（商品評価損2,000→DTA 800、販売で解消）を再現できる</li><li class=\"mm-check\">☐ 例題6型（退職給付引当金16,000→DTA 6,400、調整額2,400）と例題7型（未払事業税3,000→4,000、調整額400）を再現できる</li><li class=\"mm-check\">☐ 永久差異4項目（交際費・寄付金・罰課金・受取配当金）と、それぞれ税務が認めない理由、税効果を適用しない理由を言える</li><li class=\"mm-check\">☐ 例題8型の総合問題（一時差異28,000→42,800、DTA 11,200→17,120、調整額5,920）で永久差異を除外して解ける</li><li class=\"mm-check\">☐ タックスプルーフの考え方（永久差異×税率÷税引前利益が実効税率のズレになる）を説明できる</li><li class=\"mm-check\">☐ その他有価証券はBSだけ差が出るため相手勘定が評価差額金になること、評価差額の40%がDTL／DTA・60%が評価差額金になる仕訳を書ける（例題9型）</li><li class=\"mm-check\">☐ 紙下書きの括弧書きルール（全部法＝常時括弧／部分法の評価差益＝括弧／部分法の評価差損＝括弧なし）を例題10・11型で使い分けられる</li><li class=\"mm-check\">☐ DTA・DTLは相殺表示・全て固定区分、法人税等調整額は貸方のときだけ△を付ける、という表示ルールを言える</li><li class=\"mm-check\">☐ DTLになる例外（その他有価証券の評価差益・前払年金費用）を言える</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">テキスト4の2章を前半・後半で1章ずつ扱った回。前半は第18章Ⅰ「外貨建取引Ⅰ」で、換算の基本（取引発生時・決済時・決算時）を例題1〜4で固めてから、本丸の為替予約（振当処理）を例題5〜9の4パターンで整理した。為替予約の原則処理である独立処理は今日はやらず、容認の振当処理だけを潰す回で、第18章Ⅱ（外貨建有価証券）・Ⅲ（独立処理等）はレギュラー講義が進んだ後日に回すと予告された。後半は第19章「社債」を通しで扱い、発行者側の償却原価法（利息法・定額法）を例題1・2で確認したうえで、償還の4分類（満期・買入・抽選・繰上）を例題3〜11で一巡した。例題の扱い順はテキスト順ではなく、社債では定額法の抽選償還（例題8・9）→繰上償還（例題10）→利息法の抽選償還（例題6・7）という順で、階段図の下書きを最後に利息法へ拡張する流れだった。締めは外貨と社債を合わせたMaster English。宿題は個別問題集18-1〜3・19-1〜9。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）\">前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）</h4><p class=\"mm-p mm-lead\"><strong>3つのレート</strong></p><ul class=\"mm-ul\"><li>外貨建取引があっても、日本の企業は日本円に直して記帳する。その換算レートは3つだけ：HR（Historical Rate＝取引発生時の直物相場）、CR（Current Rate＝決算時の直物相場）、AR（Average Rate＝期中平均相場）。</li><li>もう1組が直物相場（現時点のレート）と先物相場（将来時点の予想レートで、日々水面下で動いている）。為替予約で使うのは先物相場＝FR（Forward Rate）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題1：取引発生時の換算</strong></p><ul class=\"mm-ul\"><li>仕入2,000ドル×HR102円＝204,000円、販売3,000ドル×HR105円＝315,000円。取引日ごとにその日のHRを掛けるだけの導入例題。</li></ul><p class=\"mm-p mm-lead\"><strong>例題2：前払金・前受金（間違いパターンの例題）</strong></p><ul class=\"mm-ul\"><li>仕入側：5月10日に手付金500ドルをHR100円で支払い（前払金50,000円）、5月20日の仕入時に前払金を取り崩し、残額1,500ドル×HR102円＝買掛金153,000円。仕入は貸方合計の203,000円になる。</li><li>販売側：9月20日に手付金1,000ドルをHR103円で受取（前受金103,000円）、9月30日の販売時に取り崩し、残額2,000ドル×HR105円＝売掛金210,000円。売上は借方合計の313,000円。</li><li><strong>やってはいけない形</strong>：仕入2,000ドル×102円、売上3,000ドル×105円と、全体に取引日のレートを掛けること。各構成要素は「それぞれが発生した日のHR」を付け、相手勘定はその合計で決まる。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：決済時の換算＋決算が挟まる場合（講師の追加仮定）</strong></p><ul class=\"mm-ul\"><li>9月30日に3,000ドルをHR105円で掛販売（売掛金315,000円）し、10月20日に決済時のHR107円で入金すると現金預金321,000円、差額6,000円が為替差益（PLの営業外収益。本業ではないので営業外）。</li><li>講師の追加仮定：販売と決済の間に9月30日決算が挟まりCRが106円なら、決算整理で売掛金を3,000ドル×106円＝318,000円に評価替えし（評価増3,000円も為替差損益）、決済時は318,000円を取り崩して残り3,000円の為替差損益を出す。</li><li>外貨建売掛金は売買目的有価証券のように時価（CR）に寄せるが、有価証券と違い<strong>期首の洗替（再振替）はしない</strong>（どうせすぐ決済で消えるため）。切放しのみ。</li></ul><p class=\"mm-p mm-lead\"><strong>決算時の換算：貨幣項目はCR、非貨幣項目はHR</strong></p><ul class=\"mm-ul\"><li>貨幣項目（通貨・預金・金銭債権債務・未収収益・未払費用など）＝将来キャッシュになる項目は、最新の価値にしたいのでCR換算。</li><li>非貨幣項目（棚卸資産・固定資産・前払金・前受金・前払費用・前受収益など）＝将来費用になる項目はHRのまま評価替えしない。繰延税金資産の貸倒・費用の生産（将来費用になる項目）との横軸で覚える。</li><li>講師の判別語呂：「未」が付いたらCR（まだ貰ってない・まだ払ってない＝これから価値が変わる）、「前」が付いたらHR（すでに貰った・すでに払った＝その日のレートで話は終わっている）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：決算時の換算（総合例題）</strong></p><ul class=\"mm-ul\"><li>売掛金のうち600ドル（HR100円）をCR105円へ：評価増3,000円（為替差益）。</li><li>未払金のうち500ドル（HR103円）をCR105円へ：未払金が1,000円増え、為替差損1,000円。</li><li>借入金2,000ドル（HR104円）をCR105円へ：借入金が2,000円増え、為替差損2,000円。あわせて未払利息を計上する：2,000ドル×3%×3か月/12か月＝15ドル×CR105円＝1,575円（未払利息は決算時に新たに生じる項目なので為替差損益は生じない）。</li><li>備品1,000ドルはHR102円のまま：減価償却費＝1,000×102÷5年＝20,400円。前受金300ドル（HR104円）は仕訳なし。前払保険料200ドル×HR107円＝21,400円を支払保険料から振替。</li><li>PLの為替差益は純額1,000円（前T/Bの貸方1,000＋3,000−1,000−2,000）。BSは売掛金143,000円・未払金82,500円・借入金210,000円。</li></ul><p class=\"mm-p mm-lead\"><strong>為替予約（振当処理）の枠組み</strong></p><ul class=\"mm-ul\"><li>為替予約とは、将来円と外貨を交換する際のレートを銀行とあらかじめ約束しておく取引。決済時の円貨額が確定し、為替変動リスクから解放される。</li><li>処理は原則＝独立処理（後日学習）、容認＝振当処理。今日は振当処理だけ。振当処理とは、予約が付いた外貨建金銭債権債務をFRで換算替えすること自体を指す。</li><li>パターンは2×2＝4つ：①取引発生以前に予約×非資金取引、②取引発生以前に予約×資金取引、③取引発生後に予約×非資金取引、④取引発生後に予約×資金取引。資金取引＝金銭の貸借など取引時に資金が動く取引、非資金取引＝掛売上・掛仕入など本業の取引。</li><li>差額の名前は2つだけ。直々差額＝取引時の直物相場と予約時の直物相場の差（当期中の変動だから全額を当期の為替差損益へ）。直先差額＝予約時の直物相場とFRの差（将来との差だから一括でPLに入れず、いったん前払費用・前受収益に置いて予約期間で月割按分する）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題7：取引発生後に予約・非資金取引（最重要・最もオーソドックスな型）</strong></p><ul class=\"mm-ul\"><li>2月1日に商品100ドルをHR120円で掛販売（売掛金12,000円）。入金は6月30日で円高が怖いため、3月1日にFR110円で予約（同日の直物は114円）。</li><li>予約時に売掛金をFRベースの11,000円へ付け替える。差額1,000円の内訳：直々差額＝100×（114−120）＝△600（為替差損としてPLへ）、直先差額＝100×（110−114）＝△400（前払費用へ）。</li><li>決算（3月31日）では直先差額を按分：予約期間4か月（3月〜6月）のうち当期1か月分100円を追加で為替差損へ。残り300円がBSの前払費用。</li><li>答え：売掛金11,000円、前払費用300円、為替差損700円（600＋100）。</li><li>注意：前払費用は為替差損（費用）の繰延べだから借方に出る。未収収益と間違えない。逆に例題8では前受収益が為替差益（収益）の繰延べで、未払費用ではない。</li></ul><p class=\"mm-p mm-lead\"><strong>例題8：取引発生後に予約・資金取引</strong></p><ul class=\"mm-ul\"><li>例題7の借入金版。2月1日に100ドルをHR120円で借入（12,000円）、3月1日にFR110円で予約（直物114円）。借入金を11,000円へ付け替える。</li><li>直々差額＝100×（120−114）＝600（為替差益）、直先差額＝100×（114−110）＝400（前受収益）。決算で1か月分100円を為替差益へ追加。</li><li>答え：借入金11,000円、前受収益300円、為替差益700円（600＋100）。例題7と符号・科目が裏返しになるだけ。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：取引発生以前に予約・資金取引（直先差額のみ）</strong></p><ul class=\"mm-ul\"><li>12月1日に100ドルを直物115円で借入れると同時にFR110円で予約。取引日と予約日が重なる（白丸と星印が重なる）ので直々差額は出ない。</li><li>現金預金は直物で11,500円、借入金はFRで11,000円に確定し、差額500円は直先差額として前受収益へ。</li><li>期間は12月〜翌4月の5か月。決算までに4か月経過 → 400円を為替差益へ、BSの前受収益は残り100円。借入金は11,000円（決算日のCR112円は使わないダミー）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：取引発生以前に予約・非資金取引（特例処理）</strong></p><ul class=\"mm-ul\"><li>12月1日に商品100ドルを直物115円で掛販売し、同時にFR110円で予約した場合の<strong>特例</strong>：売掛金も売上も最初からFRで仕訳する（売掛金・売上とも11,000円）。直々・直先の区別も、決算での按分も一切なし。為替差損益はゼロ。</li><li>特例が認められる理由は実務の件数：売上・仕入のような非資金取引は日々何百・何千件もあり、1件ごとに按分していられないため。資金取引には特例はなく、例題6の原則処理（直先差額＋按分）を行う。</li><li>テキストの断り書き：本試験で特例を使う場合は指示が付くが、このテキストの例題では特例処理の指示を省略している。例題5の直物115円は使わないダミー資料。</li></ul><p class=\"mm-p mm-lead\"><strong>例題9：直先差額の長短分類</strong></p><ul class=\"mm-ul\"><li>1月1日に2,000ドルをHR100円で借入（期間2年・利率年3%・利払年2回）と同時に、元本にFR103円、6月30日払いの利息にFR104円の予約を付けたケース。例題6の期間が伸びた版。</li><li>元本はFRで206,000円に確定。直先差額＝2,000×（100−103）＝△6,000は、決済が1年超先なので前払費用ではなく<strong>長期前払費用</strong>でスタートする。</li><li>決算（3月31日）での按分は24か月を3・12・9に分ける：当期3か月分750円→為替差損（PL）、翌1年の12か月分3,000円→前払費用（流動）、残り9か月分2,250円→長期前払費用（固定）。</li><li>未払利息は、利息にも予約が付いているのでCRではなくFR104円で計上する：2,000ドル×3%×3か月/12か月×104円＝1,560円。「利息は必ずCR」と思い込まないこと（予約があればFRが指示として優先）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半：社債（第19章 第1〜4節）\">後半：社債（第19章 第1〜4節）</h4><p class=\"mm-p mm-lead\"><strong>導入：発行者側は保有者側の裏返し</strong></p><ul class=\"mm-ul\"><li>有価証券で学んだ社債は「買った側（投資有価証券・償却原価法）」。今日は発行して資金調達する側（トヨタ側）をやる。仕訳はきれいに裏返しになり、償却原価法の仕組み自体は同じ。</li><li>講師の復習提案：この時期から、授業に沿う最新範囲の復習（1ループ目）に加え、1か月以上前にやった範囲をもう1回さらう「2ループ目」を管理表（縦＝問題、横＝解いた日付）で回し始めること。</li><li>社債の利息は2種類：クーポン利息（額面×クーポン利率。ミシン目を切って持っていくと現金になる部分）と、発行価額を額面より引き下げた差額が実質的に果たす償却利息（金利調整差額）。この2つの合計を償却原価法で配分する。原則は利息法、容認は定額法。</li></ul><p class=\"mm-p mm-lead\"><strong>例題1：利払日と決算日が一致する場合</strong></p><ul class=\"mm-ul\"><li>額面100,000円・発行95,000円・クーポン年3%・利払年2回（9月末・3月末）・償還5年。</li><li>利息法（実効利子率年4.1%）：半年ごとに帳簿価額×4.1%×6/12が利息総額。第1期は95,000円から利息総額1,948円、クーポン1,500円（100,000×3%×6/12）、差額448円が償却額。第2期は95,448円を基礎に利息総額1,957円、償却457円。</li><li>答え（利息法）：PLの社債利息3,905円（1,948＋1,957）、BSの社債95,905円。利払日＝決算日なので前T/B＝後T/Bで決算整理は不要（利息法は利払日ごとに期中で処理する几帳面な方法）。</li><li>定額法：償却は（100,000−95,000）÷5年＝年1,000円を決算整理でまとめて行う大雑把な方法。期中はクーポンだけ処理し、前T/Bにはクーポンのみ、後T/Bで初めて償却が乗る。答え：社債利息4,000円、社債96,000円。</li></ul><p class=\"mm-p mm-lead\"><strong>例題2：利払日と決算日が一致しない場合</strong></p><ul class=\"mm-ul\"><li>額面100,000円・発行94,000円・クーポン年3%・利払年2回（6月末・12月末）・償還4年・7月1日発行で、決算は3月末。</li><li>利息法（実効利子率年4.66%、半年2.33%）の鉄則：<strong>決算日を意識せず、まず次の利払日までの半年分を丸ごと計算してから割る</strong>。最初の半年は利息総額2,190円（94,000×4.66%×6/12）、クーポン1,500円、償却690円。次の半年は94,690円を基礎に利息総額2,206円・償却706円で、その半分（3か月分）が決算整理分：償却353円、クーポン750円。いきなり3か月分だけを取りに行ってはいけない。</li><li>決算整理の相手科目に注意：まだ払っていないクーポン750円は現金預金ではなく<strong>未払社債利息</strong>。</li><li>答え（利息法）：社債利息3,293円（2,190＋1,103）、社債95,043円、未払社債利息750円。</li><li>定額法：償却総額6,000円÷4年＝年1,500円、当期は9か月経過で1,125円。答え：社債利息3,375円（クーポン1,500＋未払750＋償却1,125）、社債95,125円。</li></ul><p class=\"mm-p mm-lead\"><strong>償還の4分類</strong></p><ul class=\"mm-ul\"><li>満期償還（約束どおり満期に額面で返す）、買入償還（資金に余裕ができた発行会社が満期前に市場から買い入れて返す）、抽選償還（一定期間ごとに一定額ずつ、くじ引きで対象を決めて額面で分割償還する）、繰上償還（抽選償還で償還予定のものを予定より前に買い入れて返す）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：満期償還</strong></p><ul class=\"mm-ul\"><li>額面100,000円・クーポン年3%・利払年1回（3月末）の社債を満期に最終クーポンと合わせて償還：社債100,000円と社債利息3,000円を消し、現金預金103,000円を払うだけの基本形。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：買入償還①（利払日と償還日が一致）― 面積下書き</strong></p><ul class=\"mm-ul\"><li>額面100,000円を100円につき95円で発行・クーポン年3%・利払年2回・償還5年・定額法。×2年9月30日（利払日）に額面の40%（40,000円）を100円につき98円で買入償還。</li><li>講師の紙下書き：5年を5等分した長方形を、残る60%（上）と償還する40%（下）に割る。額面は上60,000円・下40,000円、発行価額は95%で上57,000円・下38,000円。差額を5コマで割ると1コマ当たりの償却は上600円・下400円。この「面積」がそのまま償却利息になる。</li><li>下段は9月30日で消えるので、それ以降の償却はない。償還分は当期半年分の償却200円（400×6/12）を期中で先に計上してから消す（定額法でも、期中で消える分は決算整理まで待てない）。償還時の償却原価は38,000＋400（前期分）＋200＝38,600円。</li><li>支払額は40,000×98%＝39,200円で、償却原価より多く払う差額600円が社債償還損（PLの特別損失）。多く払うのは、利息を当てにしていた社債権者に途中で返すことへの「色付け」で、実務でも損になるのが普通（少なく払えれば貸方に社債償還益＝特別利益）。</li><li>残り（上段）のクーポンは60,000×1.5%＝900円、償却600円は決算整理。答え（×3年3月期）：社債利息3,200円（クーポン1,500＋900、償却200＋600）、社債償還損600円、BSの社債58,200円（57,000＋600＋600）。</li><li>下書きの肝：<strong>1コマ（1つの面積）にクーポンと償却の2つの利息が入る</strong>と意識すれば、どちらの利息も漏れない。仕訳を切るのは原則として償還の仕訳だけ（損か益かを取り違えないため）で、PL・BSは面積から取る。</li><li>テキスト15〜16ページの「%を用いた計算方法」は講師いわく一生使わないので見なくてよい。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：買入償還②（利払日と償還日がずれる）</strong></p><ul class=\"mm-ul\"><li>例題4と同条件で、償還日だけが×2年12月31日にずれたケース。裸相場96円で買入れ。</li><li>ずれた3か月分（10月〜12月）のクーポンは端数利息として償還と合わせて払う：40,000×3%×3/12＝300円（支払総額＝裸相場＋端数利息）。</li><li>償還分の償却も償還時までに9か月分300円（（40,000−38,000）÷5年×9/12）を先に計上。償却原価は38,000＋400＋300＝38,700円、支払（裸）は40,000×96%＝38,400円で、今度は差額300円が社債償還益（特別利益）。</li><li>答え（×3年3月期）：社債利息3,600円、社債償還益300円、BSの社債58,200円（残存分は例題4と同額）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題8：抽選償還・定額法（階段図）</strong></p><ul class=\"mm-ul\"><li>額面30,000円・発行26,400円・クーポン年4%・利払年1回・償還3年、毎年10,000円ずつ抽選償還。3人の社債権者（A・B・C）に貸してもらっている姿で考える。</li><li>階段図：償還までの期間が違う3つの社債の重なりと捉える。総コマ数は3＋2＋1＝6、差額3,600円÷6コマ＝1コマ600円が償却、クーポンは10,000×4%＝1コマ400円。長く貸す人ほど発行価額を大きく引き下げて有利にする（A：10,000−600×3＝8,200円、B：8,800円、C：9,400円）。</li><li>1年目：償還するCは償却600円を先に計上して10,000円にしてから額面で返す（抽選償還は市場を通さないので償還損益は出ない）。残るA・Bの償却600円ずつは決算整理。</li><li>答え（1年目）：社債利息3,000円（クーポン1,200＋償却600×3コマ）。BSの社債18,200円の内訳は、1年以内に償還するB分9,400円（8,800＋600）が流動負債、A分8,800円（8,200＋600）が固定負債。短答では流動・固定の内訳まで聞かれる。</li><li>2年目も同型：クーポンは残高20,000円×4%＝800円に減る。社債利息2,000円、BSの社債9,400円（Aのみ）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題9：抽選償還・定額法（1年据置き）</strong></p><ul class=\"mm-ul\"><li>例題8と同条件（30,000円・26,400円・年4%）だが償還期間4年で、最初の1年は誰も償還せず×3年3月から毎年10,000円ずつ償還する。</li><li>「1年据置き」を見落とすとコマ数を間違える：総コマ数は4＋3＋2＝9、1コマは3,600÷9＝400円。発行価額はA8,400円・B8,800円・C9,200円。</li><li>答え：据置き中の×2年3月期は社債利息2,400円（クーポン1,200＋償却400×3）、社債27,600円。初回償還のある×3年3月期も社債利息2,400円、社債18,800円（流動＝B分9,600円、固定＝A分9,200円）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題10：繰上償還</strong></p><ul class=\"mm-ul\"><li>例題8の階段図で、×4年3月に償還予定だった最上段のA（3年貸すはずの人）を×1年9月30日に8,700円（裸相場）で繰り上げて返すケース。</li><li>Aは半年で消えるので、端数利息200円（10,000×4%×6/12）と償却300円（600×6/12）を計上し、償却原価8,200＋300＝8,500円で消去。支払8,700円との差額200円が社債償還損（特別損失）。</li><li>答え（×2年3月期）：社債利息2,500円、社債償還損200円、BSの社債9,400円（残るのはBのみで流動負債だけになる）。</li><li>まとめ図の整理：長方形のまま最後まで持てば満期償還、階段状に減れば抽選償還。それぞれの途中で消えるのが買入償還・繰上償還。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：抽選償還・利息法（階段図の現在価値バージョン）</strong></p><ul class=\"mm-ul\"><li>額面30,000円を100円につき94円で発行（28,200円）・クーポン年2%・利払年1回・償還5年・毎年6,000円ずつ抽選償還、実効利子率年4.2%。</li><li>テキストの通常の下書き（全体を1本で償却していく形）では流動・固定の内訳が取れないため、講師は階段図で解くことを強く推奨した。定額法と違い発行価額は「額面−コマ数×償却」では出ず、各段の将来キャッシュ（元本6,000円＋クーポン120円ずつ）を実効利子率4.2%で割り引いた現在価値の合計として求める。1年だけ貸す段は6,120円の1回割引で5,873円、という具合に段ごとに現在価値を出し、1年後の価値へスライドさせた差額が各段の償却利息になる（段ごとの償却107円・112円・117円・121円・127円、合計584円）。現在価値の端数で合計が1円ずれることがあるが、講師は「1円ずれは正解扱い」と明言した。</li><li>テキストの答え：1年目（×2年3月期）は社債利息1,184円（28,200×4.2%、クーポン600円、償却584円）、抽選償還6,000円を引いて社債22,784円。2年目は元本が減るのでクーポンも600円のままではなく24,000×2%＝480円に減り、社債利息957円（償却477円）、社債17,261円。</li><li>忘れないポイントは2つ：毎年の償還6,000円を残高から引くこと、2年目以降はクーポンを残元本で計算し直すこと。</li></ul><p class=\"mm-p mm-lead\"><strong>例題7：抽選償還・利息法（1年据置き）</strong></p><ul class=\"mm-ul\"><li>額面500,000円・発行472,134円・クーポン年1.25%・実効利子率年2.75%、1年据え置いて×3年3月から毎年100,000円ずつ抽選償還。例題6の据置き版で、講師は下書き（PDF）を配って各自演習とし、答えだけ確認した。</li><li>テキストの答え：×2年3月期は社債利息12,984円（クーポン6,250円、償却6,734円）、社債478,868円。×3年3月期は社債利息13,169円（償却6,919円）、償還100,000円を引いて社債385,787円。×4年3月期はクーポンが残高400,000×1.25%＝5,000円に減り、社債利息10,609円（償却5,609円）、社債291,396円。</li></ul><p class=\"mm-p mm-lead\"><strong>例題11：社債利息の未計上（未払金か未払社債利息か）</strong></p><ul class=\"mm-ul\"><li>利払日がまだ来ていないのに時間が経過しているだけなら経過勘定の未払社債利息。一方、利払日がすでに到来しているのに払っていない（未払いが確定している）場合は、未払社債利息ではなく<strong>未払金</strong>で計上する：社債利息1,000円／未払金1,000円。</li><li>判別は「確定しているかどうか」。賞与引当金で学んだ話と同じで、査定期間が終わって金額が確定していれば引当金・経過勘定ではなく未払金になる。</li></ul><p class=\"mm-p mm-lead\"><strong>Master English（外貨・社債）</strong></p><ul class=\"mm-ul\"><li>外貨：Foreign Currency Transactions（外貨建取引）、Exchange Rate（為替相場）、HR＝Historical Rate・CR＝Current Rate・AR＝Average Rate、Spot (Exchange) Rate（直物相場）、Forward (Exchange) Rate（先物相場）、Advance Payment（前払金。受け取る側の前受金Advance Receivedと対）、Foreign Exchange Gains / Losses（為替差益／為替差損）、Forward Exchange Contract（為替予約）。</li><li>社債：Bonds Payable（社債。払う側なのでPayableが付く）、1年内償還予定分はCurrent Portion of Bonds Payable、Interest Expense on Bonds（社債利息）、Loss on Redemption of Bonds（社債償還損。Redemption＝償還）、満期償還＝Redemption at Maturity、買入償還＝Redemption by Purchase、抽選償還＝Redemption by Lot。今回は単語のみでセンテンスはなし。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>外貨の仕入・売上は全体に取引日のレートを掛けない。各要素が発生した日のHRで換算し、相手勘定（仕入・売上）はその合計になる、という例題2の形が間違いの温床。</li><li>決算換算の判別は「未＝CR／前＝HR」。将来キャッシュになる貨幣項目だけを最新のレートに寄せ、将来費用になる非貨幣項目はHRのままにしておく理由とセットで覚える。</li><li>為替予約（振当処理）は例題7が最もオーソドックスで最重要。直々差額は全額PL、直先差額はいったん前払費用・前受収益に置いて月割按分、という振り分けと、相手科目が経過勘定っぽい未収収益・未払費用にはならない点を押さえる。</li><li>4パターンの判別は「取引の前か後か×資金か非資金か」。取引以前＋資金取引では直先差額のみ、取引以前＋非資金取引は特例でFRをいきなり付ける（按分なし）。特例のHRはダミー資料。</li><li>直先差額の按分では期間の取り方と長短分類（1年以内は前払費用・前受収益、1年超は長期前払費用・長期前受収益）が聞かれる。利息にまで予約が付いていれば未払利息もFRで換算する（例題9）。</li><li>社債は保有者側の償却原価法の裏返し。利息法は几帳面に利払日ごと（決算日がずれれば決算整理でも）処理し、定額法は決算整理でまとめる。利払日と決算日がずれる利息法では「まず次の利払日までの半年分を計算してから割る」のがコツで、いきなり決算までの月数分だけを取りに行かない。</li><li>社債の紙下書きは面積／階段図で書く。1コマにクーポンと償却の2つの利息が入ることを意識すれば漏れがなくなり、PL・BS（流動・固定の内訳まで）が下書きだけで取れる。償還する分は定額法でも期中で先に償却してから償却原価で消去する。</li><li>抽選償還は額面で返すので償還損益は出ないが、買入償還・繰上償還は償却原価と支払額の差が社債償還損益（特別損益）になる。抽選償還の「1年据置き」の指示を見落とすとコマ数が全てずれる。</li><li>利息法の抽選償還はテキストの全体一本の下書きではなく階段図で解く（流動・固定が取れないため）。各段の発行価額は将来キャッシュの現在価値で求め、価値のスライド差額が償却利息になる。1円の端数ずれは気にしなくてよい。</li><li>利払日到来済みの未払いは確定債務なので未払金、未到来の経過分は未払社債利息。確定しているかどうかで科目が変わる。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（計算）テキスト4 第18章Ⅰ「外貨建取引Ⅰ」（⑱Ⅰ－1〜19）：第1節 概要（意義・換算・為替相場）、第2節 換算（取引発生時＝例題1、2、決済時＝例題3、決算時＝例題4）、第3節 為替予約（振当処理）（例題5 取引発生以前・非資金取引、例題6 取引発生以前・資金取引、例題7 取引発生後・非資金取引、例題8 取引発生後・資金取引、例題9 直先差額の長短分類）。例題1〜9をすべて扱った。第18章Ⅱ「外貨建取引Ⅱ」（外貨建有価証券等）・第18章Ⅲ「外貨建取引Ⅲ」（独立処理等）は今回扱わず後日。</li><li>財務会計論（計算）テキスト4 第19章「社債」（⑲－1〜33）：第1節 社債（意義・発行形態）、第2節 会計処理（発行時・利払日・償却原価法＝例題1、2、未払社債利息、表示、社債発行費）、第3節 社債の償還（満期償還＝例題3、買入償還＝例題4、5、抽選償還＝例題6、7（利息法）、例題8、9（定額法）、繰上償還＝例題10）、第4節 社債利息の未計上（例題11）。例題1〜11をすべて扱った（例題7は下書き配布のうえ各自演習として答えのみ確認）。</li><li>宿題：個別計算問題集 18-1〜3・19-1〜9（edulio確認済み）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ HR・CR・ARと直物・先物（FR）の意味を言え、決算換算で貨幣項目はCR・非貨幣項目はHRになる理由（将来キャッシュか将来費用か）を説明できる</li><li class=\"mm-check\">☐ 例題2型で、前払金・前受金をそれぞれ発生日のHRで換算し、仕入203,000円・売上313,000円を「合計で相手勘定を決める」形で再現できる（全体に取引日のレートを掛けない）</li><li class=\"mm-check\">☐ 例題3型の決済時の為替差損益（3,000ドル・105円→107円で差益6,000円）と、決算が挟まる場合のCR評価替え→決済の流れ（洗替をしない点を含む）を再現できる</li><li class=\"mm-check\">☐ 「未＝CR／前＝HR」で例題4型の決算整理（売掛金＋3,000円、未払金＋1,000円、借入金＋2,000円、未払利息1,575円、前払保険料21,400円、為替差益純額1,000円）を再現できる</li><li class=\"mm-check\">☐ 直々差額（全額PL）と直先差額（前払費用・前受収益に置いて月割按分）の違いと、そう処理する理由（当期の変動か将来との差か）を説明できる</li><li class=\"mm-check\">☐ 例題7型（取引後・非資金：直々△600・直先△400、按分100、売掛金11,000円・前払費用300円・為替差損700円）と例題8型（取引後・資金：符号と科目が裏返しで為替差益700円）を再現できる</li><li class=\"mm-check\">☐ 例題6型（取引前・資金：直先差額のみ500、前受収益の按分400／残100）と例題5型（取引前・非資金の特例：FRでいきなり仕訳、差額・按分なし、HRはダミー）を区別できる</li><li class=\"mm-check\">☐ 例題9型で直先差額6,000円を3・12・9か月に按分し、為替差損750円・前払費用3,000円・長期前払費用2,250円を出し、利息はFR104円で未払利息1,560円を計上できる</li><li class=\"mm-check\">☐ 社債の2つの利息（クーポン利息と償却利息）と、利息法＝原則・定額法＝容認、処理タイミングの違い（利払日ごと／決算整理でまとめる）を言える</li><li class=\"mm-check\">☐ 例題1型（利息法：利息総額1,948・1,957、社債利息3,905、社債95,905／定額法：社債利息4,000、社債96,000）を再現できる</li><li class=\"mm-check\">☐ 例題2型で「次の利払日までの半年分を計算してから割る」手順を使い、利息法の社債利息3,293円・社債95,043円・未払社債利息750円と、定額法の償却1,125円を出せる</li><li class=\"mm-check\">☐ 償還の4分類（満期・買入・抽選・繰上）の違いを言え、抽選償還では償還損益が出ない理由（額面で直接返すため）を説明できる</li><li class=\"mm-check\">☐ 例題4型の面積下書き（60%/40%に分割、1コマ上600・下400）で、償還分の償却を先に計上して償却原価38,600円→支払39,200円→社債償還損600円、社債利息3,200円・BS社債58,200円を出せる</li><li class=\"mm-check\">☐ 例題5型で端数利息300円（3か月分）と償還時までの償却300円（9か月分）を処理し、社債償還益300円を出せる（裸相場と端数利息を混同しない）</li><li class=\"mm-check\">☐ 例題8型の階段図（総コマ6・1コマ600円、クーポン1コマ400円）で1年目の社債利息3,000円と、BS社債の流動9,400円・固定8,800円の内訳を出せる</li><li class=\"mm-check\">☐ 例題9型で「1年据置き」から総コマ9・1コマ400円を読み取り、社債利息2,400円・社債18,800円（流動9,600円・固定9,200円）を出せる</li><li class=\"mm-check\">☐ 例題10型の繰上償還（端数利息200円・償却300円・償却原価8,500円・支払8,700円・償還損200円）を再現できる</li><li class=\"mm-check\">☐ 例題6型の利息法・抽選償還を階段図の現在価値で解く考え方（段ごとのPV、スライド差額＝償却、クーポンは残元本で計算し直す）を説明し、社債利息1,184円→957円・社債22,784円→17,261円を出せる</li><li class=\"mm-check\">☐ 利払日到来済みの未払いは未払金、未到来の経過分は未払社債利息という区別（確定しているかどうか）を言える</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">前半はテキスト4 第21章Ⅱ「退職給付会計Ⅱ」を通しで扱い、前回（退職給付①）の紙下書きを「超紙下書き」へ進化させて完成させた回。期首・期中の予想値と期末の実際値の差＝「差異（差）」の勘定を新たに加え、数理計算上の差異（例題1〜5・7）と過去勤務費用（例題6）を遅延認識（償却）する処理を固め、最後に変わり種2つ（退職給付信託＝例題8、前払年金費用＝例題9）を処理した。後半は第22章「資産除去債務」に切り替わり、EYのオフィスの原状回復の話から入り、資産除去債務の一生（発生→時の経過→履行）を例題1で通したうえで、見積方法・インフレ・敷金というプチ論点（例題2〜4）、最重要の見積りの変更3パターン（例題5〜7）、複数資産・使用の都度発生（例題8・9）までを扱った。締めはMaster English（退職給付11語＋資産除去債務3語）。計算は一旦ここで区切りで、次回は理論で退職給付を扱う予告だった。宿題は個別問題集 21-3〜6・22-1〜5。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き\">前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き</h4><p class=\"mm-p mm-lead\"><strong>なぜ差異が出るのか（㉑Ⅱ－1〜4）</strong></p><ul class=\"mm-ul\"><li>前回の公式（BS：退職給付引当金＝退職給付債務−年金資産、PL：退職給付費用＝勤務費用＋利息費用−期待運用収益）に、今回はプラスマイナス「差異」が付く。これが試験レベルでは当然に出る、本来の姿。</li><li>差異が出るのは当然：利息費用の割引率は国債の利回り（日々変動する。3%と思ったら2.5%や3.5%だった、があり得る）、年金資産の期待運用収益率も「期待＝予定」にすぎず、実際は予定より儲かる／儲からないことがある。予想と実際がずれる以上、差は必ず生じる。</li><li>BSの完成形：退職給付引当金 ＝ 退職給付債務の実績額 − 年金資産の公正な評価額 − 未認識数理計算上の差異（不利）＋未認識数理計算上の差異（有利）∓未認識過去勤務費用（不利は−、有利は＋）。</li><li>PLの完成形：退職給付費用 ＝ 勤務費用 ＋ 利息費用 − 期待運用収益 ＋ 差異の当期費用処理額（不利）− 差異の当期費用処理額（有利）。</li></ul><p class=\"mm-p mm-lead\"><strong>超紙下書き（この回の核心）</strong></p><ul class=\"mm-ul\"><li>左に退職給付引当金のT勘定、右に年金資産（資産側）と退職給付債務（負債側）のT勘定を置く前回の下書きに、期末の「差（異）勘定」を1つ追加したものが完成版。</li><li>手順：①期首残高を入れる ②勤務費用・利息費用（期首債務×割引率）・期待運用収益（期首年金資産×長期期待運用収益率）・掛金拠出・給付支払で「予測額（青）」まで動かす ③問題文の実際値（赤）との差が数理計算上の差異 ④差異は差勘定へ「反対側に転記（クロス）」する（年金資産が借方に3,000増えれば差勘定は貸方3,000、債務が貸方に2,000増えれば差勘定は借方2,000。原価計算の差異と同じ相関の発想）⑤差勘定の残高を償却年数で割って反対側へ費用処理（償却）分を入れ、その丸印の純額がPLの退職給付費用になる。</li><li>検算の型：右側T勘定の差引きが左の引当金になるルールは差異があっても成立する。差勘定の未償却残高（未認識差異）を実際値に加減すれば引当金と一致する。</li><li>仕訳は前回と同じ2本だけ（①退職給付費用／退職給付引当金で引当金を増やす、②掛金拠出・信託拠出で引当金を減らす）。下書きとリンクさせれば仕訳は簡単、という位置づけ。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：各種差異⑤（最重要・最初に詳解された標準形）</strong></p><ul class=\"mm-ul\"><li>確定給付企業年金制度。前期末：退職給付債務100,000円・年金資産80,000円 → 期首引当金20,000円。</li><li>期中：勤務費用6,000円、利息費用2,000円（100,000×割引率2%）、期待運用収益2,400円（80,000×3%）、掛金拠出4,000円、年金支払1,000円。予測額は年金資産85,400円・債務107,000円。</li><li>実際値：年金資産88,400円（予測より＋3,000＝有利差異）、債務109,000円（予測より＋2,000＝不利差異）。純額は有利差異1,000円。</li><li>費用処理：発生年度より10年定額法 → 純額1,000÷10＝100円（有利＝費用の減少）。内訳で見れば不利2,000÷10＝200円を足し、有利3,000÷10＝300円を引く形でも同じ。</li><li>退職給付費用 ＝ 6,000＋2,000−2,400−100 ＝ 5,500円。退職給付引当金 ＝ 20,000＋5,500−4,000 ＝ 21,500円。検算：109,000−88,400＋900（期末未認識有利差異＝1,000×9/10）＝21,500円。</li><li>講師曰く「この例題5ができればあとは全部できる」。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：各種差異④（期首に未認識差異がある形）</strong></p><ul class=\"mm-ul\"><li>退職一時金制度。期首債務100,000円、勤務費用5,000円、割引率3%（利息費用3,000円）、一時金支払2,000円 → 予測額106,000円、実際額104,000円 → 当期発生は有利差異2,000円（債務が予測より2,000少ない）。</li><li>例題5との違いは「差の期首勘定」があること。期首に未認識不利差異7,000円があり、10年償却のうち3年償却済み → 残り7年で償却し、当期の費用処理は7,000÷7＝1,000円（不利）。</li><li>数理計算上の差異がマイナス（有利）で出た場合は差勘定へクロスせず真下に下りる、という向きの注意がされた（プラスならクロス、マイナスなら真下。覚えるのではなく仕訳の相手勘定として当然、という説明）。</li><li>退職給付費用 ＝ 5,000＋3,000＋1,000−200（当期有利差異2,000÷10）＝ 8,800円。期首引当金は100,000−7,000＝93,000円、期末引当金 ＝ 93,000＋8,800−2,000 ＝ 99,800円。検算：104,000−4,200（期末未認識不利差異＝6,000−1,800）＝99,800円。</li></ul><p class=\"mm-p mm-lead\"><strong>差異の有利・不利の判定（理論でも問われる整理）</strong></p><ul class=\"mm-ul\"><li>昇給率：予想＜実際 → 債務増加＝不利差異。予想＞実際 → 有利差異。</li><li>割引率：期首＜期末（割引率が上がる）→ 割引結果が小さくなる → 債務減少＝有利差異。期首＞期末 → 債務増加＝不利差異。</li><li>年金資産：期待＜実際の運用成果 → 年金資産増加＝有利差異。その逆は不利差異。</li><li>判定は下書きの向きから理解すれば暗記は不要、という指導。</li></ul><p class=\"mm-p mm-lead\"><strong>過去勤務費用（もう1種類の差異）</strong></p><ul class=\"mm-ul\"><li>発生原因が違う：数理計算上の差異はパーセントの誤差（国債利回りや運用成果のずれ）だが、過去勤務費用は退職給付水準の改訂（退職金規程が変わり、もらえる退職金が一気に増えた／減った）で生じる。水準引上げ→債務増加＝不利、引下げ→有利。</li><li>金額感覚も違う：誤差の数理計算上の差異は小さい（日本の10年国債利回りは0.0x%の世界）。規程改訂の過去勤務費用は億単位で変わり得て大きい。だから処理も違う（下記の開始時期）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：各種差異⑥（過去勤務費用）</strong></p><ul class=\"mm-ul\"><li>企業年金制度。当期首に規程改訂：期首債務が140,000円から200,000円へ → 過去勤務費用60,000円（不利）が発生。期首年金資産100,000円、期首引当金40,000円（＝200,000−100,000−60,000未認識）。</li><li>期中：勤務費用8,500円、利息費用6,000円（改訂後の200,000×3%。利息は改訂後債務に掛ける点がポイント）、期待運用収益5,000円（100,000×5%）、掛金拠出30,000円、年金支払20,000円。実際値は債務194,500円・年金資産115,000円で予測と一致し、数理計算上の差異はゼロ（過去勤務費用と数理計算上の差異は同時に出ることもあり、その場合は差勘定に「か」と「す」を両方転記すればよい）。</li><li>費用処理：過去勤務費用60,000円÷20年＝3,000円。退職給付費用 ＝ 8,500＋6,000−5,000＋3,000 ＝ 12,500円。退職給付引当金 ＝ 40,000＋12,500−30,000 ＝ 22,500円。期末未認識過去勤務費用は57,000円（60,000×19/20）。</li></ul><p class=\"mm-p mm-lead\"><strong>費用処理の開始時期と方法（例題1〜3・7で確認）</strong></p><ul class=\"mm-ul\"><li>数理計算上の差異：原則は定額法・発生年度から費用処理。ただし金額が小さいため、発生年度の翌期からも容認される。問題文に指示があればそれに従い、指示がなければ原則（発生年度から）。</li><li>過去勤務費用：金額が大きいため必ず発生年度から。開始時期の指示は来ない。</li><li>例題1（発生年度より）：一時金制度、期首債務100,000円・勤務費用5,000円・割引率3%・一時金2,000円、実際額108,000円 → 不利差異2,000円÷10年＝200円、退職給付費用8,200円、引当金106,200円、未認識1,800円。</li><li>例題2（発生年度より）：実際額104,000円で有利差異2,000円 → 退職給付費用7,800円、引当金105,800円、未認識有利1,800円。</li><li>例題3（翌期より＝容認法の指示）：実際額108,000円・不利差異2,000円だが当期は償却しない → 退職給付費用は勤務費用5,000＋利息費用3,000＝8,000円、引当金106,000円、未認識は2,000円全額。</li><li>例題7（定率法）：数理計算上の差異は定率法も容認。不利差異2,000円×償却率0.206＝412円 → 退職給付費用8,412円、引当金106,412円、未認識1,588円。</li><li>遅延認識という用語：全額を一発で費用にせず、原価償却のように一定期間でじわじわ費用化すること（理論で本格的に扱う）。</li></ul><p class=\"mm-p mm-lead\"><strong>変わり種1：退職給付信託（例題8、第2節）</strong></p><ul class=\"mm-ul\"><li>制度の狙い：退職給付引当金が膨らんでBSが悪く見える企業が、すでに持っている相互保有株式（その他有価証券）を信託銀行に預けることで年金資産扱いにし、引当金を圧縮する仕組み。信託した財産は年金資産として扱う。</li><li>例題8：例題5と同型（期首債務100,000円・年金資産80,000円・勤務費用6,000円・割引率2%・年金資産の期待3%・掛金拠出4,000円）に、当期首にA社株式（帳簿価額8,000円・拠出時時価10,000円）を信託拠出。年金支払は5,000円。</li><li>新しい仕訳は信託設定の1本だけ：（借）退職給付引当金10,000（時価）／（貸）投資有価証券8,000（帳簿価額）・退職給付信託設定損益2,000（特別損益）。有価証券を時価で売ったと考えるイメージ。</li><li>期待運用収益は2か所から出る：年金基金分80,000×3%＝2,400円と、信託財産分10,000×4%（利回りが違う）＝400円。</li><li>実際値の足し忘れ注意：期末年金資産は信託を除く81,400円に信託財産の時価11,400円を足した92,800円が全体。予測合計91,800円（81,400＋10,400）との差1,000円が有利差異 → 費用処理100円。</li><li>退職給付費用5,100円（6,000＋2,000−2,400−400−100）、退職給付信託設定益2,000円、退職給付引当金11,100円（20,000＋5,100−10,000信託−4,000拠出）。引当金のマイナスは拠出が2か所（掛金4,000＋信託10,000）あることを忘れない。</li></ul><p class=\"mm-p mm-lead\"><strong>変わり種2：前払年金費用（例題9、第3節）</strong></p><ul class=\"mm-ul\"><li>年金資産の運用が大成功し、年金資産が退職給付債務（未認識差異加減後）を上回ると、退職給付引当金が借方残高になる。借方の引当金という科目は使えないので、資産の「前払年金費用」（固定資産・投資その他の資産）に振り替える。下書き自体は通常どおりで、マイナスになった分を振り替えるだけ。</li><li>例題9：期首債務10,000円・年金資産10,000円（引当金ゼロ）、勤務費用5,000円、割引率5%（利息費用500円）、期待運用収益率6%（600円）、掛金拠出5,000円、年金支払2,000円。実際値は債務13,500円（予測と一致）・年金資産16,600円（予測13,600円より＋3,000＝有利差異）。</li><li>退職給付費用 ＝ 5,000＋500−600−300（有利差異3,000÷10）＝ 4,600円。前払年金費用 ＝ 5,000−4,600 ＝ 400円（検算：16,600−13,500−2,700未認識有利＝400円）。</li></ul><h4 class=\"mm-h3\" data-sec=\"後半：資産除去債務（第22章）\">後半：資産除去債務（第22章）</h4><p class=\"mm-p mm-lead\"><strong>導入：資産除去債務とは</strong></p><ul class=\"mm-ul\"><li>EY大阪が阪急のビル37・38階を借り、床をぶち抜いて階段を作った話が導入。退去時は自腹で穴を塞いで貸主に返さなければならない＝将来必ずかかる原状回復費用。これが資産除去債務。</li><li>スターバックス等の店舗も同じで、基準導入の年に全国の店舗分の原状回復費用が何十億とBSに一気に載り、センセーショナルだったという背景。</li><li>定義：有形固定資産の取得・建設・開発・通常の使用によって生じ、除去に関して法令または契約で要求される法律上の義務（及びそれに準ずるもの）。契約＝原状回復、法令＝アスベスト（有害物質）を含む建物の慎重な取壊し費用など。</li></ul><p class=\"mm-p mm-lead\"><strong>例題1：資産除去債務の一生（全体像・最重要）</strong></p><ul class=\"mm-ul\"><li>建物を6,000円で取得（耐用年数3年・残存ゼロ・定額法）。3年後の除去支出見積り2,000円、割引率5%。</li><li>取得時：資産除去債務 ＝ 2,000÷1.05³ ≒ 1,728円（現在価値。退職給付債務と同じ発想）。負債は固定負債に計上。仕訳は（借）建物7,728／（貸）現金預金6,000・資産除去債務1,728。</li><li>取得原価に債務分を足し込む理由は「投資の回収目標の引上げ」：この建物は6,000円儲けてもまだ赤字で、除去費用込みの7,728円以上稼いで初めて黒字になる。だから借方の固定資産は回収目標として引き上げておく。</li><li>決算時：①減価償却費2,576円／年（7,728÷3年。除去費用分1,728÷3＝576円が上乗せされている）②時の経過で債務が増える：利息費用86円（1,728×5%）→債務1,814円、翌年91円→1,905円、最終年95円（差額）→2,000円ぴったり。利息費用は「時の経過で負債が増える費用」で、退職給付の利息費用と同じ。</li><li>履行時（問1・実際2,000円）：建物と累計額を取り崩し、資産除去債務2,000／現金預金2,000で消す。</li><li>問2（実際2,500円）：見積り2,000円との差500円は履行差額として損益に計上する。</li><li>紙下書き：右（上）に資産除去債務の推移、左（下）に建物帳簿価額の推移を並べる型。債務の相手勘定は建物、と捉える。</li></ul><p class=\"mm-p mm-lead\"><strong>表示（㉒－4）</strong></p><ul class=\"mm-ul\"><li>資産除去債務は原則として固定負債（履行が1年以内なら流動負債）。</li><li>PLは3つとも「本体の減価償却費と同じ区分」：①除去費用の費用配分額（上乗せ分の償却576円）、②時の経過による調整額（利息費用86円等）、③履行差額（500円）。本社ビルなら販管費、遊休・投資用不動産なら営業外費用、というように本体に付ける。</li></ul><p class=\"mm-p mm-lead\"><strong>例題2：将来キャッシュ・フローと割引率①（プチ論点＋隠れポイント2つ）</strong></p><ul class=\"mm-ul\"><li>見積りは減損と同じく最頻値法と期待値法の選択適用。資料：1,100円（30%）・1,000円（60%）・800円（10%）、耐用3年。</li><li>問1（最頻値）：最も可能性の高い1,000円 → 資産除去債務 ＝ 1,000÷1.02³ ≒ 942円、建物6,942円。</li><li>問2（期待値）：1,100×30%＋1,000×60%＋800×10% ＝ 1,010円 → 資産除去債務 ＝ 1,010÷1.02³ ≒ 952円、建物6,952円。</li><li>隠れポイント①：割引率は無リスクの2%（長期国債）を使う。追加借入利子率8%はダミー資料。資産除去債務は法令・契約で絶対に払わなければならないものだから自社の信用リスクは関係なく、リスクフリーで割り引く。</li><li>隠れポイント②：税率40%もダミー。建物の取得原価が税引前で載る以上、比べる将来CFも割引率も税引前で統一し、税効果は考えない。</li></ul><p class=\"mm-p mm-lead\"><strong>例題3：将来キャッシュ・フローと割引率②（インフレ、プチ論点）</strong></p><ul class=\"mm-ul\"><li>技術革新・乖離リスクを考慮した支出見積り1,300円はインフレ補正前。インフレ率年1%×3年 → 1,300×1.01³ ≒ 1,339円が3年後の金額（今年100円のジュースが来年101円になるのと同じ）。</li><li>資産除去債務 ＝ 1,339÷1.02³ ≒ 1,262円、建物7,262円（6,000＋1,262）。手順は「インフレで膨らませてから割り引く」。</li></ul><p class=\"mm-p mm-lead\"><strong>例題4：敷金（プチ論点）</strong></p><ul class=\"mm-ul\"><li>一人暮らしの敷金のうち返ってこない分は、実質的に借主が負担する原状回復費用＝本来は資産除去債務と同じ扱いが原則。</li><li>原則法：敷金5,000円のうち返還されない2,000円を平均入居期間5年・割引率2%で割り引く → 2,000÷1.02⁵ ≒ 1,811円を有形固定資産と資産除去債務に計上し、償却362円（1,811÷5年）・利息費用36円（1,811×2%）を毎期処理する。</li><li>容認法（実務の落としどころ）：割引計算が大変なため、返還されない2,000円をそのまま平均入居期間5年で償却するだけの処理が認められる → 敷金の償却400円／年。講師の実務でもこちらを採ってもらうことが多かったという。</li><li>償却期間は契約期間3年ではなく「平均的な入居期間5年」を使う（契約期間は更新のタイミングにすぎない）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題5：見積りの変更①（増加・最重要）</strong></p><ul class=\"mm-ul\"><li>建物6,000円・耐用5年。当初見積り2,000円・当初割引率5% → 資産除去債務1,567円（2,000÷1.05⁵）、建物7,567円。初年度：減価償却費1,513円（7,567÷5年）、利息費用78円（1,567×5%）。</li><li>1年後に見積りが2,500円へ増加（＋500円）。増加分は「新たな負債が発生した」と捉え、変更時の割引率4%で割り引く → 500÷1.04⁴ ≒ 427円。この分だけ資産除去債務も建物も増やす（債務が増えれば回収目標も引き上げる）。下書きには各金額に紐づく割引率（当初分5%・増加分4%）を書いておくのが講師のおすすめ。</li><li>翌年：減価償却費1,620円（帳簿価額6,481円＝7,567−1,513＋427 を残り4年で）、利息費用99円（当初分の82円＝（1,567＋78）×5% ＋ 増加分の17円＝427×4%。割引率が2本走る）。</li><li>答え：建物7,994円・減価償却累計額△3,133円・資産除去債務2,171円、費用合計1,719円（1,620＋99）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題6：見積りの変更②（減少）</strong></p><ul class=\"mm-ul\"><li>初期条件は例題5と同じ（見積り2,000円→PV1,567円・建物7,567円・償却1,513円・利息78円）。1年後に見積りが1,500円へ減少（−500円）。</li><li>減少は「体の中のものが減っただけ」なので、変更時の4%ではなく負債計上時の割引率5%で割り引く → 500÷1.05⁴ ≒ 411円の減少。資産除去債務が減れば回収目標も引き下げてよいので、建物も411円減らす。</li><li>翌年：減価償却費1,411円（帳簿価額5,643円＝7,567−1,513−411 を残り4年で）、利息費用62円（（1,567＋78−411）×5%）。</li><li>答え：建物7,156円・減価償却累計額△2,924円・資産除去債務1,296円、費用合計1,473円（1,411＋62）。</li></ul><p class=\"mm-p mm-lead\"><strong>例題7：見積りの変更③（増加の後に減少）</strong></p><ul class=\"mm-ul\"><li>建物本体24,000円・耐用5年。当初見積り8,000円・割引率4% → 資産除去債務6,575円（8,000÷1.04⁵）、建物30,575円。初年度：償却6,115円、利息263円（6,575×4%）。</li><li>2年目に見積り10,000円へ増加（＋2,000円）：変更時の5%で割り引き増加分1,645円（2,000÷1.05⁴）。翌年の償却6,526円・利息356円。</li><li>3年目に見積り8,500円へ減少（−1,500円）：減少分が当初分（4%・8,000円）と増加分（5%・2,000円）のどちらから減ったか特定できないため、加重平均割引率を使う → 4%×8,000/10,000＋5%×2,000/10,000 ＝ 4.2%（4%の食塩水8,000と5%の食塩水2,000を混ぜた濃度、というイメージ）。減少額は現在価値で1,326円。</li><li>×7年3月期：減価償却費6,084円、利息費用316円（加重平均4.2%で統一して計算）。答え：建物30,894円・減価償却累計額△18,725円・資産除去債務7,829円、費用合計6,400円（6,084＋316）。</li><li>絶対にやってはいけないこと：減少時にその時点の新しい割引率（この問題では4.8%）を使うこと。4.8%はダミー資料。減ったときに使うのは「それまで計算してきた体の中の割引率」。</li><li>まとめの型：増加→変更時の新たな割引率／減少→負債計上時の割引率／増加後に減少し特定できない→加重平均。逆に「減少の後に増加」なら、減少は当初率、増加分だけ変更時率で、加重平均は出てこない。</li></ul><p class=\"mm-p mm-lead\"><strong>例題8：複数の有形固定資産から構成される場合（プチ論点）</strong></p><ul class=\"mm-ul\"><li>設備A（取得原価15,000円・耐用9年）と設備B（9,000円・耐用3年、3年ごとに更新）を一体で使用。Aの除去支出700円、Bの除去支出300円、割引率0%。</li><li>ポイント①：資産除去債務の対象は「固定資産の耐用年数の最後にかかるもの」だけ。途中のB更新時の300円は対象外で、最後のA＋B同時除去の1,000円だけを債務にする。</li><li>ポイント②：引き上げるのはメインの設備Aの取得原価 → 設備A16,000円（15,000＋1,000）・資産除去債務1,000円（BはあってこそのAではなく、AがあってこそのB）。</li><li>途中（×4年・×7年）のB除去支出300円は固定資産除却損として単なる費用にし、最終年（×10年）に債務1,000円を取り崩して支払う。</li></ul><p class=\"mm-p mm-lead\"><strong>例題9：使用の都度発生する場合（プチ論点）</strong></p><ul class=\"mm-ul\"><li>工場が土地をじわじわ汚染し、除去時に土を入れ替えるイメージ。除去支出総額600円のうち300円は取得時に発生し、残り300円は毎期末100円ずつ発生する。建物1,500円・耐用3年・割引率10%。</li><li>考え方は「例題5（見積りの増加）が3回繰り返される」だけ。取得時：300÷1.1³ ≒ 225円 → 建物1,725円。1年目末の新規発生分：100÷1.1² ≒ 83円、2年目末：100÷1.1 ≒ 91円、最終年：割引く期間がないので100円そのまま。各発生の都度、債務と建物を同額増やす。</li><li>原則法：増やした建物を残存耐用年数で償却するため減価償却費が575円→617円→807円と後半に膨らむ（利息費用は23円・33円・45円、合計598円・650円・852円）。費用が後ろ倒しに見えるのがデメリット。最終的に債務は600円になり、予定どおり履行して差額なし。</li><li>容認法：新規発生分を資産計上した期に同額をそのまま償却してしまう方法。減価償却費は658円・666円・675円とほぼイコールに平準化される（合計681円・699円・720円）。</li></ul><p class=\"mm-p mm-lead\"><strong>Master English</strong></p><ul class=\"mm-ul\"><li>退職給付：Actuarial Gains and Losses（数理計算上の差異。Actuarialは保険数理のプロ＝アクチュアリーの形容詞形）、Past Service Cost（過去勤務費用）、Unrecognized 〜（未認識〜）、Expected Amount／Actual Amount（予測額／実際額）、Expected／Actual Salary Increase Rate（予測／実際昇給率）、Expected／Actual Rate of Return on Plan Assets（期待／実際運用収益率）、Remaining Service Period（残存勤務期間）、Years of Service（勤続）、Retirement Benefit Trust（退職給付信託）、Prepaid Pension Cost（前払年金費用）、Employee Contributions（従業員拠出）。</li><li>資産除去債務：Asset Retirement Obligation（ARO）、Accretion Expense（時の経過による調整額＝利息費用。accretionは積み重なって増えるニュアンス）、Leasehold Deposit（敷金）、その償却は Amortization of Leasehold Deposits。</li><li>センテンス：年金資産の期待運用収益と実際運用収益との差が数理計算上の差異を生じさせる（Differences between the expected and actual return on plan assets give rise to actuarial gains and losses）。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>退職給付は「超紙下書き」をマスターすればどんな問題でも解ける。公式（㉑Ⅱ－2）を丸覚えするのではなく、下書きを扱えるようになることが目的で、将来の連結退職給付でも同じ下書きが使える。</li><li>差異の向きが全てを決める。差勘定への転記はプラスの差異ならクロス、マイナスの差異なら真下。向きを間違えると退職給付費用がぶっ飛ぶので最注意。期首の未認識差異を逆側に書くことも同様に致命的。</li><li>例題5（退職給付）が標準形で最重要。まずこれを完璧にすること。</li><li>数理計算上の差異と過去勤務費用は発生原因（パーセントの誤差か、規程改訂か）と金額の大きさが違うから、費用処理の開始時期も違う。数理は原則発生年度から・翌期からも容認、過去勤務費用は必ず発生年度から（指示は来ない）。</li><li>差異の有利・不利は暗記ではなく下書きの向きと仕訳のイメージで判断できるようにする（理論の○×でも問われる）。</li><li>資産除去債務は例題1（全体像）と例題5・6・7（見積りの変更）が超大事で頻出。それ以外（例題2〜4・8・9）はプチ論点という整理でよい。</li><li>資産除去債務の割引率は無リスク（リスクフリー）。自社の追加借入利子率はダミー。会社が潰れても払わなければならない義務だから信用リスクを加味しない。将来CF・割引率とも税引前で統一し、税率はダミー。</li><li>見積りの変更の割引率の使い分けが核心：増えたら変更時の新しい割引率、減ったら負債計上時の（体の中の）割引率、増えてから減って特定できなければ加重平均。その時点の新しい割引率を減少に使うのは絶対にダメ（ダミー資料に引っかからない）。</li><li>資産除去債務の相手勘定は建物（有形固定資産）。債務が増えれば回収目標である資産も増やし、減れば減らす。下書きは上が債務・下が固定資産で連動させる。</li><li>仕訳は試験中は切らなくても下書きだけで解けるようになるのが目標。練習中は下書きを写して手を動かし、体に染み込ませること。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（計算）テキスト4 第21章Ⅱ「退職給付会計Ⅱ」（㉑Ⅱ－1〜）：第1節 各種差異（数理計算上の差異・過去勤務費用・遅延認識・処理方法の表。例題1〜7）、第2節 退職給付信託（例題8）、第3節 前払年金費用（例題9）。例題1〜9をすべて扱った。第21章Ⅰ（退職給付①）は前回処理済み。</li><li>財務会計論（計算）テキスト4 第22章「資産除去債務」（㉒－1〜）：第1節 意義、第2節 会計処理（計上・算定・除去費用の配分・時の経過による調整・履行・表示。例題1〜3）、第3節 賃借契約に関連する敷金（例題4）、第4節 見積りの変更（例題5〜7）、第5節 資産除去債務が複数の有形固定資産から構成される場合（例題8）、第6節 資産除去債務が使用の都度発生する場合（例題9）。例題1〜9をすべて扱った。</li><li>宿題：個別計算問題集 21-3〜6・22-1〜5（edulio確認済み）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ BS・PLの完成形公式（未認識差異を加減する形）を、差異が出る理由（割引率・運用収益は予想にすぎない）とあわせて説明できる</li><li class=\"mm-check\">☐ 超紙下書き（引当金T勘定＋年金資産・債務T勘定＋差勘定）を書き、予測額→実際値→差異の転記（プラスはクロス・マイナスは真下）→償却までを通せる</li><li class=\"mm-check\">☐ 例題5型（債務100,000・年金80,000、純額有利差異1,000、退職給付費用5,500・引当金21,500、未認識900）を再現できる</li><li class=\"mm-check\">☐ 例題4型（期首未認識不利差異7,000・3年償却済み→残り7年で1,000、当期有利差異との併存で費用8,800・引当金99,800）を再現できる</li><li class=\"mm-check\">☐ 昇給率・割引率・運用成果の予想と実際の大小から有利／不利差異を判定できる</li><li class=\"mm-check\">☐ 数理計算上の差異と過去勤務費用の発生原因・金額感覚・費用処理開始時期の違い（数理は翌期からも容認、過去勤務費用は必ず発生年度から）を言える</li><li class=\"mm-check\">☐ 例題6型（規程改訂で債務140,000→200,000、過去勤務費用60,000÷20年、利息は改訂後債務×割引率、費用12,500・引当金22,500）を再現できる</li><li class=\"mm-check\">☐ 翌期開始の容認（例題3型：償却せず費用8,000）と定率法（例題7型：2,000×0.206＝412）を使い分けられる</li><li class=\"mm-check\">☐ 退職給付信託の設定仕訳（時価で引当金を減らし、帳簿価額との差を退職給付信託設定損益にする）と、期待運用収益が年金基金分・信託分の2か所から出ること、実際値に信託財産の時価を足し忘れないことを押さえた（例題8型）</li><li class=\"mm-check\">☐ 年金資産が債務を上回ると前払年金費用（資産）へ振り替える処理と表示区分（投資その他の資産）を言える（例題9型）</li><li class=\"mm-check\">☐ 資産除去債務の定義（法令・契約で要求される法律上の義務）と、取得時に現在価値で負債計上し同額を資産の取得原価に足す理由（投資の回収目標の引上げ）を説明できる</li><li class=\"mm-check\">☐ 例題1型の一生（2,000÷1.05³＝1,728、建物7,728、償却2,576、利息86・91・95で債務が2,000に育ち、履行差額は損益）を再現できる</li><li class=\"mm-check\">☐ 表示ルール（債務は原則固定負債、償却分・利息・履行差額はいずれも本体の減価償却費と同じPL区分）を言える</li><li class=\"mm-check\">☐ 最頻値法と期待値法は選択適用で問題の指示に従うこと、割引率は無リスク・税引前で統一し、追加借入利子率と税率はダミーであることを押さえた（例題2型：最頻値942・期待値1,010→952）</li><li class=\"mm-check\">☐ インフレは「膨らませてから割り引く」手順で処理できる（例題3型：1,300×1.01³＝1,339→1,262）</li><li class=\"mm-check\">☐ 敷金は原則法（1,811円を資産・債務に計上）と容認法（返還されない額÷平均入居期間）の2通りがあり、期間は契約期間ではなく平均入居期間を使うことを言える（例題4型）</li><li class=\"mm-check\">☐ 見積りの変更で、増加は変更時の割引率・減少は負債計上時の割引率・増加後の減少で特定できない場合は加重平均、という使い分けができる（例題5型：427、例題6型：411）</li><li class=\"mm-check\">☐ 例題7型（増加1,645→減少を加重平均4.2%で1,326、費用合計6,400・債務7,829）を再現でき、減少時にその時点の新しい割引率を使わない理由を言える</li><li class=\"mm-check\">☐ 複数資産では最後の除去だけを債務対象とし、引き上げは主たる資産の取得原価に行うこと、途中の除去支出は固定資産除却損になることを言える（例題8型）</li><li class=\"mm-check\">☐ 使用の都度発生は「見積り増加の繰り返し」として処理でき、原則法（費用が後半に偏る）と容認法（発生期に同額償却し平準化）の違いを説明できる（例題9型：225・83・91・100）</li></ul>", "<h3 class=\"mm-h2\" data-sec=\"1. この回の全体像\">1. この回の全体像</h3><p class=\"mm-p\">テキスト4 第21章Ⅰ「退職給付会計Ⅰ」を通しで扱った回で、この回は前半のみで完結した（講師冒頭の宣言通り）。進め方が特徴的で、テキストの節の順番通りではなく、まず例題1で「退職給付債務がなぜ増えるか」の仕組みを腹落ちさせ、次に一時金のみの例題6、続けて一時金＋年金併用の例題7（この回の本命）へ一気に進み、紙下書き（年金資産と退職給付債務を向かい合わせ、差額を引当金にするT勘定）を固めた。その後に例題4（年金資産のみ）・例題5（年金制度のみ）をPDF配布で軽く確認し、応用2論点として例題8（従業員拠出）と例題2・3（給付算定式基準）を処理した。締めはMaster English。各種差異（数理計算上の差異・過去勤務費用）は「生じていないものとする」前提で、第21章Ⅱは次回（計算第13回）送り。宿題は個別問題集21-1・21-2。</p><h3 class=\"mm-h2\" data-sec=\"2. 講義の流れと重要ポイント\">2. 講義の流れと重要ポイント</h3><h4 class=\"mm-h3\" data-sec=\"導入：退職給付の実感（冒頭の体験談）\">導入：退職給付の実感（冒頭の体験談）</h4><ul class=\"mm-ul\"><li>監査法人（EY）の退職金の話から入った。パートナー級まで勤め上げると退職金は3億〜5億円にもなるという話で、根拠としてEYのBSに退職給付引当金と役員退職慰労引当金（文字起こしでは「役員退職中付引当金」）の2行が載り、人数が約10分の1の役員側の引当金が約10倍＝1人当たり約100倍、という見方を示した。講師自身は7年で辞めて退職金200万円だったという対比つき。</li><li>定年退職した柳さん（EY大阪の上司）との飲み会の話（退職金は「何億単位」と本人談、1億円をブラジル国債に投じた等）は余談だが、「退職給付は桁違いに大きい負債」という実感付けが狙い。</li></ul><h4 class=\"mm-h3\" data-sec=\"例題1：退職給付債務の仕組み（テキスト㉑Ⅰ－5〜6、第2節）\">例題1：退職給付債務の仕組み（テキスト㉑Ⅰ－5〜6、第2節）</h4><p class=\"mm-p mm-lead\"><strong>設定と下書き（テキスト5ページの図が核心）</strong></p><ul class=\"mm-ul\"><li>予想勤務年数15年、退職時の退職給付見込額15,000円、各期の発生額は期間定額で1,000円（＝15,000÷15年）、割引率5%。</li><li>当期首（勤務13年経過・退職まで残り2年）：発生済み見込額13,000円を2年割り引く → 退職給付債務 ＝ 13,000÷1.05² ≒ <strong>11,791円</strong>。</li><li>当期末（勤務14年・残り1年）：発生済み見込額14,000円を1年割り引く → 退職給付債務 ＝ 14,000÷1.05 ≒ <strong>13,333円</strong>。</li></ul><p class=\"mm-p mm-lead\"><strong>債務が増える理由は2つだけ</strong></p><ul class=\"mm-ul\"><li>勤務費用：当期1年働いたことで発生額が1コマ（1,000円）積み増された分を割り引いたもの ＝ 1,000÷1.05 ≒ <strong>952円</strong>。「この人が1年勤務したから払う退職金が増えた」という意味。</li><li>利息費用：退職金は後払いであり、従業員が会社に貸しているのと同じ状態だから利息が上乗せされる ＝ 期首債務11,791×5% ≒ <strong>590円</strong>。</li><li>検算：11,791＋952＋590＝13,333（期首債務＋勤務費用＋利息費用＝期末債務）。四捨五入の端数（1円ずれ程度）を除き必ず一致する関係として押さえる。</li><li>仕訳の形：（借）退職給付費用 1,542／（貸）退職給付引当金 1,542。退職給付費用は給料の後払いなのでPLでは販管費、退職給付引当金はBSの固定負債（ワンイヤールールの適用はなく、1年以内に辞める人の分も含めて全額固定負債）。</li></ul><h4 class=\"mm-h3\" data-sec=\"例題6：一時金制度のみ（テキスト㉑Ⅰ－19、第3節）\">例題6：一時金制度のみ（テキスト㉑Ⅰ－19、第3節）</h4><ul class=\"mm-ul\"><li>ここから紙下書きを導入。退職給付債務のT勘定（負債フォーム：右に期首、右に増・左に減）に期首から期末へ動かしていく。</li><li>期首債務100,000円、勤務費用6,000円、利息費用＝100,000×3%（割引率）＝3,000円、退職一時金支払2,000円。</li><li>期末債務 ＝ 100,000＋6,000＋3,000－2,000 ＝ <strong>107,000円</strong>。一時金制度は年金資産がない（丸裸）ので、引当金＝債務そのもの ＝ <strong>107,000円</strong>。</li><li>PLの退職給付費用 ＝ 勤務費用＋利息費用 ＝ <strong>9,000円</strong>。仕訳は勤務・利息を分けず1本（9,000）でよく、支払いは（借）退職給付引当金 2,000／（貸）現金預金 2,000で取り崩す。</li></ul><p class=\"mm-p mm-lead\"><strong>一時金制度と年金制度の違い（テキスト㉑Ⅰ－1）</strong></p><ul class=\"mm-ul\"><li>一時金＝退職時に一括で払う（運用する時間がないので企業のBSのキャッシュからそのまま払う）。年金＝退職後、亡くなるまで分割で払う（分割の間に原資を運用できる）。</li><li>年金制度の仕組み：毎月の給料から天引きした分を年金基金等の外部機関へ渡す行為が「拠出（掛金の拠出）」。基金はそれを有価証券等で運用し、退職後はその塊（年金資産）を取り崩して月々支払う。</li></ul><h4 class=\"mm-h3\" data-sec=\"例題7：一時金＋年金併用（テキスト㉑Ⅰ－21〜22）— この回の本命\">例題7：一時金＋年金併用（テキスト㉑Ⅰ－21〜22）— この回の本命</h4><p class=\"mm-p mm-lead\"><strong>紙下書きの型</strong></p><ul class=\"mm-ul\"><li>T勘定を向かい合わせに書く：右側に退職給付債務（負債フォーム）と年金資産（資産フォーム）を置き、その差額（右の差し引き）が左の退職給付引当金になる、という構造。引当金Tは「期首＋退職給付費用－拠出・一時金」で追い、最後に「期末債務－期末年金資産＝期末引当金」で検算できる。</li><li>転記のルール：債務が動けば引当金も動く。ただし年金給付は債務と年金資産が同額減るので引当金は動かない（転記しても＋2,000・－2,000で時間の無駄＝転記しない）。拠出は年金資産を買う行為だから、買った分だけ引当金が減る（借方に転記）。</li></ul><p class=\"mm-p mm-lead\"><strong>数値</strong></p><ul class=\"mm-ul\"><li>期首：債務100,000円・年金資産80,000円 → 期首引当金 <strong>20,000円</strong>（足りない分だけ引当てる）。</li><li>当期の動き：勤務費用5,000円・利息費用3,000円・期待運用収益2,400円・掛金拠出4,000円・退職年金支払2,000円・退職一時金支払1,000円。</li><li>PL：退職給付費用 ＝ 勤務費用5,000＋利息費用3,000－期待運用収益2,400 ＝ <strong>5,600円</strong>（費用が増えるのを眺めず、年金資産の運用で2,400浮かせた純額、という捉え方）。</li><li>期末：年金資産 ＝ 80,000＋2,400＋4,000－2,000 ＝ <strong>84,400円</strong>、債務 ＝ 100,000＋5,000＋3,000－2,000－1,000 ＝ <strong>105,000円</strong>、引当金 ＝ 105,000－84,400 ＝ <strong>20,600円</strong>（引当金Tでも 20,000＋5,600－4,000－1,000＝20,600で一致）。</li><li>仕訳は実質2本だけ：（借）退職給付費用 5,600／（貸）退職給付引当金 5,600 と、引当金の取崩し（拠出4,000・一時金1,000はいずれも貸方現金預金）。退職年金の支払は仕訳なし。</li><li>公式は後から確認する位置づけ：BSは「引当金＝債務－年金資産」（㉑Ⅰ－3）、PLは「退職給付費用＝勤務費用＋利息費用－期待運用収益」（㉑Ⅰ－14）。下書きの意味が分かれば公式は自明、という順序。</li></ul><h4 class=\"mm-h3\" data-sec=\"例題4・例題5：PDF配布で概説（テキスト㉑Ⅰ－12、㉑Ⅰ－15〜16）\">例題4・例題5：PDF配布で概説（テキスト㉑Ⅰ－12、㉑Ⅰ－15〜16）</h4><ul class=\"mm-ul\"><li>例題4（年金資産のみに着目）：期首年金資産80,000円×長期期待運用収益率4% ＝ 期待運用収益 <strong>3,200円</strong>。期末年金資産 ＝ 80,000＋3,200＋拠出5,000－年金支払2,000 ＝ <strong>86,200円</strong>。</li><li>例題5（年金制度のみ）：例題7の簡単版。勤務費用6,000円・利息費用＝100,000×3%＝3,000円・期待運用収益＝80,000×4%＝3,200円・拠出5,000円・年金支払2,000円。<ul class=\"mm-ul\"><li>PL：退職給付費用 ＝ 6,000＋3,000－3,200 ＝ <strong>5,800円</strong>。BS：期末債務107,000円・期末年金資産86,200円 → 期末引当金 <strong>20,800円</strong>（20,000＋5,800－5,000でも一致）。</li><li>テキストは勤務・利息・期待を分けて仕訳しているが、純額5,800の1本でよい（講師の型）。</li></ul></li></ul><h4 class=\"mm-h3\" data-sec=\"応用① 例題8：従業員拠出（テキスト㉑Ⅰ－25〜26、第4節）\">応用① 例題8：従業員拠出（テキスト㉑Ⅰ－25〜26、第4節）</h4><ul class=\"mm-ul\"><li>例題5と数値は全く同じ。唯一の違いは「掛金拠出額5,000円のうち1,500円は従業員負担分」という指示。</li><li>従業員拠出とは、給料天引きの強制分に加え、老後不安等から従業員が自腹で多めに運用してもらう分。その1,500円は会社の費用ではない。</li><li>処理の肝：1,500は下書きの<strong>欄外</strong>に書く。PLだけを減らし、BSは減らさないため。<ul class=\"mm-ul\"><li>PL：退職給付費用 ＝ 5,800－1,500 ＝ <strong>4,300円</strong>。BS：退職給付引当金 <strong>20,800円</strong>（例題5と同額、影響なし）。</li><li>仕組み（仕訳）：給料支払時に従業員預り金1,500を立て、拠出時に取り崩す相手勘定が「退職給付引当金」ではなく「退職給付費用」になる。だから引当金（BS）は無影響で、費用（PL）だけが減る。テキストの簡便処理は（借）退職給付引当金 5,000／（貸）現金預金 3,500・退職給付費用 1,500。</li></ul></li><li>従業員拠出を採る企業は増えており、出題可能性ありと明言された。</li></ul><h4 class=\"mm-h3\" data-sec=\"応用② 例題2・例題3：給付算定式基準（テキスト㉑Ⅰ－7〜9）\">応用② 例題2・例題3：給付算定式基準（テキスト㉑Ⅰ－7〜9）</h4><p class=\"mm-p mm-lead\"><strong>2つの基準は選択適用</strong></p><ul class=\"mm-ul\"><li>期間定額基準：見込額を全勤務期間で均等割りする簡便な方法（例題1の前提）。メリットは計算が早い。</li><li>給付算定式基準：退職金規程の給付算定式どおりに各期へ帰属させる正確な方法。普通は初期は少なく後期に大きく増える。</li><li>どちらが原則・容認ではなく選択適用（正確さ vs 簡便さのトレードオフ）。</li></ul><p class=\"mm-p\"><strong>例題2</strong>（規程：10年未満0・10年以上400円・20年以上500円、予想勤務25年、当期末14年目、金額はテキストの円表示）</p><ul class=\"mm-ul\"><li>期間定額基準：500÷25年＝20/年 ×14年 ＝ <strong>280円</strong>。</li><li>給付算定式基準：最初の10年は400÷10年＝40/年、次の10年は（500－400）÷10年＝10/年 → 40×10年＋10×4年 ＝ <strong>440円</strong>。</li><li>用語：割引前の金額が「退職給付見込額」、割り引いた後が「退職給付債務」。</li></ul><p class=\"mm-p\"><strong>例題3</strong>（規程：10年未満0・10年以上100円・20年以上500円。20年以上の水準が著しく高い＝著しく後加重）</p><ul class=\"mm-ul\"><li>後加重が著しい場合は費用配分の後期集中（費用計上の先延ばし・負債の過少計上の疑い）を避けるため、給付が均等に生じるとみなして補正する。問題文に「著しく高い水準」という指示が付く。</li><li>問1（予想勤務25年・当期末14年目）：補正後は500÷20年＝25/年 ×14年 ＝ <strong>350円</strong>。</li><li>問2（予想勤務16年・当期末14年目）：引っ掛け。16年で退職する人は500円のテーブルに届かず100円で頭打ち → 最初の10年に10/年（＝100÷10年）を帰属させ、それ以降は帰属させない → 10×10年 ＝ <strong>100円</strong>。</li></ul><h4 class=\"mm-h3\" data-sec=\"締めとMaster English\">締めとMaster English</h4><ul class=\"mm-ul\"><li>総括：退職給付は「純額で捉える」科目。BSも（債務－年金資産）＝引当金、PLも（勤務＋利息－期待運用収益）＝退職給付費用という純額発想で下書きの意味が通る。問われるのはBSの引当金かPLの退職給付費用かの2か所しかない。</li><li>Master English（BS）：Provision for Retirement Benefits（退職給付引当金）、Defined Benefit Obligation（退職給付債務、DBO）、Plan Assets（年金資産。年金制度に帰属する資産だからPlan）。</li><li>Master English（PL）：Retirement Benefit Expenses、Service Cost（勤務費用）、Interest Cost（利息費用）、Expected Return on Plan Assets（期待運用収益）、Contributions（拠出額）、Pension Benefits（年金給付）、Lump-sum Payments（退職一時金。lump＝塊で一括払いの意）。</li><li>センテンス：引当金は債務から年金資産を控除（less）して算定すること、退職給付費用は勤務費用と利息費用の合計（sum of）から期待運用収益を控除したもの、退職給付は年金または退職一時金として支給される（paid either as pension benefits or lump-sum payments）こと。</li></ul><h3 class=\"mm-h2\" data-sec=\"3. 植田講師が強調した点\">3. 植田講師が強調した点</h3><ul class=\"mm-ul\"><li>例題7がこの回の最重要例題。「例題7ができる人は卒業」という言い方で、紙下書きを手が勝手に動くまで反復するよう求められた。例題4・5はその部品にすぎない。</li><li>紙下書きの型：年金資産と退職給付債務を向かい合わせに書き、右の差し引き＝左の引当金にする。期末は「債務－年金資産＝引当金」で検算できる（時間がなければ検算は省略可）。</li><li>転記の取捨：年金給付は債務・年金資産が同額減って引当金は動かないので転記しない。拠出と一時金は引当金を減らす側に転記する、という動きのロジックを理解してから機械化すること。</li><li>仕訳は純額で1〜2本にまとめるのが正解の形。勤務費用・利息費用・期待運用収益を分けて切る必要はなく、退職給付債務そのものの仕訳も切らない。</li><li>問われる場所は2か所だけ（BSの退職給付引当金か、PLの退職給付費用か）。ここを確実に取る科目だという位置づけ。</li><li>従業員拠出（例題8）は「PLだけ減らす・BSは減らさない」。だから下書きでは欄外に書く、という書き分け自体が解法。</li><li>給付算定式基準で「著しく高い水準」と言われたら補正する。問2型の「予想勤務年数が上限テーブルに届かない」引っ掛け（頭打ち）にも注意。</li><li>表示：退職給付引当金は固定負債（ワンイヤールールなし）、退職給付費用は給料の後払いとして販管費（テキスト上は売上原価又は販管費）。</li></ul><h3 class=\"mm-h2\" data-sec=\"4. テキスト対応箇所\">4. テキスト対応箇所</h3><ul class=\"mm-ul\"><li>財務会計論（計算）テキスト4 第21章Ⅰ「退職給付会計Ⅰ」（㉑Ⅰ－1〜27）：第1節 総論（退職給付の分類：一時金／年金、内部積立／外部積立、確定給付型／確定拠出型）、第2節 企業年金制度（退職給付引当金の算定、退職給付債務・勤務費用・利息費用、期間定額基準／給付算定式基準、年金資産・期待運用収益、会計処理、退職給付費用の算定、表示）、第3節 退職一時金制度、例題7（両制度の併用）、第4節 従業員拠出がある企業年金制度。例題1〜8をすべて扱った（講義の実施順は例題1→6→7→4→5→8→2→3）。</li><li>第21章Ⅱ「退職給付会計Ⅱ」（数理計算上の差異・過去勤務費用・退職給付信託・前払年金費用）は次回・計算第13回の前半で扱う。本回は各種差異が生じていない前提。</li><li>宿題：個別計算問題集 21-1・21-2（edulio確認済み）。</li></ul><h3 class=\"mm-h2\" data-sec=\"5. 復習チェックリスト\">5. 復習チェックリスト</h3><ul class=\"mm-ul\"><li class=\"mm-check\">☐ 例題1型で、期首債務11,791（13,000÷1.05²）→期末債務13,333（14,000÷1.05）の下書きを描き、勤務費用952・利息費用590で検算できる</li><li class=\"mm-check\">☐ 退職給付債務が増える理由は勤務費用と利息費用の2つだけ、と利息費用＝期首債務×割引率の理由（後払い＝従業員が貸している状態）を説明できる</li><li class=\"mm-check\">☐ 一時金制度と年金制度の違い（一括／分割、運用の有無、拠出の意味）を言える</li><li class=\"mm-check\">☐ 例題6型（一時金のみ：期末債務・引当金107,000、退職給付費用9,000）を紙下書きで再現できる</li><li class=\"mm-check\">☐ 紙下書きの型（年金資産と債務を向かい合わせ、右の差し引き＝引当金）と、年金給付は転記しない・拠出と一時金は引当金を減らす、という転記ルールを使える</li><li class=\"mm-check\">☐ 例題7型（併用：退職給付費用5,600、期末引当金20,600、期末債務105,000・期末年金資産84,400）を再現し、検算までできる</li><li class=\"mm-check\">☐ 例題4型（期待運用収益＝期首年金資産×長期期待運用収益率＝3,200、期末年金資産86,200）を計算できる</li><li class=\"mm-check\">☐ 例題5型（年金のみ：退職給付費用5,800、期末引当金20,800）を純額1本の仕訳で処理できる</li><li class=\"mm-check\">☐ 例題8型（従業員拠出）で、従業員負担1,500を欄外処理してPLだけを4,300にし、引当金20,800は変えない処理ができる</li><li class=\"mm-check\">☐ 期間定額基準と給付算定式基準は選択適用であることと、それぞれのメリット（簡便／正確）を言える</li><li class=\"mm-check\">☐ 例題2型（期間定額280／給付算定式440）と例題3型（著しく後加重なら補正して350、頭打ちの問2は100）を再現できる</li><li class=\"mm-check\">☐ 「退職給付見込額＝割引前／退職給付債務＝割引後」の用語の区別を言える</li><li class=\"mm-check\">☐ 表示（引当金は固定負債でワンイヤールールなし、退職給付費用は販管費）を言える</li><li class=\"mm-check\">☐ 退職給付で問われるのはBSの引当金とPLの退職給付費用の2か所だけ、という全体観を持てている</li></ul>"];
var MEMO_LINKS = {"理論|第1章|企業会計の領域（財務会計と管理会計）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",1]],"理論|第1章|企業会計原則の必要性":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の性格":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の性格（○×）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の性格（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の意義":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の意義（○×・その2）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の意義（○×）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の意義（選択・その2）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業会計原則の意義（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準と継続企業の公準":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準（○×・その2）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準（○×）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準（穴埋め）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準（範囲の決め方）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|企業実体の公準（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会社法の計算書類":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計と金商法会計の目的":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計と金融商品取引法会計の比較":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計と金融商品取引法会計の比較（○×・その2）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計と金融商品取引法会計の比較（○×）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計と金融商品取引法会計の比較（一問一答）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計の計算書類":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計の計算書類と提出期限":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計の計算書類（○×・その2）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計の計算書類（○×）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計の計算書類（穴埋め）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会社法会計の計算書類（選択）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|会計公準とは":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準とは（○×・その2）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準とは（○×）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準とは（選択・その2）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準とは（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準の導出方法":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準の導出方法（○×）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準の導出方法（一問一答）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準の導出方法（穴埋め）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計公準の導出方法（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計行為とその構成要素":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|会計行為とその構成要素（一問一答）":[[0,"メモ全体",1]],"理論|第1章|会計行為とその構成要素（穴埋め）":[[0,"メモ全体",1]],"理論|第1章|会計行為とその構成要素（選択）":[[0,"メモ全体",1]],"理論|第1章|利害調整機能":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|利害調整機能と情報提供機能（用語判別）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|利害調整機能（穴埋め）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|利害関係者と利害内容":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|利害関係者と利害内容（○×）":[[0,"1_1 前半：財務会計の全体像と2つの機能",1]],"理論|第1章|利害関係者と利害内容（一問一答）":[[0,"1_1 前半：財務会計の全体像と2つの機能",1]],"理論|第1章|利害関係者と利害内容（選択）":[[0,"1_1 前半：財務会計の全体像と2つの機能",1]],"理論|第1章|制度会計とは":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|制度会計と財務会計の機能":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",1]],"理論|第1章|受託責任と会計責任":[[0,"メモ全体",1]],"理論|第1章|受託責任と会計責任（○×）":[[0,"メモ全体",1]],"理論|第1章|受託責任と会計責任（一問一答）":[[0,"メモ全体",1]],"理論|第1章|受託責任と会計責任（用語判別）":[[0,"メモ全体",1]],"理論|第1章|受託責任と会計責任（選択）":[[0,"メモ全体",1]],"理論|第1章|投資者（投資家）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|投資者（投資家）（○×）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|投資者（投資家）（穴埋め）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|投資者（投資家）（選択）":[[0,"1_1 前半：財務会計の全体像と2つの機能",1]],"理論|第1章|投資者（潜在的投資家）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|有価証券報告書の提出期限":[[0,"1_1 前半：財務会計の全体像と2つの機能",1]],"理論|第1章|有価証券報告書の提出期限（○×）":[[0,"メモ全体",1]],"理論|第1章|有価証券報告書の提出期限（一問一答）":[[0,"メモ全体",1]],"理論|第1章|有価証券報告書の提出期限（選択）":[[0,"メモ全体",1]],"理論|第1章|株主と債権者の利害調整":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|株主と債権者の利害調整（○×）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|株主と債権者の利害調整（一問一答）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|株主と債権者の利害調整（選択）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|継続企業の公準":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|継続企業の公準（○×）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|継続企業の公準（用語判別）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|継続企業の公準（穴埋め）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|継続企業の公準（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|財務会計と管理会計（用語判別）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|財務会計の機能":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|財務会計の機能（利害調整機能と情報提供機能）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|財務会計の機能（利害調整機能と情報提供機能）（選択）":[[0,"1_1 前半：財務会計の全体像と2つの機能",2]],"理論|第1章|貨幣的評価の公準":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|貨幣的評価の公準（一問一答）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|貨幣的評価の公準（穴埋め）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|貨幣的評価の公準（統一的尺度とその効果）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|貨幣的評価の公準（選択）":[[0,"1_1 後半：企業会計原則とアプローチ、会計公準",2]],"理論|第1章|金融商品取引法会計の財務諸表":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|金融商品取引法会計の財務諸表（一問一答・その2）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|金融商品取引法会計の財務諸表（一問一答）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|金融商品取引法会計の財務諸表（選択・その2）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第1章|金融商品取引法会計の財務諸表（選択）":[[0,"1_1 中盤：会計の分類と、会社法会計・金商法会計の比較",2]],"理論|第2章|一般原則の体系":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|一般原則の体系（○×）":[[1,"重要性の原則（テキスト②-21）",1]],"理論|第2章|一般原則の体系（選択）":[[1,"メモ全体",1]],"理論|第2章|保守主義の原則":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|保守主義の原則と真実性の原則":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|保守主義の原則と真実性の原則の関係":[[1,"メモ全体",1]],"理論|第2章|保守主義の原則と真実性の原則の関係（一問一答）":[[1,"メモ全体",1]],"理論|第2章|保守主義の原則と継続性の原則":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|保守主義の原則の適用例":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|保守主義の原則（一問一答）":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|保守主義の原則（用語判別）":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|保守主義の原則（穴埋め）":[[1,"保守主義の原則（テキスト②-17）",2]],"理論|第2章|単一性の原則":[[1,"単一性の原則（テキスト②-20）",2]],"理論|第2章|単一性の原則（一問一答・その2）":[[1,"単一性の原則（テキスト②-20）",2]],"理論|第2章|単一性の原則（一問一答）":[[1,"単一性の原則（テキスト②-20）",2]],"理論|第2章|単一性の原則（穴埋め）":[[1,"単一性の原則（テキスト②-20）",2]],"理論|第2章|単一性の原則（選択・その2）":[[1,"単一性の原則（テキスト②-20）",2]],"理論|第2章|単一性の原則（選択）":[[1,"単一性の原則（テキスト②-20）",2]],"理論|第2章|明瞭性の原則":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|明瞭性の原則（○×・その2）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|明瞭性の原則（○×）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|明瞭性の原則（用語判別）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|明瞭性の原則（詳細性と概観性）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|明瞭性の原則（選択）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|正規の簿記の原則":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|正規の簿記の原則と簿外資産・簿外負債":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|正規の簿記の原則と簿外資産・簿外負債（穴埋め）":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|正規の簿記の原則（会計帳簿の作成要件）":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|正規の簿記の原則（用語判別）":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|正規の簿記の原則（穴埋め）":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|正規の簿記の原則（選択）":[[1,"正規の簿記の原則（テキスト②-3）",2]],"理論|第2章|真実性の原則":[[1,"真実性の原則（テキスト②-2）",2]],"理論|第2章|真実性の原則（○×・その2）":[[1,"真実性の原則（テキスト②-2）",2]],"理論|第2章|真実性の原則（○×）":[[1,"真実性の原則（テキスト②-2）",2]],"理論|第2章|真実性の原則（穴埋め）":[[1,"真実性の原則（テキスト②-2）",2]],"理論|第2章|真実性の原則（選択・その2）":[[1,"真実性の原則（テキスト②-2）",2]],"理論|第2章|真実性の原則（選択）":[[1,"真実性の原則（テキスト②-2）",2]],"理論|第2章|継続性の原則":[[1,"継続性の原則（テキスト②-15）",2]],"理論|第2章|継続性の原則（○×）":[[1,"継続性の原則（テキスト②-15）",2]],"理論|第2章|継続性の原則（穴埋め）":[[1,"継続性の原則（テキスト②-15）",2]],"理論|第2章|継続性の原則（選択）":[[1,"継続性の原則（テキスト②-15）",2]],"理論|第2章|資本剰余金と利益剰余金の区分":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|資本取引と損益取引の区分の理由":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|資本取引・損益取引区分の原則":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|資本取引・損益取引区分の原則（○×・その2）":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|資本取引・損益取引区分の原則（○×）":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|資本取引・損益取引区分の原則（選択・その2）":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|資本取引・損益取引区分の原則（選択）":[[1,"資本取引・損益取引区分の原則（テキスト②-6）",2]],"理論|第2章|重要性の原則":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則と経過勘定":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則における2つの側面":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則の位置付け":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則の適用例":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則（○×・その2）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則（○×）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第2章|重要性の原則（用語判別）":[[1,"重要性の原則（テキスト②-21）",2]],"理論|第3章|動態論":[[2,"メモ全体",1]],"理論|第3章|動態論と貸借対照表の役割":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",1]],"理論|第3章|動態論（○×・その2）":[[2,"動態論（テキスト③-4あたり）",2]],"理論|第3章|動態論（○×）":[[2,"動態論（テキスト③-4あたり）",2]],"理論|第3章|動態論（穴埋め）":[[2,"動態論（テキスト③-4あたり）",2]],"理論|第3章|動態論（計上される項目）":[[2,"動態論（テキスト③-4あたり）",2]],"理論|第3章|動態論（選択・その2）":[[2,"メモ全体",1]],"理論|第3章|動態論（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|動的貸借対照表の構成要素":[[2,"動態論（テキスト③-4あたり）",2]],"理論|第3章|動的貸借対照表の貸方項目":[[2,"動態論（テキスト③-4あたり）",2]],"理論|第3章|損益法":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|損益法（○×）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|損益法（一問一答）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|損益法（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法と誘導法":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法と誘導法（用語判別）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法（○×・その2）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法（○×）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法（穴埋め）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法（選択・その2）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|棚卸法（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|現行制度における利益算定":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|現行制度における利益計算":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|現行制度における利益計算（一問一答・その2）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|現行制度における利益計算（一問一答）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|現行制度における利益計算（選択・その2）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|現行制度における利益計算（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|誘導法":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|誘導法（○×・その2）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",1]],"理論|第3章|誘導法（○×）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|誘導法（選択・その2）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",1]],"理論|第3章|誘導法（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法と損益法":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法と損益法（○×）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法と損益法（用語判別）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法と損益法（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法（○×）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法（一問一答）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法（穴埋め）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産法（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|財産目録":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|静態論":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第3章|静態論と動態論":[[2,"メモ全体",1]],"理論|第3章|静態論と動態論（用語判別）":[[2,"メモ全体",1]],"理論|第3章|静態論における資産・負債の計上と評価":[[2,"メモ全体",1]],"理論|第3章|静態論（○×・その2）":[[2,"メモ全体",1]],"理論|第3章|静態論（○×）":[[2,"静態論（テキスト③-4あたり）",2]],"理論|第3章|静態論（穴埋め）":[[2,"静態論（テキスト③-4あたり）",2]],"理論|第3章|静態論（計上される項目と評価）":[[2,"メモ全体",1]],"理論|第3章|静態論（選択・その2）":[[2,"メモ全体",1]],"理論|第3章|静態論（選択）":[[2,"貸借対照表の作成方法と期間利益の算定方法（テキスト③-1～③-3）",2]],"理論|第4章|2つのアプローチにおける利益の捉え方":[[3,"メモ全体",1]],"理論|第4章|2つのアプローチの相違点":[[3,"メモ全体",1]],"理論|第4章|その他有価証券の評価と資産負債アプローチ":[[3,"各アプローチの具体例（テキスト④-4）",2]],"理論|第4章|クリーン・サープラス関係":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|クリーン・サープラス関係（○×・その2）":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|クリーン・サープラス関係（○×）":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|クリーン・サープラス関係（穴埋め）":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|クリーン・サープラス関係（選択・その2）":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|クリーン・サープラス関係（選択）":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|修繕引当金の計上と収益費用アプローチ":[[3,"各アプローチの具体例（テキスト④-4）",1]],"理論|第4章|収益費用アプローチ":[[3,"2つのアプローチの定義と比較（テキスト④-1）",1]],"理論|第4章|収益費用アプローチと資産負債アプローチ":[[3,"メモ全体",1]],"理論|第4章|収益費用アプローチと資産負債アプローチ（用語判別）":[[3,"メモ全体",1]],"理論|第4章|収益費用アプローチにおける利益":[[3,"2つのアプローチの定義と比較（テキスト④-1）",2]],"理論|第4章|収益費用アプローチにおける貸借対照表（穴埋め）":[[3,"メモ全体",1]],"理論|第4章|収益費用アプローチ（○×・その2）":[[3,"メモ全体",1]],"理論|第4章|収益費用アプローチ（○×）":[[3,"2つのアプローチの定義と比較（テキスト④-1）",1]],"理論|第4章|収益費用アプローチ（穴埋め）":[[3,"2つのアプローチの定義と比較（テキスト④-1）",1]],"理論|第4章|収益費用アプローチ（選択・その2）":[[3,"歴史と各アプローチの関係（テキスト④-5）",1]],"理論|第4章|収益費用アプローチ（選択）":[[3,"メモ全体",1]],"理論|第4章|実現利益と包括利益":[[3,"2つのアプローチの定義と比較（テキスト④-1）",2]],"理論|第4章|実現利益と包括利益（○×・その2）":[[3,"貸借対照表と損益計算書の連携：クリーン・サープラス関係（テキスト④-2～④-3）",2]],"理論|第4章|実現利益と包括利益（○×）":[[3,"メモ全体",1]],"理論|第4章|実現利益と包括利益（一問一答・その2）":[[3,"メモ全体",1]],"理論|第4章|実現利益と包括利益（一問一答）":[[3,"メモ全体",1]],"理論|第4章|実現利益と包括利益（用語判別）":[[3,"2つのアプローチの定義と比較（テキスト④-1）",1]],"理論|第4章|実現利益と包括利益（選択）":[[3,"メモ全体",1]],"理論|第4章|日本基準と国際財務報告基準の特徴":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|日本基準と国際財務報告基準の特徴（○×）":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|日本基準と国際財務報告基準の特徴（選択）":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|日本基準と国際財務報告基準（IFRS）":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|日本基準と国際財務報告基準（IFRS）（○×）":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|日本基準と国際財務報告基準（IFRS）（選択）":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|日本基準と国際財務報告基準（用語判別）":[[3,"歴史と各アプローチの関係（テキスト④-5）",2]],"理論|第4章|繰延ヘッジ損益":[[3,"各アプローチの具体例（テキスト④-4）",2]],"理論|第4章|繰延ヘッジ損益の計上":[[3,"各アプローチの具体例（テキスト④-4）",2]],"理論|第4章|繰延ヘッジ損益の計上根拠":[[3,"各アプローチの具体例（テキスト④-4）",2]],"理論|第4章|繰延ヘッジ損益（○×）":[[3,"各アプローチの具体例（テキスト④-4）",2]],"理論|第4章|繰延ヘッジ損益（一問一答）":[[3,"各アプローチの具体例（テキスト④-4）",2]],"理論|第4章|資産負債アプローチ":[[3,"2つのアプローチの定義と比較（テキスト④-1）",2]],"理論|第4章|資産負債アプローチにおける収益・費用の位置付け":[[3,"2つのアプローチの定義と比較（テキスト④-1）",1]],"理論|第4章|資産負債アプローチにおける負債の定義":[[3,"2つのアプローチの定義と比較（テキスト④-1）",2]],"理論|第4章|資産負債アプローチにおける負債の定義（○×）":[[3,"2つのアプローチの定義と比較（テキスト④-1）",2]],"理論|第4章|資産負債アプローチにおける負債の定義（一問一答）":[[3,"2つのアプローチの定義と比較（テキスト④-1）",2]],"理論|第4章|資産負債アプローチ（○×・その2）":[[3,"メモ全体",1]],"理論|第4章|資産負債アプローチ（○×）":[[3,"メモ全体",1]],"理論|第4章|資産負債アプローチ（穴埋め）":[[3,"メモ全体",1]],"理論|第4章|資産負債アプローチ（選択・その2）":[[3,"メモ全体",1]],"理論|第4章|資産負債アプローチ（選択）":[[3,"メモ全体",1]],"理論|第5章|利益の特質":[[4,"前提：利益の特質と要件（テキスト⑤-2）",2]],"理論|第5章|包括主義":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|収支額基準における収支額":[[4,"測定基準：収支額基準（テキスト⑤-7）",2]],"理論|第5章|実現主義":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|実現主義と会計数値の信頼性":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",1]],"理論|第5章|実現主義の2要件":[[4,"メモ全体",1]],"理論|第5章|実現主義の意義と要件":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|実現主義の意義と要件（○×）":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|実現主義の意義と要件（選択）":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|実現主義（○×）":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|実現主義（穴埋め）":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|実現主義（選択）":[[4,"認識基準の検討（3）：実現主義（テキスト⑤-8～⑤-9）",2]],"理論|第5章|当期業績主義と包括主義":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|当期業績主義と包括主義（○×・その2）":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|当期業績主義と包括主義（○×）":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|当期業績主義と包括主義（一問一答・その2）":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|当期業績主義と包括主義（一問一答）":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|当期業績主義と包括主義（用語判別）":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|当期業績主義と包括主義（選択）":[[4,"当期業績主義と包括主義（テキスト⑤-3）",2]],"理論|第5章|期間費用（穴埋め）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",1]],"理論|第5章|未収収益と発生主義":[[4,"認識基準の検討（2）：発生主義（テキスト⑤-5～⑤-6）",2]],"理論|第5章|現行制度における発生主義会計":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|現金主義会計":[[4,"メモ全体",1]],"理論|第5章|現金主義会計と発生主義会計（用語判別）":[[4,"メモ全体",1]],"理論|第5章|発生主義会計":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|発生主義会計（○×・その2）":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|発生主義会計（○×）":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|発生主義会計（穴埋め）":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|発生主義会計（選択・その2）":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|発生主義会計（選択）":[[4,"企業会計原則における発生主義会計（テキスト⑤-6・⑤-9）",2]],"理論|第5章|発生費用と期間費用":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",1]],"理論|第5章|発生費用と期間費用（○×・その2）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|発生費用と期間費用（○×）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",1]],"理論|第5章|発生費用と期間費用（一問一答・その2）":[[4,"メモ全体",1]],"理論|第5章|発生費用と期間費用（一問一答）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",1]],"理論|第5章|発生費用と期間費用（用語判別）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|経過勘定項目":[[4,"補足：経過勘定の流動・固定分類（テキスト⑤-12）",2]],"理論|第5章|経過勘定項目（○×）":[[4,"補足：経過勘定の流動・固定分類（テキスト⑤-12）",2]],"理論|第5章|経過勘定項目（用語判別・その2）":[[4,"補足：経過勘定の流動・固定分類（テキスト⑤-12）",2]],"理論|第5章|経過勘定項目（用語判別）":[[4,"補足：経過勘定の流動・固定分類（テキスト⑤-12）",2]],"理論|第5章|経過勘定項目（穴埋め）":[[4,"補足：経過勘定の流動・固定分類（テキスト⑤-12）",2]],"理論|第5章|経過勘定項目（選択）":[[4,"補足：経過勘定の流動・固定分類（テキスト⑤-12）",2]],"理論|第5章|費用収益対応の原則":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の原則（○×・その2）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の原則（○×）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の原則（選択・その2）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の原則（選択）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の形態":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の形態（○×）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の形態（一問一答）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第5章|費用収益対応の形態（選択）":[[4,"費用収益対応の原則と発生主義会計の構造（テキスト⑤-6・⑤-14～⑤-16）",2]],"理論|第6章|一年基準":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",2]],"理論|第6章|一年基準（○×・その2）":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",2]],"理論|第6章|一年基準（○×）":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",2]],"理論|第6章|一年基準（穴埋め）":[[5,"メモ全体",1]],"理論|第6章|一年基準（選択・その2）":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",1]],"理論|第6章|一年基準（選択）":[[5,"メモ全体",1]],"理論|第6章|固定資産の表示区分":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|固定資産の表示区分（一問一答・その2）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|固定資産の表示区分（一問一答）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|固定資産の表示区分（選択・その2）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|固定資産の表示区分（選択）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|正常営業循環基準":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準と一年基準":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",1]],"理論|第6章|正常営業循環基準と一年基準の使い分け":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",2]],"理論|第6章|正常営業循環基準と一年基準の適用順序":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準と一年基準の適用順序（○×）":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準と一年基準の適用順序（選択）":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準と一年基準（○×）":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準と一年基準（用語判別）":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準と一年基準（選択）":[[5,"流動・固定分類の全体図（テキスト⑥-2 ～ ⑥-3）― この回の核心",1]],"理論|第6章|正常営業循環基準（○×・その2）":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準（○×）":[[5,"メモ全体",1]],"理論|第6章|正常営業循環基準（穴埋め）":[[5,"流動・固定分類の全体図（テキスト⑥-2 ～ ⑥-3）― この回の核心",1]],"理論|第6章|正常営業循環基準（選択・その2）":[[5,"流動・固定分類の全体図（テキスト⑥-2 ～ ⑥-3）― この回の核心",1]],"理論|第6章|正常営業循環基準（選択）":[[5,"流動・固定分類の全体図（テキスト⑥-2 ～ ⑥-3）― この回の核心",1]],"理論|第6章|流動・固定分類の当てはめ":[[5,"メモ全体",1]],"理論|第6章|流動性配列法と固定性配列法（用語判別）":[[5,"貸借対照表の配列（テキスト⑥-4）",2]],"理論|第6章|流動項目と固定項目":[[5,"メモ全体",1]],"理論|第6章|流動項目と固定項目（○×）":[[5,"メモ全体",1]],"理論|第6章|流動項目と固定項目（一問一答）":[[5,"メモ全体",1]],"理論|第6章|流動項目と固定項目（用語判別）":[[5,"メモ全体",1]],"理論|第6章|流動項目と固定項目（選択）":[[5,"メモ全体",1]],"理論|第6章|経過勘定項目と一年基準":[[5,"両基準が適用されない・例外の項目（テキスト⑥-3）",2]],"理論|第6章|総額主義の原則":[[5,"総額主義の原則（テキスト⑥-1）",2]],"理論|第6章|総額主義の原則と区分表示":[[5,"メモ全体",1]],"理論|第6章|総額主義の原則（○×・その2）":[[5,"総額主義の原則（テキスト⑥-1）",2]],"理論|第6章|総額主義の原則（○×）":[[5,"総額主義の原則（テキスト⑥-1）",2]],"理論|第6章|総額主義の原則（穴埋め）":[[5,"総額主義の原則（テキスト⑥-1）",2]],"理論|第6章|総額主義の原則（選択・その2）":[[5,"総額主義の原則（テキスト⑥-1）",2]],"理論|第6章|総額主義の原則（選択）":[[5,"総額主義の原則（テキスト⑥-1）",2]],"理論|第6章|繰延資産の分類":[[5,"メモ全体",1]],"理論|第6章|繰延資産の分類（○×・その2）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",1]],"理論|第6章|繰延資産の分類（○×）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",1]],"理論|第6章|繰延資産の分類（一問一答・その2）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",1]],"理論|第6章|繰延資産の分類（一問一答）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|貸借対照表の区分表示":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|貸借対照表の区分表示（○×・その2）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|貸借対照表の区分表示（○×）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|貸借対照表の区分表示（選択・その2）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|貸借対照表の区分表示（選択）":[[5,"貸借対照表の区分表示（テキスト⑥-1、財務諸表等規則の規定）",2]],"理論|第6章|貸借対照表の配列":[[5,"貸借対照表の配列（テキスト⑥-4）",2]],"理論|第6章|貸借対照表の配列（○×）":[[5,"貸借対照表の配列（テキスト⑥-4）",2]],"理論|第6章|貸借対照表の配列（一問一答）":[[5,"貸借対照表の配列（テキスト⑥-4）",2]],"理論|第6章|貸借対照表の配列（穴埋め）":[[5,"貸借対照表の配列（テキスト⑥-4）",2]],"理論|第7章|事業投資の評価":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|再調達原価":[[6,"時価（2）：再調達原価（テキスト⑦-10）",2]],"理論|第7章|割引現価主義":[[6,"割引現価主義（テキスト⑦-12）",2]],"理論|第7章|割引現価主義（○×・その2）":[[6,"割引現価主義（テキスト⑦-12）",2]],"理論|第7章|割引現価主義（○×）":[[6,"割引現価主義（テキスト⑦-12）",2]],"理論|第7章|割引現価主義（一問一答・その2）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",1]],"理論|第7章|割引現価主義（一問一答）":[[6,"割引現価主義（テキスト⑦-12）",2]],"理論|第7章|取得原価主義":[[6,"取得原価主義（テキスト⑦-6）― 原則",2]],"理論|第7章|取得原価主義（○×・その2）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|取得原価主義（○×）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|取得原価主義（穴埋め）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|取得原価主義（選択・その2）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|取得原価主義（選択）":[[6,"取得原価主義（テキスト⑦-6）― 原則",2]],"理論|第7章|支配の概念":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|時価主義":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|時価主義（○×・その2）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|時価主義（○×）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|時価主義（一問一答）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|時価主義（穴埋め）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|時価主義（選択・その2）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|時価主義（選択）":[[6,"時価主義（テキスト⑦-9付近）― 取得原価主義のライバル、原則不採用",2]],"理論|第7章|評価基準（再調達原価）（用語判別）":[[6,"時価（2）：再調達原価（テキスト⑦-10）",2]],"理論|第7章|貨幣性資産と費用性資産":[[6,"資産の分類（2）：貨幣・費用分類（テキスト⑦-3）",2]],"理論|第7章|貨幣性資産と費用性資産の評価":[[6,"資産の分類（2）：貨幣・費用分類（テキスト⑦-3）",2]],"理論|第7章|貨幣性資産と費用性資産（一問一答）":[[6,"資産の分類（2）：貨幣・費用分類（テキスト⑦-3）",2]],"理論|第7章|貨幣性資産と費用性資産（用語判別）":[[6,"資産の分類（2）：貨幣・費用分類（テキスト⑦-3）",2]],"理論|第7章|貨幣性資産と費用性資産（選択）":[[6,"資産の分類（2）：貨幣・費用分類（テキスト⑦-3）",2]],"理論|第7章|費用配分の原則":[[6,"費用配分の原則（テキスト⑦-7）― 短答A",2]],"理論|第7章|費用配分の原則（○×）":[[6,"費用配分の原則（テキスト⑦-7）― 短答A",2]],"理論|第7章|費用配分の原則（穴埋め）":[[6,"費用配分の原則（テキスト⑦-7）― 短答A",2]],"理論|第7章|費用配分の原則（選択）":[[6,"費用配分の原則（テキスト⑦-7）― 短答A",2]],"理論|第7章|資産の定義":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念と過去の取引・事象":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念における支配":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念における支配（○×）":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念における支配（選択）":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念の変遷":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念の変遷（○×・その2）":[[6,"資産の概念の変遷（テキスト⑦-2）",2]],"理論|第7章|資産の概念の変遷（○×）":[[6,"メモ全体",1]],"理論|第7章|資産の概念の変遷（選択・その2）":[[6,"資産の概念の変遷（テキスト⑦-2）",2]],"理論|第7章|資産の概念の変遷（選択）":[[6,"資産の概念の変遷（テキスト⑦-2）",2]],"理論|第7章|資産の概念（○×）":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念（資産の定義）（穴埋め）":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の概念（選択）":[[6,"資産の概念（テキスト⑦-1）",2]],"理論|第7章|資産の評価基準の分類":[[6,"資産の評価基準の分類（テキスト⑦-5）",2]],"理論|第7章|資産の評価基準の分類（○×）":[[6,"資産の評価基準の分類（テキスト⑦-5）",2]],"理論|第7章|資産の評価基準の分類（一問一答）":[[6,"資産の評価基準の分類（テキスト⑦-5）",2]],"理論|第7章|資産の評価基準の分類（選択）":[[6,"資産の評価基準の分類（テキスト⑦-5）",2]],"理論|第7章|金融・事業分類":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|金融投資と事業投資":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|金融投資と事業投資（○×）":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|金融投資と事業投資（一問一答・その2）":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|金融投資と事業投資（一問一答）":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|金融投資と事業投資（用語判別）":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第7章|金融投資と事業投資（選択）":[[6,"資産の分類（3）：金融・事業分類（テキスト⑦-4）― 講師曰く「Sランク」",2]],"理論|第8章|交換における取得原価の決定":[[7,"取得原価の決定（4）：交換（テキスト⑧-5）― 短答A",2]],"理論|第8章|交換における取得原価の決定（○×）":[[7,"取得原価の決定（4）：交換（テキスト⑧-5）― 短答A",2]],"理論|第8章|交換における取得原価の決定（穴埋め）":[[7,"取得原価の決定（4）：交換（テキスト⑧-5）― 短答A",2]],"理論|第8章|交換における取得原価の決定（選択）":[[7,"取得原価の決定（4）：交換（テキスト⑧-5）― 短答A",2]],"理論|第8章|個別償却と総合償却":[[7,"個別償却と総合償却（テキスト⑧-16）",2]],"理論|第8章|個別償却と総合償却（○×・その2）":[[7,"個別償却と総合償却（テキスト⑧-16）",2]],"理論|第8章|個別償却と総合償却（○×）":[[7,"個別償却と総合償却（テキスト⑧-16）",2]],"理論|第8章|個別償却と総合償却（一問一答・その2）":[[7,"個別償却と総合償却（テキスト⑧-16）",2]],"理論|第8章|個別償却と総合償却（一問一答）":[[7,"個別償却と総合償却（テキスト⑧-16）",2]],"理論|第8章|取得形態別の取得原価の決定":[[7,"取得原価の決定（3）：現物出資（テキスト⑧-3付近）",2]],"理論|第8章|取得形態別の取得原価の決定（○×）":[[7,"取得原価の決定（3）：現物出資（テキスト⑧-3付近）",2]],"理論|第8章|取得形態別の取得原価の決定（一問一答）":[[7,"取得原価の決定（4）：交換（テキスト⑧-5）― 短答A",2]],"理論|第8章|取得形態別の取得原価の決定（選択）":[[7,"取得原価の決定（3）：現物出資（テキスト⑧-3付近）",2]],"理論|第8章|取替法":[[7,"減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）",2]],"理論|第8章|取替法（○×）":[[7,"減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）",2]],"理論|第8章|取替法（一問一答）":[[7,"減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）",2]],"理論|第8章|取替法（穴埋め）":[[7,"減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）",2]],"理論|第8章|取替法（選択）":[[7,"減価償却とは異なる手続き（テキスト⑧-19 ～ ⑧-21）",2]],"理論|第8章|固定資産の意義と分類":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|固定資産の意義と分類（○×・その2）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|固定資産の意義と分類（○×）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|固定資産の意義と分類（選択・その2）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|固定資産の意義と分類（選択）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|有形固定資産の分類（用語判別）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|正規の減価償却":[[7,"正規の減価償却（テキスト⑧-10 ～ ⑧-12）",2]],"理論|第8章|正規の減価償却とその目的":[[7,"メモ全体",1]],"理論|第8章|正規の減価償却とその目的（○×）":[[7,"メモ全体",1]],"理論|第8章|正規の減価償却とその目的（選択）":[[7,"正規の減価償却（テキスト⑧-10 ～ ⑧-12）",1]],"理論|第8章|正規の減価償却（○×）":[[7,"正規の減価償却（テキスト⑧-10 ～ ⑧-12）",2]],"理論|第8章|正規の減価償却（穴埋め）":[[7,"正規の減価償却（テキスト⑧-10 ～ ⑧-12）",2]],"理論|第8章|正規の減価償却（選択）":[[7,"正規の減価償却（テキスト⑧-10 ～ ⑧-12）",2]],"理論|第8章|減価の分類と会計処理":[[7,"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）",2]],"理論|第8章|減価の分類と会計処理（○×・その2）":[[7,"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）",2]],"理論|第8章|減価の分類と会計処理（○×）":[[7,"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）",2]],"理論|第8章|減価の分類と会計処理（一問一答・その2）":[[7,"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）",2]],"理論|第8章|減価の分類と会計処理（一問一答）":[[7,"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）",2]],"理論|第8章|減価償却の計算方法（用語判別）":[[7,"減価償却の計算方法（テキスト⑧-13 ～ ⑧-16）",2]],"理論|第8章|減価償却費の表示区分":[[7,"メモ全体",1]],"理論|第8章|減価償却費の表示区分（○×）":[[7,"メモ全体",1]],"理論|第8章|減価償却費の表示区分（一問一答）":[[7,"メモ全体",1]],"理論|第8章|減価償却費の表示区分（選択）":[[7,"メモ全体",1]],"理論|第8章|無形固定資産の償却":[[7,"メモ全体",1]],"理論|第8章|無形固定資産の償却（一問一答・その2）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|無形固定資産の償却（一問一答）":[[7,"固定資産の意義と分類（テキスト⑧-2）",1]],"理論|第8章|無形固定資産の償却（穴埋め）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|無形固定資産の償却（選択・その2）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|無形固定資産の償却（選択）":[[7,"固定資産の意義と分類（テキスト⑧-2）",2]],"理論|第8章|物質的減価と機能的減価（用語判別）":[[7,"減価の分類と会計処理（テキスト⑧-12、⑧-18 ～ ⑧-19）",2]],"理論|第8章|総合償却":[[7,"個別償却と総合償却（テキスト⑧-16）",2]],"理論|第8章|自家建設の取得原価と稼働前借入利子":[[7,"取得原価の決定（2）：自家建設と稼働前借入利子（テキスト⑧-4）― 短答A",2]],"理論|第8章|自家建設の取得原価と稼働前借入利子（○×）":[[7,"取得原価の決定（2）：自家建設と稼働前借入利子（テキスト⑧-4）― 短答A",2]],"理論|第8章|自家建設の取得原価と稼働前借入利子（一問一答）":[[7,"取得原価の決定（2）：自家建設と稼働前借入利子（テキスト⑧-4）― 短答A",2]],"理論|第8章|自家建設の取得原価と稼働前借入利子（選択）":[[7,"取得原価の決定（2）：自家建設と稼働前借入利子（テキスト⑧-4）― 短答A",2]],"理論|第8章|自己創設のれんの計上":[[7,"のれん：買入のれんと自己創設のれん（テキスト⑧-27）― 講師の最重要論点の1つ",2]],"理論|第8章|自己創設のれんの計上（○×）":[[7,"のれん：買入のれんと自己創設のれん（テキスト⑧-27）― 講師の最重要論点の1つ",2]],"理論|第8章|自己創設のれんの計上（一問一答）":[[7,"のれん：買入のれんと自己創設のれん（テキスト⑧-27）― 講師の最重要論点の1つ",2]],"理論|第8章|自己創設のれんの計上（選択）":[[7,"のれん：買入のれんと自己創設のれん（テキスト⑧-27）― 講師の最重要論点の1つ",2]],"理論|第8章|資本的支出と収益的支出":[[7,"資本的支出と収益的支出（テキスト⑧-9）",2]],"理論|第8章|資本的支出と収益的支出（○×・その2）":[[7,"資本的支出と収益的支出（テキスト⑧-9）",2]],"理論|第8章|資本的支出と収益的支出（○×）":[[7,"資本的支出と収益的支出（テキスト⑧-9）",2]],"理論|第8章|資本的支出と収益的支出（穴埋め）":[[7,"資本的支出と収益的支出（テキスト⑧-9）",2]],"理論|第8章|資本的支出と収益的支出（選択・その2）":[[7,"資本的支出と収益的支出（テキスト⑧-9）",2]],"理論|第8章|資本的支出と収益的支出（選択）":[[7,"資本的支出と収益的支出（テキスト⑧-9）",2]],"理論|第8章|購入における取得原価の決定":[[7,"取得原価の決定（1）：購入（テキスト⑧-3）― 短答A",2]],"理論|第8章|購入における取得原価の決定（○×）":[[7,"取得原価の決定（1）：購入（テキスト⑧-3）― 短答A",2]],"理論|第8章|購入における取得原価の決定（穴埋め）":[[7,"取得原価の決定（1）：購入（テキスト⑧-3）― 短答A",2]],"理論|第8章|購入における取得原価の決定（選択）":[[7,"取得原価の決定（1）：購入（テキスト⑧-3）― 短答A",2]],"理論|第8章|贈与における取得原価の決定":[[7,"取得原価の決定（5）：贈与と原価即価値説・原価即事実説（テキスト⑧-7）",2]],"理論|第8章|贈与における取得原価の決定（一問一答）":[[7,"取得原価の決定（5）：贈与と原価即価値説・原価即事実説（テキスト⑧-7）",2]],"理論|第8章|贈与における取得原価の決定（穴埋め）":[[7,"取得原価の決定（3）：現物出資（テキスト⑧-3付近）",2]],"理論|第8章|贈与における取得原価の決定（選択）":[[7,"取得原価の決定（5）：贈与と原価即価値説・原価即事実説（テキスト⑧-7）",2]],"理論|第8章|贈与による取得原価":[[7,"取得原価の決定（5）：贈与と原価即価値説・原価即事実説（テキスト⑧-7）",1]],"理論|第9章|株式交付費の会計処理":[[8,"各論（1）：株式交付費（テキスト⑨-4）",2]],"理論|第9章|株式交付費の会計処理（○×）":[[8,"各論（1）：株式交付費（テキスト⑨-4）",2]],"理論|第9章|株式交付費の会計処理（選択）":[[8,"各論（1）：株式交付費（テキスト⑨-4）",2]],"理論|第9章|株式交付費の償却（○×）":[[8,"各論（1）：株式交付費（テキスト⑨-4）",2]],"理論|第9章|株式交付費の償却（穴埋め）":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|社債発行費の会計処理":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|社債発行費の会計処理（○×）":[[8,"各論（2）：社債発行費（テキスト⑨-5付近）",2]],"理論|第9章|社債発行費の会計処理（選択）":[[8,"各論（2）：社債発行費（テキスト⑨-5付近）",2]],"理論|第9章|社債発行費の償却方法":[[8,"メモ全体",1]],"理論|第9章|社債発行費の償却（用語判別）":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|社債発行費の償却（穴埋め）":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産として計上できる項目":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",1]],"理論|第9章|繰延資産と長期前払費用":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産と長期前払費用の異同":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産と長期前払費用の異同（○×）":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産と長期前払費用の異同（選択）":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産と長期前払費用（○×）":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産と長期前払費用（用語判別）":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産と長期前払費用（選択）":[[8,"繰延資産と前払費用の違い（テキスト⑨-2）",2]],"理論|第9章|繰延資産の一時償却":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の一時償却（一問一答）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の一時償却（穴埋め）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の一時償却（選択）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の償却期間":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産の償却期間と表示区分":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産の償却期間（○×）":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産の償却期間（一問一答）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の償却期間（穴埋め）":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産の償却額の表示区分":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産の償却額の表示区分（○×）":[[8,"償却のまとめ（テキスト⑨-9 ～ ⑨-10）",2]],"理論|第9章|繰延資産の償却額の表示区分（一問一答）":[[8,"メモ全体",1]],"理論|第9章|繰延資産の償却額の表示区分（選択）":[[8,"メモ全体",1]],"理論|第9章|繰延資産の意義":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の意義と資産計上の根拠":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の意義と限定列挙":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の意義（○×）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の意義（一問一答）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の意義（穴埋め）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の意義（選択）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の表示":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の表示（○×・その2）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の表示（○×）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の表示（一問一答・その2）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の表示（一問一答）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の限定列挙":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の限定列挙項目（用語判別）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の限定列挙（一問一答）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産の限定列挙（選択）":[[8,"繰延資産の定義と資産性（テキスト⑨-1）",2]],"理論|第9章|繰延資産各論の償却期間":[[8,"メモ全体",1]],"理論|第9章|開発費と研究開発費":[[8,"各論（4）：開発費（テキスト⑨-9付近）",2]],"理論|第9章|開発費と研究開発費（○×）":[[8,"各論（4）：開発費（テキスト⑨-9付近）",2]],"理論|第9章|開発費と研究開発費（一問一答）":[[8,"各論（4）：開発費（テキスト⑨-9付近）",2]],"理論|第9章|開発費と研究開発費（用語判別）":[[8,"各論（4）：開発費（テキスト⑨-9付近）",2]],"理論|第9章|開発費と研究開発費（選択）":[[8,"各論（4）：開発費（テキスト⑨-9付近）",2]],"理論|第10章|修繕引当金と負債の定義":[[9,"負債の分類：法的債務性の有無（テキスト⑩-1 ～ ⑩-2）",1]],"理論|第10章|修繕引当金と負債の定義（○×）":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|修繕引当金と負債の定義（一問一答）":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|修繕引当金と負債の定義（選択）":[[9,"メモ全体",1]],"理論|第10章|偶発債務の取扱い":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|偶発債務の取扱い（○×）":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|偶発債務の取扱い（穴埋め）":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|偶発債務の取扱い（選択）":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|債務保証と偶発債務の注記金額":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|債務保証の会計処理":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|債務保証の会計処理（○×）":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|債務保証の会計処理（一問一答）":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|債務保証を行った場合の会計処理":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|債務保証を行った場合の会計処理（一問一答）":[[9,"偶発事象・偶発債務・偶発損失（テキスト⑩-14 ～ ⑩-17）― 短答A",2]],"理論|第10章|引当金の分類":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（損益計算の観点）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（損益計算の観点）（○×・その2）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（損益計算の観点）（○×）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（損益計算の観点）（用語判別）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（損益計算の観点）（選択・その2）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（損益計算の観点）（選択）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（貸借対照表の観点）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（貸借対照表の観点）（○×・その2）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（貸借対照表の観点）（○×）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（貸借対照表の観点）（用語判別）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（貸借対照表の観点）（選択・その2）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の分類（貸借対照表の観点）（選択）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の測定（注解18）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の測定（注解18）（○×）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の測定（注解18）（一問一答）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の要件を満たさない項目（地震損失引当金）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の要件を満たさない項目（地震損失引当金）（○×）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の要件を満たさない項目（地震損失引当金）（一問一答）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の要件を満たさない項目（地震損失引当金）（選択）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|引当金の計上要件":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の設定目的":[[9,"引当金の各論（テキスト⑩-8 ～ ⑩-10）",2]],"理論|第10章|引当金の設定目的（一問一答・その2）":[[9,"引当金の各論（テキスト⑩-8 ～ ⑩-10）",2]],"理論|第10章|引当金の設定目的（一問一答）":[[9,"引当金の各論（テキスト⑩-8 ～ ⑩-10）",2]],"理論|第10章|引当金の設定目的（選択・その2）":[[9,"引当金の各論（テキスト⑩-8 ～ ⑩-10）",2]],"理論|第10章|引当金の設定目的（選択）":[[9,"引当金の各論（テキスト⑩-8 ～ ⑩-10）",2]],"理論|第10章|引当金の設定要件":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の設定要件（○×）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の設定要件（発生の可能性）（穴埋め）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の設定要件（穴埋め）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の設定要件（見積可能性）（穴埋め）":[[9,"引当金の4要件（テキスト⑩-6）― 最重要",2]],"理論|第10章|引当金の設定要件（選択）":[[9,"引当金の各論（テキスト⑩-8 ～ ⑩-10）",2]],"理論|第10章|損失性引当金の設定根拠":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",1]],"理論|第10章|評価性引当金と引当金の計上要件":[[9,"メモ全体",1]],"理論|第10章|評価性引当金と引当金の計上要件（○×）":[[9,"メモ全体",1]],"理論|第10章|評価性引当金と引当金の計上要件（一問一答）":[[9,"メモ全体",1]],"理論|第10章|評価性引当金と引当金の計上要件（選択）":[[9,"メモ全体",1]],"理論|第10章|負債の意義":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|負債の意義（○×）":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|負債の意義（用語判別）":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|負債の意義（穴埋め）":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|負債の意義（選択）":[[9,"負債の定義（テキスト⑩-1）",2]],"理論|第10章|負債性引当金と未払費用の異同":[[9,"メモ全体",1]],"理論|第10章|負債性引当金と未払費用（用語判別）":[[9,"メモ全体",1]],"理論|第10章|負債性引当金の分類（債務性の有無）（用語判別）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|貸倒引当金の分類":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|貸倒引当金の分類（一問一答）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第10章|貸倒引当金の分類（選択）":[[9,"引当金の分類（テキスト⑩-6 ～ ⑩-7）",2]],"理論|第11章|会計主体論":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論と現行制度":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論と現行制度（○×）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論と現行制度（選択）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論の比較":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論（○×）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論（現行制度の立場）（穴埋め）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論（資本取引の範囲）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論（資本取引の範囲）（○×）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論（資本取引の範囲）（一問一答）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|会計主体論（選択）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|名目資本維持と取得原価主義":[[10,"メモ全体",1]],"理論|第11章|名目資本維持（穴埋め）":[[10,"資本維持論（テキスト第4節）― 短答B",1]],"理論|第11章|国庫補助金の会計処理":[[10,"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）",2]],"理論|第11章|国庫補助金の会計処理と資本維持論":[[10,"メモ全体",1]],"理論|第11章|国庫補助金の会計処理（○×・その2）":[[10,"贈与剰余金と国庫補助金の本質（テキスト⑪-2）",2]],"理論|第11章|国庫補助金の会計処理（○×）":[[10,"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）",2]],"理論|第11章|国庫補助金の会計処理（積立金方式）（用語判別）":[[10,"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）",2]],"理論|第11章|国庫補助金の会計処理（選択・その2）":[[10,"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）",2]],"理論|第11章|国庫補助金の会計処理（選択）":[[10,"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）",2]],"理論|第11章|支払利息の性格":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払利息の性格（一問一答・その2）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払利息の性格（一問一答）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払利息の性格（選択・その2）":[[10,"会計主体論（テキスト⑪-1）― 短答B",1]],"理論|第11章|支払利息の性格（選択）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払配当金の性格（会計主体論）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払配当金の性格（会計主体論）（○×）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払配当金の性格（会計主体論）（一問一答）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|支払配当金の性格（会計主体論）（選択）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|直接減額方式（穴埋め）":[[10,"国庫補助金の会計処理（テキスト⑪-2 ～ ⑪-6）",2]],"理論|第11章|親会社説と経済的単一体説の相違":[[10,"メモ全体",1]],"理論|第11章|親会社説における子会社の評価と非支配株主持分の表示":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|評価替剰余金と保険差益":[[10,"評価替剰余金と保険差益（テキスト第3節）",2]],"理論|第11章|資本主理論と企業主体理論の比較":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|資本主理論と企業主体理論の比較（○×）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|資本主理論と企業主体理論の比較（選択）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|資本主理論と企業主体理論（用語判別）":[[10,"会計主体論（テキスト⑪-1）― 短答B",2]],"理論|第11章|資本取引の範囲と国庫補助金":[[10,"贈与剰余金と国庫補助金の本質（テキスト⑪-2）",2]],"理論|第11章|資本維持の概念と評価基準":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論の3概念":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論の比較":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論の比較（○×）":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論の比較（一問一答）":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論（○×）":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論（一問一答）":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|資本維持論（実質資本維持）（用語判別）":[[10,"資本維持論（テキスト第4節）― 短答B",2]],"理論|第11章|贈与剰余金":[[10,"贈与剰余金と国庫補助金の本質（テキスト⑪-2）",2]],"理論|第11章|贈与剰余金の意義（穴埋め）":[[10,"贈与剰余金と国庫補助金の本質（テキスト⑪-2）",2]],"理論|第21章|トレーディング目的で保有する棚卸資産":[[11,"メモ全体",1]],"理論|第21章|トレーディング目的で保有する棚卸資産（一問一答）":[[11,"メモ全体",1]],"理論|第21章|トレーディング目的の棚卸資産の表示":[[11,"メモ全体",1]],"理論|第21章|トレーディング目的の棚卸資産の表示（○×）":[[11,"メモ全体",1]],"理論|第21章|トレーディング目的の棚卸資産の表示（一問一答）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|仕入値引・仕入割戻・仕入割引の会計処理":[[11,"前半（㉑－1～14）",2]],"理論|第21章|仕入割引の会計処理（穴埋め）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|低価基準":[[11,"メモ全体",1]],"理論|第21章|低価基準と基本的な会計処理":[[11,"メモ全体",1]],"理論|第21章|低価基準と基本的な会計処理（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|低価基準と基本的な会計処理（選択）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|低価基準（○×）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|低価基準（穴埋め）":[[11,"メモ全体",1]],"理論|第21章|低価基準（選択）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|再調達原価":[[11,"後半（㉑－15～29）",2]],"理論|第21章|再調達原価（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|再調達原価（一問一答）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|再調達原価（選択）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|切放し法と洗替え法":[[11,"後半（㉑－15～29）",2]],"理論|第21章|切放し法と洗替え法（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|切放し法と洗替え法（用語判別）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|切放し法と洗替え法（穴埋め）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|切放し法と洗替え法（選択）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|原材料の簿価切下げ":[[11,"後半（㉑－15～29）",2]],"理論|第21章|商品評価損の計上区分":[[11,"後半（㉑－15～29）",2]],"理論|第21章|商品評価損の計上区分（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|後入先出法":[[11,"前半（㉑－1～14）",2]],"理論|第21章|最終仕入原価法":[[11,"前半（㉑－1～14）",1]],"理論|第21章|棚卸減耗の計上区分":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸減耗の計上区分（○×・その2）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸減耗の計上区分（○×）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸減耗の計上区分（選択・その2）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|棚卸減耗の計上区分（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸減耗費の計上区分":[[11,"メモ全体",1]],"理論|第21章|棚卸資産の範囲":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の範囲（○×・その2）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の範囲（○×）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の範囲（穴埋め）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の範囲（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の評価基準":[[11,"後半（㉑－15～29）",2]],"理論|第21章|棚卸資産の評価基準（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|棚卸資産の評価基準（一問一答）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の評価基準（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|棚卸資産の評価方法":[[11,"前半（㉑－1～14）",1]],"理論|第21章|棚卸資産の評価方法（○×・その2）":[[11,"メモ全体",1]],"理論|第21章|棚卸資産の評価方法（○×）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|棚卸資産の評価方法（先入先出法）（用語判別）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|棚卸資産の評価方法（選択・その2）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|棚卸資産の評価方法（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|正味売却価額":[[11,"後半（㉑－15～29）",2]],"理論|第21章|正味売却価額がマイナスの場合":[[11,"後半（㉑－15～29）",2]],"理論|第21章|正味売却価額（○×・その2）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|正味売却価額（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|正味売却価額（穴埋め）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|正味売却価額（選択・その2）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|正味売却価額（選択）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|洗替え法と切放し法":[[11,"後半（㉑－15～29）",2]],"理論|第21章|生産品の取得原価":[[11,"前半（㉑－1～14）",2]],"理論|第21章|簿価切下げと取得原価基準":[[11,"メモ全体",1]],"理論|第21章|簿価切下げと取得原価基準（○×）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|簿価切下げと取得原価基準（一問一答）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|簿価切下げと取得原価基準（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|簿価切下げの単位":[[11,"後半（㉑－15～29）",2]],"理論|第21章|簿価切下額の表示区分":[[11,"後半（㉑－15～29）",2]],"理論|第21章|簿価切下額の計上・表示区分":[[11,"後半（㉑－15～29）",2]],"理論|第21章|簿価切下額の計上・表示区分（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|簿価切下額の計上・表示区分（選択）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|簿価切下額の計上区分（○×）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|簿価切下額の計上区分（穴埋め）":[[11,"後半（㉑－15～29）",2]],"理論|第21章|継続記録法と棚卸計算法":[[11,"前半（㉑－1～14）",2]],"理論|第21章|継続記録法と棚卸計算法（○×・その2）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|継続記録法と棚卸計算法（○×）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|継続記録法と棚卸計算法（用語判別）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|継続記録法と棚卸計算法（選択・その2）":[[11,"前半（㉑－1～14）",1]],"理論|第21章|継続記録法と棚卸計算法（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|販売・一般管理活動目的の棚卸資産":[[11,"後半（㉑－15～29）",2]],"理論|第21章|販売・一般管理活動目的の棚卸資産（○×）":[[11,"後半（㉑－15～29）",1]],"理論|第21章|販売・一般管理活動目的の棚卸資産（一問一答）":[[11,"メモ全体",1]],"理論|第21章|販売・一般管理活動目的の棚卸資産（選択）":[[11,"メモ全体",1]],"理論|第21章|購入品の取得原価":[[11,"前半（㉑－1～14）",2]],"理論|第21章|購入品の取得原価（○×・その2）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|購入品の取得原価（○×）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|購入品の取得原価（選択・その2）":[[11,"前半（㉑－1～14）",2]],"理論|第21章|購入品の取得原価（選択）":[[11,"前半（㉑－1～14）",2]],"理論|第22章|サービス提供目的ソフトウェアの合理的な償却方法":[[12,"メモ全体",1]],"理論|第22章|ソフトウェアの償却額の下限（穴埋め）":[[12,"ソフトウェアの減価償却（テキスト㉒－14〜16）",1]],"理論|第22章|ソフトウェアの分類":[[12,"ソフトウェアの全体像（テキスト㉒－7）",2]],"理論|第22章|ソフトウェアの導入費用等":[[12,"開示と導入費用等（テキスト㉒－17〜19）",2]],"理論|第22章|ソフトウェアの減価償却":[[12,"ソフトウェアの減価償却（テキスト㉒－14〜16）",2]],"理論|第22章|ソフトウェアの減価償却の概要（毎期の見直し）":[[12,"メモ全体",1]],"理論|第22章|ソフトウェアの減価償却方法の変更の開示":[[12,"メモ全体",1]],"理論|第22章|ソフトウェアの目的別処理":[[12,"ソフトウェアの目的別処理（テキスト㉒－8〜13）",2]],"理論|第22章|ソフトウェアの開示":[[12,"ソフトウェアの全体像（テキスト㉒－7）",2]],"理論|第22章|ソフトウェアを自社仕様にするための費用":[[12,"メモ全体",1]],"理論|第22章|ソフトウェア制作費の区分の体系":[[12,"ソフトウェアの全体像（テキスト㉒－7）",2]],"理論|第22章|バージョンアップ費用の取扱い":[[12,"開示と導入費用等（テキスト㉒－17〜19）",1]],"理論|第22章|一般管理費として処理する理由（穴埋め）":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",1]],"理論|第22章|他の目的に使用できる場合の範囲":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|会計基準の適用範囲":[[12,"適用範囲（テキスト㉒－2）",2]],"理論|第22章|会計基準の適用範囲（委託と受託）":[[12,"適用範囲（テキスト㉒－2）",2]],"理論|第22章|共同研究開発の処理":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|受注制作のソフトウェア":[[12,"ソフトウェアの全体像（テキスト㉒－7）",2]],"理論|第22章|受託者側における処理":[[12,"適用範囲（テキスト㉒－2）",2]],"理論|第22章|委託者における契約金等の処理（穴埋め）":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|将来の収益獲得又は費用削減の確実性の具体例":[[12,"ソフトウェアの目的別処理（テキスト㉒－8〜13）",2]],"理論|第22章|市場販売目的と自社利用の償却方法・表示の対比":[[12,"メモ全体",1]],"理論|第22章|市場販売目的ソフトウェアの未償却残高の処理":[[12,"ソフトウェアの全体像（テキスト㉒－7）",1]],"理論|第22章|市場販売目的ソフトウェアの研究開発終了時点":[[12,"ソフトウェアの全体像（テキスト㉒－7）",1]],"理論|第22章|市場販売目的ソフトウェアの終了後の費用":[[12,"メモ全体",1]],"理論|第22章|機器組込みソフトウェア":[[12,"ソフトウェアの全体像（テキスト㉒－7）",1]],"理論|第22章|機器組込みソフトウェアを一体処理する論拠":[[12,"ソフトウェアの全体像（テキスト㉒－7）",1]],"理論|第22章|機能維持費用の取扱い":[[12,"メモ全体",1]],"理論|第22章|研究と開発の定義":[[12,"研究と開発の定義／開発費（繰延資産）との対比（テキスト㉒－1〜3）",2]],"理論|第22章|研究開発に該当する部分の処理":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|研究開発の終了時点の判断":[[12,"メモ全体",1]],"理論|第22章|研究開発終了時点と量産品の設計完了":[[12,"メモ全体",1]],"理論|第22章|研究開発費に該当する活動":[[12,"メモ全体",1]],"理論|第22章|研究開発費の会計処理":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|研究開発費の会計処理の論拠":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|研究開発費の制度の変遷と2008年一部改正":[[12,"それでも残るデメリットと2008年一部改正",1]],"理論|第22章|研究開発費の原価要素と特定目的資産":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|研究開発費の注記開示":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|研究開発費の発生時費用処理":[[12,"なぜ発生時費用処理なのか（導入）",2]],"理論|第22章|研究開発費の範囲と表示":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",2]],"理論|第22章|研究開発費の費用処理の方法":[[12,"研究開発費の会計処理（テキスト㉒－5〜6）",1]],"理論|第22章|自社利用ソフトウェアの分類（穴埋め）":[[12,"ソフトウェアの全体像（テキスト㉒－7）",1]],"理論|第22章|自社利用ソフトウェアの資産計上要件":[[12,"メモ全体",1]],"理論|第22章|製品としてのソフトウェア制作原価":[[12,"メモ全体",1]],"理論|第22章|製品マスターの意義（穴埋め）":[[12,"メモ全体",1]],"理論|第22章|製品マスターを無形固定資産とする論拠（穴埋め）":[[12,"開示と導入費用等（テキスト㉒－17〜19）",1]],"理論|第22章|製造現場の改良研究":[[12,"メモ全体",1]],"理論|第22章|見込販売数量等の変更と誤謬の訂正":[[12,"ソフトウェアの減価償却（テキスト㉒－14〜16）",1]],"理論|第22章|開発の定義（穴埋め）":[[12,"研究と開発の定義／開発費（繰延資産）との対比（テキスト㉒－1〜3）",2]],"理論|第22章|開発費（繰延資産）と研究開発費の関係":[[12,"研究と開発の定義／開発費（繰延資産）との対比（テキスト㉒－1〜3）",2]],"理論|第23章|「継続してマイナス」の判定":[[13,"ステップ1:減損の兆候（テキスト㉓－8〜9）",2]],"理論|第23章|のれんの帳簿価額の分割方法":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|グルーピングの継続性":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|不動産の保有目的変更時の処理":[[13,"メモ全体",1]],"理論|第23章|乖離リスクの反映（認識判定と使用価値）":[[13,"ステップ3:減損損失の測定（テキスト㉓－16〜20）",2]],"理論|第23章|事業用の固定資産の評価":[[13,"固定資産を取得原価で評価する理由（テキスト㉓－1〜2）",2]],"理論|第23章|使用価値の割引率の前提（穴埋め）":[[13,"ステップ3:減損損失の測定（テキスト㉓－16〜20）",2]],"理論|第23章|使用価値の算定と割引率":[[13,"ステップ3:減損損失の測定（テキスト㉓－16〜20）",2]],"理論|第23章|兆候①における本社費（穴埋め）":[[13,"ステップ1:減損の兆候（テキスト㉓－8〜9）",1]],"理論|第23章|共用資産とのれんの減損処理":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|共用資産とのれんの相違点":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|共用資産とのれんを含むグルーピング":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|割引前将来キャッシュ・フローの見積年限":[[13,"メモ全体",1]],"理論|第23章|原則法における減損損失の増加額の配分の超過":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|営業活動から生ずる損益の範囲":[[13,"ステップ1:減損の兆候（テキスト㉓－8〜9）",2]],"理論|第23章|固定資産の減損の状態（穴埋め）":[[13,"固定資産を取得原価で評価する理由（テキスト㉓－1〜2）",1]],"理論|第23章|将来の使用が見込まれていない遊休資産のグルーピング":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|将来キャッシュ・フローの算定（穴埋め）":[[13,"将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）",2]],"理論|第23章|将来キャッシュ・フローの見積りの範囲と前提":[[13,"将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）",2]],"理論|第23章|将来キャッシュ・フローの見積方法":[[13,"将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）",2]],"理論|第23章|将来キャッシュ・フローの見積範囲":[[13,"将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）",2]],"理論|第23章|投資不動産の評価":[[13,"固定資産を取得原価で評価する理由（テキスト㉓－1〜2）",2]],"理論|第23章|最小の単位でグルーピングを行う論拠":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|構成資産の経済的残存使用年数が主要な資産を超えない場合":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|構成資産の経済的残存使用年数が主要な資産を超える場合":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|正味売却価額における時価":[[13,"ステップ3:減損損失の測定（テキスト㉓－16〜20）",2]],"理論|第23章|正味売却価額の算定":[[13,"ステップ3:減損損失の測定（テキスト㉓－16〜20）",2]],"理論|第23章|減損の兆候":[[13,"ステップ1:減損の兆候（テキスト㉓－8〜9）",2]],"理論|第23章|減損の兆候とグルーピング":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|減損の兆候と原則法・例外法の関係":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|減損の兆候の具体例②（使用範囲・方法の変化）":[[13,"メモ全体",1]],"理論|第23章|減損の兆候の具体例③（経営環境の著しい悪化）":[[13,"ステップ1:減損の兆候（テキスト㉓－8〜9）",2]],"理論|第23章|減損の兆候の判定基準":[[13,"ステップ1:減損の兆候（テキスト㉓－8〜9）",2]],"理論|第23章|減損の兆候を判定する理由":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|減損の対象となる資産の例":[[13,"対象資産（テキスト㉓－4）",2]],"理論|第23章|減損会計の一連の流れ":[[13,"一連の流れ（テキスト㉓－3）",2]],"理論|第23章|減損会計の対象範囲と他基準との区別":[[13,"対象資産（テキスト㉓－4）",2]],"理論|第23章|減損会計の対象資産":[[13,"対象資産（テキスト㉓－4）",2]],"理論|第23章|減損処理と金融商品の時価評価との相違":[[13,"メモ全体",1]],"理論|第23章|減損処理の位置付け":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|減損処理の性格":[[13,"メモ全体",1]],"理論|第23章|減損処理の性格（臨時的な減額）（穴埋め）":[[13,"固定資産を取得原価で評価する理由（テキスト㉓－1〜2）",1]],"理論|第23章|減損処理を行った遊休資産の減価償却費":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|減損処理後の会計処理":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|減損処理後の帳簿価額の本質（穴埋め）":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|減損損失の測定と回収可能価額":[[13,"ステップ3:減損損失の測定（テキスト㉓－16〜20）",2]],"理論|第23章|減損損失の表示":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|減損損失の認識と測定":[[13,"メモ全体",1]],"理論|第23章|減損損失の認識の判定":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|減損損失の認識基準の類型":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|減損損失の配分の基礎（穴埋め）":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|減損損失の配分方法":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|減損損失の配分（のれんの優先配分）":[[13,"共用資産とのれん（テキスト㉓－24〜28）",2]],"理論|第23章|現在の状況を反映（見積りに含めないもの等）":[[13,"将来キャッシュ・フローの見積り（テキスト㉓－21〜23、ステップ2・3共通）",2]],"理論|第23章|理論的な減損会計（将来キャッシュ・フローのみによる判定）":[[13,"減損会計の問題点（テキスト第6節付近の総論、数値例で確認）",2]],"理論|第23章|臨時償却と減損処理の相違":[[13,"臨時償却との比較（テキスト㉓－2）",1]],"理論|第23章|見積年限が20年を超える場合":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|認識の判定における見積りの主観性":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|認識の判定の考え方（蓋然性基準）":[[13,"ステップ2:減損損失の認識の判定（テキスト㉓－10〜15）",2]],"理論|第23章|貸借対照表における表示の例外":[[13,"減損処理後の会計処理と表示（テキスト㉓－29〜31）",2]],"理論|第23章|資産のグルーピング":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|連結見直しに伴う割引率の見直し":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|連結財務諸表におけるグルーピングの見直しの範囲":[[13,"ステップ0:資産のグルーピング（テキスト㉓－5〜7）",2]],"理論|第23章|遊休状態の意義":[[13,"メモ全体",1]],"理論|第23章|重要な減損損失の注記":[[13,"メモ全体",1]],"理論|第23章|長期前払費用の対象範囲":[[13,"対象資産（テキスト㉓－4）",2]],"計算|計算第1章|先日付小切手の処理":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|外国通貨の換算":[[14,"前半（第1節「現金」）",1]],"計算|計算第1章|定期預金の未収収益":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",1]],"計算|計算第1章|定期預金の長短分類":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",2]],"計算|計算第1章|小口現金のBS表示":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",2]],"計算|計算第1章|小口現金制度":[[14,"メモ全体",1]],"計算|計算第1章|当座借越のBS表示":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",2]],"計算|計算第1章|当座借越の処理方法":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",2]],"計算|計算第1章|当座借越の発生":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",1]],"計算|計算第1章|当座預金の基礎":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",2]],"計算|計算第1章|未渡小切手の相手科目":[[14,"メモ全体",1]],"計算|計算第1章|現金の範囲":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|現金実査額の意義":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|現金過不足の処理":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|現金過不足の整理と通算":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|自己振出小切手の処理":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|通貨代用証券の判定":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|郵便切手等の処理":[[14,"前半（第1節「現金」）",2]],"計算|計算第1章|銀行勘定調整表の目的":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",1]],"計算|計算第1章|銀行勘定調整表・企業側修正":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",2]],"計算|計算第1章|銀行勘定調整表・未処理項目":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",1]],"計算|計算第1章|銀行勘定調整表・銀行側調整":[[14,"後半（第2節「当座預金」〜第4節「小口現金」）",1]],"計算|計算第2章|200％定率法・償却保証額":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|一括購入の按分":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|一括購入・新築目的の建物付土地":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|保険差益の圧縮記帳":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第2章|取得原価の算定":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|同種資産の交換":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|圧縮記帳と課税":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第2章|圧縮記帳の仕組み":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第2章|売却と除却の違い":[[15,"メモ全体",1]],"計算|計算第2章|建設仮勘定と遊休固定資産":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|旧定率法の計算":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|期中売却の手順":[[15,"メモ全体",1]],"計算|計算第2章|減価償却方法の変更・定率法への変更":[[15,"後半（テキスト②－23〜42）",1]],"計算|計算第2章|減価償却方法の変更・定額法への変更":[[15,"メモ全体",1]],"計算|計算第2章|減価償却累計額のBS表示":[[15,"後半（テキスト②－23〜42）",1]],"計算|計算第2章|火災・後片付費用と廃材":[[15,"メモ全体",1]],"計算|計算第2章|火災未決算の処理":[[15,"後半（テキスト②－23〜42）",1]],"計算|計算第2章|生産高比例法":[[15,"前半（テキスト②－1〜22）",1]],"計算|計算第2章|異種資産の交換":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|総合償却・一部除却":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|総論・勘定科目の決定":[[15,"前半（テキスト②－1〜22）",1]],"計算|計算第2章|耐用年数の変更":[[15,"後半（テキスト②－23〜42）",2]],"計算|計算第2章|自家建設・稼働前利息の原則":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|記帳方法の切替え":[[15,"メモ全体",1]],"計算|計算第2章|買換・値引を把握する方法":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|資本的支出と収益的支出":[[15,"後半（テキスト②－23〜42）",1]],"計算|計算第2章|贈与・現物出資":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第2章|除却資産の貯蔵品振替":[[15,"前半（テキスト②－1〜22）",2]],"計算|計算第3章|のれんの償却":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|のれんの算定":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",1]],"計算|計算第3章|投資その他の資産":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第3章|無形固定資産の償却":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|無形固定資産の償却の例外":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|社債発行費等の償却":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|繰延資産にできない支出":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|繰延資産の償却期間":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|繰延資産の性質":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|繰延資産の項目":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第3章|開発費の繰延可否":[[16,"前半（第2章第10節 圧縮記帳 → 第3章 無形固定資産・繰延資産）",2]],"計算|計算第4章|修繕引当金":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|債務保証損失引当金":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|年俸制における賞与の処理":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|引当金の性質（限定列挙でない）":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|役員賞与引当金":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|製品保証引当金":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|評価性引当金と負債性引当金":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|負債性引当金の区分":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第4章|賞与引当金の計上":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第5章|P/LとB/Sの期末商品":[[17,"後半",2]],"計算|計算第5章|三分法":[[17,"前半",2]],"計算|計算第5章|仕入割引":[[17,"前半",2]],"計算|計算第5章|仕入戻し・仕入値引・仕入割戻":[[17,"前半",2]],"計算|計算第5章|他勘定振替高":[[17,"前半",1]],"計算|計算第5章|先入先出法":[[17,"前半",2]],"計算|計算第5章|商品の評価の適用基準":[[17,"後半",2]],"計算|計算第5章|商品売買に係る付随費用":[[17,"前半",1]],"計算|計算第5章|商品評価損の表示区分":[[17,"後半",2]],"計算|計算第5章|商品評価損の認識":[[17,"後半",2]],"計算|計算第5章|売上原価の算定（決算整理）":[[17,"メモ全体",1]],"計算|計算第5章|売価還元低価法":[[17,"後半",2]],"計算|計算第5章|売価還元低価法（評価損を認識しない方法）":[[17,"後半",2]],"計算|計算第5章|売価還元平均原価法の原価率":[[17,"後半",2]],"計算|計算第5章|売価還元法における棚卸減耗費":[[17,"後半",2]],"計算|計算第5章|売価還元法の採用場面":[[17,"後半",2]],"計算|計算第5章|最終仕入原価法":[[17,"前半",2]],"計算|計算第5章|棚卸減耗と商品評価損の順序":[[17,"後半",2]],"計算|計算第5章|棚卸減耗費の単価":[[17,"後半",1]],"計算|計算第5章|棚卸減耗費の表示区分":[[17,"後半",2]],"計算|計算第5章|正味売却価額":[[17,"後半",1]],"計算|計算第5章|移動平均法と総平均法":[[17,"メモ全体",1]],"計算|計算第5章|総額表示":[[17,"前半",1]],"計算|計算第6章|内部利益の仕訳":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|内部利益の対象範囲":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|内部利益の計算":[[18,"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）",2]],"計算|計算第6章|内部利益率の使い分け":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|合併BSの商品表示":[[18,"メモ全体",1]],"計算|計算第6章|合併PLの組み立て（植田方式）":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|合算後の相殺":[[18,"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）",2]],"計算|計算第6章|支店独立会計制度の支店間取引":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|期首内部利益の推定":[[18,"メモ全体",1]],"計算|計算第6章|未達が原価で与えられた場合の内部利益":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",1]],"計算|計算第6章|未達の処理":[[18,"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）",2]],"計算|計算第6章|未達金額の求め方":[[18,"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）",2]],"計算|計算第6章|本店集中会計制度":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|本店集中会計制度の出題範囲":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|本支店の仕訳の型":[[18,"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）",1]],"計算|計算第6章|本支店会計の前提":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|棚卸減耗損と内部利益":[[18,"後半：期末商品の評価・支店複数（独立と集中）（例題4〜7）",2]],"計算|計算第6章|照合勘定":[[18,"前半：仕訳の型・照合勘定・未達・相殺と内部利益（例題1〜3）",2]],"計算|計算第8章|経過勘定の長短分類":[[16,"後半（第4章 引当金 → 第8章 経過勘定 → 第3章 投資その他の資産）",2]],"計算|計算第9章|その他有価証券の評価":[[19,"後半（約99分）",1]],"計算|計算第9章|保有に伴う収益":[[19,"前半（約61分）",2]],"計算|計算第9章|保有目的分類の対象":[[19,"前半（約61分）",2]],"計算|計算第9章|保有目的区分の変更":[[20,"前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）",2]],"計算|計算第9章|償却原価法":[[19,"後半（約99分）",2,"計算第5回"],[20,"前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）",2,"計算第6回"]],"計算|計算第9章|売買目的有価証券の期末評価":[[19,"前半（約61分）",1]],"計算|計算第9章|子会社・関連会社株式の評価":[[19,"前半（約61分）",2]],"計算|計算第9章|有価証券の4分類":[[19,"前半（約61分）",2]],"計算|計算第9章|有価証券の取得":[[19,"前半（約61分）",2]],"計算|計算第9章|有価証券の売却":[[19,"前半（約61分）",2]],"計算|計算第9章|有価証券の減損処理":[[20,"前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）",2]],"計算|計算第9章|有価証券の貸借対照表表示":[[19,"前半（約61分）",2]],"計算|計算第9章|株式分割・株式併合":[[20,"前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）",1]],"計算|計算第9章|洗替方式と切放方式":[[19,"前半（約61分）",2]],"計算|計算第9章|満期保有目的の債券の評価":[[19,"後半（約99分）",2]],"計算|計算第9章|端数利息":[[20,"前半（第9章Ⅰ 有価証券Ⅰの続き、テキストp.28〜）",2]],"計算|計算第9章|認識方法":[[19,"前半（約61分）",2]],"計算|計算第10章|手形の不渡り":[[20,"後半（第10章 手形取引 → 第12章 貸倒引当金）",2]],"計算|計算第10章|手形の裏書・割引":[[20,"後半（第10章 手形取引 → 第12章 貸倒引当金）",2]],"計算|計算第10章|為替手形":[[20,"後半（第10章 手形取引 → 第12章 貸倒引当金）",2]],"計算|計算第12章|債権の3区分と貸倒見積高":[[20,"後半（第10章 手形取引 → 第12章 貸倒引当金）",2]],"計算|計算第12章|貸倒引当金の基礎":[[20,"後半（第10章 手形取引 → 第12章 貸倒引当金）",2]],"計算|計算第14章|リース負債の利息法":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|リース負債の表示":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|リース開始日の処理":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|使用権資産の償却":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|前払いリース":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|割安購入選択権":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|割引率":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|割引現在価値":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第14章|残価保証":[[21,"前半：リース会計Ⅰ（第14章Ⅰ）",2]],"計算|計算第15章|ソフトウェアの見積変更":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|市場販売目的ソフトウェアの償却":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|市場販売目的ソフトウェアの制作費":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|機能維持費":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|研究開発費と固定資産":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|研究開発費の基本処理":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|自社利用目的ソフトウェア":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|自社利用目的ソフトウェアの取得価額":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第15章|開発費":[[21,"後半：研究開発費・ソフトウェア（第15章）",2]],"計算|計算第16章|のれんの減損":[[22,"後半：共用資産・のれん（第16章Ⅰ 第7・8節）と税金の導入",2]],"計算|計算第16章|グルーピング":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",1]],"計算|計算第16章|乖離リスクの反映":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",2]],"計算|計算第16章|共用資産の減損":[[22,"後半：共用資産・のれん（第16章Ⅰ 第7・8節）と税金の導入",2]],"計算|計算第16章|回収可能価額":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",2]],"計算|計算第16章|将来キャッシュ・フローの見積方法":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",2]],"計算|計算第16章|減損の3ステップ":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",2]],"計算|計算第16章|減損会計の考え方":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",2]],"計算|計算第16章|減損後の処理と表示":[[22,"前半：減損処理の基本プロセス（第16章Ⅰ 第1〜6節）",2]],"計算|計算第17章|その他有価証券の再振替と税効果":[[23,"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）",2]],"計算|計算第17章|その他有価証券の税効果（全部純資産直入法）":[[23,"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）",2]],"計算|計算第17章|その他有価証券の税効果（部分純資産直入法）":[[23,"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）",2]],"計算|計算第17章|タックスプルーフ":[[23,"メモ全体",1]],"計算|計算第17章|一時差異と繰延税金資産・負債":[[23,"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）",1]],"計算|計算第17章|棚卸資産の評価損の税効果":[[23,"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）",2]],"計算|計算第17章|永久差異":[[23,"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）",2]],"計算|計算第17章|法人税等の表示":[[22,"後半：共用資産・のれん（第16章Ⅰ 第7・8節）と税金の導入",1]],"計算|計算第17章|減価償却の税効果":[[23,"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）",2]],"計算|計算第17章|税効果の紙下書き":[[23,"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）",2]],"計算|計算第17章|税効果の表示":[[23,"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）",1]],"計算|計算第17章|税効果会計の仕組み":[[23,"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）",2]],"計算|計算第17章|紙下書きの括弧書きルール":[[23,"後半：引当金の反復・永久差異・総合問題・その他有価証券（第17章Ⅰ 第3〜4節）",2]],"計算|計算第17章|総合問題と法人税等調整額":[[23,"メモ全体",1]],"計算|計算第17章|貸倒引当金の税効果":[[23,"前半：税効果会計の仕組みと紙下書き（第17章Ⅰ 第1〜3節）",2]],"計算|計算第18章|取引発生時の換算":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",1]],"計算|計算第18章|換算レートの種類":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",1]],"計算|計算第18章|決算時の換算":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",1]],"計算|計算第18章|決算時の換算（売掛金）":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",2]],"計算|計算第18章|為替予約の特例処理":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",2]],"計算|計算第18章|為替予約（振当処理）":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",2]],"計算|計算第18章|為替予約（振当処理）の計算":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",2]],"計算|計算第18章|直先差額の長短分類":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",2]],"計算|計算第18章|貨幣項目と非貨幣項目の判別":[[24,"前半：外貨建取引Ⅰ（第18章Ⅰ 第1〜3節）",1]],"計算|計算第19章|利息法と決算日":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|利息法の償却額":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|定額法の処理時期":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|抽選償還の流動・固定区分":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|抽選償還の階段図（定額法）":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|社債の2つの利息":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|社債利息の未計上":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|買入償還":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第19章|買入償還の端数利息":[[24,"後半：社債（第19章 第1〜4節）",2]],"計算|計算第21章|前払年金費用":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",1]],"計算|計算第21章|各種差異の標準形（退職給付引当金）":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",2]],"計算|計算第21章|各種差異の標準形（退職給付費用）":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",2]],"計算|計算第21章|差異が生じる理由":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",1]],"計算|計算第21章|差異の有利・不利の判定":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",2]],"計算|計算第21章|年金給付の転記ルール":[[26,"メモ全体",1]],"計算|計算第21章|従業員拠出":[[26,"応用① 例題8：従業員拠出（テキスト㉑Ⅰ－25〜26、第4節）",2]],"計算|計算第21章|期待運用収益の計算":[[26,"例題4・例題5：PDF配布で概説（テキスト㉑Ⅰ－12、㉑Ⅰ－15〜16）",1]],"計算|計算第21章|期間定額基準と給付算定式基準":[[26,"応用② 例題2・例題3：給付算定式基準（テキスト㉑Ⅰ－7〜9）",2]],"計算|計算第21章|給付算定式基準の補正（著しく後加重）":[[26,"応用② 例題2・例題3：給付算定式基準（テキスト㉑Ⅰ－7〜9）",2]],"計算|計算第21章|費用処理の開始時期":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",1]],"計算|計算第21章|超紙下書き":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",2]],"計算|計算第21章|退職一時金制度のみの場合":[[26,"メモ全体",1]],"計算|計算第21章|退職給付の仕訳の本数":[[26,"メモ全体",1]],"計算|計算第21章|退職給付の紙下書き":[[26,"メモ全体",1]],"計算|計算第21章|退職給付の表示":[[26,"導入：退職給付の実感（冒頭の体験談）",2]],"計算|計算第21章|退職給付信託":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",2]],"計算|計算第21章|退職給付債務が増える理由":[[26,"例題1：退職給付債務の仕組み（テキスト㉑Ⅰ－5〜6、第2節）",2]],"計算|計算第21章|退職給付債務の計算":[[26,"例題1：退職給付債務の仕組み（テキスト㉑Ⅰ－5〜6、第2節）",2]],"計算|計算第21章|退職給付引当金の算定（併用）":[[26,"例題7：一時金＋年金併用（テキスト㉑Ⅰ－21〜22）— この回の本命",2]],"計算|計算第21章|退職給付費用の算定（併用）":[[26,"例題7：一時金＋年金併用（テキスト㉑Ⅰ－21〜22）— この回の本命",2]],"計算|計算第21章|過去勤務費用の計算":[[25,"前半：退職給付会計Ⅱ（第21章Ⅱ）――差異と超紙下書き",2]],"計算|計算第22章|見積りの変更（加重平均割引率）":[[25,"メモ全体",1]],"計算|計算第22章|見積りの変更（増加）の計算":[[25,"後半：資産除去債務（第22章）",2]],"計算|計算第22章|見積りの変更（減少）の計算":[[25,"後半：資産除去債務（第22章）",2]],"計算|計算第22章|資産除去債務の割引率":[[25,"後半：資産除去債務（第22章）",2]],"計算|計算第22章|資産除去債務の定義":[[25,"後半：資産除去債務（第22章）",2]],"計算|計算第22章|資産除去債務の当初計上":[[25,"後半：資産除去債務（第22章）",2]],"計算|計算第22章|資産除去債務の表示":[[25,"後半：資産除去債務（第22章）",2]],"計算|計算第22章|資産除去債務の見積りの変更":[[25,"後半：資産除去債務（第22章）",2]]};
function memoBaseTopic(t) { return String(t || "").replace(/（(穴埋め|用語判別|○×|一問一答|選択)(・その2)?）$/, ""); }
function memoLinkFor(card) {
  var kubun = card.d === "keisan" ? "計算" : "理論";
  var cand = MEMO_LINKS[kubun + "|" + card.ch + "|" + card.tp] || MEMO_LINKS[kubun + "|" + card.ch + "|" + memoBaseTopic(card.tp)];
  if (!cand) return null;
  var pick = null, i;
  for (i = 0; i < cand.length; i++) if (cand[i][3] && card.lr && cand[i][3] === card.lr) { pick = cand[i]; break; }
  if (!pick) for (i = 0; i < cand.length; i++) if (cand[i][2] === 2) { pick = cand[i]; break; }
  return pick || cand[0];
}
function memoBtnHtml(card) {
  var e = memoLinkFor(card); if (!e) return "";
  var label = MEMO_LABELS[e[0]];
  if (typeof MEMO_TEXTS === "undefined" || MEMO_TEXTS[e[0]] == null) return "";
  var inner = "講義メモで周辺を確認" + '<span class="ml-l">' + esc(label) + "</span>";
  if (e[1] && e[1] !== "メモ全体") inner += '<span class="ml-s">' + (e[2] === 2 ? "該当節：" : "目安の節：") + esc(e[1]) + "</span>";
  return '<button type="button" class="bigbtn ghost memolink" style="margin-top:10px" data-memo-card="' + esc(String(card.id)) + '" aria-label="講義メモで周辺を確認（「' + esc(label) + '」をこのアプリで開く）">' + inner + "</button>";
}
function renderSession() {
  if (!S) { view = { tab: "home" }; renderHome(); return; }
  if (S.idx >= S.cards.length) { finishSession(); return; }
  var reviewing = S.viewIdx != null && S.redoIdx == null;
  var redoing = S.redoIdx != null;
  var dispIdx = redoing ? S.redoIdx : (reviewing ? S.viewIdx : S.idx);
  var card = S.cards[dispIdx];
  var isChoice = card.f === "mcq" || card.f === "proc";
  var isExam = !!S.spec.exam;
  var info = isChoice ? displayInfo(card) : null;
  var oxCorrect = card.f === "ox" && S.picked != null && S.picked === card.a;
  var mcqCorrect = isChoice && S.pickedChoice != null && S.pickedChoice === info.answer;
  var autoCorrect = isChoice ? mcqCorrect : oxCorrect;
  var overconfidentMiss = S.revealed && !autoCorrect && S.confidence === "sure" && (card.f === "ox" || isChoice);
  var fig = figureFor(card);
  var tags = String(card.tg || "").split("・").map(function (s) { return s.trim(); }).filter(Boolean);
  var de = dictEntryFor(card);
  var kwList = isExam ? null : explainKeywords(card);
  var kwSaid = 0;
  if (kwList && S.kwChecked) { for (var kwi = 0; kwi < kwList.length; kwi++) if (S.kwChecked[kwi]) kwSaid++; }

  var html = '<div class="wrap rise" style="padding-bottom:40px">';
  html += '<div class="sess-head"><button type="button" class="xbtn" id="btn-exit" aria-label="' + (S.returnView && S.returnView.tab !== "home" ? "中断して元の画面に戻る（続きから再開できます)" : "中断してホームに戻る（続きから再開できます)") + '">✕</button>' +
    (S.spec.rank ? '<span class="tag a">' + (S.spec.rank === "AB" ? "ランクA・Bのみ" : "ランク" + esc(S.spec.rank) + "のみ") + "</span>" : "") +
    '<div class="bar" style="flex:1"><i style="width:' + Math.round(S.idx / S.cards.length * 100) + '%"></i></div>' +
    '<span class="small dim b tnum">' + (dispIdx + 1) + " / " + S.cards.length + "</span></div>";
  var combo = isExam ? 0 : sessionCombo();
  html += '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px">' +
    '<span class="timerpill' + (S.paused ? " paused" : "") + '"><span id="timer-clock" class="tnum">' + fmtClock(S.elapsed) + '</span><span class="st">' + (S.paused ? "一時停止中" : "計測中") + "</span></span>" +
    (combo >= 2 ? '<span class="combopill">' + combo + "連続正解</span>" : "") +
    '<button type="button" class="pausebtn" id="btn-pause">' + (S.paused ? "再開する" : "一時停止") + "</button>" +
    (!redoing && (reviewing ? S.viewIdx > 0 : S.idx > 0) ? '<button type="button" class="pausebtn" id="btn-prev-q">‹ 前の問題</button>' : "") +
    (S.spec.timeLimitSec ? '<span class="timerpill"><span id="limit-clock" class="tnum">' + fmtClock(Math.max(0, S.spec.timeLimitSec - S.elapsed)) + '</span><span class="st">制限時間の残り</span></span>' : "") +
    '<span class="tiny dim">' + (S.spec.label ? esc(S.spec.label) + " ・ " : "") + "画面を離れている間は数えません</span></div>";
  if (isExam) html += '<p class="small b" style="color:var(--accent2);margin:8px 2px 0">一括採点（本番形式）: 解いている間は正解を表示しません（答え合わせは最後に一括）</p>';
  if (reviewing) html += '<p class="small b" style="margin:8px 2px 0">' + (dispIdx + 1) + "問目を見返し中です（見ているだけでは記録は変わりません）</p>";
  if (redoing) html += '<p class="small b" style="color:var(--accent2);margin:8px 2px 0">' + (dispIdx + 1) + '問目を回答し直しています。新しい回答で記録が更新されます。 <button type="button" class="minibtn grey" id="btn-redo-cancel">やめる（見返しに戻る）</button></p>';

  html += '<article class="glass qcard"><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">' +
    '<span class="tag a">' + esc(chapterTitle(card.ch) || card.ch) + "</span>" +
    '<span class="b" style="font-size:14px">' + esc(baseTopic(card.tp)) + "</span>" +
    '<span class="tag">' + esc(DECK_LABELS[card.d]) + "</span>" +
    '<span class="tag">ランク' + esc(card.rk) + "</span>" +
    '<span class="tag">' + esc(FORMAT_LABELS[card.f] || card.f) + "</span>" + resultBadge(card) + cardNoHtml(card) + "</div>" +
    '<p class="q serif">' + esc(card.q) + "</p>";
  if (card.f === "fill" && !S.revealed) html += '<p class="small dim" style="margin-top:10px">（　）に入る語句を頭の中で言ってから「答えを見る」を押してください。</p>';
  if (kwList && !S.revealed) html += '<p class="small dim" style="margin-top:10px">頭の中で説明を組み立ててから「答えを見る」を押してください。答え合わせでは、言えたキーワードをチェックして自動で判定します。</p>';
  if (!S.revealed && !isExam && fig) {
    html += '<button type="button" class="figtoggle" id="btn-fig">' + (S.figOpen ? "図を閉じる" : "テキストの図を見る（答えが含まれる場合があります）") + "</button>";
    if (S.figOpen) html += figureHtml(fig, "");
  }
  if (S.revealed && !isExam) {
    html += '<div class="ansbox">';
    if (card.f === "ox") {
      html += '<p class="verdict ' + (oxCorrect ? "ok" : "ng") + '">' + (oxCorrect ? "正解！" : "不正解 — 正しくは「" + esc(card.a) + "」") + "</p>";
    } else if (isChoice) {
      html += '<p class="verdict ' + (mcqCorrect ? "ok" : "ng") + '">' + (mcqCorrect ? "正解！" : "不正解 — 正しくは「" + esc(info.answer) + "」") + "</p>";
      if (info.correctText) html += '<p style="margin-top:8px;line-height:1.75">' + esc(info.correctText) + "</p>";
      /* The full choice list stays out of the answer box by default —
         it only appears while 「選択肢を見る」 is open, marked with
         which one was correct and which one the learner picked. */
      html += '<button type="button" class="figtoggle" id="btn-choices" aria-expanded="' + (S.choicesOpen ? "true" : "false") + '">' + (S.choicesOpen ? "選択肢を閉じる" : "選択肢を見る") + "</button>";
      if (S.choicesOpen) {
        html += '<div class="choices" style="margin-top:12px">' + info.choices.map(function (choice, i) {
          var label = CHOICE_LABELS[i];
          var isRight = label === info.answer;
          var isMine = label === S.pickedChoice;
          var marks = "";
          if (isRight) marks += '<span class="tag good">正解</span>';
          if (isMine) marks += '<span class="tag ' + (isRight ? "good" : "bad") + '">あなたの回答</span>';
          return '<div class="choice' + (isRight ? " right" : isMine ? " wrong" : "") + '"><span class="lab">' + label + '</span><span style="flex:1;min-width:0">' + esc(choice) +
            (marks ? '<span style="display:flex;gap:5px;margin-top:6px;flex-wrap:wrap">' + marks + "</span>" : "") + "</span></div>";
        }).join("") + "</div>";
      }
    } else {
      html += '<p class="tiny dim b">答え</p><p style="margin-top:6px;line-height:1.8;font-weight:600">' + esc(card.a) + "</p>";
    }
    if (overconfidentMiss) html += '<div class="notice badbox">自信ありで間違えました。「知っているつもり」で落としやすい論点です。</div>';
    if (autoCorrect && S.confidence === "guess") html += '<div class="notice warnbox">「あやふや」のまま正解でした。まぐれの可能性があるので、定着カウントには入れず、3日後に短い間隔でもう一度出します。</div>';
    html += '<p class="explabel">解説</p><p class="expl">' + hlExpl(card.ex, card) + "</p>";
    if (tags.length) html += '<div class="srctags"><span class="tiny dim">出典:</span>' + tags.map(function (t) { return '<span class="chip">' + esc(t) + "</span>"; }).join("") + "</div>";
    var pdfNo = function (s) { var m = String(s || "").match(/PDF p\.(\d+)/); return m ? m[1] : null; };
    var pgLines = "";
    if (card.pg) pgLines += '<p class="small dim" style="margin:6px 0 0">テキスト該当ページ: <span class="b" style="color:var(--ink)">' + esc(card.pg) + "</span></p>";
    if (de && de.textPage && pdfNo(de.textPage) !== pdfNo(card.pg)) pgLines += '<p class="small dim" style="margin:2px 0 0">論点辞書: <span class="b" style="color:var(--ink)">' + esc(de.textPage) + "</span></p>";
    /* Page references are lookup-only information; folded by default so
       the answer box leads with verdict → choices → explanation instead
       of reference lines (audit M2). One tap reopens them. */
    if (pgLines) html += '<details style="margin-top:10px"><summary class="small dim" style="cursor:pointer">テキストの該当ページ</summary>' + pgLines + "</details>";
    html += figureHtml(fig, "テキストの図で確認");
    if (de) html += '<button type="button" class="bigbtn ghost" id="btn-dict-open">この論点の辞書を開く</button>';
    /* No dictionary entry: say so where the button would have been,
       instead of the affordance silently vanishing (audit H2). */
    else html += '<p class="tiny dim" style="margin-top:10px">この論点の辞書は未収録です' + (memoLinkFor(card) ? "（下の講義メモで周辺を確認できます）" : "") + "</p>";
    html += memoBtnHtml(card);
    html += '<div style="margin-top:16px;border-top:1px dashed var(--border);padding-top:12px">' +
      '<label for="memo-input" class="tiny dim b">自分のメモ（このカードだけに残ります）</label>' +
      '<div style="display:flex;gap:8px;margin-top:6px;align-items:center"><input type="text" class="memoinput" id="memo-input" maxlength="120" placeholder="間違えた理由や覚え方を1行で" value="' + esc(cardMemo(card.id)) + '">' +
      '<button type="button" class="smallbtn accent" id="btn-memo-save" style="flex:none">保存</button></div></div>';
    html += '<button type="button" class="smallbtn" id="btn-report" style="margin-top:12px">' + (isReported(card.id) ? "問題の誤りを報告済み（タップで取り消し）" : "問題の誤りを報告") + "</button>";
    /* 「この論点をもう数問」: only on the live question (not while
       looking back or re-answering), and only while the topic still
       has unasked drillable cards — when they run out, the mini
       session simply ends on the usual done screen. */
    if (!reviewing && !redoing) {
      var morePool = topicMorePool(card);
      if (morePool.length) html += '<button type="button" class="bigbtn ghost" id="btn-more-topic" style="margin-top:10px">この論点をもう数問（あと' + morePool.length + '問）</button>';
    }
    html += "</div>";
  }
  html += "</article>";

  /* controls */
  html += '<div id="controls"' + (S.revealed && !isExam ? ' class="floatbar"' : "") + ">";
  if (reviewing) {
    if (isExam) {
      var ep = S.examPicks[dispIdx];
      html += '<div class="choices">' + info.choices.map(function (choice, i) {
        var label = CHOICE_LABELS[i];
        var mine = ep && ep.picked === label;
        return '<div class="choice"><span class="lab">' + label + '</span><span style="flex:1;min-width:0">' + esc(choice) +
          (mine ? '<span style="display:flex;gap:5px;margin-top:6px"><span class="tag">あなたの回答</span></span>' : "") + "</span></div>";
      }).join("") + "</div>" +
        (ep && ep.picked == null ? '<p class="small dim" style="text-align:center;margin-top:10px">この問題はスキップしました。</p>' : "");
    }
    html += '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">' +
      '<button type="button" class="bigbtn ghost" id="btn-rev-prev" style="flex:1;margin-top:0" ' + (dispIdx === 0 ? "disabled" : "") + ">‹ 前の問題</button>" +
      '<button type="button" class="bigbtn ghost" id="btn-rev-redo" style="flex:1;margin-top:0">回答し直す</button>' +
      '<button type="button" class="bigbtn" id="btn-rev-next" style="flex:1;margin-top:0">' + (dispIdx >= S.idx - 1 ? "現在の問題に戻る ›" : "次の問題 ›") + "</button></div>" +
      '<p class="tiny dim" style="text-align:center;margin-top:10px">見返し中は記録されません。「回答し直す」を押したときだけ、この問題の記録が新しい回答で更新されます。</p>';
  } else if (isExam) {
    html += '<div class="choices">' + info.choices.map(function (choice, i) {
      var label = CHOICE_LABELS[i];
      return '<button type="button" class="choice" data-exam="' + label + '"><span class="lab">' + label + "</span><span>" + esc(choice) + "</span></button>";
    }).join("") + "</div>" +
      '<button type="button" class="skipcause" id="btn-exam-skip">分からないので飛ばす（記録しない）</button>';
  } else if (!S.revealed && card.f === "ox") {
    var oxBtns = [
      { v: "○", cf: "sure", head: "もちろん○", sub: "自信あり・正しい", cls: "sure-o" },
      { v: "○", cf: "guess", head: "たぶん○", sub: "自信なし・正しい気がする", cls: "guess-o" },
      { v: "×", cf: "guess", head: "たぶん×", sub: "自信なし・誤りな気がする", cls: "guess-x" },
      { v: "×", cf: "sure", head: "もちろん×", sub: "自信あり・誤り", cls: "sure-x" }
    ];
    html += '<div class="oxgrid">' + oxBtns.map(function (b) {
      return '<button type="button" class="oxbtn ' + b.cls + '" data-ox="' + b.v + "|" + b.cf + '">' + b.head + "<small>" + b.sub + "</small></button>";
    }).join("") + "</div>" +
      '<p class="tiny dim" style="text-align:center;margin-top:10px">確信度まで含めて答えると、まぐれ正解と本物の理解が区別できます。「たぶん」で当たった問題は定着に数えず、短い間隔で出し直します。</p>';
  } else if (!S.revealed && isChoice) {
    var confSel = S.confidence || "sure";
    html += '<div class="confrow"><span class="cl">自信は？</span><div class="confseg">' +
      '<button type="button" data-conf="sure" class="' + (confSel === "sure" ? "sel" : "") + '">自信あり</button>' +
      '<button type="button" data-conf="guess" class="' + (confSel === "guess" ? "sel" : "") + '">あやふや・勘かも</button></div></div>' +
      '<p class="tiny dim" style="margin-top:6px">「あやふや・勘かも」で正解した場合は、まぐれ正解として定着に数えず、3日後に出し直します。</p>';
    html += '<div class="choices">' + info.choices.map(function (choice, i) {
      var label = CHOICE_LABELS[i];
      return '<button type="button" class="choice" data-choice="' + label + '"><span class="lab">' + label + "</span><span>" + esc(choice) + "</span></button>";
    }).join("") + "</div>";
  } else if (!S.revealed) {
    html += '<button type="button" class="bigbtn" id="btn-reveal" style="margin-top:16px">答えを見る</button>';
  } else if (card.f === "ox" || isChoice) {
    if (autoCorrect) {
      html += '<div class="grade2"><button type="button" id="btn-shaky">実はあやふやだった</button>' +
        '<button type="button" class="nextbtn" id="btn-known">' + (S.confidence === "guess" ? "まぐれ正解として次へ（3日後に再出題）" : "分かった → 次へ") + "</button></div>";
    } else {
      html += '<button type="button" class="bigbtn" id="btn-missed-next">次へ進む</button>';
    }
  } else if (kwList) {
    var judge = kwJudge(kwList.length, kwSaid);
    html += '<div class="causepanel"><h3>キーワードチェック</h3>' +
      '<p class="small dim" style="margin:0">答えと見比べて、頭の中で言えたキーワードをタップしてください。言えた割合で結果を自動判定します。</p>' +
      (de && de.summary ? '<p class="small" style="margin:10px 0 0;line-height:1.8"><span class="b">論点の要点:</span> ' + esc(de.summary) + "</p>" : "") +
      '<div class="pickrow">' + kwList.map(function (kw, ix) {
        var on = S.kwChecked && S.kwChecked[ix];
        return '<button type="button" class="pickchip' + (on ? " sel" : "") + '" data-kw="' + ix + '">' + (on ? "✓ " : "") + esc(kw) + "</button>";
      }).join("") + "</div>" +
      '<p class="small b" style="margin:12px 0 0">' + kwSaid + " / " + kwList.length + " 言えた → 判定: " + judge.label + "</p>" +
      '<button type="button" class="bigbtn" id="btn-kw-next">この判定で次へ</button></div>';
  } else {
    html += '<div class="grade3"><button type="button" class="g-known" id="btn-known">分かった</button>' +
      '<button type="button" class="g-shaky" id="btn-shaky">あやふや</button>' +
      '<button type="button" class="g-missed" id="btn-missed">分からなかった</button></div>';
  }
  html += "</div></div>";
  appEl().innerHTML = html;
  applyViewSlide();

  document.getElementById("btn-exit").addEventListener("click", exitSession);
  document.getElementById("btn-pause").addEventListener("click", function () {
    if (!S.paused) flushStudyTime();
    S.paused = !S.paused;
    renderSession();
  });
  var bf = document.getElementById("btn-fig");
  if (bf) bf.addEventListener("click", function () { S.figOpen = !S.figOpen; renderSession(); });
  var bdo = document.getElementById("btn-dict-open");
  if (bdo) bdo.addEventListener("click", function () { openDictFromSession(de, fig); });
  var bcv = document.getElementById("btn-choices");
  if (bcv) bcv.addEventListener("click", function () { S.choicesOpen = !S.choicesOpen; renderSession(); });
  var bms = document.getElementById("btn-memo-save");
  if (bms) bms.addEventListener("click", function () {
    var v = (document.getElementById("memo-input").value || "").trim();
    var memos = ensureExtras().memos;
    if (v) memos[String(card.id)] = v; else delete memos[String(card.id)];
    persistLocal();
    toast(v ? "メモを保存しました" : "メモを消しました");
  });
  var brp = document.getElementById("btn-report");
  if (brp) brp.addEventListener("click", function () {
    var reps = ensureExtras().reports;
    var ix = -1;
    for (var ri = 0; ri < reps.length; ri++) if (String(reps[ri].id) === String(card.id)) ix = ri;
    if (ix >= 0) { reps.splice(ix, 1); toast("報告を取り消しました"); }
    else { reps.push({ id: card.id, at: new Date().toISOString() }); toast("問題の誤りを報告しました。進捗・設定からまとめてコピーできます"); }
    persistLocal();
    renderSession();
  });
  var bmt = document.getElementById("btn-more-topic");
  if (bmt) bmt.addEventListener("click", function () {
    var pool = topicMorePool(card);
    if (!pool.length) { toast("この論点の他の問題は出し切りました"); return; }
    /* Park the current session first (it stays resumable from home),
       then run a mini session of just this topic's remaining cards. */
    commitPendingPick();
    flushStudyTime();
    persistSnapshot();
    startSession({ mode: "all", order: "sequential", deck: "all", cardIds: shuffleArr(pool.map(function (c) { return c.id; })), label: "論点ドリル: " + baseTopic(card.tp) });
  });

  var bpq = document.getElementById("btn-prev-q");
  if (bpq) bpq.addEventListener("click", goBackQuestion);
  if (reviewing) {
    var rvp = document.getElementById("btn-rev-prev");
    if (rvp) rvp.addEventListener("click", goBackQuestion);
    document.getElementById("btn-rev-redo").addEventListener("click", startRedo);
    document.getElementById("btn-rev-next").addEventListener("click", goForwardQuestion);
    return;
  }
  var brdc = document.getElementById("btn-redo-cancel");
  if (brdc) brdc.addEventListener("click", cancelRedo);

  if (isExam) {
    var eb = document.querySelectorAll("[data-exam]");
    for (var i = 0; i < eb.length; i++) eb[i].addEventListener("click", function () { examPick(this.getAttribute("data-exam")); });
    document.getElementById("btn-exam-skip").addEventListener("click", examSkip);
    return;
  }
  if (!S.revealed && card.f === "ox") {
    var ob = document.querySelectorAll("[data-ox]");
    for (var j = 0; j < ob.length; j++) ob[j].addEventListener("click", function () {
      var parts = this.getAttribute("data-ox").split("|");
      S.picked = parts[0]; S.confidence = parts[1]; S.revealed = true;
      renderSession(); window.scrollTo(0, 0);
    });
    return;
  }
  if (!S.revealed && isChoice) {
    var cf = document.querySelectorAll("[data-conf]");
    for (var k0 = 0; k0 < cf.length; k0++) cf[k0].addEventListener("click", function () { S.confidence = this.getAttribute("data-conf"); renderSession(); });
    var cb = document.querySelectorAll("[data-choice]");
    for (var k = 0; k < cb.length; k++) cb[k].addEventListener("click", function () {
      S.pickedChoice = this.getAttribute("data-choice"); S.revealed = true;
      /* On a miss, open the choice list by default so the learner's own
         pick and the correct limb sit side by side without an extra tap
         (audit M2). A correct pick keeps the list closed, as before. */
      if (info && S.pickedChoice !== info.answer) S.choicesOpen = true;
      renderSession(); window.scrollTo(0, 0);
    });
    return;
  }
  if (!S.revealed) {
    document.getElementById("btn-reveal").addEventListener("click", function () { S.revealed = true; renderSession(); });
    return;
  }
  if (card.f === "ox" || isChoice) {
    if (autoCorrect) {
      document.getElementById("btn-shaky").addEventListener("click", function () {
        if (card.f === "ox") advance("shaky", { confidence: S.confidence });
        else advance("shaky", { confidence: S.confidence || "sure" });
      });
      document.getElementById("btn-known").addEventListener("click", function () {
        if (card.f === "ox") advance("known", { confidence: S.confidence });
        else advance("known", { confidence: S.confidence || "sure" });
      });
    } else {
      document.getElementById("btn-missed-next").addEventListener("click", function () { advance("missed", { confidence: S.confidence }); });
    }
    return;
  }
  if (kwList) {
    var kb = document.querySelectorAll("[data-kw]");
    for (var kwb = 0; kwb < kb.length; kwb++) kb[kwb].addEventListener("click", function () {
      var ix = Number(this.getAttribute("data-kw"));
      if (!S.kwChecked) S.kwChecked = {};
      S.kwChecked[ix] = !S.kwChecked[ix];
      renderSession();
    });
    document.getElementById("btn-kw-next").addEventListener("click", function () {
      var said = 0;
      for (var m = 0; m < kwList.length; m++) if (S.kwChecked && S.kwChecked[m]) said++;
      var j = kwJudge(kwList.length, said);
      advance(j.grade, j.grade === "known" ? { confidence: "sure" } : {});
    });
    return;
  }
  document.getElementById("btn-known").addEventListener("click", function () { advance("known"); });
  document.getElementById("btn-shaky").addEventListener("click", function () { advance("shaky"); });
  document.getElementById("btn-missed").addEventListener("click", function () { advance("missed"); });
}

/* ---------------- done ---------------- */
function renderDone() {
  if (!S) { view = { tab: "home" }; renderHome(); return; }
  var isExam = !!S.spec.exam;
  var weakIds = [];
  S.history.forEach(function (h) { if (h.grade !== "known" && weakIds.indexOf(h.id) < 0) weakIds.push(h.id); });
  var skippedN = isExam ? S.examPicks.filter(function (p) { return !p || p.picked == null; }).length : 0;
  var pillsHtml = isExam
    ? '<span class="pill on"><span class="dot"></span>正解 <strong>' + S.tally.known + "</strong></span>" +
      '<span class="pill off"><span class="dot"></span>不正解 <strong>' + S.tally.missed + "</strong></span>" +
      '<span class="pill"><span class="dot"></span>スキップ <strong>' + skippedN + "</strong></span>"
    : '<span class="pill on"><span class="dot"></span>分かった <strong>' + S.tally.known + "</strong></span>" +
      '<span class="pill busy"><span class="dot"></span>あやふや <strong>' + S.tally.shaky + "</strong></span>" +
      '<span class="pill off"><span class="dot"></span>分からなかった <strong>' + S.tally.missed + "</strong></span>";
  var html = '<div class="wrap rise"><section class="glass card" style="margin-top:22px;text-align:center">' +
    '<h2 class="serif" style="font-size:22px">' + (isExam ? "一括採点（本番形式）— 結果" : "おつかれさまでした") + "</h2>" +
    '<p class="dim" style="margin:8px 0 0">' + esc(S.spec.label || "ドリル") + " ・ " + S.cards.length + "問 ・ " + esc(fmtDur(S.elapsed)) + "</p>" +
    '<div style="display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap">' + pillsHtml + "</div>";
  if (!isExam) {
    html += '<p class="small dim" style="margin-top:14px;line-height:1.8">' +
      (weakIds.length ? "間違えた・あやふやな問題は、間隔を空けて自動で再出題されます（×は翌日、あやふや・まぐれ正解は3日後、自信あり正解は7日後）。" : "全問「分かった」でした。この調子で次の範囲へ進めます。ホームの「今日のタスク」が次の行き先を自動で組みます。") + "</p>";
    if (weakIds.length) html += '<button type="button" class="bigbtn" id="btn-retry-weak">今回の苦手だけ解き直す（' + weakIds.length + "問）</button>";
    html += '<div style="display:flex;gap:10px;margin-top:10px"><button type="button" class="bigbtn ghost" id="btn-again" style="margin-top:0">もう一周</button>' +
      '<button type="button" class="bigbtn" id="btn-home" style="margin-top:0">ホームに戻る</button></div>';
  }
  if (S.spec.chapterTest) {
    var ctTot = (S.tally.known || 0) + (S.tally.shaky || 0) + (S.tally.missed || 0);
    var ctRate = ctTot ? Math.round(S.tally.known / ctTot * 100) : 0;
    var ctPass = ctTot > 0 && S.tally.known / ctTot >= 0.8;
    html += '<div class="notice ' + (ctPass ? "okbox" : "warnbox") + '" style="text-align:left">章テスト結果: 正答率 <strong>' + ctRate + '%</strong>（合格ライン80%）— ' +
      (ctPass ? "合格です。この章のバッジを進捗タブに付けました。" : "あと少しで合格ラインです。苦手な論点から解き直してみてください。") + "</div>";
  }
  if (S.spec.todayTask && !isExam) {
    html += '<div class="notice okbox" style="text-align:left">今日のタスクを完走しました。連続学習は <strong>' + currentStreak() + "日</strong>に更新されています。</div>";
  }
  if (S.spec.weeklyTest) {
    var wtTot = (S.tally.known || 0) + (S.tally.missed || 0);
    html += '<div class="notice okbox" style="text-align:left">週次総合テスト: ' + S.cards.length + "問中 " + S.tally.known + "問正解（正答率" + (wtTot ? Math.round(S.tally.known / wtTot * 100) : 0) + '%）でした。</div>';
  }
  html += "</section>";
  if (isExam) {
    html += '<section class="glass card"><h2 style="font-size:16px">答え合わせ</h2>';
    S.cards.forEach(function (c, i) {
      var pick = S.examPicks[i];
      var info = displayInfo(c);
      var ok = pick && pick.picked != null && pick.picked === info.answer;
      html += '<div class="rowline"><span class="grow"><span class="ttl" style="white-space:normal">' + esc(c.q) + "</span>" +
        '<span class="meta" style="display:block">' + esc(chapterLabel(c.ch)) + " ・ " + esc(baseTopic(c.tp)) + "</span>" +
        '<span class="meta" style="display:block">正解: ' + esc(info.answer) + " " + esc(info.correctText) + (pick && pick.picked ? " ／ あなたの回答: " + esc(pick.picked) : " ／ スキップ") + "</span>" +
        '<span class="meta" style="display:block">' + hlExpl(c.ex, c) + "</span></span>" +
        (pick && pick.picked == null ? '<span class="tag">スキップ</span>' : ok ? '<span class="tag good">正解</span>' : '<span class="tag bad">不正解</span>') + "</div>" + (ok ? "" : memoBtnHtml(c));
    });
    if (weakIds.length) html += '<button type="button" class="bigbtn" id="btn-retry-weak" style="margin-bottom:10px">間違えた問題だけ解き直す（' + weakIds.length + "問）</button>";
    html += '<button type="button" class="bigbtn" id="btn-home" style="margin-top:0">ホームに戻る</button></section>';
  }
  html += "</div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  var bh = document.getElementById("btn-home");
  if (bh) bh.addEventListener("click", function () { S = null; view = { tab: "home" }; render(); });
  var ba = document.getElementById("btn-again");
  if (ba) ba.addEventListener("click", function () {
    var spec = S.spec;
    startSession({ mode: spec.mode, chapter: spec.chapter, topic: spec.topic, format: spec.format, rank: spec.rank, deck: spec.deck, order: spec.order === "random" ? "random" : "sequential", exam: spec.exam, cardIds: spec.cardIds, label: spec.label, chapterTest: spec.chapterTest, todayTask: spec.todayTask, weeklyTest: spec.weeklyTest, timeLimitSec: spec.timeLimitSec });
  });
  var bw = document.getElementById("btn-retry-weak");
  if (bw) bw.addEventListener("click", function () {
    startSession({ mode: "all", order: "sequential", deck: "all", cardIds: weakIds, label: "今回の苦手" });
  });
}

/* ---------------- 実践 (jissen) mode ----------------
   Exam-style practice on the dedicated mcq2 cards ("4肢から正しい2つを
   選ぶ" — the 短答式 combination-question shape, 理論のみ). Two answer
   formats are generated from the same card data: pick the 2 correct
   statements directly, or pick 1 of the 6 combinations （本試験形式）.
   Scoring is selectable too: instant feedback per question, or batch
   grading on a results screen — so the mode also works in short gaps.
   Results NEVER touch the study records (progress / Supabase): a set's
   score is only appended to a local history (localStorage jissenHistory)
   and the settings persist as jissenSettings. Statement order is fixed
   (no shuffle), so explanation labels always match the screen. */
var J = null; /* active jissen session */
var jTick = null;
var JISSEN_PAIRS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
var JISSEN_FORMAT_LABELS = { direct: "2つ直接選択", combo: "6択（組合せ）" };
var JISSEN_SCORING_LABELS = { instant: "即時採点", batch: "一括採点" };

function jissenPool() { return CARDS.filter(function (c) { return c.f === "mcq2" && !isHeldCard(c) && !isUnlearnedCard(c) && !isCalcHeavyCard(c); }); }
function jLoad(key, fallback) { try { var v = window.localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }
function jSave(key, val) { try { window.localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
function jissenSettings() {
  var d = { format: "direct", scoring: "instant", count: 10, timer: "none" };
  var s = jLoad("jissenSettings", null);
  if (s) { for (var k in d) if (s[k] != null) d[k] = s[k]; }
  return d;
}
function jissenHistory() { var h = jLoad("jissenHistory", []); return Array.isArray(h) ? h : []; }
function pairText(pair) { return CHOICE_LABELS[pair[0]] + "・" + CHOICE_LABELS[pair[1]]; }
function pairEq(a, b) {
  return !!a && !!b && a.length === 2 && b.length === 2 &&
    Math.min(a[0], a[1]) === Math.min(b[0], b[1]) && Math.max(a[0], a[1]) === Math.max(b[0], b[1]);
}
function jissenDateLabel(ms) {
  try {
    return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
  } catch (e) { return ""; }
}

function renderJissenSetup() {
  var st = jissenSettings();
  var pool = jissenPool();
  var hist = jissenHistory();
  var take = Math.min(st.count, pool.length);
  function segRow(key, opts) {
    return '<div class="seg" style="margin-top:12px">' + opts.map(function (o) {
      return '<button type="button" data-jset="' + key + ":" + o.v + '" class="' + (String(st[key]) === String(o.v) ? "sel" : "") + '">' + o.label + "</button>";
    }).join("") + "</div>";
  }
  var html = '<div class="wrap rise">';
  html += '<div class="sess-head"><button type="button" class="xbtn" id="btn-j-back" aria-label="ホームに戻る">‹</button>' +
    '<h1 class="page serif" style="margin:0;font-size:22px">実践（組合せ問題）</h1></div>';
  html += '<p class="sub" style="margin-top:8px">短答式の組合せ問題と同じ作りです。4つの記述から正しいものを2つ選びます（組合せは6通り＝実質6択）。出題は理論のみ・章ミックスのランダムです。結果は通常の学習記録（復習間隔）には混ぜず、この端末にだけ履歴を残します。</p>';
  html += '<section class="glass card"><h2 style="font-size:16.5px">回答形式</h2>' +
    segRow("format", [{ v: "direct", label: "2つ直接選択" }, { v: "combo", label: "6択（組合せ）" }]) +
    '<p class="tiny dim" style="margin:8px 2px 0">' + (st.format === "combo" ? "本試験そのままの形です。4つの記述を見て、正しい組合せを1つ選びます。" : "4つの記述をタップして、正しいものを2つ選びます。") + "</p></section>";
  html += '<section class="glass card"><h2 style="font-size:16.5px">採点</h2>' +
    segRow("scoring", [{ v: "instant", label: "即時採点" }, { v: "batch", label: "一括採点" }]) +
    '<p class="tiny dim" style="margin:8px 2px 0">' + (st.scoring === "instant" ? "1問ごとに正誤と解説が出ます。隙間時間向きです。" : "途中は正誤を表示せず、最後にまとめて答え合わせをします。本番の緊張感向きです。") + "</p></section>";
  html += '<section class="glass card"><h2 style="font-size:16.5px">問数</h2>' +
    segRow("count", [{ v: 5, label: "5問" }, { v: 10, label: "10問" }, { v: 20, label: "20問" }]) + "</section>";
  html += '<section class="glass card"><h2 style="font-size:16.5px">制限時間</h2>' +
    segRow("timer", [{ v: "none", label: "なし" }, { v: "per2", label: "1問2分" }]) +
    (st.timer === "per2" ? '<p class="tiny dim" style="margin:8px 2px 0">全体で ' + (take * 2) + "分です。時間切れになると、その時点までの回答で終了します（未回答は不正解）。</p>" : "") + "</section>";
  html += '<section class="glass card"><div class="abstrip"><div class="grow"><div class="small dim b">対象の問題</div>' +
    '<div><span class="num tnum">' + pool.length + '</span> <span class="dim">問</span></div></div>' +
    '<div class="small dim" style="text-align:right">このうち <strong>' + take + "問</strong> を<br>ランダムに出題</div></div>" +
    '<button type="button" class="bigbtn" id="btn-j-start" ' + (take ? "" : "disabled") + ">実践を始める（" + take + "問）</button></section>";
  if (hist.length) {
    html += '<section class="glass card"><h2 style="font-size:16.5px">実践の履歴</h2>';
    hist.slice(-5).reverse().forEach(function (h) {
      var rate = h.n ? Math.round(h.correct / h.n * 100) : 0;
      html += '<div class="rowline"><span class="grow"><span class="ttl">' + esc(jissenDateLabel(h.at)) + " ・ " + h.correct + " / " + h.n + "問正解（" + rate + '%）</span>' +
        '<span class="meta" style="display:block">' + esc(JISSEN_FORMAT_LABELS[h.format] || h.format) + " ・ " + esc(JISSEN_SCORING_LABELS[h.scoring] || h.scoring) + " ・ " + esc(fmtDur(h.sec || 0)) + "</span></span>" +
        '<span class="tag ' + (rate >= 80 ? "good" : rate >= 50 ? "" : "bad") + '">' + rate + "%</span></div>";
    });
    html += "</section>";
  }
  html += "</div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  document.getElementById("btn-j-back").addEventListener("click", function () { view = { tab: "home" }; render(); window.scrollTo(0, 0); });
  var bs = document.querySelectorAll("[data-jset]");
  for (var i = 0; i < bs.length; i++) bs[i].addEventListener("click", function () {
    var parts = this.getAttribute("data-jset").split(":");
    var s2 = jissenSettings();
    s2[parts[0]] = parts[0] === "count" ? Number(parts[1]) : parts[1];
    jSave("jissenSettings", s2);
    renderJissenSetup();
  });
  document.getElementById("btn-j-start").addEventListener("click", startJissen);
}

function startJissen() {
  var st = jissenSettings();
  var pool = shuffleArr(jissenPool());
  var n = Math.min(st.count, pool.length);
  if (!n) { toast("対象の問題がありません"); return; }
  J = {
    settings: st, cards: pool.slice(0, n), idx: 0, picks: [],
    sel: [], comboOrder: null, revealed: false, finished: false,
    sec: 0, limitSec: st.timer === "per2" ? n * 120 : 0, timedOut: false
  };
  view = { tab: "jissensession" };
  renderJissenSession();
  window.scrollTo(0, 0);
  startJissenTimer();
  requestWakeLock();
}
function startJissenTimer() {
  stopJissenTimer();
  jTick = setInterval(function () {
    if (!J || J.finished || view.tab !== "jissensession") { stopJissenTimer(); return; }
    if (document.hidden) return;
    J.sec += 1;
    var el = document.getElementById("jissen-clock");
    if (el) el.textContent = fmtClock(J.sec);
    if (J.limitSec) {
      var rem = Math.max(0, J.limitSec - J.sec);
      var lc = document.getElementById("jissen-limit");
      if (lc) lc.textContent = fmtClock(rem);
      if (rem <= 0) { toast("制限時間になりました。ここまでの回答で終了します"); finishJissen(true); }
    }
  }, 1000);
}
function stopJissenTimer() { if (jTick) { clearInterval(jTick); jTick = null; } }
function exitJissen() {
  stopJissenTimer();
  J = null;
  releaseWakeLock();
  view = { tab: "home" };
  render();
  window.scrollTo(0, 0);
}
/* The 4 statements with grading marks: green frame + 正解 tag for the
   correct pair, red frame + あなたの回答 tag for a wrong pick. Used by
   the instant feedback and by the results review. */
function jissenMarkedHtml(card, sel) {
  return '<div class="choices">' + card.cs.map(function (choice, i) {
    var isRight = card.a.indexOf(i) >= 0;
    var isMine = !!sel && sel.indexOf(i) >= 0;
    var marks = "";
    if (isRight) marks += '<span class="tag good">正解</span>';
    if (isMine) marks += '<span class="tag ' + (isRight ? "good" : "bad") + '">あなたの回答</span>';
    return '<div class="choice' + (isRight ? " right" : (isMine ? " wrong" : "")) + '"><span class="lab">' + CHOICE_LABELS[i] + '</span><span style="flex:1;min-width:0">' + esc(choice) +
      (marks ? '<span style="display:flex;gap:5px;margin-top:6px;flex-wrap:wrap">' + marks + "</span>" : "") + "</span></div>";
  }).join("") + "</div>";
}
function jissenCommit(sel) {
  if (!J || J.finished || J.revealed) return;
  var card = J.cards[J.idx];
  var ok = pairEq(sel, card.a);
  J.picks[J.idx] = { sel: sel ? sel.slice() : null, ok: ok };
  if (J.settings.scoring === "instant") {
    J.revealed = true;
    renderJissenSession();
  } else {
    J.idx += 1;
    J.sel = [];
    J.comboOrder = null;
    if (J.idx >= J.cards.length) finishJissen(false);
    else renderJissenSession();
  }
}
function jissenNext() {
  if (!J) return;
  J.idx += 1;
  J.sel = [];
  J.comboOrder = null;
  J.revealed = false;
  if (J.idx >= J.cards.length) finishJissen(false);
  else { renderJissenSession(); window.scrollTo(0, 0); }
}
function finishJissen(timedOut) {
  if (!J || J.finished) return;
  J.finished = true;
  J.timedOut = !!timedOut;
  stopJissenTimer();
  releaseWakeLock();
  var correct = 0;
  J.cards.forEach(function (c, i) { if (J.picks[i] && J.picks[i].ok) correct++; });
  J.correct = correct;
  var hist = jissenHistory();
  hist.push({ at: Date.now(), n: J.cards.length, correct: correct, format: J.settings.format, scoring: J.settings.scoring, sec: J.sec });
  if (hist.length > 50) hist = hist.slice(hist.length - 50);
  jSave("jissenHistory", hist);
  view = { tab: "jissendone" };
  render();
  window.scrollTo(0, 0);
}
function renderJissenSession() {
  if (!J) { view = { tab: "home" }; renderHome(); return; }
  if (J.idx >= J.cards.length) { finishJissen(false); return; }
  var card = J.cards[J.idx];
  var st = J.settings;
  var isCombo = st.format === "combo";
  var pick = J.picks[J.idx];
  if (isCombo && !J.comboOrder) J.comboOrder = shuffleArr(JISSEN_PAIRS.map(function (_, i) { return i; }));
  var fig = figureFor(card);
  var tags = String(card.tg || "").split("・").map(function (s) { return s.trim(); }).filter(Boolean);

  var html = '<div class="wrap rise" style="padding-bottom:40px">';
  html += '<div class="sess-head"><button type="button" class="xbtn" id="btn-j-exit" aria-label="中断してホームに戻る（記録は残りません）">✕</button>' +
    '<span class="tag a">実践</span>' +
    '<div class="bar" style="flex:1"><i style="width:' + Math.round(J.idx / J.cards.length * 100) + '%"></i></div>' +
    '<span class="small dim b tnum">' + (J.idx + 1) + " / " + J.cards.length + "</span></div>";
  html += '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px">' +
    '<span class="timerpill"><span id="jissen-clock" class="tnum">' + fmtClock(J.sec) + '</span><span class="st">経過</span></span>' +
    (J.limitSec ? '<span class="timerpill"><span id="jissen-limit" class="tnum">' + fmtClock(Math.max(0, J.limitSec - J.sec)) + '</span><span class="st">制限時間の残り</span></span>' : "") +
    '<span class="tiny dim">' + esc(JISSEN_FORMAT_LABELS[st.format]) + " ・ " + esc(JISSEN_SCORING_LABELS[st.scoring]) + "</span></div>";
  if (st.scoring === "batch" && !J.revealed) html += '<p class="small b" style="color:var(--accent2);margin:8px 2px 0">一括採点: 解いている間は正解を表示しません（答え合わせは最後にまとめて）</p>';

  html += '<article class="glass qcard"><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">' +
    '<span class="tag a">' + esc(chapterTitle(card.ch) || card.ch) + "</span>" +
    '<span class="b" style="font-size:14px">' + esc(baseTopic(card.tp)) + "</span>" +
    '<span class="tag">' + esc(DECK_LABELS[card.d]) + "</span>" +
    '<span class="tag">ランク' + esc(card.rk) + "</span>" +
    '<span class="tag">' + esc(FORMAT_LABELS[card.f] || card.f) + "</span>" + cardNoHtml(card) + "</div>" +
    '<p class="q serif">' + esc(card.q) + "</p>";

  if (J.revealed) {
    html += '<div class="ansbox">';
    html += '<p class="verdict ' + (pick && pick.ok ? "ok" : "ng") + '">' + (pick && pick.ok ? "正解！" : "不正解 — 正しくは「" + pairText(card.a) + "」") + "</p>";
    html += jissenMarkedHtml(card, pick ? pick.sel : null);
    html += '<p class="explabel">解説</p><p class="expl">' + hlExpl(card.ex, card) + "</p>";
    if (tags.length) html += '<div class="srctags"><span class="tiny dim">出典:</span>' + tags.map(function (t) { return '<span class="chip">' + esc(t) + "</span>"; }).join("") + "</div>";
    if (card.pg) html += '<p class="small dim" style="margin-top:10px">テキスト該当ページ: <span class="b" style="color:var(--ink)">' + esc(card.pg) + "</span></p>";
    html += figureHtml(fig, "テキストの図で確認");
    html += memoBtnHtml(card);
    html += "</div>";
  }
  html += "</article>";

  html += '<div id="controls">';
  if (J.revealed) {
    html += '<button type="button" class="bigbtn" id="btn-j-next">' + (J.idx >= J.cards.length - 1 ? "結果を見る" : "次へ") + "</button>";
  } else if (isCombo) {
    html += '<div class="choices">' + card.cs.map(function (choice, i) {
      return '<div class="choice"><span class="lab">' + CHOICE_LABELS[i] + '</span><span style="flex:1;min-width:0">' + esc(choice) + "</span></div>";
    }).join("") + "</div>";
    html += '<p class="small dim" style="margin:12px 2px 0">正しい組合せを1つ選んでください。</p>';
    html += '<div class="combogrid">' + J.comboOrder.map(function (pi) {
      var pair = JISSEN_PAIRS[pi];
      return '<button type="button" class="choice" data-jcombo="' + pi + '"><span>' + pairText(pair) + "</span></button>";
    }).join("") + "</div>";
    html += '<button type="button" class="skipcause" id="btn-j-skip">分からないので飛ばす（未回答にする）</button>';
  } else {
    html += '<div class="choices">' + card.cs.map(function (choice, i) {
      var on = J.sel.indexOf(i) >= 0;
      return '<button type="button" class="choice' + (on ? " sel" : "") + '" data-jpick="' + i + '"><span class="lab">' + CHOICE_LABELS[i] + '</span><span style="flex:1;min-width:0">' + esc(choice) + "</span></button>";
    }).join("") + "</div>";
    html += '<p class="tiny dim" style="text-align:center;margin-top:10px">' + (J.sel.length === 2 ? "2つ選択中です。このまま回答できます。" : "正しいものを2つ選んでください（あと" + (2 - J.sel.length) + "つ）") + "</p>";
    html += '<button type="button" class="bigbtn" id="btn-j-answer" ' + (J.sel.length === 2 ? "" : "disabled") + ">回答する</button>";
    html += '<button type="button" class="skipcause" id="btn-j-skip">分からないので飛ばす（未回答にする）</button>';
  }
  html += "</div></div>";
  appEl().innerHTML = html;
  applyViewSlide();

  document.getElementById("btn-j-exit").addEventListener("click", exitJissen);
  if (J.revealed) {
    document.getElementById("btn-j-next").addEventListener("click", jissenNext);
  } else if (isCombo) {
    var cb = document.querySelectorAll("[data-jcombo]");
    for (var ci = 0; ci < cb.length; ci++) cb[ci].addEventListener("click", function () {
      jissenCommit(JISSEN_PAIRS[Number(this.getAttribute("data-jcombo"))]);
    });
    document.getElementById("btn-j-skip").addEventListener("click", function () { jissenCommit(null); });
  } else {
    var pb = document.querySelectorAll("[data-jpick]");
    for (var pi2 = 0; pi2 < pb.length; pi2++) pb[pi2].addEventListener("click", function () {
      var i = Number(this.getAttribute("data-jpick"));
      var at = J.sel.indexOf(i);
      if (at >= 0) J.sel.splice(at, 1);
      else if (J.sel.length < 2) J.sel.push(i);
      else return;
      renderJissenSession();
    });
    var ab = document.getElementById("btn-j-answer");
    if (ab) ab.addEventListener("click", function () {
      if (J.sel.length !== 2) return;
      jissenCommit(J.sel.slice().sort(function (a, b) { return a - b; }));
    });
    document.getElementById("btn-j-skip").addEventListener("click", function () { jissenCommit(null); });
  }
}
function renderJissenDone() {
  if (!J) { view = { tab: "home" }; renderHome(); return; }
  var st = J.settings;
  var total = J.cards.length;
  var correct = J.correct || 0;
  var skipped = 0;
  J.cards.forEach(function (c, i) { if (!J.picks[i] || !J.picks[i].sel) skipped++; });
  var rate = total ? Math.round(correct / total * 100) : 0;
  var html = '<div class="wrap rise"><section class="glass card" style="margin-top:22px;text-align:center">' +
    '<h2 class="serif" style="font-size:22px">実践 — 結果</h2>' +
    '<p class="dim" style="margin:8px 0 0">' + esc(JISSEN_FORMAT_LABELS[st.format]) + " ・ " + esc(JISSEN_SCORING_LABELS[st.scoring]) + " ・ " + total + "問 ・ " + esc(fmtDur(J.sec)) + (J.timedOut ? " ・ 制限時間で終了" : "") + "</p>" +
    '<div style="display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap">' +
    '<span class="pill on"><span class="dot"></span>正解 <strong>' + correct + "</strong></span>" +
    '<span class="pill off"><span class="dot"></span>不正解 <strong>' + (total - correct - skipped) + "</strong></span>" +
    (skipped ? '<span class="pill"><span class="dot"></span>未回答 <strong>' + skipped + "</strong></span>" : "") +
    '<span class="pill"><span class="dot"></span>正答率 <strong>' + rate + "%</strong></span></div>" +
    '<p class="small dim" style="margin-top:14px;line-height:1.8">この結果は実践の履歴（この端末）にだけ残ります。通常の学習記録・復習間隔には影響しません。</p>' +
    '<div style="display:flex;gap:10px;margin-top:10px"><button type="button" class="bigbtn ghost" id="btn-j-again" style="margin-top:0">もう一度（同じ設定）</button>' +
    '<button type="button" class="bigbtn ghost" id="btn-j-tosetup" style="margin-top:0">設定に戻る</button>' +
    '<button type="button" class="bigbtn" id="btn-j-home" style="margin-top:0">ホームに戻る</button></div></section>';
  html += '<section class="glass card"><h2 style="font-size:16px">答え合わせ</h2>';
  J.cards.forEach(function (c, i) {
    var pick = J.picks[i];
    var ok = !!(pick && pick.ok);
    html += '<div style="padding:14px 0;border-top:1px solid var(--hair)">' +
      '<div style="display:flex;gap:8px;align-items:flex-start"><span class="grow"><span class="b" style="font-size:14.5px;white-space:normal">' + (i + 1) + ". " + esc(c.q) + "</span>" +
      '<span class="meta" style="display:block">' + esc(chapterLabel(c.ch)) + " ・ " + esc(baseTopic(c.tp)) + "</span>" +
      '<span class="meta" style="display:block">正解: ' + pairText(c.a) + (pick && pick.sel ? " ／ あなたの回答: " + pairText(pick.sel) : " ／ 未回答") + "</span></span>" +
      (pick && !pick.sel ? '<span class="tag">未回答</span>' : ok ? '<span class="tag good">正解</span>' : '<span class="tag bad">不正解</span>') + "</div>" +
      jissenMarkedHtml(c, pick ? pick.sel : null) +
      '<p class="expl" style="margin-top:10px">' + hlExpl(c.ex, c) + "</p>" + (ok ? "" : memoBtnHtml(c)) + "</div>";
  });
  html += "</section></div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  document.getElementById("btn-j-again").addEventListener("click", function () { startJissen(); });
  document.getElementById("btn-j-tosetup").addEventListener("click", function () { J = null; view = { tab: "jissen" }; render(); window.scrollTo(0, 0); });
  document.getElementById("btn-j-home").addEventListener("click", function () { J = null; view = { tab: "home" }; render(); });
}

/* ---------------- お遊び (battle) mode ----------------
   A for-fun monster battle over the drillable mcq/ox pool. Nothing
   here touches the study records: answers are never written to
   the drill progress / day records, and the only persistence is the
   localStorage "battleRecord" (player XP/level, lifetime kills,
   bests, title) — the same separation as jissenHistory.
   Damage model:
     base = 12 + playerLevel + comboBefore*2 (combo = current streak)
     the answer that brings the streak to 5 is a 会心 (x1.5)
     answering within 10 seconds adds +5 （早答えボーナス)
     boss enemies take 20% less damage （鉄壁）; Lv6+ regular enemies
     dodge 15% of attacks （身のこなし）.
   Skill gauge: +1 per correct answer, full at 3. Before answering,
   the player may spend it on 回復 (+30 HP, immediate) or on 必殺技 —
   which one to use is the player's call. 必殺技 does NOT deal damage
   by itself: it arms a buff (B.skillSet) for the next attack. The
   next correct answer deals x3 damage (stacks with 会心/早答え, and
   dodge/鉄壁 still apply — it is not a guaranteed hit); a wrong
   answer makes the buff fizzle. The buff survives enemy changes and
   only ends when consumed, fizzled, or the run ends.
   Enemy gimmicks: each question the enemy may be 力ため (charging,
   ~40%): a wrong answer then costs 20 HP instead of 10. Treasure
   monsters (~10% of non-boss spawns) have half HP and double XP.
   Defeating an enemy without taking damage during that fight is a
   パーフェクト撃破 (+50% XP). Boss levels (every 5th) have double
   HP and draw from rank-A cards first. Player HP only recovers +20
   when advancing to the next stage (and via 回復）. Optional sound
   effects (Web Audio oscillators) default OFF; the toggle lives in
   battleRecord.sound. */
var B = null; /* active battle run */
var BATTLE_GAUGE_MAX = 3;
var BATTLE_STAGES = [
  { min: 1, emoji: "🐌", name: "のろのろスライム" },
  { min: 2, emoji: "🐛", name: "あおむしモンスター" },
  { min: 3, emoji: "🐸", name: "けろけろフロッグ" },
  { min: 4, emoji: "🦎", name: "すばやトカゲ" },
  { min: 5, emoji: "🐗", name: "あばれイノシシ" },
  { min: 6, emoji: "🦂", name: "どくバリサソリ" },
  { min: 7, emoji: "🦖", name: "ちびティラノ" },
  { min: 8, emoji: "🐙", name: "ぬめぬめオクトパス" },
  { min: 9, emoji: "👹", name: "あかオニ" },
  { min: 10, emoji: "🐉", name: "いにしえのドラゴン" },
  { min: 11, emoji: "👑🐉", name: "ドラゴンキング" }
];
function bStageFor(level) {
  var s = BATTLE_STAGES[0];
  for (var i = 0; i < BATTLE_STAGES.length; i++) if (level >= BATTLE_STAGES[i].min) s = BATTLE_STAGES[i];
  return s;
}
function bTraitFor(level, boss) {
  if (boss) return { key: "guard", label: "鉄壁：受けるダメージ-20%", dodge: 0, reduce: 0.2 };
  if (level >= 6) return { key: "dodge", label: "身のこなし：15%で攻撃を回避", dodge: 0.15, reduce: 0 };
  return { key: "", label: "", dodge: 0, reduce: 0 };
}
function bRecordDefault() { return { xp: 0, pLevel: 1, totalKills: 0, bossKills: 0, bestLevel: 0, bestCombo: 0, title: "見習い", sound: false }; }
function bLoadRecord() {
  var d = bRecordDefault();
  var r = jLoad("battleRecord", null);
  if (r) { for (var k in d) if (r[k] != null) d[k] = r[k]; }
  return d;
}
function bTitleFor(rec) {
  if (rec.bossKills >= 5) return "ボスハンター";
  if (rec.totalKills >= 50) return "論点マスター";
  if (rec.bestCombo >= 10) return "コンボキング";
  if (rec.totalKills >= 20) return "モンスター討伐者";
  if (rec.totalKills >= 1) return "駆け出しハンター";
  return "見習い";
}
function bSaveRecord(rec) { rec.title = bTitleFor(rec); jSave("battleRecord", rec); }
function bXpForLevel(lv) { return 40 + (lv - 1) * 30; }
function bLogPush(text) {
  if (!B || !B.log) return;
  B.log.push(text);
  while (B.log.length > 9) B.log.shift();
}
function bLineFor(kind, boss, treasure) {
  var pools = {
    appear: ["あらわれた！", "ようすを うかがっている…", "こちらを じっと見ている"],
    appearBoss: ["ただならぬ気配…！", "強そうだ。本気でいこう！"],
    appearTreasure: ["キラキラ光っている…！", "中身が気になる…！"],
    hurt: ["いてっ！", "ぐぬぬ…", "まだまだ これからだ！"],
    taunt: ["いまだ！スキあり！", "チャンス到来！", "ふふん、効いたぞ"],
    dodge: ["ヒュッ！ かわされた！", "すばやく 身をかわした！"]
  };
  var arr = pools[kind] || pools.appear;
  if (kind === "appear" && boss) arr = pools.appearBoss;
  if (kind === "appear" && treasure) arr = pools.appearTreasure;
  return arr[Math.floor(Math.random() * arr.length)];
}
function bTintClass(e) {
  if (!e) return "tint-blue";
  if (e.treasure) return "tint-gold";
  if (e.boss) return "tint-boss";
  if (e.level <= 3) return "tint-green";
  if (e.level <= 6) return "tint-blue";
  if (e.level <= 9) return "tint-purple";
  return "tint-red";
}
function bToggleSound() {
  if (B && B.rec) { B.rec.sound = !B.rec.sound; bSaveRecord(B.rec); return B.rec.sound; }
  var rec = bLoadRecord();
  rec.sound = !rec.sound;
  bSaveRecord(rec);
  return rec.sound;
}
function bBeep(freq, dur, delay, type) {
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!bBeep.ctx) bBeep.ctx = new AC();
    var ctx = bBeep.ctx;
    if (ctx.state === "suspended") ctx.resume();
    var t = ctx.currentTime + (delay || 0);
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || "square";
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.12));
    o.connect(g); g.connect(ctx.destination);
    o.start(t); o.stop(t + (dur || 0.12) + 0.05);
  } catch (e) {}
}
function bPlaySound(kind) {
  var on = B && B.rec ? !!B.rec.sound : !!bLoadRecord().sound;
  if (!on) return;
  if (kind === "hit") { bBeep(220, 0.08, 0, "square"); bBeep(160, 0.1, 0.05, "square"); }
  else if (kind === "correct") { bBeep(660, 0.09, 0, "sine"); bBeep(880, 0.12, 0.08, "sine"); }
  else if (kind === "hurt") { bBeep(140, 0.16, 0, "sawtooth"); }
  else if (kind === "defeat") { bBeep(523, 0.1, 0, "sine"); bBeep(659, 0.1, 0.09, "sine"); bBeep(784, 0.16, 0.18, "sine"); }
  else if (kind === "levelup") { bBeep(587, 0.09, 0, "triangle"); bBeep(880, 0.09, 0.08, "triangle"); bBeep(1175, 0.16, 0.16, "triangle"); }
}
function battlePool() {
  return CARDS.filter(function (c) {
    return drillable(c) && (c.f === "ox" || (c.f === "mcq" && c.cs && c.cs.length > 1));
  });
}
function bSpawnEnemy() {
  var lv = B.level;
  var boss = lv % 5 === 0;
  var treasure = !boss && Math.random() < 0.10;
  var st = bStageFor(lv);
  var maxHp = (40 + lv * 20) * (boss ? 2 : 1);
  if (treasure) maxHp = Math.ceil(maxHp / 2);
  var trait = treasure ? { key: "", label: "", dodge: 0, reduce: 0 } : bTraitFor(lv, boss);
  B.enemy = {
    level: lv, boss: boss, treasure: treasure, emoji: treasure ? "🎁" : st.emoji,
    name: treasure ? "たからばこモンスター" : st.name + (boss ? "【ボス】" : ""),
    hp: maxHp, maxHp: maxHp, trait: trait,
    traitLabel: treasure ? "宝箱：HP半分・経験値2倍" : trait.label
  };
  B.hurtThisEnemy = false;
  B.bossIntro = boss;
  B.justSpawned = true;
  B.line = bLineFor("appear", boss, treasure);
  bLogPush(B.enemy.emoji + " " + B.enemy.name + " があらわれた！" + (treasure ? "（宝箱：HP半分・XP2倍）" : boss ? "（ボス戦！）" : ""));
}
function bDrawCard() {
  var pool = battlePool();
  var avail = pool.filter(function (c) { return !B.used[c.id]; });
  if (!avail.length) { B.used = {}; avail = pool; }
  if (B.enemy && B.enemy.boss) {
    var aOnly = avail.filter(function (c) { return c.rk === "A"; });
    if (aOnly.length) avail = aOnly;
  }
  var card = avail[Math.floor(Math.random() * avail.length)];
  B.used[card.id] = true;
  return card;
}
function bDealQuestion() {
  B.card = bDrawCard();
  B.revealed = false;
  B.pickedLabel = null;
  B.pickedOx = null;
  B.choicesOpen = false;
  if (B.card.f === "mcq") {
    B.orders[B.card.id] = shuffleArr(B.card.cs.map(function (_, i) { return i; }));
  }
  B.qShownAt = Date.now();
  /* Enemy 力ため (charging): decided per question. A wrong answer
     while the enemy is charging costs double damage (see bResolve). */
  B.charging = !!(B.enemy && B.phase === "fight" && Math.random() < 0.4);
  if (B.charging) bLogPush(B.enemy.emoji + " " + B.enemy.name + " が力をためている…（間違えると被ダメージ2倍）");
}
function bDisplayInfo(card) {
  var order = B.orders[card.id] || card.cs.map(function (_, i) { return i; });
  var choices = order.map(function (oi) { return card.cs[oi]; });
  var correctOrig = CHOICE_LABELS.indexOf(card.a);
  var answer = correctOrig >= 0 ? CHOICE_LABELS[order.indexOf(correctOrig)] : card.a;
  var correctText = correctOrig >= 0 ? card.cs[correctOrig] : "";
  return { order: order, choices: choices, answer: answer, correctText: correctText };
}
function bBaseDamage() { return 12 + B.rec.pLevel + B.combo * 2; }
function bApplyDamage(raw) {
  var dmg = raw;
  if (B.enemy.trait && B.enemy.trait.reduce) dmg *= (1 - B.enemy.trait.reduce);
  return Math.max(1, Math.round(dmg));
}
function bDefeatEnemy() {
  var e = B.enemy, rec = B.rec;
  B.kills++;
  rec.totalKills++;
  if (e.boss) rec.bossKills++;
  var gain = (8 + e.level * 2) * (e.boss ? 2 : 1);
  if (e.treasure) gain *= 2;
  var perfect = !B.hurtThisEnemy;
  if (perfect) gain = Math.round(gain * 1.5);
  rec.xp += gain;
  var up = false;
  while (rec.xp >= bXpForLevel(rec.pLevel)) { rec.xp -= bXpForLevel(rec.pLevel); rec.pLevel++; up = true; }
  if (B.level + 1 > rec.bestLevel) rec.bestLevel = B.level + 1;
  if (B.bestComboRun > rec.bestCombo) rec.bestCombo = B.bestComboRun;
  bSaveRecord(rec);
  B.phase = "defeated";
  B.last = B.last || {};
  B.last.xpGain = gain;
  B.last.levelUp = up;
  B.last.perfect = perfect;
  bLogPush(e.name + " をたおした！（XP +" + gain + (perfect ? "・パーフェクト撃破！" : "") + "）");
  bPlaySound("defeat");
  if (up) bPlaySound("levelup");
}
function bGameOver() {
  var rec = B.rec;
  if (B.level > rec.bestLevel) rec.bestLevel = B.level;
  if (B.bestComboRun > rec.bestCombo) rec.bestCombo = B.bestComboRun;
  bSaveRecord(rec);
  B.phase = "over";
  releaseWakeLock();
  view = { tab: "battledone" };
  renderBattleDone();
  window.scrollTo(0, 0);
}
function bResolve(ok) {
  if (!B || B.phase !== "fight" || B.revealed) return;
  var fast = (Date.now() - B.qShownAt) <= 10000;
  var wasCharging = !!B.charging;
  B.charging = false;
  B.answered++;
  B.revealed = true;
  B.last = { hit: false };
  if (ok) {
    B.correct++;
    var comboBefore = B.combo;
    B.combo++;
    if (B.combo > B.bestComboRun) B.bestComboRun = B.combo;
    B.gauge = Math.min(BATTLE_GAUGE_MAX, B.gauge + 1);
    var crit = (B.combo === 5);
    /* 必殺技 buff: armed by bUseSkill("attack"), consumed by this
       attack (hit or dodged). x3 goes into the raw damage before
       会心/早答え, and bApplyDamage (boss 鉄壁) still applies. */
    var skillUsed = !!B.skillSet;
    B.skillSet = false;
    var raw = 12 + B.rec.pLevel + comboBefore * 2;
    if (skillUsed) raw *= 3;
    if (crit) raw *= 1.5;
    if (fast) raw += 5;
    var dodged = !!(B.enemy.trait && B.enemy.trait.dodge && Math.random() < B.enemy.trait.dodge);
    if (dodged) {
      B.last.dodged = true;
      B.last.crit = crit;
      B.last.skill = skillUsed;
      B.last.popText = "かわされた";
      B.line = bLineFor("dodge", B.enemy.boss, B.enemy.treasure);
      bLogPush("攻撃は かわされた！（ダメージなし）");
      bPlaySound("correct");
    } else {
      var dmg = bApplyDamage(raw);
      B.enemy.hp -= dmg;
      B.totalDmg += dmg;
      B.last.dmg = dmg;
      B.last.crit = crit;
      B.last.fast = fast;
      B.last.skill = skillUsed;
      B.last.hit = true;
      B.last.popText = "-" + dmg + (crit ? " 会心!" : "");
      B.line = bLineFor("hurt", B.enemy.boss, B.enemy.treasure);
      bLogPush((skillUsed ? "必殺技！ " : "") + (crit ? "会心！ " : "") + dmg + "ダメージ" + (fast ? "（早答え+5）" : ""));
      bPlaySound("hit");
    }
    if (B.enemy.hp <= 0) { B.enemy.hp = 0; bDefeatEnemy(); }
  } else {
    B.combo = 0;
    var took = wasCharging ? 20 : 10;
    B.php = Math.max(0, B.php - took);
    B.hurtThisEnemy = true;
    B.last.tookDmg = took;
    B.last.chargedHit = wasCharging;
    if (B.skillSet) {
      B.skillSet = false;
      B.last.skillLost = true;
      bLogPush("必殺技が消えてしまった…");
    }
    B.line = bLineFor("taunt", B.enemy.boss, B.enemy.treasure);
    bLogPush("あなたは " + took + " ダメージを受けた" + (wasCharging ? "（力をためた一撃！）" : ""));
    bPlaySound("hurt");
    if (B.php <= 0) { bGameOver(); return; }
  }
  renderBattleSession();
}
function bAnswerMcq(label) {
  if (!B || B.phase !== "fight" || B.revealed || !B.card || B.card.f !== "mcq") return;
  B.pickedLabel = label;
  bResolve(label === bDisplayInfo(B.card).answer);
}
function bAnswerOx(v) {
  if (!B || B.phase !== "fight" || B.revealed || !B.card || B.card.f !== "ox") return;
  B.pickedOx = v;
  bResolve(v === B.card.a);
}
function bUseSkill(kind) {
  if (!B || B.phase !== "fight" || B.revealed || B.gauge < BATTLE_GAUGE_MAX) return;
  if (kind === "attack" && B.skillSet) return;
  B.gauge = 0;
  if (kind === "heal") {
    var healed = Math.min(30, 100 - B.php);
    B.php += healed;
    B.last = { hit: false, heal: healed, popText: "+" + healed, msg: "スキル：回復（HP +" + healed + "）" };
    bLogPush("回復スキル：HP +" + healed);
  } else {
    /* 必殺技 is a buff, not an attack: using it deals NO damage.
       It arms B.skillSet; the next correct answer deals x3 (see
       bResolve). It stays armed across enemy changes and is lost
       on a wrong answer or when the run ends. */
    B.skillSet = true;
    B.last = { hit: false, skillSetNow: true, msg: "必殺技セット！ 次の正解でダメージ3倍" };
    bLogPush("必殺技をセットした（次の正解でダメージ×3）");
  }
  renderBattleSession();
}
function bNext() {
  if (!B) return;
  if (B.phase === "defeated") {
    B.level++;
    B.php = Math.min(100, B.php + 20);
    B.phase = "fight";
    B.last = null;
    bSpawnEnemy();
    bDealQuestion();
  } else if (B.phase === "fight" && B.revealed) {
    B.last = null;
    bDealQuestion();
  } else return;
  renderBattleSession();
  window.scrollTo(0, 0);
}
function startBattle() {
  if (!battlePool().length) { toast("対象の問題がありません"); return; }
  B = {
    rec: bLoadRecord(),
    level: 1, php: 100, combo: 0, gauge: 0,
    kills: 0, answered: 0, correct: 0, bestComboRun: 0, totalDmg: 0,
    enemy: null, card: null, revealed: false,
    pickedLabel: null, pickedOx: null, choicesOpen: false,
    used: {}, orders: {}, phase: "fight", last: null, qShownAt: 0,
    skillSet: false, charging: false, hurtThisEnemy: false,
    log: [], line: "", bossIntro: false, justSpawned: false
  };
  bSpawnEnemy();
  bDealQuestion();
  view = { tab: "battlesession" };
  renderBattleSession();
  window.scrollTo(0, 0);
  requestWakeLock();
}
function exitBattle() {
  if (B && B.phase !== "over") {
    var rec = B.rec;
    if (B.level > rec.bestLevel) rec.bestLevel = B.level;
    if (B.bestComboRun > rec.bestCombo) rec.bestCombo = B.bestComboRun;
    bSaveRecord(rec);
  }
  B = null;
  releaseWakeLock();
  view = { tab: "home" };
  render();
  window.scrollTo(0, 0);
}
/* Battle-local copy of remapExplLabels: identical rules, but the
   choice order comes from B.orders (battle never runs a drill S). */
function bRemapExplLabels(text, card) {
  if (!text || !card || !card.cs || card.cs.length < 2) return text;
  if (!B || !B.orders) return text;
  var order = B.orders[card.id];
  if (!order) return text;
  var identity = true;
  for (var i = 0; i < order.length; i++) if (order[i] !== i) { identity = false; break; }
  if (identity) return text;
  var map = {};
  order.forEach(function (origIdx, dispIdx) {
    var o = CHOICE_LABELS[origIdx], d = CHOICE_LABELS[dispIdx];
    if (o && d && o !== d) map[o] = d;
  });
  if (!Object.keys(map).length) return text;
  return String(text).replace(/(^|[\s、。・「」（）：:；;／/…―ーはのと肢個〜めりてしるくぐれいな])([アイウエオカ])(?=[はもがをにのとへや、。・「」『』（）()：:；;／/…―ー〜\s]|$|である|であり|も誤|は誤|の誤|は逆|も逆|は正|も正|が正|は対|は入|はす|は資|は流|は固|は無|は有|は別|は同|は範|は具|は範|は表|は計|は処|は取|は償|は減|は損|は利|は売|は購|は製|は自|は賃|は投|は現|は預|は手|は債|は株|は資|は経|は営|は特|は雑|は受|は支|は未|は長|は短|は流動|は固定)/g,
    function (m, pre, lab) { return pre + (map[lab] || lab); });
}
function bExplHtml(card) {
  var h = esc(bRemapExplLabels(card.ex, card));
  var de = dictEntryFor(card);
  var kws = de && de.keywords ? de.keywords.slice().sort(function (a, b) { return b.length - a.length; }) : [];
  kws.forEach(function (k) {
    var ek = esc(k);
    if (ek && h.indexOf(ek) >= 0) h = h.split(ek).join("<strong>" + ek + "</strong>");
  });
  h = h.replace(/「([^」]{1,30})」/g, "「<strong>$1</strong>」");
  h = h.replace(/(\d[\d,]*\.?\d*\s*(?:%|％|年|月|日|倍))/g, "<strong>$1</strong>");
  return h;
}
function renderBattleSetup() {
  var rec = bLoadRecord();
  var pool = battlePool();
  var xpMax = bXpForLevel(rec.pLevel);
  var html = '<div class="wrap rise">';
  html += '<div class="sess-head"><button type="button" class="xbtn" id="btn-b-back" aria-label="ホームに戻る">‹</button>' +
    '<h1 class="page serif" style="margin:0;font-size:22px">お遊びモード ― バトル</h1></div>';
  html += '<p class="sub" style="margin-top:8px">一問一答の問題でモンスターと戦うお遊びモードです。正解すると攻撃、まちがえるとダメージを受けます。結果は通常の学習記録（復習間隔）には混ぜず、この端末のバトル記録にだけ残ります。</p>';
  var nextBoss = (Math.floor((rec.bestLevel || 0) / 5) + 1) * 5;
  html += '<section class="glass card"><div class="tiny dim b">あなたの称号</div>' +
    '<div style="margin-top:6px"><span class="titlebadge">🏆 ' + esc(rec.title) + '</span></div>' +
    '<div class="emojistrip" aria-hidden="true">' + BATTLE_STAGES.map(function (s) { return "<span>" + s.emoji + "</span>"; }).join("") + '<span>🎁</span></div>' +
    '<div style="display:flex;gap:8px 16px;flex-wrap:wrap;margin-top:10px" class="small">' +
    '<span>プレイヤーLv <strong>' + rec.pLevel + '</strong></span>' +
    '<span>基本ダメージ <strong>' + (12 + rec.pLevel) + '</strong>（+コンボ×2）</span>' +
    '<span>累計撃破 <strong>' + rec.totalKills + '</strong>体</span>' +
    '<span>ボス撃破 <strong>' + rec.bossKills + '</strong>体</span></div>' +
    '<div class="bar" style="margin-top:10px"><i style="width:' + Math.min(100, Math.round(rec.xp / xpMax * 100)) + '%"></i></div>' +
    '<div class="tiny dim" style="margin-top:5px">経験値 ' + rec.xp + ' / ' + xpMax + '（次のレベルまで） ・ ベスト到達レベル ' + (rec.bestLevel || "—") + ' ・ 最高コンボ ' + (rec.bestCombo || "—") + '</div>' +
    '<div class="tiny dim" style="margin-top:6px">次のボスは <strong>LEVEL ' + nextBoss + '</strong> に出現します（ボスは5レベルごと）。</div>' +
    '<div style="margin-top:10px"><button type="button" class="smallbtn" id="btn-b-sound-setup">' + (rec.sound ? "🔊 サウンド ON" : "🔇 サウンド OFF") + '</button></div></section>';
  html += '<section class="glass card"><h2 style="font-size:16.5px">ルール</h2>' +
    '<p class="small dim" style="margin:6px 0 0;line-height:1.9">敵を倒すと次のレベルへ（進むときHP+20回復）。5レベルごとのボスはHP2倍・受けるダメージ-20%で、問題はランクA中心に出ます。' +
    '連続正解でコンボが伸びて威力アップ、5コンボ到達の一撃は会心（1.5倍）。10秒以内の早答えは+5ダメージ。' +
    '正解でスキルゲージが溜まり、満タン（3つ）になると、問題に答える前に「必殺技」か「回復（HP+30）」を使えます。必殺技はセットするもので、セット後の最初の正解が3倍ダメージになります（間違えると消えます）。' +
    '敵が「力をためている」ときに間違えると、受けるダメージが2倍（20）になります。ノーダメージで倒すとパーフェクト撃破で経験値+50%。たまに宝箱モンスター（HP半分・経験値2倍）も現れます。' +
    'レベル6以降の敵は攻撃を15%でかわします。あなたのHPが0になるとゲームオーバーです。</p>' +
    '<button type="button" class="bigbtn" id="btn-b-start" ' + (pool.length ? "" : "disabled") + '>バトルをはじめる（対象 ' + pool.length + '問）</button></section>';
  html += "</div>" + tabbarHtml("home");
  appEl().innerHTML = html;
  applyViewSlide();
  bindTabs();
  document.getElementById("btn-b-back").addEventListener("click", function () { view = { tab: "home" }; render(); window.scrollTo(0, 0); });
  document.getElementById("btn-b-start").addEventListener("click", startBattle);
  var bsnd = document.getElementById("btn-b-sound-setup");
  if (bsnd) bsnd.addEventListener("click", function () { bToggleSound(); renderBattleSetup(); });
}
function renderBattleSession() {
  if (!B) { view = { tab: "battle" }; renderBattleSetup(); return; }
  if (B.phase === "over") { view = { tab: "battledone" }; renderBattleDone(); return; }
  var e = B.enemy, card = B.card, rec = B.rec;
  var isMcq = card.f === "mcq";
  var info = isMcq ? bDisplayInfo(card) : null;
  /* one-shot animation flags, consumed by this render */
  var spawnedAnim = !!B.justSpawned; B.justSpawned = false;
  var bossIntroAnim = !!B.bossIntro; B.bossIntro = false;
  var html = '<div class="wrap rise" style="padding-bottom:40px">';
  html += '<div class="sess-head"><button type="button" class="xbtn" id="btn-b-exit" aria-label="バトルをやめてホームに戻る">✕</button>' +
    '<span class="tag a">LEVEL ' + B.level + (e.boss ? " ・ ボス戦" : "") + '</span>' +
    '<span class="small dim b" style="margin-left:auto">撃破 ' + B.kills + '体 ・ 回答 ' + B.answered + '問</span>' +
    '<button type="button" class="smallbtn" id="btn-b-sound" aria-label="サウンドのオン・オフ">' + (rec.sound ? "🔊" : "🔇") + '</button></div>';

  /* enemy card: circular stage + aura, speech line, ghost HP bar */
  var ePct = e.maxHp ? Math.max(0, Math.round(e.hp / e.maxHp * 100)) : 0;
  var eGhost = (B.last && B.last.hit && B.last.dmg != null) ? Math.min(100, ePct + Math.round(B.last.dmg / e.maxHp * 100)) : ePct;
  var faceCls = "enemyface" + (B.last && B.last.hit ? " shake" : "") + (B.phase === "defeated" ? " out" : spawnedAnim ? " in" : "");
  html += '<section class="glass card enemycard ' + bTintClass(e) + '" style="margin-top:12px">';
  if (bossIntroAnim) html += '<span class="bossbanner">⚠ BOSS 出現</span>';
  if (B.last && B.last.popText) html += '<span class="dmgpop' + (B.last.crit ? " crit" : "") + (B.last.skill ? " skill" : "") + (B.last.heal ? " heal" : "") + (B.last.dodged ? " miss" : "") + '">' + esc(B.last.popText) + '</span>';
  html += '<div class="enemystage"><span class="aura"></span><span class="ring"></span>' +
    '<div class="' + faceCls + '" aria-hidden="true"><span class="efloat">' + (B.phase === "defeated" ? "💥" : e.emoji) + '</span></div></div>' +
    '<div style="text-align:center;margin-top:2px"><span class="b" style="font-size:16.5px">' + esc(e.name) + '</span>' +
    (B.line ? '<div style="margin-top:6px"><span class="speech">' + esc(B.line) + '</span></div>' : "") +
    ((e.traitLabel || (B.charging && B.phase === "fight" && !B.revealed)) ? '<div style="margin-top:6px;display:flex;gap:5px;justify-content:center;flex-wrap:wrap">' +
      (e.traitLabel ? '<span class="tag">' + esc(e.traitLabel) + '</span>' : "") +
      (B.charging && B.phase === "fight" && !B.revealed ? '<span class="tag warn">⚡ 力をためている！（間違えると被ダメージ2倍）</span>' : "") + '</div>' : "") + '</div>' +
    '<div class="bar hpbar" style="margin-top:10px">' +
    (eGhost > ePct ? '<i class="ghost enemy" style="--gw:' + eGhost + '%;--ge:' + ePct + '%;width:' + eGhost + '%"></i>' : "") +
    '<i class="enemy" style="width:' + ePct + '%"></i><span class="ticks"></span></div>' +
    '<div class="tiny dim" style="text-align:center;margin-top:4px">敵HP ' + Math.max(0, e.hp) + ' / ' + e.maxHp + '</div></section>';

  /* player card: Lv badge, HP (ghost bar), combo, skill pips + buttons */
  var pips = "";
  for (var gi = 0; gi < BATTLE_GAUGE_MAX; gi++) pips += '<span class="pip' + (gi < B.gauge ? " on" : "") + '"></span>';
  var skillOn = B.gauge >= BATTLE_GAUGE_MAX && !B.revealed && B.phase === "fight";
  var pPct = Math.max(0, B.php);
  var pGhost = (B.last && B.last.tookDmg != null) ? Math.min(100, pPct + B.last.tookDmg) : pPct;
  var pCls = "glass card playercard" + (B.last && B.last.tookDmg != null ? " hurt" : "") + (B.php <= 30 && B.phase === "fight" ? " lowhp" : "");
  html += '<section class="' + pCls + '" style="margin-top:12px">' +
    '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span class="lvb"><small>LV</small><b>' + rec.pLevel + '</b></span>' +
    '<span class="b" style="font-size:14.5px">あなた</span>' +
    (B.combo >= 2 ? '<span class="combopill' + (B.last && B.last.hit ? " pop" : "") + '">' + B.combo + '連続正解</span>' : "") +
    (B.combo === 4 && B.phase === "fight" && !B.revealed ? '<span class="tag a">次の正解で会心の一撃！</span>' : "") +
    '<span class="tiny dim" style="margin-left:auto">攻撃力 ' + (12 + rec.pLevel + B.combo * 2) + '</span></div>' +
    '<div class="bar hpbar" style="margin-top:8px">' +
    (pGhost > pPct ? '<i class="ghost player" style="--gw:' + pGhost + '%;--ge:' + pPct + '%;width:' + pGhost + '%"></i>' : "") +
    '<i class="player" style="width:' + pPct + '%"></i><span class="ticks"></span></div>' +
    '<div class="tiny dim" style="margin-top:4px">HP ' + Math.max(0, B.php) + ' / 100</div>' +
    '<div style="display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap"><span class="tiny dim b">スキルゲージ</span><span class="gaugepips' + (B.gauge >= BATTLE_GAUGE_MAX ? " full" : "") + '">' + pips + '</span>' +
    (B.skillSet ? '<span class="tiny b" style="color:var(--warn)">⚔️ 必殺技セット中</span>' : B.gauge >= BATTLE_GAUGE_MAX ? '<span class="tiny b" style="color:var(--accent)">満タン：答える前に使えます</span>' : '<span class="tiny dim">正解で+1、' + BATTLE_GAUGE_MAX + 'つで使用可</span>') + '</div>' +
    (B.skillSet ? '<p class="small b" style="margin:8px 2px 0;color:var(--warn)">必殺技セット中：次の正解でダメージ3倍（間違えると消えます）</p>' : "") +
    '<div class="skillrow">' +
    (B.skillSet
      ? '<button type="button" class="skillbtn set" id="btn-b-skill-atk" disabled>⚔️ 必殺技<small>セット中：次の正解で3倍</small></button>'
      : '<button type="button" class="skillbtn' + (skillOn ? " on" : "") + '" id="btn-b-skill-atk" ' + (skillOn ? "" : "disabled") + '>⚔️ 必殺技<small>次の正解でダメージ3倍</small></button>') +
    '<button type="button" class="skillbtn' + (skillOn ? " on" : "") + '" id="btn-b-skill-heal" ' + (skillOn ? "" : "disabled") + '>✚ 回復<small>HP +30</small></button></div>' +
    (B.last && B.last.msg ? '<p class="small b" style="margin:10px 2px 0;color:var(--accent)">' + esc(B.last.msg) + '</p>' : "") +
    '</section>';

  /* question card */
  html += '<article class="glass qcard" style="margin-top:12px"><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">' +
    '<span class="tag a">' + esc(chapterTitle(card.ch) || card.ch) + '</span>' +
    '<span class="b" style="font-size:14px">' + esc(baseTopic(card.tp)) + '</span>' +
    '<span class="tag">' + esc(DECK_LABELS[card.d]) + '</span>' +
    '<span class="tag">ランク' + esc(card.rk) + '</span>' +
    '<span class="tag">' + esc(FORMAT_LABELS[card.f] || card.f) + '</span>' + cardNoHtml(card) + '</div>' +
    '<p class="q serif">' + esc(card.q) + '</p>';
  if (B.revealed) {
    var okAns = isMcq ? (B.pickedLabel === info.answer) : (B.pickedOx === card.a);
    html += '<div class="ansbox">';
    if (isMcq) {
      html += '<p class="verdict ' + (okAns ? "ok" : "ng") + '">' + (okAns ? "正解！" : "不正解 — 正しくは「" + esc(info.answer) + "」") + '</p>';
      if (info.correctText) html += '<p style="margin-top:8px;line-height:1.75">' + esc(info.correctText) + '</p>';
    } else {
      html += '<p class="verdict ' + (okAns ? "ok" : "ng") + '">' + (okAns ? "正解！" : "不正解 — 正しくは「" + esc(card.a) + "」") + '</p>';
    }
    var outcome = "";
    if (okAns) {
      if (B.last.dodged) outcome = "攻撃は かわされた！（ダメージなし）" + (B.last.skill ? " 必殺技も消費されました" : "");
      else if (B.last.dmg != null) outcome = (B.last.skill ? "必殺技！ " : "") + (B.last.crit ? "会心の一撃！ " : "") + e.name + "に " + B.last.dmg + " ダメージ" + (B.last.fast ? "（早答えボーナス+5込み）" : "");
    } else if (B.last.tookDmg != null) {
      outcome = "あなたは " + B.last.tookDmg + " ダメージを受けた" + (B.last.chargedHit ? "（力をためた一撃！）" : "") + (B.last.skillLost ? " 必殺技が消えてしまった…" : "");
    }
    if (outcome) html += '<p class="small b" style="margin-top:8px">' + esc(outcome) + '</p>';
    if (isMcq) {
      html += '<button type="button" class="figtoggle" id="btn-b-choices" aria-expanded="' + (B.choicesOpen ? "true" : "false") + '">' + (B.choicesOpen ? "選択肢を閉じる" : "選択肢を見る") + '</button>';
      if (B.choicesOpen) {
        html += '<div class="choices" style="margin-top:12px">' + info.choices.map(function (choice, i) {
          var label = CHOICE_LABELS[i];
          var isRight = label === info.answer;
          var isMine = label === B.pickedLabel;
          var marks = "";
          if (isRight) marks += '<span class="tag good">正解</span>';
          if (isMine) marks += '<span class="tag ' + (isRight ? "good" : "bad") + '">あなたの回答</span>';
          return '<div class="choice' + (isRight ? " right" : isMine ? " wrong" : "") + '"><span class="lab">' + label + '</span><span style="flex:1;min-width:0">' + esc(choice) +
            (marks ? '<span style="display:flex;gap:5px;margin-top:6px;flex-wrap:wrap">' + marks + "</span>" : "") + "</span></div>";
        }).join("") + "</div>";
      }
    }
    html += '<p class="explabel">解説</p><p class="expl">' + bExplHtml(card) + '</p>';
    html += memoBtnHtml(card);
    html += '</div>';
  }
  html += '</article>';

  /* controls / defeat panel */
  if (B.phase === "defeated") {
    html += '<section class="glass card" style="margin-top:12px;text-align:center">' +
      '<p class="verdict ok" style="font-size:19px">' + esc(e.name) + 'を たおした！</p>' +
      (B.last.perfect ? '<p class="small b" style="margin-top:8px;color:var(--good)">✨ パーフェクト撃破！（ノーダメージ・経験値+50%）</p>' : "") +
      '<p class="small dim" style="margin-top:8px;line-height:1.9">経験値 +' + (B.last.xpGain || 0) +
      (B.last.levelUp ? '<br><span class="b" style="color:var(--accent)">プレイヤーレベルが ' + rec.pLevel + ' に上がった！ 基本ダメージが上がりました</span>' : "") +
      '<br>次のレベルへ進むと HP が +20 回復します（上限100）</p>' +
      '<button type="button" class="bigbtn" id="btn-b-next">LEVEL ' + (B.level + 1) + ' へ進む ›</button></section>';
  } else if (!B.revealed) {
    if (isMcq) {
      html += '<div class="choices">' + info.choices.map(function (choice, i) {
        var label = CHOICE_LABELS[i];
        return '<button type="button" class="choice" data-bchoice="' + label + '"><span class="lab">' + label + '</span><span>' + esc(choice) + '</span></button>';
      }).join("") + '</div>';
    } else {
      html += '<div class="oxgrid">' +
        '<button type="button" class="choice" data-box="○" style="justify-content:center;font-size:19px;font-weight:800;padding:18px">○ 正しい</button>' +
        '<button type="button" class="choice" data-box="×" style="justify-content:center;font-size:19px;font-weight:800;padding:18px">× 誤り</button></div>';
    }
  } else {
    html += '<button type="button" class="bigbtn" id="btn-b-next">次の問題へ ›</button>';
  }

  /* battle log: latest 3 entries, newest first */
  if (B.log && B.log.length) {
    var recent = B.log.slice(-3).reverse();
    html += '<section class="glass card battlelog"><div class="tiny dim b" style="margin-bottom:2px">戦闘ログ</div>' +
      recent.map(function (t) { return '<div class="ll">' + esc(t) + '</div>'; }).join("") + '</section>';
  }
  html += '</div>';
  appEl().innerHTML = html;
  applyViewSlide();
  document.getElementById("btn-b-exit").addEventListener("click", exitBattle);
  var bsnd2 = document.getElementById("btn-b-sound");
  if (bsnd2) bsnd2.addEventListener("click", function () { bToggleSound(); renderBattleSession(); });
  var sk1 = document.getElementById("btn-b-skill-atk");
  if (sk1) sk1.addEventListener("click", function () { bUseSkill("attack"); });
  var sk2 = document.getElementById("btn-b-skill-heal");
  if (sk2) sk2.addEventListener("click", function () { bUseSkill("heal"); });
  var bc = document.getElementById("btn-b-choices");
  if (bc) bc.addEventListener("click", function () { B.choicesOpen = !B.choicesOpen; renderBattleSession(); });
  var bn = document.getElementById("btn-b-next");
  if (bn) bn.addEventListener("click", bNext);
  var chs = document.querySelectorAll("[data-bchoice]");
  for (var ci = 0; ci < chs.length; ci++) chs[ci].addEventListener("click", function () { bAnswerMcq(this.getAttribute("data-bchoice")); });
  var oxs = document.querySelectorAll("[data-box]");
  for (var oi = 0; oi < oxs.length; oi++) oxs[oi].addEventListener("click", function () { bAnswerOx(this.getAttribute("data-box")); });
}
function renderBattleDone() {
  if (!B) { view = { tab: "home" }; renderHome(); return; }
  var rec = B.rec;
  var rate = B.answered ? Math.round(B.correct / B.answered * 100) : 0;
  var html = '<div class="wrap rise"><section class="glass card donetint" style="margin-top:22px;text-align:center">' +
    '<div style="font-size:52px" aria-hidden="true">💀</div>' +
    '<h2 class="serif" style="font-size:22px;margin-top:6px">ゲームオーバー</h2>' +
    '<p class="dim" style="margin:8px 0 0">LEVEL ' + B.level + ' の ' + esc(B.enemy ? B.enemy.name : "") + ' に敗れました</p>' +
    '<div style="display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap">' +
    '<span class="pill on"><span class="dot"></span>到達レベル <strong>' + B.level + '</strong></span>' +
    '<span class="pill"><span class="dot"></span>撃破 <strong>' + B.kills + '</strong>体</span>' +
    '<span class="pill"><span class="dot"></span>回答 <strong>' + B.answered + '</strong>問</span>' +
    '<span class="pill"><span class="dot"></span>正答率 <strong>' + rate + '%</strong></span>' +
    '<span class="pill"><span class="dot"></span>最大コンボ <strong>' + B.bestComboRun + '</strong></span>' +
    '<span class="pill"><span class="dot"></span>総ダメージ <strong>' + B.totalDmg + '</strong></span></div>' +
    '<p class="small dim" style="margin-top:14px;line-height:1.8">バトル記録: ベスト到達レベル ' + rec.bestLevel + ' ・ 累計撃破 ' + rec.totalKills + '体 ・ プレイヤーLv ' + rec.pLevel + ' ・ 称号「' + esc(rec.title) + '」<br>この結果は学習記録には残りません。</p>' +
    '<div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap"><button type="button" class="bigbtn" id="btn-b-again" style="margin-top:0;flex:1">もう一度</button>' +
    '<button type="button" class="bigbtn ghost" id="btn-b-home" style="margin-top:0;flex:1">ホームへ</button></div></section></div>';
  appEl().innerHTML = html;
  applyViewSlide();
  document.getElementById("btn-b-again").addEventListener("click", function () { startBattle(); });
  document.getElementById("btn-b-home").addEventListener("click", function () { B = null; view = { tab: "home" }; render(); window.scrollTo(0, 0); });
}

/* ---------------- auth screens ---------------- */
/* Supabase (GoTrue) signals the failure kind in the error payload's
   error_code; the human message alone is not reliable (wording varies
   by version, and "invalid credentials" is also returned for some
   unconfirmed accounts). Check the code first, then the message, so
   「メール未確認」 and 「パスワード違い」 never collapse into one
   vague error (2026-12-08, live-test finding 10). */
function authErrorCode(e) {
  var p = (e && e.payload) || {};
  return String(p.error_code || p.code || "");
}
function isEmailNotConfirmed(e) {
  return authErrorCode(e) === "email_not_confirmed" || /Email not confirmed/i.test((e && e.message) || "");
}
function authErrorText(e) {
  var m = (e && e.message) || "";
  var code = authErrorCode(e);
  if (isEmailNotConfirmed(e)) return "メール確認がまだ完了していません。登録時に届いた確認メールのリンクを開いてから、ログインしてください。";
  if (code === "invalid_credentials" || /Invalid login credentials/i.test(m)) return "メールアドレスかパスワードが違います。入力を確認してください（登録がまだの方は「新規登録」から）。";
  if (code === "user_already_exists" || /already registered/i.test(m)) return "このメールアドレスは登録済みです。「ログイン」から入ってください。";
  if (code === "weak_password" || /Password should be at least/i.test(m)) return "パスワードが短すぎます。6文字以上にしてください。";
  if (code === "validation_failed" || /validate email|invalid format|invalid.*email/i.test(m)) return "メールアドレスの形式が正しくありません。";
  if (/rate limit|too many/i.test(code + " " + m)) return "試行が続いたため一時的に制限されています。少し待ってから試してください。";
  return "通信に失敗しました。通信環境を確認して、もう一度試してください。";
}
function renderAuth() {
  var html = '<div class="wrap rise"><h1 class="page serif">ログイン・新規登録</h1>' +
    '<p class="sub">学習記録は、ログインした本人の分だけを分けて保存します。他の人からは見えません。初めての方は、メールアドレスとパスワードを入れて「新規登録」を押してください。確認メールが届くので、そのリンクを開けば登録完了で、そのままログインできます。</p>';
  if (authMsg) {
    html += '<div class="notice ' + (authMsg.kind === "bad" ? "badbox" : "okbox") + '" style="margin:0 0 4px">' + esc(authMsg.text) +
      (authMsg.action === "resend" ? '<br><button type="button" class="minibtn" id="btn-resend">確認メールを再送する</button>' : "") + "</div>";
  }
  html += '<section class="glass card"><form id="auth-form">' +
    '<div class="field" style="margin-top:0"><label for="auth-email">メールアドレス</label><input type="email" id="auth-email" autocomplete="email" inputmode="email" placeholder="you@example.com"></div>' +
    '<div class="field"><label for="auth-pw">パスワード</label><div class="pwwrap"><input type="' + (pwVisible ? "text" : "password") + '" id="auth-pw" autocomplete="current-password" placeholder="6文字以上"><button type="button" id="btn-pwvis" aria-label="パスワードの表示を切り替える">' + (pwVisible ? "隠す" : "表示") + '</button></div></div>' +
    '<button type="submit" class="bigbtn" id="btn-login">ログイン</button>' +
    '<button type="button" class="bigbtn ghost" id="btn-signup">新規登録（確認メールが届きます）</button>' +
    '<button type="button" class="skipcause" id="btn-recover">パスワードを忘れた場合（再設定メールを送る）</button>' +
    "</form>" +
    '<p class="tiny dim" style="margin:14px 0 0;line-height:1.7">ログイン状態はこの端末のブラウザに保持されるので、タブやブラウザを閉じても、次回はログインしたまま開けます。</p>' +
    "</section></div>";
  appEl().innerHTML = html;
  applyViewSlide();
  var emailEl = document.getElementById("auth-email"), pwEl = document.getElementById("auth-pw");
  emailEl.value = authDraft.email; pwEl.value = authDraft.pw;
  emailEl.addEventListener("input", function () { authDraft.email = emailEl.value; });
  pwEl.addEventListener("input", function () { authDraft.pw = pwEl.value; });
  document.getElementById("btn-pwvis").addEventListener("click", function () {
    pwVisible = !pwVisible;
    pwEl.type = pwVisible ? "text" : "password";
    this.textContent = pwVisible ? "隠す" : "表示";
    pwEl.focus();
  });
  var resendBtn = document.getElementById("btn-resend");
  if (resendBtn) resendBtn.addEventListener("click", function () {
    var em = (emailEl.value || "").trim();
    if (!em) { authMsg = { kind: "bad", action: "resend", text: "先にメールアドレスを入力してください。" }; renderAuth(); return; }
    resendBtn.disabled = true;
    sbAuthCall("resend", { type: "signup", email: em }).then(function () {
      authMsg = { kind: "ok", text: "確認メールを新しく送り直しました（宛先: " + em + "）。メール内のリンクを開いて登録を完了してから、ログインしてください。届かないときは迷惑メールフォルダも確認してください。" };
      renderAuth();
    }).catch(function (e) { authMsg = { kind: "bad", action: "resend", text: authErrorText(e) }; renderAuth(); });
  });
  var busy = false;
  function creds() {
    return { email: (emailEl.value || "").trim(), pw: pwEl.value || "" };
  }
  function setBusy(b) {
    busy = b;
    var l = document.getElementById("btn-login"), s = document.getElementById("btn-signup");
    if (l) l.disabled = b;
    if (s) s.disabled = b;
  }
  document.getElementById("auth-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (busy) return;
    var c = creds();
    authDraft.email = c.email; authDraft.pw = c.pw;
    if (!c.email || !c.pw) { authMsg = { kind: "bad", text: "メールアドレスとパスワードを入力してください。" }; renderAuth(); return; }
    setBusy(true);
    sbAuthCall("token?grant_type=password", { email: c.email, password: c.pw }).then(function (j) {
      setSession(j);
      authMsg = null;
      authDraft.pw = "";
      view = { tab: "home" };
      renderHome();
      toast("ログインしました");
      bootLoad();
    }).catch(function (e) {
      authMsg = { kind: "bad", text: authErrorText(e) };
      if (isEmailNotConfirmed(e)) authMsg.action = "resend";
      renderAuth();
    });
  });
  document.getElementById("btn-signup").addEventListener("click", function () {
    if (busy) return;
    var c = creds();
    authDraft.email = c.email; authDraft.pw = c.pw;
    if (!c.email || !c.pw) { authMsg = { kind: "bad", text: "メールアドレスとパスワードを入力してください。" }; renderAuth(); return; }
    setBusy(true);
    sbAuthCall("signup", { email: c.email, password: c.pw }).then(function (j) {
      if (j && j.access_token) { /* projects without email confirmation return a session directly */
        setSession(j);
        authMsg = null;
        authDraft.pw = "";
        view = { tab: "home" };
        renderHome();
        toast("登録しました");
        bootLoad();
        return;
      }
      /* Enumeration protection: signing up an already-registered
         address returns a success-shaped response whose user has no
         identities. Say so plainly instead of claiming a mail was
         sent to an account that already exists. */
      if (j && j.user && j.user.identities && j.user.identities.length === 0) {
        authMsg = { kind: "bad", text: "このメールアドレスは登録済みです。「ログイン」から入ってください。まだメール確認が済んでいない場合は、ログインを試すと確認メールの再送ボタンが出ます。" };
        renderAuth();
        return;
      }
      /* First-send notice: no resend button here — the word 再送
         straight after registering reads as if the first mail had
         already failed (live-test finding 10). Resending is offered
         on the "email not confirmed" login error instead. */
      authMsg = { kind: "ok", text: "確認メールを送りました（宛先: " + c.email + "）。メール内のリンクを開けば登録が完了し、そのままログインできます。届かないときは迷惑メールフォルダを確認してください。それでも届かない場合は、ログインを試すと再送ボタンが出ます。" };
      renderAuth();
    }).catch(function (e) { authMsg = { kind: "bad", text: authErrorText(e) }; renderAuth(); });
  });
  document.getElementById("btn-recover").addEventListener("click", function () {
    if (busy) return;
    var c = creds();
    authDraft.email = c.email;
    if (!c.email) { authMsg = { kind: "bad", text: "先にメールアドレスを入力してください。" }; renderAuth(); return; }
    setBusy(true);
    sbAuthCall("recover", { email: c.email }).then(function () {
      authMsg = { kind: "ok", text: "パスワード再設定用のメールを送りました。メール内のリンクを開くと、この画面で新しいパスワードを設定できます。" };
      renderAuth();
    }).catch(function (e) { authMsg = { kind: "bad", text: authErrorText(e) }; renderAuth(); });
  });
}
function renderNewPassword() {
  var html = '<div class="wrap rise"><h1 class="page serif">新しいパスワード</h1>' +
    '<p class="sub">再設定メールのリンクから開きました。新しいパスワード（6文字以上）を設定すると、そのままログインした状態で使えます。</p>';
  if (authMsg) html += '<div class="notice ' + (authMsg.kind === "bad" ? "badbox" : "okbox") + '" style="margin:0 0 4px">' + esc(authMsg.text) + "</div>";
  html += '<section class="glass card"><form id="newpw-form">' +
    '<div class="field" style="margin-top:0"><label for="new-pw">新しいパスワード</label><div class="pwwrap"><input type="' + (pwVisible ? "text" : "password") + '" id="new-pw" autocomplete="new-password" placeholder="6文字以上"><button type="button" id="btn-pwvis2" aria-label="パスワードの表示を切り替える">' + (pwVisible ? "隠す" : "表示") + '</button></div></div>' +
    '<button type="submit" class="bigbtn" id="btn-newpw">このパスワードに変更する</button>' +
    "</form></section></div>";
  appEl().innerHTML = html;
  applyViewSlide();
  var pwEl = document.getElementById("new-pw");
  document.getElementById("btn-pwvis2").addEventListener("click", function () {
    pwVisible = !pwVisible;
    pwEl.type = pwVisible ? "text" : "password";
    this.textContent = pwVisible ? "隠す" : "表示";
    pwEl.focus();
  });
  var busy = false;
  document.getElementById("newpw-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (busy) return;
    var pw = pwEl.value || "";
    if (pw.length < 6) { authMsg = { kind: "bad", text: "パスワードは6文字以上にしてください。" }; renderNewPassword(); return; }
    busy = true;
    document.getElementById("btn-newpw").disabled = true;
    sbUpdatePassword(pw).then(function () {
      authMsg = null;
      redirectKind = null;
      view = { tab: "home" };
      renderHome();
      toast("パスワードを変更しました");
      bootLoad();
    }).catch(function (e) { authMsg = { kind: "bad", text: authErrorText(e) }; renderNewPassword(); });
  });
}
function signOut() {
  var tok = auth.accessToken;
  auth = { userId: null, email: null, accessToken: null, refreshToken: null, expiresAt: 0 };
  state = emptyState();
  savedProgress = {}; savedDays = {}; pendingAttempts = [];
  sbLoaded = false; dirty = false;
  authDraft.pw = ""; pwVisible = false;
  legacyAvailable = false; legacyState = null; legacyChecked = false;
  stopAutoRetry();
  try { localStorage.removeItem(LOCAL_KEY); } catch (e) {}
  try { sessionStorage.removeItem(LOCAL_KEY); } catch (e) {}
  if (tok) fetchTimeout(SB_URL + "/auth/v1/logout", { method: "POST", headers: { "apikey": SB_KEY, "Authorization": "Bearer " + tok } }, 8000).catch(function () {});
  authMsg = { kind: "ok", text: "ログアウトしました。記録はサーバーに保存されています。" };
  view = { tab: "auth" };
  render();
}
/* One-time import of the pre-login shared snapshot into this account.
   The merged state is marked fully unsynced, so doSave writes every
   entry into the per-user tables. */
function claimLegacy() {
  if (!legacyState) return;
  var keep = state.settings;
  state = mergeStates(legacyState, state);
  if (legacyState.settings && !(keep && keep.targetDate)) state.settings = legacyState.settings;
  savedProgress = {}; savedDays = {};
  legacyAvailable = false; legacyState = null;
  persistLocal();
  scheduleSave();
  toast("以前の記録をこのアカウントに引き継ぎました");
  render();
}

/* ---------------- boot ---------------- */
function bootLoad() {
  /* A single failed request (radio handover, relay hiccup, cold start)
     must not strand the user on an empty state: retry with backoff,
     then keep auto-retrying in the background via loadFromSupabase. */
  var delays = [1500, 4000, 9000];
  var attempt = function (i) {
    loadFromSupabase().then(function (ok) {
      if (ok || !auth.userId) return;
      if (i < delays.length) setTimeout(function () { attempt(i + 1); }, delays[i]);
      else toast("Supabaseに接続できませんでした。自動で再接続を試みます（上の「未接続」ボタンからも再接続できます）");
    });
  };
  attempt(0);
}
function boot() {
  if (!DATA) { appEl().innerHTML = '<div class="boot">問題データを読み込めませんでした。通信環境を確認して開き直してください。</div>'; return; }
  loadLocal(); /* first: setSession() inside consumeAuthRedirect persists, and must not clobber stored settings/resumes */
  applyDisplayMode();
  var fromMail = consumeAuthRedirect();
  if (fromMail && auth.accessToken) {
    appEl().innerHTML = '<div class="boot">メール確認の結果を読み込んでいます…</div>';
    fetchAuthUser().then(function () {
      if (redirectKind === "recovery") {
        view = { tab: "newpw" };
        renderNewPassword();
      } else {
        view = { tab: "home" };
        renderHome();
        toast("メール確認が完了しました。そのまま学習を始められます");
        bootLoad();
      }
    }).catch(function () {
      auth = { userId: null, email: null, accessToken: null, refreshToken: null, expiresAt: 0 };
      redirectKind = null;
      persistLocal();
      authMsg = { kind: "bad", action: "resend", text: "メール確認の結果を取得できませんでした。通信環境を確認してログインし直すか、確認メールを再送してください。" };
      view = { tab: "auth" };
      renderAuth();
    });
    return;
  }
  if (auth.userId) {
    view = { tab: "home" };
    renderHome();
    bootLoad();
  } else {
    view = { tab: "auth" };
    renderAuth();
  }
}
/* Keep the device-local bits (login session, settings, resumes) in
   localStorage on the way out. Server records are already saved by
   the debounced doSave; nothing is ever written before the first
   successful read (sbLoaded), so an offline session cannot shadow
   the real progress. */
window.addEventListener("pagehide", function () { persistLocal(); });
/* PWA: register the service worker (sw.js sits next to this page, next to
   manifest.json) so the app shell keeps working offline and the page can
   be added to the home screen as a standalone app. Registration failure
   (unsupported browser, sw.js missing) is non-fatal: the page simply
   keeps running as a normal web page. */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    try { navigator.serviceWorker.register("sw.js").catch(function () {}); } catch (e) {}
  });
}
boot();