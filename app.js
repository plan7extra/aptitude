/* =========================================================================
   초·중·고 적성검사 모바일 웹 — 앱 로직
   흐름: 시작(학년 선택) → 1~5번 무료 문항 → 페이월(2,990원 PayApp 결제)
        → 결제 확인 시 6번 문항부터 이어서 → 6~30번 → 최종 결과 리포트
   저장: localStorage
     - apt_state_v1 : { grade, answers[30], idx }  (학년군·응답 저장/복원)
     - apt_paid_v1  : "1"  (결제 완료 플래그)
   보안: 무료 우회 URL 파라미터는 제공하지 않음.
   ========================================================================= */
(function () {
  "use strict";

  // =========================================================================
  // 🔥 1/15 한정 특가 프로모션 (2027-01-15 23:59:59 KST 마감 → 이후 자동 정가 복귀)
  // =========================================================================
  var PROMO_END_AT = new Date("2027-01-15T23:59:59+09:00").getTime();
  var IS_PROMO_ACTIVE = Date.now() <= PROMO_END_AT;
  // 마감일(1/15)을 D-DAY로 두는 계산: 2026-12-23 기준 D-23
  var PROMO_DDAY = Math.max(0, Math.ceil((PROMO_END_AT - Date.now()) / 86400000) - 1);
  var REGULAR_PRICE = 2990;
  var PROMO_PRICE = 1990;

  // 할인 중일 때만 특가 배너·취소선·특가 문구를 노출 (종료 후엔 원래 문구 그대로)
  function applyPromoUI() {
    if (!IS_PROMO_ACTIVE) return;
    document.body.classList.add("promo-active");
    var els = document.querySelectorAll("[data-promo-dday]");
    for (var i = 0; i < els.length; i++) {
      els[i].textContent = PROMO_DDAY > 0 ? "D-" + PROMO_DDAY : "D-DAY";
    }
  }
  applyPromoUI();

  var Q = window.APT_QUESTIONS;
  var R = window.APT_RESULTS;
  if (!Q || !R) return;

  var ORDER = R.order;        // ["R", "I", "A", "S", "E", "C"]
  var TOTAL = 30;             // 학년군별 문항 수
  var FREE_COUNT = 5;         // 무료 체험 문항 수 (1~5번)

  var STORAGE_STATE = "apt_state_v1";
  var STORAGE_PAID = "apt_paid_v1";

  var PAYAPP_CONFIG = {
    userid: "plan7extra",
    shopname: "초중고 적성검사",
    goodname: "초중고 정밀 적성검사 리포트 (30문항)",
    price: IS_PROMO_ACTIVE ? PROMO_PRICE : REGULAR_PRICE
  };

  /* ------------------------------------------------------------ storage */
  function safeGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function safeSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }
  function safeRemove(k) { try { window.localStorage.removeItem(k); } catch (e) {} }

  /* -------------------------------------------------------------- state */
  var paid = safeGet(STORAGE_PAID) === "1";
  var state = null;            // { grade, answers: Array(30) }
  var screenName = "start";
  var current = 0;             // 현재 문항 인덱스 (0 = 1번)
  var selectedGrade = null;
  var advancingTimer = null;
  var isPopupReturn = false;

  /* ----------------------------------------------------------- elements */
  function $(id) { return document.getElementById(id); }

  var el = {
    start: $("screen-start"),
    quiz: $("screen-quiz"),
    paywall: $("screen-paywall"),
    result: $("screen-result"),
    startBtn: $("start-btn"),
    gradeOptions: Array.prototype.slice.call(document.querySelectorAll(".grade-option")),
    quizGradePill: $("quiz-grade-pill"),
    quizCount: $("quiz-count"),
    progressTrack: $("progress-track"),
    progressFill: $("progress-fill"),
    qNum: $("q-num"),
    questionText: $("question-text"),
    options: $("options"),
    prevBtn: $("prev-btn"),
    nextBtn: $("next-btn"),
    payGradePill: $("pay-grade-pill"),
    teaserMark: $("teaser-mark"),
    teaserTitle: $("teaser-title"),
    teaserTagline: $("teaser-tagline"),
    teaserDesc: $("teaser-desc"),
    payBtn: $("pay-btn"),
    payBackBtn: $("pay-back-btn"),
    payModal: $("pay-modal"),
    payModalTitle: $("pay-modal-title"),
    payModalDesc: $("pay-modal-desc"),
    payModalClose: $("pay-modal-close"),
    payModalBackdrop: $("pay-modal-backdrop"),
    popupDone: $("popup-done"),
    popupCloseBtn: $("popup-close-btn"),
    popupHint: $("popup-hint"),
    appShell: $("app-shell")
  };

  /* ------------------------------------------------------------- screen */
  function setScreen(name) {
    screenName = name;
    document.body.setAttribute("data-screen", name);
    el.start.classList.toggle("hidden", name !== "start");
    el.quiz.classList.toggle("hidden", name !== "quiz");
    el.paywall.classList.toggle("hidden", name !== "paywall");
    el.result.classList.toggle("hidden", name !== "result");
  }

  function scrollTop() {
    try { window.scrollTo({ top: 0, behavior: "auto" }); }
    catch (e) { window.scrollTo(0, 0); }
  }

  function cancelAdvance() {
    if (advancingTimer) {
      clearTimeout(advancingTimer);
      advancingTimer = null;
    }
  }

  /* ------------------------------------------------- state persistence */
  function saveState() {
    if (!state) return;
    safeSet(STORAGE_STATE, JSON.stringify({
      grade: state.grade,
      answers: state.answers,
      idx: current,
      savedAt: Date.now()
    }));
  }

  function loadState() {
    var raw = safeGet(STORAGE_STATE);
    if (!raw) return null;
    var obj;
    try { obj = JSON.parse(raw); } catch (e) { return null; }
    if (!obj || typeof obj.grade !== "string" || !Q[obj.grade]) return null;
    if (!Array.isArray(obj.answers)) return null;
    var answers = new Array(TOTAL);
    for (var i = 0; i < TOTAL; i++) {
      var v = obj.answers[i];
      answers[i] = (typeof v === "number" && v >= 1 && v <= 5 && Math.floor(v) === v) ? v : null;
    }
    return { grade: obj.grade, answers: answers };
  }

  function firstUnanswered() {
    for (var i = 0; i < TOTAL; i++) {
      if (!state.answers[i]) return i;
    }
    return TOTAL;
  }

  /* ------------------------------------------------------- start screen */
  function resetGradeSelection() {
    selectedGrade = null;
    el.gradeOptions.forEach(function (btn) {
      btn.classList.remove("active");
      btn.setAttribute("aria-checked", "false");
    });
    el.startBtn.disabled = true;
  }

  function selectGrade(grade) {
    if (!Q[grade]) return;
    selectedGrade = grade;
    el.gradeOptions.forEach(function (btn) {
      var on = btn.getAttribute("data-grade") === grade;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
    });
    el.startBtn.disabled = false;
  }

  function showStart() {
    cancelAdvance();
    setScreen("start");
    resetGradeSelection();
    scrollTop();
  }

  function startNewTest() {
    if (!selectedGrade) return;
    cancelAdvance();
    state = { grade: selectedGrade, answers: new Array(TOTAL).fill(null) };
    current = 0;
    saveState();
    showQuiz(0);
  }

  /* --------------------------------------------------------- quiz flow */
  function gradeLabel() {
    var g = Q[state.grade];
    return g.label + " · " + g.sub;
  }

  function showQuiz(idx) {
    if (!state) { showStart(); return; }
    if (idx < 0) idx = 0;
    if (idx >= TOTAL) { finish(); return; }
    // 6번 문항(인덱스 5)부터는 결제 완료 상태에서만 진행
    if (idx >= FREE_COUNT && !paid) { showPaywall(); return; }
    cancelAdvance();
    current = idx;
    setScreen("quiz");
    renderQuestion();
    scrollTop();
  }

  function renderQuestion() {
    var g = Q[state.grade];
    var item = g.items[current];
    var num = current + 1;

    el.quizGradePill.textContent = gradeLabel();
    el.quizCount.textContent = num + " / " + TOTAL;
    el.progressFill.style.width = ((num / TOTAL) * 100).toFixed(2) + "%";
    el.progressTrack.setAttribute("aria-valuenow", String(num));

    el.qNum.textContent = "Q" + num;
    el.questionText.textContent = item.q;

    var selected = state.answers[current];
    var html = "";
    for (var v = 1; v <= 5; v++) {
      var isSel = selected === v;
      html += '<button type="button" class="option' + (isSel ? " selected" : "") + '"'
        + ' data-val="' + v + '" role="radio" aria-checked="' + (isSel ? "true" : "false") + '">'
        + '<span class="opt-num" aria-hidden="true">' + v + "</span>"
        + '<span class="opt-label">' + g.likert[v - 1] + "</span>"
        + "</button>";
    }
    el.options.innerHTML = html;

    el.prevBtn.disabled = current === 0;
    updateNextBtn();
  }

  function updateNextBtn() {
    var answered = state.answers[current] != null;
    el.nextBtn.disabled = !answered;
    el.nextBtn.textContent = current === TOTAL - 1 ? "결과 보기" : "다음 →";
  }

  function chooseOption(val) {
    if (!state) return;
    if (advancingTimer) return; // 자동 이동 중 중복 탭 방지

    state.answers[current] = val;
    saveState();

    var btns = el.options.querySelectorAll(".option");
    Array.prototype.forEach.call(btns, function (b) {
      var on = parseInt(b.getAttribute("data-val"), 10) === val;
      b.classList.toggle("selected", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    });
    updateNextBtn();

    // 선택한 버튼이 잠깐 보인 뒤 다음 문항으로 자동 이동
    advancingTimer = setTimeout(function () {
      advancingTimer = null;
      advance();
    }, 240);
  }

  function advance() {
    if (!state || state.answers[current] == null) return;
    if (current === TOTAL - 1) { finish(); return; }
    // 5번 문항을 마치면 6번이 아니라 결제 게이트로
    if (current === FREE_COUNT - 1 && !paid) { showPaywall(); return; }
    showQuiz(current + 1);
  }

  el.options.addEventListener("click", function (e) {
    var target = e.target;
    while (target && target !== el.options && !(target.classList && target.classList.contains("option"))) {
      target = target.parentNode;
    }
    if (!target || target === el.options) return;
    var val = parseInt(target.getAttribute("data-val"), 10);
    if (val >= 1 && val <= 5) chooseOption(val);
  });

  el.prevBtn.addEventListener("click", function () {
    cancelAdvance();
    if (!state || current === 0) return;
    showQuiz(current - 1);
  });

  el.nextBtn.addEventListener("click", function () {
    cancelAdvance();
    advance();
  });

  /* ------------------------------------------------------------ paywall */
  function computeTeaser() {
    var items = Q[state.grade].items;
    var sums = {};
    var counts = {};
    for (var i = 0; i < FREE_COUNT; i++) {
      var t = items[i].t;
      var v = state.answers[i];
      if (!v) continue;
      sums[t] = (sums[t] || 0) + v;
      counts[t] = (counts[t] || 0) + 1;
    }
    var best = null;
    var bestScore = -1;
    ORDER.forEach(function (key) {
      if (!counts[key]) return;
      if (sums[key] > bestScore) { bestScore = sums[key]; best = key; }
    });
    if (!best) best = items[0].t;
    return { type: best, score: bestScore };
  }

  function hexToRgba(hex, a) {
    var h = String(hex).replace("#", "");
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) return "rgba(13,148,136," + a + ")";
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
  }

  function showPaywall() {
    if (!state) { showStart(); return; }
    cancelAdvance();
    setScreen("paywall");

    var g = Q[state.grade];
    var meta = R.grades[state.grade];
    el.payGradePill.textContent = gradeLabel();

    var teaser = computeTeaser();
    var t = R.types[teaser.type];

    el.teaserMark.textContent = t.code;
    el.teaserMark.style.background = t.color;
    el.teaserMark.style.boxShadow = "0 8px 18px " + hexToRgba(t.color, 0.3);
    el.teaserTitle.innerHTML = '초반 5문항에서 <span class="teaser-type">' + t.name + "(" + t.code + ")</span> 성향이 먼저 감지되었어요";
    el.teaserTagline.textContent = "\u201C" + t.tagline + "\u201D";
    el.teaserDesc.innerHTML = "나머지 25문항을 모두 풀면 <b>" + meta.teaserTail + "</b>";

    scrollTop();
  }

  /* ------------------------------------------------------------ payment */
  function showPayModal(title, desc) {
    el.payModalTitle.textContent = title;
    el.payModalDesc.textContent = desc;
    el.payModal.classList.remove("hidden");
  }
  function hidePayModal() {
    el.payModal.classList.add("hidden");
  }

  el.payModalClose.addEventListener("click", hidePayModal);
  el.payModalBackdrop.addEventListener("click", hidePayModal);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") hidePayModal();
  });

  // returnurl: 현재 페이지 URL 기반 ?paid=1
  // (예: https://plan7extra.github.io/aptitude/?paid=1)
  function buildReturnUrl() {
    return location.origin + location.pathname + "?paid=1";
  }

  function requestPayment() {
    if (!state) return;
    if (paid) { showQuiz(FREE_COUNT); return; }

    // 결제 전 1~5번 응답을 저장해 두면 팝업/리다이렉트 복귀 후 그대로 이어집니다.
    saveState();

    if (location.protocol !== "http:" && location.protocol !== "https:") {
      showPayModal("결제는 웹사이트에서 이용할 수 있어요", "배포된 웹사이트 주소(https)에서 결제 버튼을 눌러 주세요.");
      return;
    }
    if (typeof PayApp === "undefined") {
      showPayModal("결제 모듈을 불러오는 중입니다", "인터넷 연결을 확인하신 뒤 잠시 후 다시 시도해 주세요.");
      return;
    }

    // GA4: 결제 버튼 클릭 이벤트 (gtag가 없거나 오류가 나도 결제 흐름에는 영향 없음)
    try {
      if (typeof gtag === "function") {
        gtag("event", "begin_checkout", { item_name: PAYAPP_CONFIG.goodname, value: PAYAPP_CONFIG.price, currency: "KRW" });
      }
    } catch (e) {}

    try {
      PayApp.payrequest({
        userid: PAYAPP_CONFIG.userid,
        shopname: PAYAPP_CONFIG.shopname,
        goodname: PAYAPP_CONFIG.goodname,
        price: PAYAPP_CONFIG.price,
        // 안내 문구와 같은 결제수단만 노출 (판매자 설정이 우선)
        openpaytype: "card,kakaopay,naverpay",
        // 결제 완료 시 돌아올 페이지 (현재 페이지 + ?paid=1)
        returnurl: buildReturnUrl(),
        charset: "utf-8",
        var1: "aptitude_report"
      });
    } catch (err) {
      showPayModal("결제창을 열지 못했습니다", "잠시 후 다시 시도해 주세요.");
    }
  }

  // 결제 완료 후 ?paid=1 로 돌아온 경우 처리
  // - 결제 플래그 저장, 주소창에서 paid 파라미터 제거
  // - 팝업으로 돌아왔으면 팝업은 완료 안내 후 스스로 닫힘(opener는 storage 이벤트로 이어서 진행)
  function handlePaidReturn() {
    var params;
    try { params = new URLSearchParams(location.search); } catch (e) { return; }
    if (params.get("paid") !== "1") return;

    paid = true;
    safeSet(STORAGE_PAID, "1");

    params.delete("paid");
    var rest = params.toString();
    var clean = location.pathname + (rest ? "?" + rest : "") + location.hash;
    try { history.replaceState(null, "", clean); } catch (e) {}

    var op = null;
    try { op = window.opener; } catch (e) { op = null; }
    if (op && op.closed === false) isPopupReturn = true;
  }

  // 결제 팝업이 returnurl에서 결제 플래그를 저장하면 원래 창도 즉시 이어서 진행
  window.addEventListener("storage", function (e) {
    if (e.key !== STORAGE_PAID) return;
    if (e.newValue === "1") {
      paid = true;
      hidePayModal();
      if (screenName === "paywall" && state) {
        showQuiz(FREE_COUNT); // 6번 문항부터 이어서
      }
    }
  });

  // PayApp 페이지에서 뒤로 가기(bfcache)로 돌아온 경우 결제 상태 재확인
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    if (safeGet(STORAGE_PAID) === "1") paid = true;
    if (paid && screenName === "paywall" && state) showQuiz(FREE_COUNT);
  });

  function setupPopupDone() {
    el.appShell.classList.add("hidden");
    el.popupDone.classList.remove("hidden");

    var closeNow = function () {
      try { window.close(); } catch (e) {}
      setTimeout(function () {
        if (!window.closed) {
          el.popupHint.textContent = "이 창을 직접 닫으시면 원래 검사 창에서 6번 문항부터 이어집니다.";
        }
      }, 400);
    };
    el.popupCloseBtn.addEventListener("click", closeNow);
    setTimeout(closeNow, 1100);
  }

  /* ------------------------------------------------------------- result */
  function computeScores(grade, answers) {
    var items = Q[grade].items;
    var sums = { R: 0, I: 0, A: 0, S: 0, E: 0, C: 0 };
    for (var i = 0; i < items.length; i++) {
      var v = answers[i];
      if (v) sums[items[i].t] += v;
    }
    return sums;
  }

  function rankTypes(sums) {
    return ORDER.slice().sort(function (a, b) {
      if (sums[b] !== sums[a]) return sums[b] - sums[a];
      return ORDER.indexOf(a) - ORDER.indexOf(b);
    });
  }

  function levelOf(score) {
    for (var i = 0; i < R.levels.length; i++) {
      if (score >= R.levels[i].min) return R.levels[i];
    }
    return R.levels[R.levels.length - 1];
  }

  // RIASEC 표준 순서(R<I<A<S<E<C)의 두 글자 조합 키
  function comboKey(a, b) {
    return ORDER.indexOf(a) <= ORDER.indexOf(b) ? a + b : b + a;
  }

  function buildRadar(sums) {
    var cx = 170, cy = 170, R0 = 112;
    var T = R.types;
    function ang(i) { return (-90 + i * 60) * Math.PI / 180; }
    function px(i, r) { return (cx + r * Math.cos(ang(i))).toFixed(1); }
    function py(i, r) { return (cy + r * Math.sin(ang(i))).toFixed(1); }
    function radiusOf(t) { return R0 * Math.min(25, Math.max(0, sums[t])) / 25; }

    var s = '<svg class="radar-svg" viewBox="0 0 340 340" role="img" aria-label="6대 적성 유형 레이더 차트" xmlns="http://www.w3.org/2000/svg">';

    // 배경 그리드 (5 · 10 · 15 · 20 · 25점)
    [5, 10, 15, 20, 25].forEach(function (lvl) {
      var r = R0 * lvl / 25;
      var pts = ORDER.map(function (_, i) { return px(i, r) + "," + py(i, r); }).join(" ");
      s += '<polygon class="radar-grid' + (lvl === 25 ? " radar-grid-outer" : "") + '" points="' + pts + '"/>';
    });

    // 6개 축
    ORDER.forEach(function (_, i) {
      s += '<line class="radar-axis" x1="' + cx + '" y1="' + cy + '" x2="' + px(i, R0) + '" y2="' + py(i, R0) + '"/>';
    });

    // 점수 영역
    var dpts = ORDER.map(function (t, i) { return px(i, radiusOf(t)) + "," + py(i, radiusOf(t)); }).join(" ");
    s += '<polygon class="radar-area" points="' + dpts + '"/>';
    ORDER.forEach(function (t, i) {
      s += '<circle class="radar-dot" cx="' + px(i, radiusOf(t)) + '" cy="' + py(i, radiusOf(t)) + '" r="4.5"/>';
    });

    // 축 라벨 (코드 + 축약명)
    var LR = 132;
    ORDER.forEach(function (t, i) {
      var a = ang(i);
      var x = cx + LR * Math.cos(a);
      var y = cy + LR * Math.sin(a);
      var cosv = Math.cos(a);
      var anchor = "middle";
      var dx = 0;
      if (cosv > 0.2) { anchor = "start"; dx = -3; }
      else if (cosv < -0.2) { anchor = "end"; dx = 3; }
      s += '<text class="radar-label" x="' + (x + dx).toFixed(1) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="' + anchor + '">'
        + '<tspan class="radar-code">' + t + "</tspan>"
        + '<tspan class="radar-name" dx="2">' + T[t].short + "</tspan>"
        + "</text>";
    });

    s += "</svg>";
    return s;
  }

  function renderScores(sums, t1, t2) {
    var T = R.types;
    var html = "";
    ORDER.forEach(function (t) {
      var sc = sums[t];
      var pct = Math.round((sc / 25) * 100);
      var lvl = levelOf(sc);
      var tag = "";
      if (t === t1) tag = '<span class="rank-tag rank-1">1순위</span>';
      else if (t === t2) tag = '<span class="rank-tag rank-2">2순위</span>';

      html += '<div class="score-row' + (t === t1 || t === t2 ? " is-top" : "") + '">'
        + '<span class="type-dot" style="background:' + T[t].color + '">' + t + "</span>"
        + '<div class="score-main">'
        + '<div class="score-name-row"><strong>' + T[t].name + "</strong>" + tag
        + '<span class="score-level" style="color:' + lvl.color + '">' + lvl.label + "</span></div>"
        + '<div class="score-bar"><span style="width:' + pct + "%;background:" + T[t].color + '"></span></div>'
        + "</div>"
        + '<div class="score-num"><b>' + sc + "</b><small>/25</small><span>" + pct + "%</span></div>"
        + "</div>";
    });
    $("res-scores").innerHTML = html;
  }

  function showResult() {
    if (!state) { showStart(); return; }
    cancelAdvance();
    setScreen("result");

    var grade = state.grade;
    var g = Q[grade];
    var meta = R.grades[grade];
    var T = R.types;

    var sums = computeScores(grade, state.answers);
    var ranked = rankTypes(sums);
    var t1 = ranked[0];
    var t2 = ranked[1];
    var combo = R.combos[comboKey(t1, t2)];

    // 1) 대표 코드 & 요약
    $("res-grade-pill").textContent = g.label + " · " + g.sub;
    $("res-code").textContent = t1 + t2;
    $("res-combo-name").textContent = T[t1].short + "-" + T[t2].short + "형";
    $("res-summary").textContent = combo.title + ". " + combo.desc;
    $("res-keywords").innerHTML = T[t1].keywords.map(function (k) {
      return "<span>" + k + "</span>";
    }).join("");

    // 2) 6대 적성 레이더 + 영역 점수
    $("res-radar").innerHTML = buildRadar(sums);
    renderScores(sums, t1, t2);

    // 3) 강점 역량 · 다중지능
    $("res-mi-name").textContent = T[t1].mi.name;
    $("res-mi-desc").textContent = T[t1].mi.desc;
    $("res-strengths").innerHTML = T[t1].strengths.map(function (x) {
      return "<li>" + x + "</li>";
    }).join("");

    var secBadge = $("res-secondary-badge");
    secBadge.textContent = T[t2].code;
    secBadge.style.background = T[t2].color;
    $("res-secondary-name").textContent = T[t2].name + " (" + T[t2].short + "형)";
    $("res-secondary-desc").textContent = "\u201C" + T[t2].tagline + "\u201D — " + T[t2].strengths[0];

    // 4) 추천 공부법
    $("res-study-sub").textContent =
      g.label + " " + T[t1].name + " 맞춤 학습법 · " + T[t2].name + " 성향도 함께 살려 보세요.";
    $("res-study").innerHTML = T[t1].study[grade].map(function (x) {
      return "<li>" + x + "</li>";
    }).join("");

    // 5) 학년군 맞춤 진로 가이드
    $("res-guide-title").textContent = g.label + " 맞춤 진로 가이드";
    $("res-activity-title").textContent = meta.activityTitle;
    $("res-activities").innerHTML = T[t1].activities[grade].map(function (x) {
      return "<li>" + x + "</li>";
    }).join("");
    var path = T[t1].path[grade];
    $("res-path-title").textContent = path.title;
    $("res-path").innerHTML = path.items.map(function (x) {
      return "<li>" + x + "</li>";
    }).join("");

    // 6) 어울리는 직업군 TOP 6
    $("res-jobs-sub").textContent = T[t1].name + " · " + T[t2].name + " 조합에 어울리는 직업군이에요.";
    $("res-careers").innerHTML = T[t1].careers.map(function (c) {
      return '<li><div><span class="job-name">' + c.name + '</span>'
        + '<span class="job-desc">' + c.desc + "</span></div></li>";
    }).join("");

    scrollTop();
  }

  function finish() {
    if (!state) return;
    saveState();
    showResult();
  }

  /* ------------------------------------------------------------- events */
  el.gradeOptions.forEach(function (btn) {
    btn.addEventListener("click", function () {
      selectGrade(btn.getAttribute("data-grade"));
    });
  });

  el.startBtn.addEventListener("click", startNewTest);
  el.payBtn.addEventListener("click", requestPayment);

  el.payBackBtn.addEventListener("click", function () {
    if (!state) { showStart(); return; }
    showQuiz(FREE_COUNT - 1); // 5번 문항으로 돌아가기
  });

  $("retry-btn").addEventListener("click", function () {
    if (!state) { showStart(); return; }
    cancelAdvance();
    var grade = state.grade;
    state = { grade: grade, answers: new Array(TOTAL).fill(null) };
    current = 0;
    saveState();
    showQuiz(0);
  });

  $("change-grade-btn").addEventListener("click", function () {
    cancelAdvance();
    state = null;
    current = 0;
    safeRemove(STORAGE_STATE);
    showStart();
  });

  /* --------------------------------------------------------------- init */
  function init() {
    handlePaidReturn();

    if (isPopupReturn) {
      setupPopupDone();
      return;
    }

    state = loadState();

    if (state) {
      var n = firstUnanswered();
      if (n === TOTAL) { showResult(); return; }
      if (n >= FREE_COUNT && !paid) { showPaywall(); return; }
      showQuiz(n);
      return;
    }

    showStart();
  }

  // 외부(검증 스크립트 등)에서 설정값을 확인할 수 있도록 최소한만 노출
  window.AptitudeApp = {
    PAYAPP_CONFIG: PAYAPP_CONFIG,
    PROMO_END_AT: PROMO_END_AT,
    IS_PROMO_ACTIVE: IS_PROMO_ACTIVE,
    PROMO_DDAY: PROMO_DDAY,
    buildReturnUrl: buildReturnUrl,
    computeScores: computeScores,
    rankTypes: rankTypes,
    comboKey: comboKey
  };

  init();
})();
