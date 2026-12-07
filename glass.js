/* 一問一答 外部版 — Liquid Glass 視覚レイヤー (v57)
   元ライブラリ (Liquid Glass UI) と同じ「背面キャンバス」方式:
   position:fixed の WebGL2 キャンバスを最背面に置き、パステルの blob 背景と
   ガラス形状を描く。ガラス化する DOM 要素 (.glass / .tabbar / 主要 .bigbtn) は
   JS が getBoundingClientRect で実測してシェーダへ渡す。
   アプリ本体のロジック・データには一切触らない (視覚層のみ)。

   デモ版 (チャット内ウィジェット) の実機失敗から学んだ禁止事項:
   - チントは最小 (0.05 前後)。白の加算は縁だけ・弱く。背景が淡色なので
     白を面に足すとすぐ吹き飛んで不透明な白い塊になる。
   - スペキュラを面の SDF 法線で面全体にかけない (対角線の継ぎ目が出る)。
     ハイライトは「縁からの距離」ベースで縁付近だけに入れる。
   - 背景に帯・段落模様を入れない (スキャンラインに見える)。
   WebGL2 が使えない環境では html.gl-css が付き、CSS の backdrop-filter
   ガラスにフォールバックする (真っ白・無地化はしない)。
   v57: スクロール中はガラス形状の描画を止める。iOS Safari では fixed
   キャンバス上の形状を getBoundingClientRect 実測で追従させると、
   コンポジット遅延・ラバーバンドに遅れて小刻みに震える (プルプルする)
   ため、スクロール中は html.gl-scrolling を付けて対象要素を CSS
   フロスト (gl-css フォールバックと同じ見た目) に切り替える。
   backdrop-filter は要素と一緒にネイティブにスクロールするので震えない。
   キャンバス側は背景だけを静止画として残し (背面のパステルが消えると
   切替がチラつくため)、最後のスクロールから約160ms後に再計測して
   WebGL ガラスへ戻す。
   このファイルは絶対に例外を投げない: 失敗したら静かにフォールバックする。 */
