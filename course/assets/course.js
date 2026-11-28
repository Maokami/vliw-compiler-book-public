/* VLIW course — navigation, theme, and the widget registry shared by all pages.
 * Pages include, in order: course.js, engine-core.js, engine-accel.js, w-core.js, w-accel.js.
 * Widgets: <div class="widget" data-widget="NAME" data-foo="..."></div>
 * A widget file calls VL.register("NAME", function mount(el, opts) {...}).
 */
(function () {
  "use strict";

  var CHAPTERS = [
    { part: "시작", items: [["index.html", "", "차례와 읽는 법"]] },
    { part: "제1부 · 기계", items: [
      ["ch01-ilp.html", "1", "명령 수준 병렬성과 VLIW"],
      ["ch02-machine.html", "2", "기계 모델: 지연·점유·예약표"],
      ["ch03-contract.html", "3", "하드웨어와 컴파일러의 계약"]] },
    { part: "제2부 · 블록과 루프", items: [
      ["ch04-deps.html", "4", "의존성 그래프"],
      ["ch05-list.html", "5", "List scheduling"],
      ["ch06-modulo.html", "6", "Modulo scheduling"],
      ["ch07-registers.html", "7", "레지스터와 값의 수명"]] },
    { part: "제3부 · 일반 VLIW 확장", items: [
      ["ch08-regions.html", "8", "분기를 넘는 스케줄링"],
      ["ch09-loops.html", "9", "루프 변환과 메모리 의존"],
      ["ch10-clusters.html", "10", "클러스터 VLIW"],
      ["ch11-isa.html", "11", "ISA 지원: 분기·루프 제어·명령어 선택·코드 크기·세대 호환"]] },
    { part: "제4부 · 가속기", items: [
      ["ch12-tiles.html", "12", "타일 파이프라인과 버퍼"],
      ["ch13-async.html", "13", "가변 지연·완료 flag·정적 블록"]] },
    { part: "제5부 · 신뢰와 현재", items: [
      ["ch14-trust.html", "14", "검증과 최적성"],
      ["ch15-sota.html", "15", "공개 구현과 연구 지도"]] },
    { part: "부록", items: [
      ["apA-walkthrough.html", "A", "커널 하나를 끝까지"],
      ["apB-hexagon.html", "B", "종합 실습: C에서 Hexagon packet까지"]] },
    { part: "참고", items: [
      ["cheatsheet.html", "", "한 장 요약"],
      ["glossary.html", "", "용어집"],
      ["references.html", "", "참고문헌 전체"]] },
    { part: "이전 판 (참고용)", collapsed: true, items: [
      ["01-why-vliw.html", "1", "누가 병렬성을 찾는가"],
      ["02-contract.html", "2", "한 cycle의 계약"],
      ["03-dependences.html", "3", "의존성 그래프"],
      ["04-list-scheduling.html", "4", "List scheduling"],
      ["05-modulo.html", "5", "Modulo scheduling"],
      ["06-registers.html", "6", "레지스터와 값의 수명"],
      ["07-regions.html", "7", "분기를 넘는 스케줄링"],
      ["08-tiles.html", "8", "타일 파이프라인과 버퍼"],
      ["09-async.html", "9", "가변 지연·완료 flag·유한 큐"],
      ["10-search.html", "10", "최적 탐색과 그 주장"],
      ["11-validation.html", "11", "스케줄을 믿는 근거"],
      ["12-implementations.html", "12", "공개 구현 읽기"],
      ["13-research.html", "13", "PL·최근 연구"]] }
  ];

  var registry = {};
  var VL = (window.VL = window.VL || {});
  VL.CHAPTERS = CHAPTERS;
  VL.register = function (name, mount) { registry[name] = mount; };

  /* tiny DOM helper: VL.h("div", {class: "x", onclick: fn}, child, "text", [children]) */
  VL.h = function (tag, attrs) {
    var el = document.createElementNS(
      /^(svg|g|rect|line|text|path|circle|polyline|polygon|defs|marker|title|tspan)$/.test(tag)
        ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml", tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "text") el.textContent = v;
      else if (k === "html") el.innerHTML = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  };
  function append(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
  /* read data-* options with numeric coercion */
  VL.opts = function (el) {
    var o = {};
    for (var k in el.dataset) {
      var v = el.dataset[k];
      o[k] = v === "" ? true : (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : (v === "true" ? true : v === "false" ? false : v));
    }
    return o;
  };
  /* CSS custom property lookup so SVG fills follow the theme */
  VL.color = function (name) { return "var(--" + name + ")"; };

  function currentFile() {
    var p = decodeURIComponent(location.pathname.split("/").pop() || "index.html");
    return /\.html$/.test(p) ? p : p + ".html";
  }

  function buildSidebar() {
    var here = currentFile();
    var aside = document.querySelector(".sidebar");
    if (!aside) return;
    aside.innerHTML = "";
    var themeBtn = VL.h("button", { class: "theme-btn", type: "button", onclick: toggleTheme, title: "밝게/어둡게" }, "테마");
    aside.appendChild(VL.h("div", { class: "brand" }, VL.h("a", { href: "index.html" }, "VLIW 컴파일러 교재"), themeBtn));
    CHAPTERS.forEach(function (group) {
      var inside = group.items.some(function (it) { return it[0] === here; });
      var host = aside;
      if (group.collapsed) {
        host = VL.h("details", inside ? { class: "part-group", open: true } : { class: "part-group" });
        host.appendChild(VL.h("summary", { class: "part" }, group.part));
        aside.appendChild(host);
      } else {
        aside.appendChild(VL.h("div", { class: "part" }, group.part));
      }
      var ol = VL.h("ol");
      group.items.forEach(function (it) {
        var li = VL.h("li", it[0] === here ? { class: "current" } : null,
          VL.h("a", { href: it[0] }, VL.h("span", { class: "no" }, it[1]), VL.h("span", null, it[2])));
        if (it[0] === here) {
          var heads = document.querySelectorAll("main h2[id]");
          if (heads.length) {
            var toc = VL.h("div", { class: "local-toc" });
            heads.forEach(function (h) {
              var sec = h.querySelector(".sec");
              var text = sec ? sec.textContent + " " + h.textContent.slice(sec.textContent.length) : h.textContent;
              toc.appendChild(VL.h("a", { href: "#" + h.id, onclick: closeNav }, text));
            });
            li.appendChild(toc);
          }
        }
        ol.appendChild(li);
      });
      host.appendChild(ol);
    });
  }
  function label(it) { return it[1] ? it[1] + ". " + it[2] : it[2]; }

  function buildPager() {
    var flat = [];
    CHAPTERS.forEach(function (g) { g.items.forEach(function (it) { flat.push(it); }); });
    var here = currentFile();
    var i = flat.findIndex(function (it) { return it[0] === here; });
    var host = document.querySelector(".content");
    if (i < 0 || !host || document.querySelector(".pager")) return;
    var pager = VL.h("nav", { class: "pager", "aria-label": "이전/다음 장" });
    if (i > 0) pager.appendChild(VL.h("a", { class: "prev", href: flat[i - 1][0] }, VL.h("small", null, "이전"), label(flat[i - 1])));
    if (i < flat.length - 1) pager.appendChild(VL.h("a", { class: "next", href: flat[i + 1][0] }, VL.h("small", null, "다음"), label(flat[i + 1])));
    host.appendChild(pager);
  }

  function slugifyHeadings() {
    var used = {};
    document.querySelectorAll("main h2, main h3").forEach(function (h, n) {
      if (h.id) { used[h.id] = 1; return; }
      var base = "s" + (n + 1);
      h.id = used[base] ? base + "-" + n : base;
      used[h.id] = 1;
    });
  }

  function storedTheme() { try { return localStorage.getItem("vliw-theme"); } catch (e) { return null; } }
  function toggleTheme() {
    var root = document.documentElement;
    var cur = root.getAttribute("data-theme") ||
      (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    var next = cur === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try { localStorage.setItem("vliw-theme", next); } catch (e) { /* ignore */ }
  }
  function closeNav() { document.body.classList.remove("nav-open"); }
  (function applyTheme() { var t = storedTheme(); if (t) document.documentElement.setAttribute("data-theme", t); })();

  VL.mountAll = function (root) {
    (root || document).querySelectorAll(".widget[data-widget]").forEach(function (el) {
      if (el.dataset.mounted) return;
      var name = el.dataset.widget, mount = registry[name];
      el.dataset.mounted = "1";
      if (!mount) { el.appendChild(VL.h("div", { class: "widget-missing" }, "widget '" + name + "' is not registered")); return; }
      try { mount(el, VL.opts(el)); }
      catch (err) {
        el.appendChild(VL.h("div", { class: "widget-missing" }, "widget '" + name + "' failed: " + err.message));
        if (window.console) console.error(err);
      }
    });
  };

  /* ---------- citations: <cite data-ref="key" data-loc="§3.2"></cite> ---------- */
  var GROUPS = [["textbook", "교과서"], ["survey", "개관 논문"], ["paper", "논문"], ["preprint", "preprint"],
    ["spec", "명세"], ["manual", "매뉴얼"], ["doc", "공식 문서"], ["code", "소스 코드 (고정 revision)"], ["talk", "발표"]];
  function refText(r) {
    var parts = [];
    function dot(t) { return /[.!?]$/.test(t) ? t : t + "."; }
    if (r.authors) parts.push(dot(r.authors));
    parts.push("“" + dot(r.title) + "”");
    if (r.venue) parts.push(r.venue + (r.year ? ", " + r.year : "") + ".");
    else if (r.year) parts.push(r.year + ".");
    return parts.join(" ");
  }
  function refLinks(r) {
    var out = [];
    if (r.doi) out.push(VL.h("a", { href: "https://doi.org/" + r.doi }, "doi:" + r.doi));
    if (r.url && (!r.doi || r.url.indexOf(r.doi) < 0)) out.push(VL.h("a", { href: r.url }, "링크"));
    return out;
  }
  function refItem(key, r, extra) {
    var li = VL.h("li", { id: "bib-" + key, class: "bib-item" });
    if (!r) { li.appendChild(VL.h("span", { class: "cite-missing" }, "알 수 없는 출처 키: " + key)); return li; }
    li.appendChild(VL.h("span", { class: "bib-text" }, refText(r) + " "));
    refLinks(r).forEach(function (a, i) { if (i) li.appendChild(document.createTextNode(" · ")); li.appendChild(a); });
    if (r.note) li.appendChild(VL.h("div", { class: "bib-note" }, r.note));
    li.appendChild(VL.h("div", { class: "bib-checked" + (r.checked ? "" : " pending") },
      r.checked ? "확인: " + r.checked : "확인: 아직 검증하지 않음"));
    if (extra) li.appendChild(extra);
    return li;
  }
  var popover = null;
  function showPop(anchor, key, loc) {
    var r = (VL.REFS || {})[key];
    if (!popover) { popover = VL.h("div", { class: "cite-pop", role: "tooltip" }); document.body.appendChild(popover); }
    popover.innerHTML = "";
    popover.appendChild(VL.h("div", null, r ? refText(r) : "알 수 없는 출처 키: " + key));
    if (loc) popover.appendChild(VL.h("div", { class: "cite-loc" }, "위치: " + loc));
    if (r && r.note) popover.appendChild(VL.h("div", { class: "bib-note" }, r.note));
    var b = anchor.getBoundingClientRect();
    popover.style.display = "block";
    var w = Math.min(420, window.innerWidth - 24);
    popover.style.width = w + "px";
    var left = Math.max(12, Math.min(window.scrollX + b.left - w / 2, window.scrollX + window.innerWidth - w - 12));
    popover.style.left = left + "px";
    popover.style.top = (window.scrollY + b.bottom + 8) + "px";
  }
  function hidePop() { if (popover) popover.style.display = "none"; }
  function renderCitations() {
    var refs = VL.REFS || {};
    var order = [], num = {}, occ = {};
    document.querySelectorAll("main cite[data-ref]").forEach(function (c) {
      var keys = c.getAttribute("data-ref").split(/[\s,]+/).filter(Boolean);
      var loc = c.getAttribute("data-loc") || "";
      var wrap = VL.h("span", { class: "cite-group" });
      keys.forEach(function (key, i) {
        if (!(key in num)) { order.push(key); num[key] = order.length; }
        occ[key] = (occ[key] || 0) + 1;
        var id = "cite-" + key + "-" + occ[key];
        var a = VL.h("a", { class: "cite-mark" + (refs[key] ? "" : " cite-missing"), href: "#bib-" + key, id: id,
          "aria-label": "참고문헌 " + num[key] }, String(num[key]));
        a.addEventListener("mouseenter", function () { showPop(a, key, loc); });
        a.addEventListener("focus", function () { showPop(a, key, loc); });
        a.addEventListener("mouseleave", hidePop);
        a.addEventListener("blur", hidePop);
        if (i) wrap.appendChild(document.createTextNode(","));
        wrap.appendChild(a);
      });
      wrap.insertBefore(document.createTextNode("["), wrap.firstChild);
      wrap.appendChild(document.createTextNode(loc ? ", " + loc + "]" : "]"));
      c.replaceWith(wrap);
    });
    document.querySelectorAll(".bibliography").forEach(function (host) {
      host.innerHTML = "";
      if (!order.length) { host.appendChild(VL.h("p", { class: "bib-note" }, "이 장에는 인용이 없다.")); return; }
      var ol = VL.h("ol", { class: "refs bib" });
      order.forEach(function (key) {
        var back = VL.h("span", { class: "bib-back" });
        for (var k = 1; k <= occ[key]; k++) back.appendChild(VL.h("a", { href: "#cite-" + key + "-" + k, title: "본문 위치로" }, "↩"));
        ol.appendChild(refItem(key, refs[key], back));
      });
      host.appendChild(ol);
    });
    document.querySelectorAll(".bibliography-all").forEach(function (host) {
      host.innerHTML = "";
      var index = VL.CITE_INDEX || {};
      GROUPS.forEach(function (g) {
        var keys = Object.keys(refs).filter(function (k) { return refs[k].type === g[0]; })
          .sort(function (a, b) { return (refs[a].year || 0) - (refs[b].year || 0) || a.localeCompare(b); });
        if (!keys.length) return;
        host.appendChild(VL.h("h3", { id: "group-" + g[0] }, g[1]));
        var ul = VL.h("ul", { class: "refs bib" });
        keys.forEach(function (k) {
          var where = null;
          if (index[k] && index[k].length) {
            where = VL.h("div", { class: "bib-where" }, "인용한 곳: ");
            index[k].forEach(function (p, i) {
              if (i) where.appendChild(document.createTextNode(", "));
              where.appendChild(VL.h("a", { href: p[0] + (p[1] ? "#" + p[1] : "") }, p[2] || p[0]));
            });
          }
          ul.appendChild(refItem(k, refs[k], where));
        });
        host.appendChild(ul);
      });
    });
  }

  /* Keep diagram labels readable without scrolling captions or frame controls. */
  function prepareDiagrams() {
    document.querySelectorAll("figure.diagram svg").forEach(function (svg) {
      if (svg.parentNode.classList.contains("diagram-scroll")) return;
      var scroll = VL.h("div", { class: "diagram-scroll", tabindex: "0", role: "region", "aria-label": "도식 가로 스크롤" });
      svg.before(VL.h("p", { class: "diagram-hint" }, "도식은 좌우로 스크롤할 수 있다."), scroll);
      scroll.appendChild(svg);
    });
  }

  /* ---------- step-through figures: <figure class="frames"><div class="frame" data-caption="…">…</div>… ---------- */
  function setupFrames() {
    document.querySelectorAll("figure.frames").forEach(function (fig) {
      var frames = fig.querySelectorAll(".frame");
      if (!frames.length || fig.dataset.ready) return;
      fig.dataset.ready = "1";
      var i = 0;
      var label = VL.h("span", { class: "frame-no" });
      var cap = VL.h("div", { class: "frame-caption" });
      var prev = VL.h("button", { type: "button", onclick: function () { go(i - 1); } }, "◀ 이전");
      var next = VL.h("button", { type: "button", onclick: function () { go(i + 1); } }, "다음 ▶");
      function go(k) {
        i = Math.max(0, Math.min(frames.length - 1, k));
        frames.forEach(function (f, j) { f.style.display = j === i ? "" : "none"; });
        label.textContent = (i + 1) + " / " + frames.length;
        cap.textContent = frames[i].getAttribute("data-caption") || "";
        prev.disabled = i === 0; next.disabled = i === frames.length - 1;
      }
      var bar = VL.h("div", { class: "frame-bar" }, prev, label, next);
      fig.insertBefore(bar, frames[0]);
      frames[frames.length - 1].after(cap);
      go(0);
    });
  }

  /* ---------- reading time and scroll-spy ---------- */
  function readingTime() {
    var art = document.querySelector("article.book");
    var h1 = art && art.querySelector("h1");
    if (!h1 || art.querySelector(".reading-time")) return;
    var chars = (art.innerText || "").replace(/\s+/g, "").length;
    var minutes = Math.max(5, Math.round(chars / 450 / 5) * 5);
    h1.after(VL.h("div", { class: "reading-time" }, "읽는 시간 약 " + minutes + "분 · 위젯과 연습 문제는 별도"));
  }
  function scrollSpy() {
    var links = {};
    document.querySelectorAll(".sidebar .local-toc a").forEach(function (a) { links[a.getAttribute("href").slice(1)] = a; });
    var heads = Array.prototype.slice.call(document.querySelectorAll("main h2[id]"));
    if (!heads.length) return;
    var pending = false;
    function update() {
      pending = false;
      var current = null;
      for (var k = 0; k < heads.length; k++) { if (heads[k].getBoundingClientRect().top < window.innerHeight * 0.35) current = heads[k].id; }
      Object.keys(links).forEach(function (id) { links[id].classList.toggle("active", id === current); });
    }
    window.addEventListener("scroll", function () { if (!pending) { pending = true; requestAnimationFrame(update); } }, { passive: true });
    update();
  }

  /* ---------- sections moved to another page ----------
   * A section moved to another page leaves its old ids behind as empty spans with
   * data-moved-to="page.html#id" (ch15-sota.html#hexagon-lab -> apB-hexagon.html#hexagon-lab).
   * The #fragment never reaches the server, so the page aliases cannot carry it; a reader
   * arriving by an old link is sent on here. Without script the reader lands on the pointer. */
  function followMovedAnchor() {
    var id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch (e) { return; }
    var el = id && document.getElementById(id);
    var to = el && el.getAttribute("data-moved-to");
    if (to) location.replace(to);
  }

  document.addEventListener("DOMContentLoaded", function () {
    followMovedAnchor();
    window.addEventListener("hashchange", followMovedAnchor);  /* same function: added once */
    slugifyHeadings();
    renderCitations();
    prepareDiagrams();
    setupFrames();
    readingTime();
    buildSidebar();
    buildPager();
    scrollSpy();
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") hidePop(); });
    var mb = document.querySelector(".menu-btn");
    if (mb) mb.addEventListener("click", function (e) { e.stopPropagation(); document.body.classList.toggle("nav-open"); });
    document.querySelector("main") && document.querySelector("main").addEventListener("click", closeNav);
    VL.mountAll();
  });
})();
