/* VLIW course — accelerator widgets: tiles, blockflag, queues.
 * Pure computation lives in engine-accel.js (global VLAccel); this file only
 * builds controls and draws. Every color is a CSS custom property.
 */
(function () {
  "use strict";
  var VL = window.VL, A = window.VLAccel;
  if (!VL || !A) return;
  var h = VL.h;

  var KIND_COLOR = { L: "var(--c-dma)", T: "var(--c-ten)", V: "var(--c-vec)", S: "var(--c-sto)" };
  var KIND_NAME = { L: "L 입력 DMA", T: "T 텐서", V: "V 벡터", S: "S 출력 DMA" };

  /* ---------------- small helpers ---------------- */
  function intOpt(v, d, lo, hi) {
    var n = typeof v === "number" ? v : parseInt(v, 10);
    if (!isFinite(n)) n = d;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  }
  function boolOpt(v, d) {
    if (v === undefined || v === null || v === "") return d;
    return v === true || v === 1 || v === "1" || v === "true";
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function add(parent, child) { if (child) parent.appendChild(child); return parent; }

  /* number input bound to state[key]; calls onchange after a valid edit */
  function numField(label, state, key, lo, hi, onchange, cls) {
    var input = h("input", { type: "number", min: lo, max: hi, step: 1, value: state[key], class: cls || null });
    function commit(final) {
      var n = parseInt(input.value, 10);
      if (!isFinite(n)) { if (final) input.value = state[key]; return; }
      var c = Math.max(lo, Math.min(hi, n));
      if (final && c !== n) input.value = c;
      if (c !== state[key]) { state[key] = c; onchange(); }
    }
    input.addEventListener("input", function () { commit(false); });
    input.addEventListener("change", function () { commit(true); });
    return { el: h("label", null, label, input), input: input };
  }
  function checkField(label, state, key, onchange) {
    var input = h("input", { type: "checkbox" });
    input.checked = !!state[key];
    input.addEventListener("change", function () { state[key] = input.checked; onchange(); });
    return { el: h("label", null, input, label), input: input };
  }
  function selectField(label, state, key, options, onchange) {
    var sel = h("select", null, options.map(function (o) {
      return h("option", { value: o[0], selected: o[0] === state[key] ? true : null }, o[1]);
    }));
    sel.value = state[key];
    sel.addEventListener("change", function () { state[key] = sel.value; onchange(); });
    return { el: h("label", null, label, sel), input: sel };
  }
  function mark(ok) { return h("span", { class: "acc-mark " + (ok ? "msg-ok" : "msg-bad") }, ok ? "✓" : "✗"); }
  function swatch(color, text) {
    return h("span", { class: "acc-key" }, h("span", { class: "acc-swatch", style: "background:" + color }), text);
  }

  /* lane assignment for overlapping intervals: items get .lane, returns lane count */
  function assignLanes(items) {
    var ends = [];
    items.slice().sort(function (a, b) { return a.s - b.s || a.e - b.e; }).forEach(function (it) {
      var lane = ends.findIndex(function (end) { return end <= it.s; });
      if (lane < 0) { lane = ends.length; ends.push(0); }
      ends[lane] = it.e;
      it.lane = lane;
    });
    return Math.max(1, ends.length);
  }

  /* time axis with grid; returns {g, x(t)} */
  function timeAxis(M, LW, top, bottom, pxc) {
    var step = M <= 30 ? 2 : M <= 60 ? 5 : 10;
    var g = h("g", { class: "acc-axis" });
    for (var t = 0; t <= M; t += step) {
      var x = LW + t * pxc;
      g.appendChild(h("line", { x1: x, y1: top - 4, x2: x, y2: bottom, stroke: "var(--line)", "stroke-width": 1 }));
      g.appendChild(h("text", { x: x, y: top - 8, "font-size": 12, "text-anchor": "middle", fill: "var(--ink-3)" }, String(t)));
    }
    return g;
  }

  function barLabel(text, x, w, y, rh, color) {
    if (w < text.length * 7.4 + 4) return null;
    return h("text", { x: x + w / 2, y: y + rh / 2 + 4, "font-size": 12, "font-weight": 600, "text-anchor": "middle",
      fill: color || "var(--accent-ink)", "pointer-events": "none" }, text);
  }

  /* ================================================================
   * tiles
   * ================================================================ */
  /* pixels per cycle so that a chart of M cycles fits the widget when possible */
  function fitPxc(el, M, LW, lo, hi) {
    var avail = Math.max(300, ((el && el.clientWidth) || 740) - 36);
    return Math.max(lo, Math.min(hi, Math.floor((avail - LW - 14) / Math.max(M, 1))));
  }

  VL.register("tiles", function (el, o) {
    var init = {
      tiles: intOpt(o.tiles, 6, 1, 12), buffers: intOpt(o.buffers, 2, 1, 4),
      shared: boolOpt(o.shared, false), reuse: boolOpt(o.reuse, true),
      mode: o.mode === "tokens" ? "tokens" : "static",
      jitter: boolOpt(o.jitter, false), seed: intOpt(o.seed, A.DEFAULT_SEED, 0, 99999),
      dl: intOpt(o.dl, 4, 1, 20), dt: intOpt(o.dt, 6, 1, 20), dv: intOpt(o.dv, 2, 1, 20), ds: intOpt(o.ds, 3, 1, 20),
      policy: o.policy === "store-first" ? "store-first" : "source",
      scenario: o.scenario === "gap" ? "gap" : null,
      sample: o.sample === "table9-1" ? "table9-1" : "generated"
    };
    var s = Object.assign({}, init);
    var saved = null;

    var out = h("div", { class: "w-out" });
    var f = {
      sample: selectField("지연 표본", s, "sample", [["generated", "설정값·난수"], ["table9-1", "표 13.1 고정 표본"]], function () {
        if (s.sample === "table9-1") s.tiles = Math.min(s.tiles, 6);
        syncInputs(); render();
      }),
      tiles: numField("타일 수", s, "tiles", 1, 12, function () {
        if (s.sample === "table9-1") s.tiles = Math.min(s.tiles, 6);
        syncInputs(); render();
      }),
      buffers: numField("버퍼 수", s, "buffers", 1, 4, render),
      shared: checkField("L/S가 DMA 공유", s, "shared", render),
      reuse: checkField("재사용 의존 포함", s, "reuse", render),
      mode: selectField("실행 방식", s, "mode", [["static", "정적 계획"], ["tokens", "완료 토큰"]], render),
      jitter: checkField("DMA 지연 흔들기", s, "jitter", render),
      seed: numField("seed", s, "seed", 0, 99999, render),
      dl: numField("L", s, "dl", 1, 20, render, "acc-dur"),
      dt: numField("T", s, "dt", 1, 20, render, "acc-dur"),
      dv: numField("V", s, "dv", 1, 20, render, "acc-dur"),
      ds: numField("S", s, "ds", 1, 20, render, "acc-dur"),
      policy: selectField("DMA 우선순위", s, "policy", [["source", "소스 순서"], ["store-first", "store 우선"]], render)
    };
    var gapBtn = h("button", { type: "button", onclick: function () {
      if (s.scenario === "gap") return;
      saved = Object.assign({}, s);
      s.scenario = "gap";
      render();
    } }, "검사 허점 재현");
    var backBtn = h("button", { type: "button", onclick: function () {
      Object.assign(s, saved || init, { scenario: null });
      saved = null;
      syncInputs();
      render();
    } }, "원래 설정으로");
    var controls = h("div", { class: "w-controls" },
      f.sample.el, f.tiles.el, f.buffers.el, f.shared.el, f.reuse.el, f.mode.el,
      h("span", { class: "acc-group" }, f.jitter.el, f.seed.el),
      h("span", { class: "acc-group" }, h("span", { class: "acc-group-label" }, "작업 시간"), f.dl.el, f.dt.el, f.dv.el, f.ds.el),
      f.policy.el, gapBtn, backBtn);

    el.appendChild(h("div", { class: "w-title" }, "타일 파이프라인", h("small", null, "DMA · 텐서 · 벡터 엔진과 버퍼 값 수명")));
    el.appendChild(controls);
    el.appendChild(out);

    function syncInputs() {
      ["tiles", "buffers", "seed", "dl", "dt", "dv", "ds"].forEach(function (k) { f[k].input.value = s[k]; });
      ["shared", "reuse", "jitter"].forEach(function (k) { f[k].input.checked = !!s[k]; });
      f.mode.input.value = s.mode; f.policy.input.value = s.policy; f.sample.input.value = s.sample;
    }

    function render() {
      var gap = s.scenario === "gap";
      Object.keys(f).forEach(function (k) { f[k].input.disabled = gap; });
      if (!gap) {
        var fixed = s.sample === "table9-1";
        f.tiles.input.max = fixed ? 6 : 12;
        ["jitter", "seed", "dl", "dt", "dv", "ds"].forEach(function (k) { f[k].input.disabled = fixed; });
        f.seed.input.disabled = fixed || !s.jitter;
        if (fixed) {
          f.dl.input.value = 4; f.dt.input.value = 6; f.dv.input.value = 2; f.ds.input.value = 3;
        } else {
          ["dl", "dt", "dv", "ds"].forEach(function (k) { f[k].input.value = s[k]; });
        }
        f.policy.input.disabled = !s.shared;
      }
      gapBtn.disabled = gap;
      backBtn.hidden = !gap;
      if (gap) {
        /* show the scenario's fixed settings; the user's own values are kept in s/saved */
        f.tiles.input.value = 2; f.buffers.input.value = 1; f.shared.input.checked = false; f.reuse.input.checked = false;
        f.mode.input.value = "static"; f.jitter.input.checked = false;
        f.dl.input.value = 4; f.dt.input.value = 6; f.dv.input.value = 2; f.ds.input.value = 3;
      }
      clear(out);
      var r;
      try {
        r = A.simulateTiles({ tiles: s.tiles, buffers: s.buffers, shared: s.shared, reuse: s.reuse, mode: s.mode,
          jitter: s.jitter, seed: s.seed, durations: { L: s.dl, T: s.dt, V: s.dv, S: s.ds }, policy: s.policy, scenario: s.scenario, sample: s.sample });
      } catch (err) {
        out.appendChild(h("p", { class: "msg-bad" }, "계산 실패: " + err.message));
        return;
      }
      if (s.sample === "table9-1" && !gap) out.appendChild(h("p", { class: "w-note" },
        "표 13.1 고정 표본: L = 9,10,5,9,7,5; S = 5,3,4,3,3,9. T=6, V=2이며 seed와 작업 시간 설정을 사용하지 않습니다."));
      var lb = r.lowerBound;
      var varying = !gap && (s.sample === "table9-1" || s.jitter);
      var timeLabel = r.checks.toy.ok && r.checks.lifetime.ok ? "완료 시간 " : "위반이 있는 계획의 마지막 시각 ";
      out.appendChild(h("div", { class: "w-stats" },
        h("span", null, timeLabel, h("b", null, r.makespan), " cycle"),
        h("span", null, varying ? "명목 시간 기준 II_tile 하한 " : "II_tile 하한 ", h("b", null, lb.value), " (" + lb.engine + ")"),
        h("span", null, "텐서 시작 간격 ", h("b", null, r.steadyInterval === null ? "–" : r.steadyInterval),
          r.steadyInterval === null ? "" : " (마지막 두 타일)")));
      if (gap) {
        out.appendChild(h("p", { class: "w-note" },
          "gap 시나리오: 타일 2, 버퍼 1, 재사용 의존 없음, 고정 timeline L0[0,4) L1[4,8) T0[8,14) V0[14,16) S0[16,19) T1[19,25) V1[25,27) S1[27,30). " +
          "구간 겹침 검사는 통과하지만 L1이 tile 0 값이 아직 필요한 x0을 덮어씁니다."));
      }
      out.appendChild(drawTiles(r, el));
      out.appendChild(h("div", { class: "acc-legend" },
        ["L", "T", "V", "S"].map(function (k) { return swatch(KIND_COLOR[k], KIND_NAME[k]); }),
        swatch("var(--c-hl)", "값 수명 위반 구간"),
        h("span", { class: "acc-key" }, h("span", { class: "acc-swatch acc-swatch-bad" }), "검사에 걸린 작업")));
      out.appendChild(drawChecks(r));
      var notes = [];
      notes.push("T 시작: " + r.tensorStarts.join(", ") + (r.tensorGaps.length ? " (간격 " + r.tensorGaps.join(", ") + ")" : ""));
      if (!gap && s.sample !== "table9-1" && s.jitter) {
        notes.push("L·S 시간에 seed " + s.seed + "의 흔들림 0–7 cycle을 더했습니다. 난수 생성기는 mulberry32이며, 같은 seed에서는 같은 실행 시간을 얻습니다.");
      }
      if (varying && s.mode === "static")
        notes.push("명목 시간으로 정한 시작 시각에 표본의 실제 작업 시간을 적용했습니다.");
      if (!gap && s.shared && s.policy === "store-first")
        notes.push("store 우선: 같은 시각 DMA를 두고 S와 다른 작업이 함께 준비되면 S를 먼저 보냅니다. 준비되지 않은 S를 기다리며 DMA를 비워 두지는 않습니다.");
      notes.forEach(function (n) { out.appendChild(h("p", { class: "w-note" }, n)); });
    }

    render();
  });

  function drawTiles(r, el) {
    var tl = r.timeline, tasks = r.tasks, checks = r.checks;
    var M = Math.max(r.makespan, 1);
    var LW = 70, RH = 22, GAP = 4, top = 24;
    var pxc = fitPxc(el, M, LW, 9, 18);
    var bad = {};
    checks.token.violations.forEach(function (v) { bad[v.task] = 1; });
    checks.engine.violations.forEach(function (v) { bad[v.a] = 1; bad[v.b] = 1; });
    checks.interval.violations.forEach(function (v) { bad[v.a] = 1; bad[v.b] = 1; });
    var rows = [];
    r.engines.forEach(function (eng) {
      var items = tasks.filter(function (t) { return t.engine === eng; }).map(function (t) {
        return { t: t, s: tl.starts[t.id], e: tl.starts[t.id] + tl.durations[t.id] };
      });
      rows.push({ label: eng, type: "engine", items: items, lanes: assignLanes(items) });
    });
    var bufs = [];
    checks.versions.forEach(function (v) { if (bufs.indexOf(v.buffer) < 0) bufs.push(v.buffer); });
    bufs.sort(function (a, b) { return a[0] === b[0] ? Number(a.slice(1)) - Number(b.slice(1)) : a < b ? -1 : 1; });
    bufs.forEach(function (b) {
      var byTile = {};
      checks.versions.filter(function (v) { return v.buffer === b; }).forEach(function (v) {
        (byTile[v.tile] = byTile[v.tile] || []).push(v);
      });
      var items = Object.keys(byTile).map(function (k) {
        var vs = byTile[k].slice().sort(function (p, q) { return p.start - q.start; });
        return { tile: Number(k), vs: vs, s: Math.min.apply(null, vs.map(function (v) { return v.start; })),
          e: Math.max.apply(null, vs.map(function (v) { return v.end; })) };
      });
      rows.push({ label: b, type: "buffer", items: items, lanes: assignLanes(items) });
    });
    var y = top, firstBuf = null;
    rows.forEach(function (row) {
      if (row.type === "buffer" && firstBuf === null) { firstBuf = y; y += 8; }
      row.y = y; row.h = row.lanes * RH + (row.lanes - 1) * 2;
      y += row.h + GAP;
    });
    var H = y + 4, W = LW + M * pxc + 14;
    var svg = h("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, class: "acc-gantt", role: "img",
      "aria-label": "엔진별 작업과 버퍼 값 수명 타임라인, 마지막 시각 " + r.makespan + " cycle" });
    svg.appendChild(timeAxis(M, LW, top, H - 4, pxc));
    if (firstBuf !== null) {
      svg.appendChild(h("line", { x1: 4, y1: firstBuf + 2, x2: W - 4, y2: firstBuf + 2, stroke: "var(--line-2)", "stroke-width": 1, "stroke-dasharray": "4 3" }));
    }
    rows.forEach(function (row) {
      svg.appendChild(h("text", { x: 6, y: row.y + Math.min(row.h, RH) / 2 + 4, "font-size": 12, fill: "var(--ink-2)" }, row.label));
      row.items.forEach(function (it) {
        var yy = row.y + it.lane * (RH + 2);
        if (row.type === "engine") {
          var t = it.t, x = LW + it.s * pxc, w = Math.max(2, (it.e - it.s) * pxc - 1);
          var g = h("g", null,
            h("title", null, t.id + " " + t.engine + " [" + it.s + "," + it.e + ")  after=" + (t.deps.join(",") || "-")),
            h("rect", { x: x, y: yy, width: w, height: RH, rx: 3, fill: KIND_COLOR[t.kind],
              "fill-opacity": t.tile % 2 ? 0.78 : 1,
              stroke: bad[t.id] ? "var(--bad)" : "none", "stroke-width": bad[t.id] ? 2.5 : 0,
              "stroke-dasharray": bad[t.id] ? "4 2" : null }),
            barLabel(t.id, x, w, yy, RH));
          svg.appendChild(g);
        } else {
          var x0 = LW + it.s * pxc, w0 = Math.max(2, (it.e - it.s) * pxc - 1);
          var g2 = h("g", null, h("title", null, row.label + " tile " + it.tile + ": " + it.vs.map(function (v) {
            return "값 [" + v.start + "," + v.end + ") 정의 " + v.writer + (v.readers.length ? " → 사용 " + v.readers.join(",") : "");
          }).join("; ")));
          g2.appendChild(h("rect", { x: x0, y: yy, width: w0, height: RH, rx: 3, fill: "var(--surface-2)", stroke: "var(--line-2)" }));
          it.vs.forEach(function (v, i) {
            var segEnd = i + 1 < it.vs.length ? it.vs[i + 1].start : v.end;
            var sx = LW + v.start * pxc, sw = Math.max(1, (segEnd - v.start) * pxc - 1);
            g2.appendChild(h("rect", { x: sx, y: yy + 3, width: sw, height: RH - 6, rx: 2,
              fill: KIND_COLOR[v.writerKind], "fill-opacity": 0.45 }));
          });
          checks.lifetime.violations.forEach(function (lv) {
            if (lv.buffer !== row.label || lv.tile !== it.tile) return;
            g2.appendChild(h("rect", { x: LW + lv.from * pxc, y: yy, width: Math.max(2, (lv.to - lv.from) * pxc - 1), height: RH,
              fill: "var(--c-hl)", "fill-opacity": 0.85, stroke: "var(--bad)", "stroke-width": 2 },
              h("title", null, lv.message)));
          });
          add(g2, barLabel("t" + it.tile, x0, w0, yy, RH, "var(--ink)"));
          svg.appendChild(g2);
        }
      });
    });
    return h("div", { class: "acc-scroll" }, svg);
  }

  function drawChecks(r) {
    var c = r.checks;
    function row(ok, name, okText, res) {
      var extra = res && res.violations.length > 1 ? " (외 " + (res.violations.length - 1) + "건)" : "";
      return h("li", null, mark(ok), h("b", null, name),
        h("span", { class: ok ? "acc-msg" : "acc-msg is-bad" }, ok ? okText : (res ? res.first : "") + extra));
    }
    var num = r.numeric;
    return h("div", { class: "acc-checkpanel" },
      h("ul", { class: "acc-checks" },
        row(c.token.ok, "token 검사", "모든 완료 token이 소비자 시작 전에 도착", c.token),
        row(c.engine.ok, "엔진 충돌", "엔진마다 한 번에 한 작업", c.engine),
        row(c.interval.ok, "구간 겹침 검사", "실행 구간이 겹치는 버퍼 접근 없음", c.interval),
        row(c.lifetime.ok, "값 수명 검사(정의→마지막 사용)", "살아 있는 값을 덮어쓰는 쓰기 없음", c.lifetime),
        h("li", null, mark(num.ok), h("b", null, "수치 실행"),
          h("span", { class: num.ok ? "acc-msg" : "acc-msg is-bad" }, num.ok ? num.message + " (2×2 행렬곱 + bias + ReLU)" : num.message))),
      h("p", { class: "w-note" }, "의존·자원·실행 구간 검사 종합: ",
        c.toy.ok ? h("span", { class: "msg-ok" }, "통과") : h("span", { class: "msg-bad" }, "거부 — " + c.toy.message)));
  }

  /* ================================================================
   * blockflag
   * ================================================================ */
  VL.register("blockflag", function (el, o) {
    var s = {
      blocks: intOpt(o.blocks, 6, 1, 16), buffers: intOpt(o.buffers, 2, 1, 4), dma: intOpt(o.dma, 5, 1, 20),
      jitter: intOpt(o.jitter, 4, 0, 12), seed: intOpt(o.seed, A.DEFAULT_SEED, 0, 99999), blen: intOpt(o.blen, 6, 5, 16),
      mode: o.mode === "static" ? "static" : "flag"
    };
    var out = h("div", { class: "w-out" });
    el.appendChild(h("div", { class: "w-title" }, "정적 블록 + 완료 flag", h("small", null, "비동기 DMA가 블록 입력을 채우고 flag를 올립니다")));
    el.appendChild(h("div", { class: "w-controls" },
      numField("블록 수", s, "blocks", 1, 16, render).el,
      numField("버퍼 수", s, "buffers", 1, 4, render).el,
      numField("DMA 명목 지연", s, "dma", 1, 20, render).el,
      numField("지연 흔들림 최대", s, "jitter", 0, 12, render).el,
      numField("seed", s, "seed", 0, 99999, render).el,
      numField("블록 길이", s, "blen", 5, 16, render).el,
      selectField("방식", s, "mode", [["flag", "flag 대기"], ["static", "정적 계획"]], render).el));
    el.appendChild(out);

    function render() {
      clear(out);
      var r;
      try {
        r = A.blockFlag(s);
      } catch (err) {
        out.appendChild(h("p", { class: "msg-bad" }, "계산 실패: " + err.message));
        return;
      }
      out.appendChild(h("div", { class: "w-stats" },
        h("span", null, "완료 시간 ", h("b", null, r.makespan), " cycle"),
        h("span", null, "총 stall ", h("b", null, r.totalStall), " cycle"),
        r.violations.length
          ? h("span", { class: "msg-bad" }, "위반 " + r.violations.length + "건")
          : h("span", { class: "msg-ok" }, "위반 없음")));
      out.appendChild(drawBlocks(r, s, el));
      out.appendChild(h("div", { class: "acc-legend" },
        swatch("var(--c-dma)", "DMA 명목 시간"),
        h("span", { class: "acc-key" }, h("span", { class: "acc-swatch acc-swatch-jit" }), "흔들림으로 늘어난 시간"),
        swatch("var(--c-ten)", "블록 실행"),
        swatch("var(--c-stall)", "core stall"),
        swatch("var(--c-hl)", "입력 준비 전 실행")));
      out.appendChild(blockTable(r));
      if (r.violations.length) {
        out.appendChild(h("ul", { class: "acc-violations" }, r.violations.map(function (m) { return h("li", { class: "msg-bad" }, m); })));
      }
      out.appendChild(h("p", { class: "w-note" }, "블록 내부 op(T_B 기준 고정 offset δ): " +
        r.ops.map(function (op) { return op.op + "@+" + op.d; }).join(", ") +
        ". 입력 k는 DMA가 비고, 같은 버퍼 칸(k mod " + s.buffers + ")을 쓰던 블록 k−" + s.buffers + "의 실행이 끝난 뒤 시작합니다." +
        (s.mode === "static" ? " 정적 계획: 흔들림 없는 명목 DMA 시간으로 T_B를 한 번 정하고 그대로 실행합니다." :
          " flag 대기: T_B(k) = max(flag_k, 블록 k−1 끝).") +
        " 흔들림은 mulberry32(seed) 정수 0–" + s.jitter + "입니다."));
    }
    render();
  });

  function drawBlocks(r, s, el) {
    var M = Math.max(r.makespan, 1);
    var LW = 62, RH = 24, top = 24;
    var pxc = fitPxc(el, M, LW, 9, 20);
    var rowsY = { dma: top, core: top + RH + 16, stall: top + 2 * RH + 26 };
    var H = rowsY.stall + RH + 8, W = LW + M * pxc + 14;
    var svg = h("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, class: "acc-gantt", role: "img",
      "aria-label": "DMA, core, stall 타임라인, 완료 시간 " + r.makespan + " cycle" });
    svg.appendChild(timeAxis(M, LW, top, H - 4, pxc));
    [["dma", "DMA"], ["core", "core"], ["stall", "stall"]].forEach(function (p) {
      svg.appendChild(h("text", { x: 6, y: rowsY[p[0]] + RH / 2 + 4, "font-size": 12, fill: "var(--ink-2)" }, p[1]));
    });
    function X(t) { return LW + t * pxc; }
    r.blocks.forEach(function (b) {
      var nomEnd = Math.min(b.loadEnd, b.loadStart + s.dma);
      var g = h("g", null, h("title", null, "입력 " + b.k + ": [" + b.loadStart + "," + b.loadEnd + "), DMA 시간 " + b.dma + ", flag=" + b.flag));
      g.appendChild(h("rect", { x: X(b.loadStart), y: rowsY.dma, width: Math.max(2, (nomEnd - b.loadStart) * pxc - (nomEnd === b.loadEnd ? 1 : 0)),
        height: RH, rx: 3, fill: "var(--c-dma)" }));
      if (b.loadEnd > nomEnd) {
        g.appendChild(h("rect", { x: X(nomEnd), y: rowsY.dma, width: Math.max(1, (b.loadEnd - nomEnd) * pxc - 1), height: RH, rx: 3,
          fill: "var(--c-dma)", "fill-opacity": 0.4 }));
      }
      add(g, barLabel("in" + b.k, X(b.loadStart), (b.loadEnd - b.loadStart) * pxc - 1, rowsY.dma, RH));
      svg.appendChild(g);
      svg.appendChild(h("line", { x1: X(b.flag), y1: rowsY.dma + RH, x2: X(b.flag), y2: rowsY.core, stroke: b.violation ? "var(--bad)" : "var(--ink-3)",
        "stroke-width": 1.5, "stroke-dasharray": "3 2" }, h("title", null, "flag " + b.k + " = " + b.flag)));
      svg.appendChild(h("polygon", { points: (X(b.flag) - 4) + "," + (rowsY.core - 6) + " " + (X(b.flag) + 4) + "," + (rowsY.core - 6) + " " + X(b.flag) + "," + (rowsY.core - 1),
        fill: b.violation ? "var(--bad)" : "var(--ink-3)" }));
      var cg = h("g", null, h("title", null, "블록 " + b.k + ": T_B=" + b.start + ", 끝 " + b.end + (b.violation ? " — 입력 준비 전 시작" : "")));
      cg.appendChild(h("rect", { x: X(b.start), y: rowsY.core, width: (b.end - b.start) * pxc - 1, height: RH, rx: 3,
        fill: "var(--c-ten)", "fill-opacity": b.k % 2 ? 0.8 : 1,
        stroke: b.violation ? "var(--bad)" : "none", "stroke-width": b.violation ? 2.5 : 0 }));
      if (b.violation) {
        cg.appendChild(h("rect", { x: X(b.start), y: rowsY.core + RH - 7, width: Math.max(2, (Math.min(b.flag, b.end) - b.start) * pxc - 1), height: 7,
          fill: "var(--c-hl)" }));
      }
      r.ops.forEach(function (op) {
        var tx = X(b.start + op.d) + pxc / 2;
        cg.appendChild(h("line", { x1: tx, y1: rowsY.core + 2, x2: tx, y2: rowsY.core + 6, stroke: "var(--accent-ink)", "stroke-width": 2 },
          h("title", null, op.op + " @ T_B+" + op.d + " = " + (b.start + op.d))));
      });
      add(cg, barLabel("B" + b.k, X(b.start), (b.end - b.start) * pxc - 1, rowsY.core + 2, RH));
      svg.appendChild(cg);
      var prevEnd = b.start - b.stall;
      if (b.stall > 0) {
        svg.appendChild(h("rect", { x: X(prevEnd), y: rowsY.stall, width: b.stall * pxc - 1, height: RH, rx: 3, fill: "var(--c-stall)" },
          h("title", null, "블록 " + b.k + " 전 stall [" + prevEnd + "," + b.start + ")")));
        add(svg, barLabel(String(b.stall), X(prevEnd), b.stall * pxc - 1, rowsY.stall, RH, "var(--ink)"));
      }
    });
    return h("div", { class: "acc-scroll" }, svg);
  }

  function blockTable(r) {
    var stat = r.mode === "static";
    var head = ["블록", "DMA 시간", "입력 [시작,끝)", "flag"].concat(stat ? ["계획 T_B"] : [], ["T_B", "끝", "stall", "위반"]);
    return h("div", { class: "tbl-wrap" }, h("table", { class: "acc-tbl" },
      h("thead", null, h("tr", null, head.map(function (x, i) { return h("th", { class: i === 0 || i === 2 ? null : "num" }, x); }))),
      h("tbody", null, r.blocks.map(function (b) {
        var cells = [h("td", null, "B" + b.k), h("td", { class: "num" }, b.dma), h("td", null, "[" + b.loadStart + "," + b.loadEnd + ")"),
          h("td", { class: "num" }, b.flag)];
        if (stat) cells.push(h("td", { class: "num" }, b.planned));
        cells.push(h("td", { class: "num" }, b.start), h("td", { class: "num" }, b.end), h("td", { class: "num" }, b.stall),
          h("td", { class: "num" }, b.violation ? h("span", { class: "msg-bad" }, "✗ " + (b.flag - b.start) + " cycle 일찍") : h("span", { class: "msg-ok" }, "–")));
        return h("tr", { class: b.violation ? "acc-row-bad" : null }, cells);
      }))));
  }

  /* ================================================================
   * queues
   * ================================================================ */
  VL.register("queues", function (el, o) {
    var s = {
      preset: o.preset === "pipeline" ? "pipeline" : "admission",
      depth: intOpt(o.depth, 1, 1, 6),
      order: o.order === "producer-first" ? "producer-first" : "as-is",
      step: 0
    };
    var res = null;
    var out = h("div", { class: "w-out" });
    var stepBtn = h("button", { type: "button", class: "primary", onclick: function () { if (s.step < res.trace.length) { s.step++; draw(); } } }, "한 단계");
    var endBtn = h("button", { type: "button", onclick: function () { s.step = res.trace.length; draw(); } }, "끝까지");
    var resetBtn = h("button", { type: "button", onclick: function () { s.step = 0; draw(); } }, "처음으로");
    el.appendChild(h("div", { class: "w-title" }, "유한 FIFO와 투입 순서", h("small", null, "의존성은 DAG인데 멈출 수 있습니다")));
    el.appendChild(h("div", { class: "w-controls" },
      selectField("프리셋", s, "preset", [["admission", "admission (A0 waits B0)"], ["pipeline", "pipeline (M·V 3타일)"]], recompute).el,
      numField("FIFO 깊이", s, "depth", 1, 6, recompute).el,
      selectField("투입 순서", s, "order", [["as-is", "그대로"], ["producer-first", "producer-first"]], recompute).el,
      stepBtn, endBtn, resetBtn));
    el.appendChild(out);

    function recompute() {
      res = A.runQueues(A.queuePreset(s.preset, s.order), s.depth);
      s.step = 0;
      draw();
    }

    function draw() {
      clear(out);
      var n = res.trace.length, snap = res.snapshots[s.step], cmds = res.commands, atEnd = s.step === n;
      stepBtn.disabled = atEnd; endBtn.disabled = atEnd; resetBtn.disabled = s.step === 0;
      var where = {};
      Object.keys(snap.queues).forEach(function (e) { snap.queues[e].forEach(function (id) { where[id] = "queued"; }); });
      Object.keys(snap.running).forEach(function (e) { where[snap.running[e].id] = "run"; });
      snap.done.forEach(function (id) { where[id] = "done"; });
      var blocked = snap.line && snap.line.indexOf("producer blocked") >= 0;

      out.appendChild(h("div", { class: "w-stats" },
        h("span", null, "t = ", h("b", null, snap.now)),
        h("span", null, "단계 ", h("b", null, s.step), " / " + n),
        h("span", null, "FIFO 깊이 ", h("b", null, res.depth)),
        atEnd ? (res.status === "deadlock"
          ? h("span", { class: "msg-bad" }, "deadlock at t=" + res.cycles)
          : h("span", { class: "msg-ok" }, "completed in " + res.cycles + " cycles"))
          : h("span", { class: "acc-dim" }, "진행 중")));

      var stream = h("div", { class: "q-stream", "aria-label": "producer 명령 흐름" }, h("span", { class: "q-head" }, "명령 흐름"));
      cmds.forEach(function (c, i) {
        if (i === snap.pc) stream.appendChild(h("span", { class: "q-pc" + (blocked ? " is-blocked" : ""), title: "producer 위치" }, "producer ▸"));
        var st = where[c.id] || (i < snap.pc ? "queued" : "wait");
        stream.appendChild(h("span", { class: "q-cmd is-" + st, title: c.id + " → 엔진 " + c.engine + (c.deps.length ? ", 기다림 " + c.deps.join(",") : "") },
          h("b", null, c.id), h("small", null, c.engine + (c.deps.length ? " ← " + c.deps.join(",") : ""))));
      });
      if (snap.pc >= cmds.length) stream.appendChild(h("span", { class: "q-pc is-done" }, "producer 끝"));
      out.appendChild(stream);

      var engines = h("div", { class: "q-engines" });
      res.engines.forEach(function (e) {
        var items = snap.queues[e] || [], slots = [];
        for (var i = 0; i < res.depth; i++) {
          slots.push(h("span", { class: "q-slot" + (items[i] ? "" : " is-empty") }, items[i] || "·"));
        }
        var run = snap.running[e];
        var head = items[0] && cmds.filter(function (c) { return c.id === items[0]; })[0];
        var waiting = head && !run ? head.deps.filter(function (d) { return snap.done.indexOf(d) < 0; }) : [];
        engines.appendChild(h("div", { class: "q-engine" },
          h("div", { class: "q-engine-name" }, "엔진 " + e),
          h("div", { class: "q-row" }, h("span", { class: "q-lbl" }, "FIFO"), h("span", { class: "q-fifo" }, slots)),
          h("div", { class: "q-row" }, h("span", { class: "q-lbl" }, "실행"),
            h("span", { class: "q-run" + (run ? "" : " is-empty") }, run ? run.id + " (끝 " + run.end + ")" : "비어 있음")),
          waiting.length ? h("div", { class: "q-wait" + (atEnd && res.status === "deadlock" ? " msg-bad" : "") },
            "head " + head.id + " 기다림: " + waiting.join(", ")) : null));
      });
      out.appendChild(engines);
      out.appendChild(h("div", { class: "q-donebox" }, h("span", { class: "q-head" }, "완료"),
        snap.done.length ? snap.done.map(function (id) { return h("span", { class: "q-cmd is-done" }, h("b", null, id)); })
          : h("span", { class: "acc-dim" }, "없음")));

      var log = h("div", { class: "w-log", "aria-label": "trace" });
      if (!s.step) log.appendChild(h("div", { class: "acc-dim" }, "(아직 실행 전 — [한 단계]를 누르세요)"));
      res.trace.slice(0, s.step).forEach(function (line, i) {
        log.appendChild(h("div", { class: i === s.step - 1 ? "is-cur" : null }, line));
      });
      if (atEnd) log.appendChild(h("div", { class: res.status === "deadlock" ? "msg-bad" : "msg-ok" },
        "status=" + res.status + " cycles=" + res.cycles));
      out.appendChild(log);
      log.scrollTop = log.scrollHeight;
      out.appendChild(h("p", { class: "w-note" }, s.order === "producer-first"
        ? (s.preset === "admission" ? "producer-first: B0, A0, A1 순서로 투입합니다."
          : "producer-first: 기다리는 명령은 그 생산자가 모두 투입된 뒤에 내보냅니다(원래 순서를 최대한 유지).")
        : "투입 순서 그대로: FIFO가 가득 차면 producer는 뒤의 모든 명령을 멈춥니다. 엔진 head는 앞 명령을 건너뛰지 못합니다."));
    }

    recompute();
  });
})();