(function () {
  "use strict";
  var MAX_SHAPES = 14;
  var SELECTOR = ".glass, .tabbar, .bigbtn:not(.ghost)";

  function fallback() {
    try { document.documentElement.classList.add("gl-css"); } catch (e) {}
  }

  var gl = null, prog = null, canvas = null;
  var U = {};
  var shapes = [];        // {el, cx, cy, hw, hh, r, kind} in device px, y-down
  var shapeKey = "";
  var pressEl = null, pressDown = false, pressVal = 0;
  var rafId = 0, burstUntil = 0, lastFrameT = 0, stableFrames = 0;
  var darkCache = -1;
  var scrolling = false, scrollEndTimer = 0;

  var VSRC = "#version 300 es\nlayout(location=0) in vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
  var FSRC = [
    "#version 300 es",
    "precision highp float;",
    "out vec4 O;",
    "uniform vec2 uRes;",
    "uniform float uDark;",
    "uniform int uCount;",
    "uniform vec4 uShape[" + MAX_SHAPES + "];",
    "uniform float uRad[" + MAX_SHAPES + "];",
    "uniform float uKind[" + MAX_SHAPES + "];",
    "uniform float uPress[" + MAX_SHAPES + "];",
    "vec3 blob(vec3 col, vec2 sp, vec2 c, float r, vec3 bc, float a){",
    "  float f = 1.0 - smoothstep(0.0, r, length(sp - c));",
    "  return mix(col, bc, f * a);",
    "}",
    "vec3 bg(vec2 p){",
    "  vec2 np = p / uRes;",
    "  float d = clamp(np.x * 0.30 + np.y * 0.70, 0.0, 1.0);",
    "  vec3 l1 = vec3(0.906, 0.941, 0.980);",
    "  vec3 l2 = vec3(0.929, 0.925, 0.973);",
    "  vec3 l3 = vec3(0.953, 0.929, 0.969);",
    "  vec3 l4 = vec3(0.914, 0.957, 0.937);",
    "  vec3 lc = d < 0.42 ? mix(l1, l2, d / 0.42) : (d < 0.70 ? mix(l2, l3, (d - 0.42) / 0.28) : mix(l3, l4, (d - 0.70) / 0.30));",
    "  vec3 d1 = vec3(0.149, 0.212, 0.353);",
    "  vec3 d2 = vec3(0.149, 0.125, 0.341);",
    "  vec3 d3 = vec3(0.227, 0.133, 0.376);",
    "  vec3 d4 = vec3(0.090, 0.251, 0.180);",
    "  vec3 dc = d < 0.42 ? mix(d1, d2, d / 0.42) : (d < 0.72 ? mix(d2, d3, (d - 0.42) / 0.30) : mix(d3, d4, (d - 0.72) / 0.28));",
    "  vec3 col = mix(lc, dc, uDark);",
    "  vec2 sp = vec2(np.x * (uRes.x / uRes.y), np.y);",
    "  float la = 1.0 - uDark;",
    "  col = blob(col, sp, vec2(0.07, 0.15), 0.46, mix(vec3(0.494, 0.651, 0.847), vec3(0.30, 0.42, 0.66), uDark), 0.20 * la + 0.22 * uDark);",
    "  col = blob(col, sp, vec2(0.46, 0.27), 0.42, mix(vec3(0.643, 0.576, 0.847), vec3(0.42, 0.34, 0.66), uDark), 0.18 * la + 0.20 * uDark);",
    "  col = blob(col, sp, vec2(0.42, 0.74), 0.44, mix(vec3(0.875, 0.639, 0.722), vec3(0.55, 0.32, 0.45), uDark), 0.13 * la + 0.16 * uDark);",
    "  col = blob(col, sp, vec2(0.06, 0.86), 0.40, mix(vec3(0.498, 0.749, 0.659), vec3(0.24, 0.50, 0.38), uDark), 0.15 * la + 0.18 * uDark);",
    "  col = blob(col, sp, vec2(0.27, 0.50), 0.52, mix(vec3(0.561, 0.765, 0.867), vec3(0.32, 0.48, 0.66), uDark), 0.12 * la + 0.14 * uDark);",
    "  return col;",
    "}",
    "float sdRB(vec2 p, vec2 c, vec2 b, float r){",
    "  vec2 q = abs(p - c) - b + vec2(r);",
    "  return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;",
    "}",
    "vec2 gradRB(vec2 p, vec2 c, vec2 b, float r){",
    "  float e = 1.0;",
    "  float dx = sdRB(p + vec2(e, 0.0), c, b, r) - sdRB(p - vec2(e, 0.0), c, b, r);",
    "  float dy = sdRB(p + vec2(0.0, e), c, b, r) - sdRB(p - vec2(0.0, e), c, b, r);",
    "  vec2 g = vec2(dx, dy);",
    "  float l = length(g);",
    "  return l > 1e-4 ? g / l : vec2(0.0, -1.0);",
    "}",
    "void main(){",
    "  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);",
    "  vec3 col = bg(p);",
    "  for (int i = 0; i < " + MAX_SHAPES + "; i++){",
    "    if (i >= uCount) break;",
    "    vec4 S = uShape[i];",
    "    float d = sdRB(p, S.xy, S.zw, uRad[i]);",
    "    if (d < 1.0){",
    "      vec2 n = gradRB(p, S.xy, S.zw, uRad[i]);",
    "      float depthT = clamp(-d / 34.0, 0.0, 1.0);",
    "      float edge = 1.0 - depthT;",
    "      float pr = uPress[i];",
    "      vec2 off = n * (pow(edge, 1.7) * 15.0 + pr * 5.0 * edge);",
    "      vec3 refr = bg(p + off);",
    "      vec3 g;",
    "      if (uKind[i] > 0.5){",
    "        vec3 blue = mix(vec3(0.0, 0.443, 0.890), vec3(0.16, 0.55, 1.0), uDark * 0.4);",
    "        g = mix(refr, blue, 0.60 + pr * 0.06);",
    "      } else {",
    "        vec3 tintC = mix(vec3(1.0), vec3(0.30, 0.32, 0.40), uDark);",
    "        g = mix(refr, tintC, mix(0.045, 0.10, uDark));",
    "      }",
    "      float rim = pow(edge, 3.0);",
    "      g += rim * mix(0.10, 0.05, uDark);",
    "      float line = exp(-abs(d) * 0.85);",
    "      g = mix(g, vec3(1.0), line * mix(0.16, 0.10, uDark));",
    "      float m = 1.0 - smoothstep(-0.75, 0.75, d);",
    "      col = mix(col, g, m);",
    "    }",
    "  }",
    "  O = vec4(col, 1.0);",
    "}"
  ].join("\n");

  function currentDark() {
    try {
      var t = document.documentElement.getAttribute("data-theme");
      if (t === "dark") return 1;
      if (t === "light") return 0;
      if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) return 1;
    } catch (e) {}
    return 0;
  }

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
    return s;
  }

  function setupGL() {
    canvas = document.createElement("canvas");
    canvas.id = "gl-canvas";
    canvas.setAttribute("aria-hidden", "true");
    try {
      gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "low-power" });
    } catch (e) { gl = null; }
    if (!gl) return false;
    var vs = compile(gl.VERTEX_SHADER, VSRC);
    var fs = compile(gl.FRAGMENT_SHADER, FSRC);
    if (!vs || !fs) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
    gl.useProgram(prog);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    U.res = gl.getUniformLocation(prog, "uRes");
    U.dark = gl.getUniformLocation(prog, "uDark");
    U.count = gl.getUniformLocation(prog, "uCount");
    U.shape = gl.getUniformLocation(prog, "uShape");
    U.rad = gl.getUniformLocation(prog, "uRad");
    U.kind = gl.getUniformLocation(prog, "uKind");
    U.press = gl.getUniformLocation(prog, "uPress");
    return true;
  }
  function resize() {
    if (!canvas) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.round(window.innerWidth * dpr);
    var h = Math.round(window.innerHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function parseRadius(el, w, h) {
    var r = 0;
    try {
      var v = window.getComputedStyle(el).borderTopLeftRadius || "";
      var first = String(v).split(" ")[0];
      if (first.indexOf("%") >= 0) r = Math.min(w, h) * parseFloat(first) / 100;
      else r = parseFloat(first) || 0;
    } catch (e) {}
    if (!isFinite(r) || r < 0) r = 0;
    return Math.min(r, w / 2, h / 2);
  }

  function measure() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var vw = window.innerWidth, vh = window.innerHeight;
    var list = [];
    var els;
    try { els = document.querySelectorAll(SELECTOR); } catch (e) { return false; }
    for (var i = 0; i < els.length && list.length < MAX_SHAPES; i++) {
      var el = els[i];
      try {
        if (el.closest && (el.closest(".dictsheet-root") || el.closest(".figviewer"))) continue;
        if (el.classList.contains("enemycard")) continue; // 独自の tint 設計を維持
        var cs = window.getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        var r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        if (r.bottom < -60 || r.top > vh + 60 || r.right < -60 || r.left > vw + 60) continue;
        var rad = parseRadius(el, r.width, r.height);
        list.push({
          el: el,
          cx: (r.left + r.width / 2) * dpr,
          cy: (r.top + r.height / 2) * dpr,
          hw: (r.width / 2) * dpr,
          hh: (r.height / 2) * dpr,
          r: rad * dpr,
          kind: el.classList.contains("bigbtn") ? 1 : 0
        });
      } catch (e) {}
    }
    var key = list.length + "|" + currentDark();
    for (var j = 0; j < list.length; j++) {
      var s = list[j];
      key += "|" + Math.round(s.cx * 2) + "," + Math.round(s.cy * 2) + "," + Math.round(s.hw * 2) + "," + Math.round(s.hh * 2) + "," + Math.round(s.r * 2) + "," + s.kind;
    }
    var changed = key !== shapeKey;
    if (changed) { shapes = list; shapeKey = key; }
    return changed;
  }

  function draw() {
    if (!gl || !prog) return;
    resize();
    // スクロール中は形状を描かない (背景のみの静止画にする)。
    // 対象要素の見た目は CSS 側 (html.gl-scrolling) が担う。
    var n = scrolling ? 0 : shapes.length;
    var shapeArr = new Float32Array(MAX_SHAPES * 4);
    var radArr = new Float32Array(MAX_SHAPES);
    var kindArr = new Float32Array(MAX_SHAPES);
    var pressArr = new Float32Array(MAX_SHAPES);
    for (var i = 0; i < n; i++) {
      shapeArr[i * 4] = shapes[i].cx;
      shapeArr[i * 4 + 1] = shapes[i].cy;
      shapeArr[i * 4 + 2] = shapes[i].hw;
      shapeArr[i * 4 + 3] = shapes[i].hh;
      radArr[i] = shapes[i].r;
      kindArr[i] = shapes[i].kind;
      pressArr[i] = (pressEl && shapes[i].el === pressEl) ? pressVal : 0;
    }
    gl.uniform2f(U.res, canvas.width, canvas.height);
    gl.uniform1f(U.dark, currentDark());
    gl.uniform1i(U.count, n);
    gl.uniform4fv(U.shape, shapeArr);
    gl.uniform1fv(U.rad, radArr);
    gl.uniform1fv(U.kind, kindArr);
    gl.uniform1fv(U.press, pressArr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function burst(ms) {
    var until = performance.now() + ms;
    if (until > burstUntil) burstUntil = until;
    stableFrames = 0;
    if (!rafId) {
      lastFrameT = performance.now();
      rafId = requestAnimationFrame(frame);
    }
  }

  function frame(now) {
    rafId = 0;
    if (scrolling) return; // スクロール中は計測・描画とも止める (震え防止)
    try {
      var dt = Math.min((now - lastFrameT) / 1000, 0.05);
      lastFrameT = now;
      var changed = measure();
      // press spring (tiny, no library): ease toward target while burst runs
      var pressGoal = (pressDown && pressEl) ? 1 : 0;
      var pDiff = pressGoal - pressVal;
      if (Math.abs(pDiff) > 0.004) {
        pressVal += pDiff * Math.min(1, dt * 16);
        changed = true;
      } else if (pressVal !== pressGoal) {
        pressVal = pressGoal;
        changed = true;
      }
      if (changed) { draw(); stableFrames = 0; }
      else stableFrames++;
      var pressActive = Math.abs(pressGoal - pressVal) > 0.004;
      if ((now < burstUntil && stableFrames < 4) || pressActive) {
        rafId = requestAnimationFrame(frame);
      }
    } catch (e) {
      // visual layer must never break the app; stop quietly
    }
  }

  function init() {
    if (!setupGL()) { fallback(); return; }
    document.documentElement.classList.add("gl-on");
    document.body.insertBefore(canvas, document.body.firstChild);
    canvas.addEventListener("webglcontextlost", function (ev) {
      try { ev.preventDefault(); } catch (e) {}
      document.documentElement.classList.remove("gl-on");
      fallback();
    }, false);

    var mo = null;
    try {
      mo = new MutationObserver(function () { burst(650); });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
    try {
      var mo2 = new MutationObserver(function () { burst(300); });
      mo2.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    } catch (e) {}

    window.addEventListener("resize", function () { burst(400); }, { passive: true });
    window.addEventListener("orientationchange", function () { burst(600); }, { passive: true });
    // スクロール検知: document の capture で拾うため、ウィンドウの
    // スクロールも .dictsheet-body 等の内側スクロールコンテナも対象になる。
    function onScroll() {
      if (!scrolling) {
        scrolling = true;
        try { document.documentElement.classList.add("gl-scrolling"); } catch (e) {}
        draw(); // 形状なし・背景のみの静止画に切り替える
      }
      if (scrollEndTimer) clearTimeout(scrollEndTimer);
      scrollEndTimer = setTimeout(endScroll, 160);
    }
    function endScroll() {
      scrollEndTimer = 0;
      scrolling = false;
      // 先に止まった位置で再計測して形状を描いてからクラスを外す
      // (クラスを外した瞬間に WebGL ガラスが見えている状態にする)。
      try { measure(); draw(); } catch (e) {}
      try { document.documentElement.classList.remove("gl-scrolling"); } catch (e) {}
      burst(350);
    }
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
    document.addEventListener("load", function () { burst(500); }, true);
    document.addEventListener("pointerdown", function (e) {
      try {
        var t = e.target && e.target.closest ? e.target.closest(".bigbtn:not(.ghost)") : null;
        if (t) { pressEl = t; pressDown = true; burst(300); }
      } catch (err) {}
    }, { passive: true, capture: true });
    function release() { if (pressDown) { pressDown = false; burst(350); } }
    document.addEventListener("pointerup", release, { passive: true, capture: true });
    document.addEventListener("pointercancel", release, { passive: true, capture: true });
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) burst(400);
    });
    if (window.matchMedia) {
      try {
        var mq = window.matchMedia("(prefers-color-scheme: dark)");
        if (mq && mq.addEventListener) mq.addEventListener("change", function () { burst(300); });
      } catch (e) {}
    }
    if (document.fonts && document.fonts.ready) {
      try { document.fonts.ready.then(function () { burst(500); }); } catch (e) {}
    }
    // safety net for slow layout shifts (async figures, fonts)
    setInterval(function () { try { if (!scrolling && measure()) draw(); } catch (e) {} }, 1500);

    resize();
    measure();
    draw();
    burst(800);
  }

  try {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { try { init(); } catch (e) { fallback(); } });
    } else {
      init();
    }
  } catch (e) { fallback(); }
})();
