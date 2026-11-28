/* VLIW course — core widgets: axpy, greedy, modulo, lifetimes, encoding, regions.
 * Computation lives in engine-core.js (global VLCore); this file only builds DOM.
 * Colors go through CSS variables only (see course.css tokens).
 */
(function () {
  "use strict";
  var VL = window.VL;
  if (!VL) return;
  var h = VL.h;

  function core() {
    if (!window.VLCore) throw new Error("engine-core.js가 로드되지 않았습니다");
    return window.VLCore;
  }

  /* ------------------------------------------------------------ small helpers */
  var uid = 0;
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function intOpt(v, def, lo, hi) {
    var n = typeof v === "number" ? v : parseInt(v, 10);
    if (!isFinite(n)) n = def;
    return clamp(Math.round(n), lo, hi);
  }
  function flag(v) { return v === true || v === 1 || v === "1" || v === "true" || v === "on"; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function pct(a, b) { return b ? Math.round(100 * a / b) + "%" : "—"; }

  /* lifetime contracts: key -> UI label (engine-core.js CONTRACTS) */
  var CONTRACT_OPTS = [["issue", "발행 cycle부터 (발행 계약)"], ["leq", "발행 다음 cycle부터 (LEQ)"], ["eq", "기록 cycle부터 (EQ)"]];
  var CONTRACT_LABEL = { issue: CONTRACT_OPTS[0][1], leq: CONTRACT_OPTS[1][1], eq: CONTRACT_OPTS[2][1] };
  var CONTRACT_NOTE = {
    issue: "발행 cycle부터 (발행 계약): 목적지를 발행 cycle부터 완료와 마지막 사용 중 늦은 cycle까지 잡습니다.",
    leq: "발행 다음 cycle부터 (LEQ): 결과가 발행 후 1~latency cycle 사이에 기록될 수 있다고 보고, 발행 다음 cycle부터 잡습니다.",
    eq: "기록 cycle부터 (EQ): 결과가 정확히 latency 뒤에 기록된다고 보고, 기록 cycle부터 마지막 사용 cycle까지 잡습니다."
  };
  function contractOpt(v) { return v === "leq" || v === "eq" ? v : "issue"; }

  var OPCLASS = { load: "ld", mul: "mul", add: "add", store: "st", copy: "copy" };
  var OPCOLOR = { load: "--c-ld", mul: "--c-mul", add: "--c-add", store: "--c-st", copy: "--c-copy" };
  /* register colors: existing theme tokens only */
  var REGCOLOR = ["--c-ld", "--c-mul", "--c-add", "--c-st", "--c-copy", "--c-hl",
                  "--accent", "--warn", "--try", "--src", "--key", "--ink-3"];
  function cssVar(name) { return "var(" + name + ")"; }

  function chip(id, opcode, extra) {
    return h("span", { class: "op " + (OPCLASS[opcode] || "") + (extra ? " " + extra : "") }, id);
  }

  function frame(el, title, sub) {
    clear(el);
    var f = {
      title: h("div", { class: "w-title" }, title, sub ? h("small", null, sub) : null),
      tabs: null,
      controls: h("div", { class: "w-controls" }),
      stats: h("div", { class: "w-stats", "aria-live": "polite" }),
      out: h("div", { class: "w-out" }),
      note: h("div", { class: "w-note" })
    };
    el.appendChild(f.title);
    el.appendChild(f.controls);
    el.appendChild(f.stats);
    el.appendChild(f.out);
    el.appendChild(f.note);
    return f;
  }

  function numField(label, value, lo, hi, onChange) {
    var cur = value;
    var inp = h("input", { type: "number", min: lo, max: hi, step: 1, value: value, inputmode: "numeric",
      class: hi >= 10000 ? "vl-wide" : null });
    function read(commit) {
      var v = parseInt(inp.value, 10);
      if (!isFinite(v)) { if (commit) inp.value = cur; return; }
      var c = clamp(v, lo, hi);
      if (c !== v) { if (!commit) return; inp.value = c; }
      if (c !== cur) { cur = c; onChange(c); }
    }
    inp.addEventListener("input", function () { read(false); });
    inp.addEventListener("change", function () { read(true); });
    return h("label", null, label, inp);
  }
  function selectField(label, options, value, onChange) {
    var sel = h("select", null, options.map(function (o) {
      return h("option", { value: o[0], selected: o[0] === value }, o[1]);
    }));
    sel.addEventListener("change", function () { onChange(sel.value); });
    return h("label", null, label, sel);
  }
  function checkField(label, checked, onChange) {
    var inp = h("input", { type: "checkbox", checked: checked });
    inp.addEventListener("change", function () { onChange(inp.checked); });
    return h("label", null, inp, label);
  }
  function radioGroup(label, options, value, onChange) {
    var name = "vl-radio-" + (++uid);
    var box = h("span", { class: "vl-radio", role: "radiogroup", "aria-label": label },
      h("span", { class: "vl-radio-label" }, label));
    options.forEach(function (o) {
      var inp = h("input", { type: "radio", name: name, value: o[0], checked: o[0] === value });
      inp.addEventListener("change", function () { if (inp.checked) onChange(o[0]); });
      box.appendChild(h("label", null, inp, o[1]));
    });
    return box;
  }
  function button(text, onClick, primary) {
    return h("button", { type: "button", class: primary ? "primary" : null, onclick: onClick }, text);
  }
  function stat(label, value, extra) {
    return h("span", null, label + " ", h("b", null, String(value)), extra ? " " + extra : null);
  }
  function sub(text) { return h("div", { class: "vl-sub" }, text); }
  function miniTable(head, rows, cls) {
    return h("div", { class: "tbl-wrap" }, h("table", { class: "vl-mini" + (cls ? " " + cls : "") },
      h("thead", null, h("tr", null, head.map(function (x) { return h("th", null, x); }))),
      h("tbody", null, rows.map(function (r) {
        return h("tr", r.cls ? { class: r.cls } : null, (r.cells || r).map(function (c) {
          return c && c.td ? h("td", c.attrs || null, c.td) : h("td", null, c);
        }));
      }))));
  }
  function errorBox(err) { return h("div", { class: "msg-bad" }, "계산 실패: " + (err && err.message || err)); }

  /* cycle × slot table. Solid chip = issue in that slot; ghost chip = later cycles of occupancy. */
  function schedTable(ops, machine, starts, length, extraCols) {
    var C = core();
    var cols = ["LD", "MUL", "ADD", "ST"].concat(extraCols || []);
    var cells = {};
    ops.forEach(function (op) {
      if (!has(starts, op.id) || typeof starts[op.id] !== "number" || !isFinite(starts[op.id])) return;
      var s = starts[op.id], primary = machine.specs[op.opcode].uses[0].resource;
      C.reservations(op, machine).forEach(function (r) {
        if (cols.indexOf(r[0]) < 0) return;
        var t = s + r[1];
        if (t < 0 || t >= length) return;
        var solid = r[1] === 0 && (r[0] === primary || (extraCols || []).indexOf(r[0]) >= 0);
        var k = t + "|" + r[0];
        (cells[k] = cells[k] || []).push(chip(op.id, op.opcode, solid ? null : "vl-ghost"));
      });
    });
    var body = [];
    for (var t = 0; t < length; t++) {
      var row = [h("td", { class: "c" }, String(t))], any = false;
      cols.forEach(function (c) {
        var list = cells[t + "|" + c] || [];
        if (list.length) any = true;
        var td = h("td", list.length > 1 ? { class: "vl-over" } : null);
        list.forEach(function (x, i) { if (i) td.appendChild(document.createTextNode(" ")); td.appendChild(x); });
        row.push(td);
      });
      body.push(h("tr", any ? null : { class: "vl-nop" }, row));
    }
    return h("div", { class: "tbl-wrap vl-scroll" }, h("table", { class: "sched" },
      h("thead", null, h("tr", null, h("th", null, "cycle"), cols.map(function (c) { return h("th", null, c); }))),
      h("tbody", null, body)));
  }

  function svgText(x, y, str, style, anchor) {
    return h("text", { x: x, y: y, "text-anchor": anchor || "start", style: "font-size:12px;" + (style || "fill:var(--ink-2)") }, str);
  }
  function cycleAxis(svg, lw, top, cw, length, bottom) {
    var step = length > 40 ? 5 : length > 20 ? 2 : 1;
    for (var t = 0; t <= length; t++) {
      var x = lw + t * cw;
      svg.appendChild(h("line", { x1: x, x2: x, y1: top - 3, y2: bottom,
        style: "stroke:var(--line);stroke-width:" + (t % 5 === 0 ? 1 : 0.5) }));
      if (t < length && t % step === 0) svg.appendChild(svgText(x + cw / 2, top - 7, String(t), "fill:var(--ink-3)", "middle"));
    }
  }

  /* issue-to-writeback bars with a thin occupancy band per op */
  function barsSvg(ops, machine, starts, length) {
    var cw = length > 60 ? 12 : 22, rh = 18, lw = 48, top = 20;
    var W = lw + length * cw + 10, H = top + ops.length * rh + 6;
    var svg = h("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, role: "img",
      "aria-label": "연산별 발행에서 기록까지의 막대와 자원 점유" });
    cycleAxis(svg, lw, top, cw, length, H - 4);
    ops.forEach(function (op, i) {
      var y = top + i * rh, s = starts[op.id], sp = machine.specs[op.opcode], col = cssVar(OPCOLOR[op.opcode]);
      svg.appendChild(svgText(lw - 6, y + rh - 5, op.id, null, "end"));
      sp.uses.forEach(function (u) {
        svg.appendChild(h("rect", { x: lw + (s + u.offset) * cw, y: y + rh - 4, width: u.duration * cw, height: 3,
          style: "fill:" + col + ";fill-opacity:.45" }));
      });
      svg.appendChild(h("rect", { x: lw + s * cw + 1, y: y + 3, width: Math.max(1, sp.latency * cw - 2), height: rh - 9, rx: 3,
        style: "fill:" + col },
        h("title", null, op.id + " (" + op.opcode + "): 발행(issue) " + s + " → 기록(writeback) " + (s + sp.latency) + ", " +
          sp.uses.map(function (u) { return u.resource + " 점유 " + u.duration; }).join(", "))));
    });
    return svg;
  }

  function legend(items) {
    return h("div", { class: "vl-legend" }, items.map(function (it) {
      return h("span", null, h("span", { class: "vl-sw " + (it[2] || ""), style: it[0] ? "background:" + it[0] : null }), it[1]);
    }));
  }

  /* ============================================================ regions (ch. 8) */
  var REGION_VARIANTS = [["blocks", "블록 단위"], ["superblock", "superblock, 이름 바꾸기"],
    ["superblock-norename", "superblock, 이름 그대로"], ["ifconv", "if-conversion, 술어를 발행 때 읽음"],
    ["ifconv-write", "if-conversion, 술어를 쓸 때 읽음"], ["promote", "predicate promotion"]];
  var REGION_COLS = ["LD", "MUL", "ADD", "ST", "BR"];
  var REGION_UNIT = { load: "LD", mul: "MUL", add: "ADD", cmp: "ADD", store: "ST", br: "BR" };
  function regionOpText(op) {
    var a = op.src.map(String), g = op.pred ? "(" + (op.pred.neg ? "!" : "") + op.pred.reg + ") " : "";
    switch (op.opcode) {
      case "load": return g + op.dst + " = " + op.array + "[" + op.index + "]";
      case "store": return g + op.array + "[" + op.index + "] = " + a[0];
      case "add": return g + op.dst + " = " + a[0] + " + " + a[1];
      case "mul": return g + op.dst + " = " + a[0] + " · " + a[1];
      case "cmp": return g + op.dst + " = " + a[0] + " > " + a[1];
      case "br": return "br " + (op.neg ? "!" : "") + a[0] + " → " + op.target;
      default: return g + op.id;
    }
  }
  VL.register("regions", function (el, o) {
    var C = core();
    var variants = REGION_VARIANTS.map(function (v) { return v[0]; });
    var st = { variant: variants.indexOf(o.variant) >= 0 ? o.variant : "blocks", hot: intOpt(o.hot, 90, 0, 100) };
    st.run = intOpt(o.run, st.hot, 0, 100);
    var f = frame(el, "조건 루프의 영역 스케줄", "val = x[i]; k = i + 1; if (val > 0) res = val·a; else res = val + b; y[i] = res · 예제 기계 + BR slot, EQ");
    function set(k) { return function (v) { st[k] = v; render(); }; }
    f.controls.appendChild(selectField("방식", REGION_VARIANTS, st.variant, set("variant")));
    f.controls.appendChild(numField("컴파일 프로파일: B1 쪽 %", st.hot, 0, 100, set("hot")));
    f.controls.appendChild(numField("실행 프로파일: B1 쪽 %", st.run, 0, 100, set("run")));
    function codeTable(B, base) {
      var rows = B.cycles.map(function (ops, c) {
        var cells = REGION_COLS.map(function () { return []; });
        ops.forEach(function (op) {
          var i = REGION_COLS.indexOf(REGION_UNIT[op.opcode]);
          if (i >= 0) cells[i].push(h("span", { class: "op " + (OPCLASS[op.opcode === "cmp" ? "add" : op.opcode] || "") }, regionOpText(op)));
        });
        return [String(base + c)].concat(cells.map(function (l) { return l.length ? { td: l } : ""; }));
      });
      return miniTable(["cycle"].concat(REGION_COLS), rows, "sched");
    }
    function render() {
      clear(f.stats); clear(f.out); clear(f.note);
      try {
        var m = C.regionMachine(), cfg = C.condLoop({ hot: st.hot }), run = C.condLoop({ hot: st.run }), code, trace = null;
        if (st.variant === "blocks") code = C.scheduleBlocks(cfg, m);
        else if (st.variant === "superblock" || st.variant === "superblock-norename") {
          trace = C.selectTraces(cfg).traces[0];
          code = C.scheduleSuperblock(cfg, m, trace, { rename: st.variant === "superblock" });
        } else if (st.variant === "ifconv") code = C.scheduleIfConverted(cfg, m, {});
        else if (st.variant === "ifconv-write") code = C.scheduleIfConverted(cfg, m, { predRead: "write" });
        else code = C.scheduleIfConverted(cfg, m, { promote: true });
        var r = C.regionPaths(cfg, code, m, C.condLoopInputs(), { profileCfg: run });
        r.paths.forEach(function (p) { f.stats.appendChild(stat(p.path.join("→"), p.cycles, "cycle")); });
        f.stats.appendChild(stat("기대 cycle T̄", r.expected));
        f.stats.appendChild(stat("연산 수", C.codeSize(code)));
        if (trace) f.stats.appendChild(stat("trace", trace.join("→")));
        var names = Object.keys(code.blocks), brStart = code.blocks.SB ? code.starts.SB : null;
        names.forEach(function (b) {
          var B = code.blocks[b], base = 0, head = b;
          if (b === "SB") head = "superblock " + trace.join("·");
          else if (brStart && b !== "SB") {
            Object.keys(brStart).forEach(function (id) {
              code.blocks.SB.cycles[brStart[id]].forEach(function (op) { if (op.opcode === "br" && op.target === b) base = brStart[id] + 1; });
            });
            head = "출구 블록 " + b + " (분기 다음 cycle부터)";
          } else if (st.variant === "blocks") head = "블록 " + b + " (길이 " + B.length + ", 블록 안의 cycle)";
          else head = "if-conversion한 본체";
          f.out.appendChild(sub(head));
          f.out.appendChild(h("div", { class: "vl-scroll" }, codeTable(B, base)));
        });
        f.out.appendChild(sub("경로별 실행 결과 (참조 실행과 비교)"));
        f.out.appendChild(miniTable(["경로", "실행한 코드", "cycle", "y[i] 참조", "y[i] 실행", "판정"], r.paths.map(function (p) {
          var bad = p.conflicts.map(function (c) { return "cycle " + c.cycle + "에 " + c.location + "로 두 결과(" + c.ops.join(", ") + ")"; });
          return [p.path.join("→"), p.scheduledPath.join(" → "), String(p.cycles), String(p.reference.mem.y[0]),
            p.observed.mem.y[0] === null ? "정의되지 않음" : String(p.observed.mem.y[0]), p.ok ? "같음" : "다름: " + (bad.join("; ") || "관찰 결과가 다름")];
        })));
        if (st.variant === "superblock-norename")
          f.note.textContent = "분기 위로 올린 연산이 원래 목적지에 쓰면, 그 쓰기는 출구 블록의 시간축 위에 떨어집니다. 성질 8.4의 (S2)를 확인해 보십시오.";
        else if (st.run !== st.hot)
          f.note.textContent = "코드는 컴파일 프로파일로 만들고, 기대 cycle은 실행 프로파일의 분기 확률로 계산합니다.";
      } catch (err) { f.out.appendChild(errorBox(err)); }
    }
    render();
  });

  /* ============================================================ axpy */
  VL.register("axpy", function (el, o) {
    var C = core();
    var st = {
      n: intOpt(o.n, 8, 0, 32), ldlat: intOpt(o.ldlat, 2, 1, 8), mullat: intOpt(o.mullat, 3, 1, 8),
      mulocc: intOpt(o.mulocc, 1, 1, 8), shared: flag(o.shared),
      algo: o.algo === "serial" ? "serial" : "list", view: o.view === "bars" ? "bars" : "bundle"
    };
    var f = frame(el, "상수 곱-덧셈 스케줄", "y[i] = 3·x[i] + 7 · slot LD/MUL/ADD/ST 각 1");
    function set(k) { return function (v) { st[k] = v; render(); }; }
    f.controls.appendChild(numField("N", st.n, 0, 32, set("n")));
    f.controls.appendChild(numField("LD latency", st.ldlat, 1, 8, set("ldlat")));
    f.controls.appendChild(numField("MUL latency", st.mullat, 1, 8, set("mullat")));
    f.controls.appendChild(numField("MUL 점유", st.mulocc, 1, 8, set("mulocc")));
    f.controls.appendChild(checkField("x·y 같은 bank", st.shared, set("shared")));
    f.controls.appendChild(selectField("알고리즘", [["list", "list"], ["serial", "serial"]], st.algo, set("algo")));
    f.controls.appendChild(selectField("보기", [["bundle", "bundle 표"], ["bars", "발행→기록 막대"]], st.view, set("view")));

    function render() {
      clear(f.stats); clear(f.out); clear(f.note);
      try {
        var m = C.tinyMachine({ shared: st.shared, mulInterval: st.mulocc, ldLat: st.ldlat, mulLat: st.mullat });
        var p = C.axpy(st.n), e = C.dependencies(p, m);
        var list = C.listSchedule(p.ops, e, m), serial = C.serialSchedule(p, m);
        var s = st.algo === "serial" ? serial : list;
        var ms = C.makespan(p.ops, m, s), msSerial = C.makespan(p.ops, m, serial), msList = C.makespan(p.ops, m, list);
        f.stats.appendChild(stat("makespan", ms, "cycle"));
        if (st.algo === "list") f.stats.appendChild(stat("serial 대비", ms ? (msSerial / ms).toFixed(2) + "×" : "—", "(serial " + msSerial + ")"));
        else f.stats.appendChild(stat("list", msList, "cycle (" + (msList ? (msSerial / msList).toFixed(2) : "—") + "× 빠름)"));
        f.stats.appendChild(stat("slot 사용률", pct(p.ops.length, ms * m.issueWidth), "(" + p.ops.length + "/" + ms * m.issueWidth + ")"));
        if (st.shared) {
          var m2 = C.tinyMachine({ shared: false, mulInterval: st.mulocc, ldLat: st.ldlat, mulLat: st.mullat });
          var sep = st.algo === "serial" ? C.serialSchedule(p, m2) : C.compileProgram(p, m2);
          f.stats.appendChild(stat("bank 분리 시", C.makespan(p.ops, m2, sep), "cycle"));
        }
        if (!p.ops.length) { f.out.appendChild(h("p", null, "N = 0: op가 없습니다.")); return; }
        if (st.view === "bars") {
          f.out.appendChild(legend([[cssVar("--c-ld"), "load"], [cssVar("--c-mul"), "mul"], [cssVar("--c-add"), "add"], [cssVar("--c-st"), "store"],
            [null, "굵은 막대 = 발행→기록(지연), 아래 얇은 띠 = 자원 점유", "vl-sw-none"]]));
          f.out.appendChild(h("div", { class: "vl-scroll" }, barsSvg(p.ops, m, s, ms)));
        } else {
          f.out.appendChild(schedTable(p.ops, m, s, ms, st.shared ? ["bank0"] : null));
        }
        var notes = [];
        if (st.mulocc > 1) notes.push(st.view === "bars"
          ? "MUL의 얇은 띠가 latency 막대와 다른 길이로 MUL 유닛 점유를 보여 줍니다."
          : "테두리만 있는 칩은 앞 cycle에 발행된 MUL이 아직 MUL 유닛을 점유 중인 cycle입니다.");
        if (st.shared) notes.push("x·y가 bank0 한 포트를 나눠 쓰므로 load와 store가 같은 cycle에 들어갈 수 없습니다" +
          (st.view === "bars" ? "." : "(bank0 열)."));
        if (notes.length) f.note.textContent = notes.join(" ");
      } catch (err) { f.out.appendChild(errorBox(err)); }
    }
    render();
  });

  /* ============================================================ greedy */
  VL.register("greedy", function (el, o) {
    var C = core();
    var m = C.tinyMachine(), p = C.greedyTrap(), e = C.dependencies(p, m);
    var byId = {};
    p.ops.forEach(function (op) { byId[op.id] = op; });
    var trace = [];
    var listStarts = C.listSchedule(p.ops, e, m, trace);
    var hts = C.heights(p.ops, e, m);
    var TABS = [["list", "list 단계 실행"], ["manual", "직접 배치"], ["exact", "완전 탐색"]];
    var st = {
      tab: (o.tab === "manual" || o.tab === "exact") ? o.tab : "list",
      step: 0, manual: {}, budget: intOpt(o.budget, 100000, 0, 10000000)
    };
    p.ops.forEach(function (op) { st.manual[op.id] = listStarts[op.id]; });

    var f = frame(el, "greedy-trap", "copy 3 · mul 3 · store 3, slot당 1개");
    var tabs = h("div", { class: "vl-tabs", role: "tablist" });
    el.insertBefore(tabs, f.controls);
    function renderTabs() {
      clear(tabs);
      TABS.forEach(function (t) {
        tabs.appendChild(h("button", { type: "button", role: "tab", "aria-selected": t[0] === st.tab ? "true" : "false",
          onclick: function () { st.tab = t[0]; render(); } }, t[1]));
      });
    }
    function c(id) { return chip(id, byId[id].opcode); }

    function renderList() {
      var done = st.step >= trace.length;
      f.controls.appendChild(button("한 cycle 진행", function () { st.step = Math.min(trace.length, st.step + 1); render(); }, true));
      f.controls.lastChild.disabled = done;
      f.controls.appendChild(button("끝까지", function () { st.step = trace.length; render(); }));
      f.controls.lastChild.disabled = done;
      f.controls.appendChild(button("처음으로", function () { st.step = 0; render(); }));
      var partial = {}, placed = 0;
      trace.slice(0, st.step).forEach(function (s) { s.placed.forEach(function (id) { partial[id] = s.t; placed++; }); });
      f.stats.appendChild(stat("cycle", st.step ? "t = " + (st.step - 1) : "시작 전"));
      f.stats.appendChild(stat("배치", placed + "/" + p.ops.length));
      if (done) f.stats.appendChild(stat("makespan", C.makespan(p.ops, m, listStarts), "cycle"));
      var rows = trace.slice(0, st.step).map(function (s, i) {
        var ready = h("span", { class: "vl-chips" }, s.ready.length ? s.ready.map(function (r) {
          return h("span", { class: "vl-ready" + (r.placed ? "" : " vl-blocked") }, c(r.id), " h" + r.h,
            r.placed ? " ✓" : " ✗ " + r.conflict.resource + " 사용 중");
        }) : "—");
        var waiting = s.waiting.length ? s.waiting.map(function (w) { return w.id + "→" + w.readyAt; }).join(", ") : "—";
        return { cls: i === st.step - 1 ? "vl-current" : null,
          cells: [String(s.t), { td: ready }, { td: h("span", { class: "vl-chips" }, s.placed.length ? s.placed.map(c) : "—") }, waiting] };
      });
      if (rows.length) f.out.appendChild(miniTable(["t", "ready (h 순)", "배치", "operand 대기 (id→가능 cycle)"], rows, "vl-trace"));
      else f.out.appendChild(h("p", null, "[한 cycle 진행]을 누르면 cycle 0의 ready 집합부터 봅니다. 처음 ready: ",
        h("span", { class: "vl-chips" }, trace[0].ready.map(function (r) { return h("span", null, c(r.id), " h" + r.h); }))));
      if (st.step) {
        f.out.appendChild(sub("지금까지의 bundle"));
        f.out.appendChild(schedTable(p.ops, m, partial, st.step));
      }
      f.note.textContent = "h는 height(끝까지 남은 최장 latency, extent 포함). 매 cycle ready op를 h 큰 순서(같으면 위상 순서)로 보고 slot이 비면 배치합니다.";
    }

    function renderManual() {
      f.controls.appendChild(button("list 결과로", function () {
        p.ops.forEach(function (op) { st.manual[op.id] = listStarts[op.id]; });
        render();
      }));
      var inputs = h("div", { class: "vl-inputs" });
      var result = h("div");
      p.ops.forEach(function (op) {
        var inp = h("input", { type: "number", min: 0, max: 40, step: 1, value: st.manual[op.id] == null ? "" : st.manual[op.id],
          "aria-label": op.id + " 시작 cycle" });
        inp.addEventListener("input", function () {
          // keep whatever was typed; validate() reports non-integers and negatives
          st.manual[op.id] = inp.value.trim() === "" ? null : Number(inp.value);
          renderResult();
        });
        inputs.appendChild(h("label", null, chip(op.id, op.opcode), h("small", null, op.opcode), inp));
      });
      f.out.appendChild(inputs);
      f.out.appendChild(result);
      function renderResult() {
        clear(f.stats); clear(result);
        var starts = {};
        p.ops.forEach(function (op) { if (st.manual[op.id] != null) starts[op.id] = st.manual[op.id]; });
        var bad = C.validate(p.ops, e, m, starts);
        var okStarts = p.ops.every(function (op) { var v = starts[op.id]; return typeof v === "number" && v >= 0 && v <= 40 && Math.floor(v) === v; });
        var ms = okStarts ? C.makespan(p.ops, m, starts) : null;
        f.stats.appendChild(stat("makespan", ms == null ? "—" : ms, "cycle"));
        f.stats.appendChild(stat("위반", bad.length));
        result.appendChild(bad.length
          ? h("ul", { class: "vl-viol" }, bad.map(function (b) { return h("li", null, b); }))
          : h("p", { class: "msg-ok" }, "위반 없음 · makespan " + ms + " cycle" + (ms === 7 ? " (최적)" : "")));
        if (okStarts) result.appendChild(schedTable(p.ops, m, starts, Math.max(ms, 1)));
      }
      renderResult();
      f.note.textContent = "최적은 7 cycle입니다. 의존 간격(copy 1, mul 3)과 slot 충돌을 모두 피하면서 7을 만들어 보세요.";
    }

    function renderExact() {
      f.controls.appendChild(numField("탐색 예산", st.budget, 0, 10000000, function (v) { st.budget = v; render(); }));
      var r = C.exactSchedule(p.ops, e, m, st.budget);
      f.stats.appendChild(stat("하한", r.lowerBound, "= max(자원 " + r.resourceBound + ", critical path " + r.criticalPath + ")"));
      f.stats.appendChild(stat("list 상한", C.makespan(p.ops, m, r.incumbent)));
      f.stats.appendChild(h("span", null, "상태 ", h("b", { class: r.status === "optimal" ? "msg-ok" : "msg-bad" }, r.status)));
      f.stats.appendChild(stat("lower", r.lower));
      f.stats.appendChild(stat("upper", r.upper));
      f.stats.appendChild(stat("노드", r.nodes));
      var label = { infeasible: "불가능", found: "발견", budget_exhausted: "예산 소진" };
      if (r.horizons.length) f.out.appendChild(miniTable(["완료 시간 한도", "결과", "노드"], r.horizons.map(function (x) {
        return [String(x.horizon), { td: h("span", { class: x.result === "found" ? "msg-ok" : x.result === "infeasible" ? null : "msg-bad" }, label[x.result]) }, String(x.nodes)];
      })));
      f.out.appendChild(sub(r.status === "optimal" ? "최적 스케줄 (makespan " + C.makespan(p.ops, m, r.starts) + ")" :
        "예산 소진: list 결과를 그대로 돌려줌 (makespan " + C.makespan(p.ops, m, r.starts) + ")"));
      f.out.appendChild(schedTable(p.ops, m, r.starts, C.makespan(p.ops, m, r.starts)));
      f.note.textContent = "완료 시간 한도 H마다 위상 순서로 연산을 배치합니다. 부분 배정에서 발행 cycle 후보를 하나 시험할 때마다 노드 하나를 셉니다.";
    }

    function render() {
      renderTabs();
      clear(f.controls); clear(f.stats); clear(f.out); clear(f.note);
      try {
        if (st.tab === "list") renderList();
        else if (st.tab === "manual") renderManual();
        else renderExact();
      } catch (err) { f.out.appendChild(errorBox(err)); }
    }
    render();
  });

  /* ============================================================ modulo */
  VL.register("modulo", function (el, o) {
    var C = core();
    var KOPTS = [["axpy", "상수 곱-덧셈"], ["axpy-shared", "상수 곱-덧셈 (x·y 같은 bank)"], ["axpy-mul3", "상수 곱-덧셈 (MUL 점유 3)"],
                 ["recurrence", "recurrence"], ["dot", "dot (s += x·y)"]];
    // data-kernels="loops" switches to chapter 9's list (C.loopKernel); without it the list above is used.
    var LOOPS = o.kernels === "loops";
    if (LOOPS) KOPTS = C.loopKernelLabels;
    var st = {
      kernel: LOOPS ? (C.LOOP_KERNELS.indexOf(o.kernel) >= 0 ? o.kernel : "axpy-alias")
                    : (C.KERNELS.indexOf(o.kernel) >= 0 ? o.kernel : "axpy"),
      maxStages: intOpt(o.maxstages, 8, 1, 16), maxII: intOpt(o.maxii, 12, 1, 24),
      budget: intOpt(o.budget, 200000, 0, 10000000), iters: intOpt(o.iters, 6, 1, 16),
      contract: contractOpt(o.contract)
    };
    var f = frame(el, "Modulo scheduling", "s(v) + k·II에 반복 k의 op v를 발행");
    function set(k) { return function (v) { st[k] = v; render(); }; }
    f.controls.appendChild(selectField("kernel", KOPTS, st.kernel, set("kernel")));
    f.controls.appendChild(numField("stage 상한", st.maxStages, 1, 16, set("maxStages")));
    f.controls.appendChild(numField("II 상한", st.maxII, 1, 24, set("maxII")));
    f.controls.appendChild(numField("탐색 예산", st.budget, 0, 10000000, set("budget")));
    f.controls.appendChild(numField("펼칠 반복", st.iters, 1, 16, set("iters")));
    f.controls.appendChild(selectField("수명 계약", CONTRACT_OPTS, st.contract, set("contract")));

    function render() {
      clear(f.stats); clear(f.out); clear(f.note);
      try {
        var K = LOOPS ? C.loopKernel(st.kernel) : C.moduloKernel(st.kernel), loop = K.loop, mach = K.machine;
        var byId = {};
        loop.ops.forEach(function (op) { byId[op.id] = op; });
        var c = function (id, extra) { return chip(id, byId[id].opcode, extra); };
        var r = C.moduloSchedule(loop, mach, { maxII: st.maxII, maxStages: st.maxStages, budget: st.budget });
        f.stats.appendChild(stat("ResMII", r.resMII));
        f.stats.appendChild(stat("RecMII", r.recMII));
        f.stats.appendChild(stat("MII", r.mii));
        f.stats.appendChild(h("span", null, "상태 ", h("b", { class: r.status === "found" ? "msg-ok" : "msg-bad" }, r.status)));
        f.stats.appendChild(stat("II", r.ii == null ? "—" : r.ii));
        f.stats.appendChild(stat("nodes", r.nodes));
        f.stats.appendChild(stat("rate-optimal", r.rateOptimal ? "예" : "아니오"));

        f.out.appendChild(h("p", { class: "vl-edges" }, "의존성: ", loop.edges.map(function (x, i) {
          return [i ? ", " : "", x.src + "→" + x.dst + " (ℓ " + x.latency + (x.distance ? ", d " + x.distance : "") + ")"];
        })));

        f.out.appendChild(sub("ResMII = 자원별 ⌈수요/용량⌉의 최댓값"));
        var tie = r.demand.every(function (d) { return d.bound === r.resMII; });
        f.out.appendChild(miniTable(["자원", "수요", "용량", "⌈수요/용량⌉"], r.demand.map(function (d) {
          return { cls: d.bound === r.resMII && !tie ? "vl-hot" : null,
            cells: [d.resource, String(d.demand), String(d.capacity), String(d.bound)] };
        })));
        f.out.appendChild(sub("시도한 II (탐색 창 s(v) ∈ [0, stage 상한·II − 1])"));
        f.out.appendChild(miniTable(["II", "창 상한", "nodes", "결과"], r.tries.map(function (t) {
          return [String(t.ii), String(t.window), String(t.nodes), t.result === "found" ? "found" : t.result === "none" ? "창 안에 해 없음" : "budget_exhausted"];
        })));

        if (r.status !== "found") {
          f.out.appendChild(h("p", { class: "msg-bad" }, r.status === "budget_exhausted"
            ? "탐색 예산 " + st.budget + " nodes를 다 썼습니다. 해가 없다는 뜻이 아닙니다."
            : "II ≤ " + st.maxII + ", stage ≤ " + st.maxStages + " 창 안에서 해를 찾지 못했습니다. 창 밖에 해가 있을 수 있습니다."));
          f.note.textContent = "no_solution_in_window와 budget_exhausted는 '불가능'의 증명이 아닙니다.";
          return;
        }
        var ii = r.ii, s = r.starts;
        f.out.appendChild(sub("s(v)와 stage"));
        f.out.appendChild(miniTable(["op", "s(v)", "stage ⌊s/II⌋", "s mod II"], loop.ops.map(function (op) {
          return [{ td: c(op.id) }, String(s[op.id]), String(Math.floor(s[op.id] / ii)), String(s[op.id] % ii)];
        })));

        f.out.appendChild(sub("MRT (자원 × residue)"));
        var mrt = C.mrt(loop, mach, s, ii), head = ["자원", "용량"];
        for (var q = 0; q < ii; q++) head.push("r" + q);
        f.out.appendChild(h("div", { class: "tbl-wrap" }, h("table", { class: "sched" },
          h("thead", null, h("tr", null, head.map(function (x) { return h("th", null, x); }))),
          h("tbody", null, mrt.map(function (row) {
            return h("tr", null, h("td", { class: "c" }, row.resource), h("td", { class: "c" }, String(row.capacity)),
              row.cells.map(function (ids) {
                return h("td", null, ids.map(function (id, i) { return [i ? " " : "", c(id)]; }));
              }));
          })))));

        var u = C.unrolled(loop, s, ii, st.iters);
        f.out.appendChild(sub("펼친 실행표 (반복 " + st.iters + "개, stage 수 SC = " + u.stages + ")"));
        f.out.appendChild(legend([[null, "prologue", "vl-pro"], [null, "kernel", "vl-ker"], [null, "epilogue", "vl-epi"]]));
        var uHead = [h("th", null, "cycle"), h("th", null, "구간")];
        for (var k = 0; k < st.iters; k++) uHead.push(h("th", null, "반복 " + k));
        var regionName = { prologue: "prologue", kernel: "kernel", epilogue: "epilogue", overlap: "pro/epi" };
        var regionCls = { prologue: "vl-pro", kernel: "vl-ker", epilogue: "vl-epi", overlap: "vl-pro vl-epi" };
        f.out.appendChild(h("div", { class: "tbl-wrap vl-scroll" }, h("table", { class: "sched vl-unrolled" },
          h("thead", null, h("tr", null, uHead)),
          h("tbody", null, u.rows.map(function (row) {
            return h("tr", { class: regionCls[row.region] }, h("td", { class: "c" }, String(row.t)),
              h("td", { class: "c" }, regionName[row.region]),
              row.cells.map(function (ids) { return h("td", null, ids.map(function (id, i) { return [i ? " " : "", c(id)]; })); }));
          })))));
        if (u.kernelCycles === 0) f.out.appendChild(h("p", { class: "w-note" },
          "반복 수(" + st.iters + ")가 stage 수 − 1(" + (u.stages - 1) + ") 이하라 kernel 구간이 없습니다."));

        var lts = C.moduloLifetimes(loop, mach, s, ii, st.contract);
        var ml = C.maxLive(lts, ii), mve = C.mveFactor(lts, ii);
        f.stats.appendChild(stat("MaxLive", ml.max));
        f.stats.appendChild(stat("MVE 배수", mve));
        f.out.appendChild(sub("값별 lifetime (" + CONTRACT_LABEL[st.contract] + ", 반복 0 기준)"));
        f.out.appendChild(miniTable(["값", "발행", "기록", "마지막 사용", "구간", "길이", "⌈길이/II⌉"], lts.map(function (l) {
          return { cls: l.copies === mve && mve > 1 ? "vl-hot" : null,
            cells: [{ td: c(l.value) }, String(l.issue), String(l.commit), l.lastUse == null ? "—" : String(l.lastUse),
              "[" + l.start + ", " + l.end + ")", String(l.length), String(l.copies)] };
        })));
        f.out.appendChild(h("p", null, "residue별 동시 live 값: ",
          ml.perResidue.map(function (n, i) { return [i ? ", " : "", "r" + i + " = " + n]; }),
          " → ", h("b", null, "MaxLive " + ml.max), " · ", h("b", null, "MVE 배수 " + mve)));
        f.note.textContent = "MaxLive는 반복이 겹친 정상 상태에서 한 cycle에 살아 있는 값 수입니다. 길이 > II인 값은 rotating register가 없으면 kernel을 MVE 배수만큼 펼쳐 이름을 바꿔야 합니다.";
      } catch (err) { f.out.appendChild(errorBox(err)); }
    }
    render();
  });

  /* ============================================================ lifetimes */
  /* ------------------------------------------------------------------ clusters (ch. 10) */
  var CLUSTER_KERNELS = {
    "dot": { label: "내적 (펼치지 않음)", unroll: 1, make: function (C) { return C.dotLoop(); },
             presets: [["one", "모두 0"], ["loads", "load 나누기"]] },
    "dot2": { label: "내적 2회 펼침, 누산기 하나", unroll: 2, make: function (C) { return C.dotUnrolled2(false); },
              presets: [["one", "모두 0"], ["iter", "원소 하나씩"], ["loads", "load 나누기"]] },
    "dot2split": { label: "내적 2회 펼침, 누산기 둘", unroll: 2, make: function (C) { return C.dotUnrolled2(true); },
                   presets: [["one", "모두 0"], ["iter", "원소 하나씩"]] },
    "axpy2": { label: "상수 곱-덧셈 2회 펼침", unroll: 2, make: function (C) { return C.axpyUnrolled2(); },
               presets: [["one", "모두 0"], ["iter", "원소 하나씩"]] }
  };
  var CLUSTER_TRANSFER = [["copy", "이동 연산 (지연 1)"], ["path0", "경로로 읽기 (더하는 지연 0)"], ["path1", "경로로 읽기 (더하는 지연 1)"]];
  function clusterPreset(loop, name) {
    var k = {};
    loop.ops.forEach(function (op) {
      var primed = op.id.indexOf("'") >= 0;
      k[op.id] = name === "iter" ? (primed ? 1 : 0) : name === "loads" ? (op.opcode === "load" && op.array === "y" ? 1 : 0) : 0;
    });
    return k;
  }
  VL.register("clusters", function (el, o) {
    var C = core();
    var st = { kernel: has(CLUSTER_KERNELS, o.kernel) ? o.kernel : "dot",
               transfer: o.transfer === "path0" || o.transfer === "path1" ? o.transfer : "copy" };
    st.kappa = clusterPreset(CLUSTER_KERNELS[st.kernel].make(C), o.assign || "one");
    var f = frame(el, "클러스터 배정", "연산을 클러스터 0·1에 두고 II와 이동 수를 본다");
    var opsBox = h("div", { class: "w-controls" }), presetBox = h("div", { class: "w-controls" });
    function rebuildControls() {
      clear(f.controls); clear(opsBox); clear(presetBox);
      f.controls.appendChild(selectField("loop", Object.keys(CLUSTER_KERNELS).map(function (k) { return [k, CLUSTER_KERNELS[k].label]; }),
        st.kernel, function (v) { st.kernel = v; st.kappa = clusterPreset(CLUSTER_KERNELS[v].make(C), "one"); rebuildControls(); render(); }));
      f.controls.appendChild(selectField("전달 방식", CLUSTER_TRANSFER, st.transfer, function (v) { st.transfer = v; render(); }));
      var loop = CLUSTER_KERNELS[st.kernel].make(C);
      loop.ops.forEach(function (op) {
        opsBox.appendChild(selectField(op.id, [["0", "0"], ["1", "1"]], String(st.kappa[op.id]), function (v) {
          st.kappa[op.id] = parseInt(v, 10); render();
        }));
      });
      presetBox.appendChild(h("span", { class: "vl-radio-label" }, "배정 예"));
      CLUSTER_KERNELS[st.kernel].presets.forEach(function (p) {
        presetBox.appendChild(button(p[1], function () { st.kappa = clusterPreset(loop, p[0]); rebuildControls(); render(); }));
      });
      f.controls.appendChild(opsBox);
      f.controls.appendChild(presetBox);
    }
    function render() {
      clear(f.stats); clear(f.out); clear(f.note);
      try {
        var K = CLUSTER_KERNELS[st.kernel], loop = K.make(C);
        var mach = C.clusterMachine({ pathLat: st.transfer === "path1" ? 1 : 0 });
        var a = C.assignLoop(loop, mach, st.kappa, { transfer: st.transfer === "copy" ? "copy" : "path" });
        var r = C.clusterModulo(a);
        f.stats.appendChild(stat("이동", a.copies ? a.copies + " (copy)" : a.paths ? a.paths + " (경로 읽기)" : "0"));
        f.stats.appendChild(stat("ResMII", r.resMII));
        f.stats.appendChild(stat("RecMII", r.recMII));
        f.stats.appendChild(stat("II", r.ii == null ? "—" : r.ii));
        f.stats.appendChild(stat("원소당 cycle", r.ii == null ? "—" : String(r.ii / K.unroll)));
        if (r.status !== "found") f.stats.appendChild(h("span", { class: "msg-bad" }, r.status));
        if (r.operands.length) f.out.appendChild(h("p", { class: "msg-bad" },
          "피연산자 위치 (P) 위반이라 어떤 II로도 합법 스케줄이 없습니다: " + r.operands.join("; ")));
        f.out.appendChild(sub("배정된 그래프의 edge ⟨지연, 거리⟩"));
        f.out.appendChild(h("p", { class: "vl-edges" }, a.loop.edges.map(function (e, i) {
          return [i ? ", " : "", e.src + "→" + e.dst + " ⟨" + e.latency + ", " + (e.distance || 0) + "⟩" + (e.via ? " (" + (e.via === "copy" ? "copy" : "경로") + ")" : "")];
        })));
        f.out.appendChild(sub("자원 수요 (반복 하나): ResMII = 자원별 ⌈수요/용량⌉의 최댓값"));
        var tie = r.demand.every(function (d) { return d.bound === r.resMII; });
        f.out.appendChild(miniTable(["자원", "수요", "용량", "⌈수요/용량⌉"], r.demand.map(function (d) {
          return { cls: d.bound === r.resMII && !tie ? "vl-hot" : null,
                   cells: [d.resource, String(d.demand), String(d.capacity), String(d.bound)] };
        })));
        if (r.starts) {
          f.out.appendChild(sub("modulo 스케줄 s(v)"));
          f.out.appendChild(miniTable(["연산", "클러스터", "s(v)", "행 s(v) mod II"], a.loop.ops.map(function (op) {
            return [chip(op.id, op.base), op.base === "copy" ? op.from + " → " + op.cluster : String(op.cluster),
                    String(r.starts[op.id]), String(r.starts[op.id] % r.ii)];
          })));
          var bad = C.clusterLegal(a, r.starts, r.ii);
          f.out.appendChild(h("p", { class: bad.length ? "msg-bad" : "msg-ok" },
            bad.length ? "합법성 위반: " + bad.join("; ") : "검사: (D_II), (R_II), 피연산자 위치 모두 통과"));
        }
        f.note.textContent = "공유 자원은 issue(8)와 bank0·bank1(포트 1)입니다. 유닛은 클러스터마다 LD·MUL·ADD·ST 하나씩이고, 경로 X0>1·X1>0(본문의 x0→1, x1→0)은 cycle당 하나를 옮깁니다. 경로 읽기는 연산 하나가 피연산자 하나만 받습니다. 프라임은 Lx'처럼 적습니다.";
      } catch (err) { f.out.appendChild(errorBox(err)); }
    }
    rebuildControls();
    render();
  });

  VL.register("lifetimes", function (el, o) {
    var C = core();
    var st = { n: intOpt(o.n, 8, 1, 24), contract: contractOpt(o.contract), regs: intOpt(o.regs, 9, 0, 64) };
    var f = frame(el, "값의 수명과 레지스터", "상수 곱-덧셈 list 스케줄");
    function set(k) { return function (v) { st[k] = v; render(); }; }
    f.controls.appendChild(numField("N", st.n, 1, 24, set("n")));
    f.controls.appendChild(radioGroup("수명 계약", CONTRACT_OPTS, st.contract, set("contract")));
    f.controls.appendChild(numField("레지스터 수", st.regs, 0, 64, set("regs")));

    function render() {
      clear(f.stats); clear(f.out); clear(f.note);
      try {
        var m = C.tinyMachine(), p = C.axpy(st.n), s = C.compileProgram(p, m), ms = C.makespan(p.ops, m, s);
        var iv = C.liveIntervals(p, m, s, st.contract), peak = C.peakPressure(iv), counts = C.liveCounts(iv, ms);
        var al = C.allocate(iv, st.regs);
        f.stats.appendChild(stat("makespan", ms, "cycle"));
        f.stats.appendChild(stat("최대 압력", peak));
        f.stats.appendChild(stat("레지스터", st.regs, "개"));
        f.stats.appendChild(al.ok
          ? h("span", { class: "msg-ok" }, "할당 성공 (" + al.used + "개 사용)")
          : h("span", { class: "msg-bad" }, "할당 실패: cycle " + al.cycle + "에서 " + al.need + "개 필요"));
        f.out.appendChild(lifetimeSvg(p, m, iv, counts, ms, peak, al));
        f.note.textContent = CONTRACT_NOTE[st.contract] +
          (st.contract === "issue" ? "" : " 점선 = 발행부터 레지스터를 잡기 전까지.");
      } catch (err) { f.out.appendChild(errorBox(err)); }
    }

    function lifetimeSvg(p, m, iv, counts, ms, peak, al) {
      var cw = 26, rh = 18, lw = 44, top = 20, n = iv.length;
      var W = lw + ms * cw + 10, countsY = top + n * rh + 6, H = countsY + 26;
      var svg = h("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, role: "img", "aria-label": "값별 수명 막대와 cycle별 live 수" });
      if (!al.ok) svg.appendChild(h("rect", { x: lw + al.cycle * cw, y: top - 4, width: cw, height: H - top + 2,
        style: "fill:var(--bad);fill-opacity:.12" }));
      cycleAxis(svg, lw, top, cw, ms, countsY);
      iv.forEach(function (l, i) {
        var y = top + i * rh;
        var col = al.ok ? cssVar(REGCOLOR[al.assignment[l.value] % REGCOLOR.length]) : cssVar(OPCOLOR[l.opcode]);
        svg.appendChild(svgText(lw - 6, y + rh - 5, l.value, null, "end"));
        if (l.start > l.issue) {
          svg.appendChild(h("line", { x1: lw + l.issue * cw + 2, x2: lw + l.start * cw, y1: y + rh / 2, y2: y + rh / 2,
            style: "stroke:var(--ink-3);stroke-width:1;stroke-dasharray:2 3" }));
        }
        svg.appendChild(h("rect", { x: lw + l.start * cw + 1, y: y + 2, width: (l.end - l.start) * cw - 2, height: rh - 5, rx: 3,
          style: "fill:" + col + ";fill-opacity:.3;stroke:" + col + ";stroke-width:1.5" },
          h("title", null, l.value + ": [" + l.start + ", " + l.end + ")" + (al.ok ? " → r" + al.assignment[l.value] : ""))));
        if (al.ok) svg.appendChild(svgText(lw + l.start * cw + 4, y + rh - 5, "r" + al.assignment[l.value], "fill:var(--ink)"));
      });
      svg.appendChild(svgText(lw - 6, countsY + 16, "live", "fill:var(--ink-3)", "end"));
      counts.forEach(function (n2, t) {
        var hot = n2 === peak;
        if (hot) svg.appendChild(h("rect", { x: lw + t * cw + 1, y: countsY + 2, width: cw - 2, height: 20, rx: 3,
          style: "fill:none;stroke:var(--c-hl);stroke-width:2" }));
        svg.appendChild(svgText(lw + t * cw + cw / 2, countsY + 16, String(n2), hot ? "fill:var(--ink);font-weight:700" : "fill:var(--ink-2)", "middle"));
      });
      return h("div", { class: "vl-hscroll" }, svg);
    }
    render();
  });

  /* ============================================================ encoding */
  VL.register("encoding", function (el, o) {
    var C = core();
    var slots = (typeof o.slots === "string" && o.slots.trim() ? o.slots : C.ENCODING_SLOTS.join(","))
      .split(",").map(function (x) { return x.trim(); }).filter(Boolean);
    function demo() {
      return C.encodingDemo().map(function (row) {
        return slots.map(function (_, j) { return j < row.length ? row[j] : ""; });
      });
    }
    function emptyRow() { return slots.map(function () { return ""; }); }
    var st = {
      grid: o.preset === "empty" ? [emptyRow()] : demo(),
      tplText: C.encodingTemplatesDefault(slots).map(function (t) { return t.join("+"); }).join("\n")
    };
    var f = frame(el, "명령 인코딩과 IMEM", "칸 = slot 하나 폭의 word");
    f.controls.appendChild(button("cycle 추가", function () { if (st.grid.length < 16) st.grid.push(emptyRow()); build(); }));
    f.controls.appendChild(button("마지막 cycle 삭제", function () { if (st.grid.length > 1) st.grid.pop(); build(); }));
    f.controls.appendChild(button("demo로", function () { st.grid = demo(); build(); }));
    f.controls.appendChild(button("모두 비우기", function () { st.grid = st.grid.map(emptyRow); build(); }));

    var gridBox = h("div", { class: "vl-enc" });
    var tpl = h("textarea", { class: "vl-tpl", rows: 4, spellcheck: "false", "aria-label": "허용 template" });
    tpl.value = st.tplText;
    tpl.addEventListener("input", function () { st.tplText = tpl.value; compute(); });
    var results = h("div");
    f.out.appendChild(gridBox);
    f.out.appendChild(h("label", { class: "vl-tpl-label" }, "허용 template (한 줄에 하나, slot은 +로 연결)"));
    f.out.appendChild(tpl);
    f.out.appendChild(results);

    function build() {
      clear(gridBox);
      var head = h("tr", null, h("th", null, "cycle"), slots.map(function (s) { return h("th", null, s); }));
      var body = st.grid.map(function (row, ci) {
        return h("tr", null, h("td", { class: "c" }, "c" + ci), slots.map(function (sname, j) {
          var inp = h("input", { type: "text", value: row[j], placeholder: "nop", "aria-label": "c" + ci + " " + sname,
            class: C.isNop(row[j]) ? "vl-empty" : null, spellcheck: "false" });
          inp.addEventListener("input", function () {
            row[j] = inp.value;
            inp.className = C.isNop(inp.value) ? "vl-empty" : "";
            compute();
          });
          return h("td", null, inp);
        }));
      });
      gridBox.appendChild(h("div", { class: "tbl-wrap" }, h("table", { class: "sched" }, h("thead", null, head), h("tbody", null, body))));
      compute();
    }

    function parseTemplates() {
      var unknown = [];
      var lower = slots.map(function (s) { return s.toLowerCase(); });
      var list = st.tplText.split(/\n/).map(function (line) {
        return line.split(/[+,\s]+/).filter(Boolean).map(function (name) {
          var i = lower.indexOf(name.toLowerCase());
          if (i < 0) { if (unknown.indexOf(name) < 0) unknown.push(name); return null; }
          return slots[i];
        }).filter(Boolean);
      }).filter(function (t) { return t.length; });
      return { list: list, unknown: unknown };
    }

    function compute() {
      clear(f.stats); clear(results); clear(f.note);
      try {
        var tp = parseTemplates();
        var r = C.encodingCost(st.grid, slots, tp.list);
        f.stats.appendChild(stat("cycle × slot", r.cycles + " × " + r.slots + " = " + r.words.none, "칸"));
        f.stats.appendChild(stat("op", r.ops));
        f.stats.appendChild(stat("nop", r.nops, "칸"));
        f.stats.appendChild(stat("빈 bundle", r.emptyBundles, "(연속 구간 " + r.emptyRuns + ")"));
        var tplCell = r.templateOk ? String(r.words.template)
          : "불가 (c" + r.unencodable.join(", c") + "에 맞는 조합 없음)";
        var rows = [
          ["압축 없음", String(r.words.none), "bundle마다 slot 수만큼 칸, 빈 slot은 nop"],
          ["wait-N", String(r.words.waitN), "연속된 빈 bundle을 wait 한 칸으로, 나머지는 그대로"],
          ["mask", String(r.words.mask), "bundle마다 header 1칸(찬 slot 표시) + op 칸"],
          ["stop bit", r.words.stop + " (+" + r.stopBits + " bit)", "op 칸만 저장, 칸마다 1 bit로 bundle 끝 표시"],
          ["template", tplCell, "허용 조합 중 가장 작은 상위 집합으로 채움, template id는 남는 bit"]
        ];
        results.appendChild(sub("방식별 IMEM 칸 수 (mask·stop bit·template도 빈 bundle 연속 구간은 wait 한 칸)"));
        results.appendChild(miniTable(["방식", "칸", "의미"], rows.map(function (x) {
          return [{ td: h("b", null, x[0]) }, x[1], x[2]];
        })));
        results.appendChild(sub("bundle별 칸"));
        var tpls = tp.list;
        results.appendChild(miniTable(["cycle", "op", "압축 없음", "wait-N", "mask", "stop bit", "template"],
          r.perBundle.map(function (b) {
            var tcell;
            if (b.empty) tcell = b.runStart ? "1 (wait)" : "0";
            else if (b.template == null) tcell = { td: h("span", { class: "msg-bad" }, "불가") };
            else tcell = b.template + " (" + tpls[b.templateIndex].join("+") + ")";
            return { cls: b.empty ? "vl-nop" : null, cells: ["c" + b.cycle, String(b.ops), String(b.none),
              b.empty ? (b.runStart ? "1 (wait)" : "0") : String(b.waitN),
              b.empty ? (b.runStart ? "1 (wait)" : "0") : String(b.mask),
              b.empty ? (b.runStart ? "1 (wait)" : "0") : String(b.stop), tcell] };
          }).concat([{ cls: "vl-total", cells: ["합", String(r.ops), String(r.words.none), String(r.words.waitN),
            String(r.words.mask), String(r.words.stop), r.templateOk ? String(r.words.template) : "불가"] }])));
        var notes = ["빈 칸, '-', 'nop'은 nop으로 셉니다. wait 길이 필드는 충분히 넓다고 가정합니다."];
        if (tp.unknown.length) notes.push("알 수 없는 slot 이름 무시: " + tp.unknown.join(", ") + ".");
        f.note.textContent = notes.join(" ");
      } catch (err) { results.appendChild(errorBox(err)); }
    }
    build();
  });
  VL.register("isa", function (el) {
    var C = core(), controls = h("div", { class: "w-controls" });
    var count = h("input", { type: "number", min: 0, max: 64, value: 8 });
    var latency = h("select", null, h("option", { value: 3 }, "MUL(곱셈) 지연 3"), h("option", { value: 4 }, "MUL(곱셈) 지연 4"));
    var out = h("div", { class: "w-out", "aria-live": "polite" });
    controls.appendChild(h("label", null, "반복 수 N ", count));
    controls.appendChild(h("label", null, "실행 기계 ", latency)); el.appendChild(controls); el.appendChild(out);
    function render() {
      var n = Number(count.value);
      if (count.value.trim() === "" || !Number.isInteger(n) || n < 0 || n > 64) { out.textContent = "N은 0부터 64까지의 정수로 넣으세요."; return; }
      var basic = C.isaCosts(n, false), ext = C.isaCosts(n, true), old = C.generationReplay(n, Number(latency.value), false), fresh = C.generationReplay(n, Number(latency.value), true);
      out.replaceChildren(h("p", null, "지연 3의 의존·자원 모델: 기본형 II ", basic.ii, " / T(N) ", basic.cycles, ", 확장형 II ", ext.ii, " / T(N) ", ext.cycles),
        h("p", null, "선택한 실행 기계에서 기존 확장형 시간표: ", old.same ? "계획한 값을 읽음" : "기록 전 읽기 거부", "; 다시 배치한 시간표: T(N) ", fresh.cycles, ", ", fresh.same ? "계획한 값을 읽음" : "거부"),
        h("p", { class: "w-note" }, "루프 설정·분기의 실제 위치·종료 코드는 실행하지 않습니다. 값 재생은 반복별로 분리한 레지스터에서 확인하며, 물리 레지스터 할당은 별도 검사입니다."));
    }
    count.addEventListener("input", render); latency.addEventListener("change", render); render();
  });
})();
