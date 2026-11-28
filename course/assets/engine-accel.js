/* VLIW course — accelerator-level engines (pure computation, no DOM).
 *
 * Ports of vliw_lab/accelerator.py (tile tasks, token schedule, static plan,
 * timeline validation, tagged numeric execution) and vliw_lab/queues.py
 * (bounded FIFO admission), plus two models that exist only in the course:
 * a stricter value-lifetime check and a static-block + completion-flag model.
 *
 * Works in the browser (global VLAccel) and in node (module.exports).
 */
(function (root, f) { if (typeof module === "object" && module.exports) module.exports = f(); else root.VLAccel = f(); })(this, function () {
  "use strict";

  var NOMINAL = { L: 4, T: 6, V: 2, S: 3 };
  var KINDS = ["L", "T", "V", "S"];
  var DEFAULT_SEED = 7;

  function def(v, d) { return v === undefined || v === null || v === "" ? d : v; }
  function flag(v, d) {
    if (v === undefined || v === null || v === "") return d;
    return v === true || v === 1 || v === "1" || v === "true";
  }
  function isPosInt(v) { return typeof v === "number" && Number.isInteger(v) && v >= 1; }
  function pyList(xs) { return "[" + xs.map(function (x) { return "'" + x + "'"; }).join(", ") + "]"; }
  function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /* ------------------------------------------------------------------
   * Small seeded PRNG. mulberry32 (Tommy Ettinger's 32-bit generator):
   * deterministic, one 32-bit state word. It does NOT reproduce Python's
   * random.Random (Mersenne Twister), so jittered numbers differ from the toy.
   * ------------------------------------------------------------------ */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /* inclusive integer in [lo, hi] */
  function randInt(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }

  /* ==================================================================
   * Tile tasks (accelerator.py tile_tasks)
   * ================================================================== */
  function tileTasks(o) {
    o = o || {};
    var tiles = def(o.tiles, 6), buffers = def(o.buffers, 2);
    var shared = flag(o.shared, false), reuse = flag(o.reuse, true);
    var d = Object.assign({}, NOMINAL, o.durations || {});
    if (!(tiles >= 0) || !(buffers >= 1)) throw new Error("tiles >= 0 and buffers >= 1 required");
    KINDS.forEach(function (k) { if (!isPosInt(d[k])) throw new Error("duration " + k + " must be a positive integer"); });
    var tasks = [];
    for (var k = 0; k < tiles; k++) {
      var x = "x" + (k % buffers), y = "y" + (k % buffers);
      var inFree = reuse && k >= buffers ? ["T" + (k - buffers)] : [];
      var outFree = reuse && k >= buffers ? ["S" + (k - buffers)] : [];
      tasks.push(
        { id: "L" + k, kind: "L", tile: k, duration: d.L, engine: shared ? "DMA" : "LOAD", deps: inFree, accesses: [{ buffer: x, mode: "w" }] },
        { id: "T" + k, kind: "T", tile: k, duration: d.T, engine: "TENSOR", deps: ["L" + k].concat(outFree), accesses: [{ buffer: x, mode: "r" }, { buffer: y, mode: "w" }] },
        { id: "V" + k, kind: "V", tile: k, duration: d.V, engine: "VECTOR", deps: ["T" + k], accesses: [{ buffer: y, mode: "rw" }] },
        { id: "S" + k, kind: "S", tile: k, duration: d.S, engine: shared ? "DMA" : "STORE", deps: ["V" + k], accesses: [{ buffer: y, mode: "r" }] }
      );
    }
    return tasks;
  }

  function validateTasks(tasks) {
    var ids = {};
    tasks.forEach(function (t) { if (ids[t.id]) throw new Error("duplicate task id"); ids[t.id] = 1; });
    tasks.forEach(function (t) {
      if (!isPosInt(t.duration) || KINDS.indexOf(t.kind) < 0) throw new Error("invalid task " + t.id);
      t.deps.forEach(function (dep) { if (!ids[dep]) throw new Error(t.id + ": unknown completion token"); });
      t.accesses.forEach(function (a) { if (["r", "w", "rw"].indexOf(a.mode) < 0) throw new Error("invalid buffer access mode"); });
    });
  }

  function nominalDurations(tasks) {
    var m = {};
    tasks.forEach(function (t) { m[t.id] = t.duration; });
    return m;
  }

  function endOf(tl, id) { return tl.starts[id] + tl.durations[id]; }
  function makespanOf(tl) {
    var m = 0;
    Object.keys(tl.starts).forEach(function (id) { m = Math.max(m, endOf(tl, id)); });
    return m;
  }
  function timeline(starts, durations) {
    var tl = { starts: starts, durations: durations };
    tl.makespan = makespanOf(tl);
    return tl;
  }

  /* ==================================================================
   * Token schedule (accelerator.py token_schedule)
   *
   * Event loop, identical to the toy: at time `now` first retire every running
   * task whose end <= now, then scan pending tasks in a fixed candidate order
   * and start each one whose engine is idle and whose deps are all done (the
   * scan sees engines claimed earlier in the same scan), then jump to the
   * earliest running end. Durations of tasks not yet finished are never used
   * to decide readiness.
   *
   * policy "source"      : candidate order = task source order (the toy).
   * policy "store-first" : candidate order = all S tasks (in source order),
   *                        then every other task (in source order). This is a
   *                        stable reorder of the scan: when an S task and
   *                        another task are ready for the same idle engine at
   *                        the same time, S wins. It never holds an engine idle
   *                        waiting for an S task that is not ready yet.
   * ================================================================== */
  function tokenSchedule(tasks, actualDurations, opts) {
    opts = opts || {};
    validateTasks(tasks);
    var actual = actualDurations == null ? nominalDurations(tasks) : Object.assign({}, actualDurations);
    var idsA = Object.keys(actual).sort(), idsT = tasks.map(function (t) { return t.id; }).sort();
    if (idsA.join(",") !== idsT.join(",") || idsA.some(function (id) { return !isPosInt(actual[id]); }))
      throw new Error("every task needs a positive integer duration");
    var pending = opts.policy === "store-first"
      ? tasks.filter(function (t) { return t.kind === "S"; }).concat(tasks.filter(function (t) { return t.kind !== "S"; }))
      : tasks.slice();
    var running = new Map(), done = new Set(), starts = {}, now = 0;
    while (pending.length || running.size) {
      Array.from(running.entries()).forEach(function (e) {
        if (e[1].end <= now) { done.add(e[1].id); running.delete(e[0]); }
      });
      var still = [];
      pending.forEach(function (task) {
        if (!running.has(task.engine) && task.deps.every(function (dep) { return done.has(dep); })) {
          starts[task.id] = now;
          running.set(task.engine, { id: task.id, end: now + actual[task.id] });
        } else still.push(task);
      });
      pending = still;
      if (running.size) {
        now = Math.min.apply(null, Array.from(running.values()).map(function (r) { return r.end; }));
      } else if (pending.length) {
        throw new Error("dependency deadlock: " + pending.map(function (t) {
          return t.id + " waits " + pyList(t.deps.filter(function (dep) { return !done.has(dep); }).sort(cmpStr));
        }).join("; "));
      }
    }
    return timeline(starts, actual);
  }

  /* Offline plan made with nominal durations (accelerator.py static_schedule). */
  function staticPlan(tasks, opts) { return tokenSchedule(tasks, null, opts); }

  /* Jitter: every L and S task gets + randInt(0, maxExtra); T and V keep their
   * duration. The PRNG is drawn only for L/S tasks, in task order, like the toy
   * (which uses Python's random.Random(seed).randint(0, 7)). */
  function jitterDurations(tasks, seed, maxExtra) {
    var rng = mulberry32(def(seed, DEFAULT_SEED)), extra = def(maxExtra, 7), m = {};
    tasks.forEach(function (t) {
      m[t.id] = t.duration + (t.kind === "L" || t.kind === "S" ? randInt(rng, 0, extra) : 0);
    });
    return m;
  }

  // Published chapter 9 table 9.1: fixed per-tile durations, independent of PRNG.
  function table91Durations(tasks) {
    var loads = [9, 10, 5, 9, 7, 5], stores = [5, 3, 4, 3, 3, 9], actual = {};
    tasks.forEach(function (t) {
      var index = Number(t.id.slice(1));
      actual[t.id] = t.kind === "L" ? loads[index] : t.kind === "S" ? stores[index] : t.duration;
      if (!isPosInt(actual[t.id])) throw new Error("Table 9.1 supports at most six tiles");
    });
    return actual;
  }

  /* ==================================================================
   * Timeline checks
   * (a) token     : every completion token arrives before its consumer starts
   * (b) engine    : no two tasks overlap on one engine
   * (c) interval  : "구간 겹침 검사" — toy validate_timeline buffer rule: two
   *                 tasks on DIFFERENT engines whose execution intervals overlap
   *                 and that touch the same buffer with at least one write.
   *                 (In the toy an overlapping same-engine pair is reported as
   *                 an engine conflict before its buffers are looked at, so
   *                 same-engine pairs belong to (b) here.)
   * (d) lifetime  : "값 수명 검사" — per buffer, each written version is live
   *                 from its writer's start to the end of its last reader. A
   *                 reader is a later task of the same tile that reads the
   *                 buffer before any later same-tile write to it (a task with
   *                 mode "rw" reads the old version and starts a new one). Any
   *                 other task writing that buffer during the live range is a
   *                 violation.
   * `toy` reproduces the first error validate_timeline would raise (token
   * loop first, then pairs i<j in source order), or ok.
   * ================================================================== */
  function conflictingAccesses(a, b) {
    var out = [];
    a.accesses.forEach(function (x) {
      b.accesses.forEach(function (y) {
        if (x.buffer === y.buffer && (x.mode.indexOf("w") >= 0 || y.mode.indexOf("w") >= 0)) out.push([x.buffer, x.mode, y.mode]);
      });
    });
    return out;
  }
  function pyTuples(list) {
    return "[" + list.map(function (t) { return "(" + t.map(function (s) { return "'" + s + "'"; }).join(", ") + ")"; }).join(", ") + "]";
  }

  function valueVersions(tasks, tl) {
    var byTile = new Map();
    tasks.forEach(function (t) { if (!byTile.has(t.tile)) byTile.set(t.tile, []); byTile.get(t.tile).push(t); });
    var versions = [];
    byTile.forEach(function (list, tile) {
      list.forEach(function (w, i) {
        w.accesses.forEach(function (acc) {
          if (acc.mode.indexOf("w") < 0) return;
          var readers = [];
          for (var j = i + 1; j < list.length; j++) {
            var a2 = list[j].accesses.filter(function (a) { return a.buffer === acc.buffer; })[0];
            if (!a2) continue;
            if (a2.mode.indexOf("r") >= 0) readers.push(list[j].id);
            if (a2.mode.indexOf("w") >= 0) break;
          }
          var end = endOf(tl, w.id), last = null;
          readers.forEach(function (r) { var e = endOf(tl, r); if (e >= end) { end = e; last = r; } });
          versions.push({ buffer: acc.buffer, tile: tile, writer: w.id, writerKind: w.kind, readers: readers,
            lastReader: last, start: tl.starts[w.id], end: end });
        });
      });
    });
    return versions;
  }

  function validateTimeline(tasks, tl) {
    validateTasks(tasks);
    var byId = {};
    tasks.forEach(function (t) { byId[t.id] = t; });
    tasks.forEach(function (t) {
      if (!(t.id in tl.starts) || !(t.id in tl.durations)) throw new Error("timeline must cover every task");
      if (!Number.isInteger(tl.starts[t.id]) || tl.starts[t.id] < 0) throw new Error("invalid task start time");
      if (!isPosInt(tl.durations[t.id])) throw new Error("invalid task duration");
    });
    var s = function (id) { return tl.starts[id]; }, e = function (id) { return endOf(tl, id); };
    var token = [], engine = [], interval = [], lifetime = [], pairFirst = null;

    tasks.forEach(function (t) {
      t.deps.forEach(function (dep) {
        if (e(dep) > s(t.id)) token.push({ dep: dep, task: t.id, done: e(dep), start: s(t.id),
          message: "completion token " + dep + "->" + t.id + ": done=" + e(dep) + ", start=" + s(t.id) });
      });
    });
    for (var i = 0; i < tasks.length; i++) {
      for (var j = i + 1; j < tasks.length; j++) {
        var a = tasks[i], b = tasks[j];
        var lo = Math.max(s(a.id), s(b.id)), hi = Math.min(e(a.id), e(b.id));
        if (!(lo < hi)) continue;
        if (a.engine === b.engine) {
          var ev = { a: a.id, b: b.id, engine: a.engine, from: lo, to: hi,
            message: "engine conflict " + a.engine + ": " + a.id + ", " + b.id };
          engine.push(ev);
          if (!pairFirst) pairFirst = ev;
          continue;
        }
        var c = conflictingAccesses(a, b);
        if (c.length) {
          var iv = { a: a.id, b: b.id, buffers: c.map(function (x) { return x[0]; }), from: lo, to: hi,
            message: "buffer lifetime conflict " + a.id + ", " + b.id + ": " + pyTuples(c) };
          interval.push(iv);
          if (!pairFirst) pairFirst = iv;
        }
      }
    }
    var versions = valueVersions(tasks, tl);
    versions.forEach(function (v) {
      tasks.forEach(function (x) {
        if (x.id === v.writer || v.readers.indexOf(x.id) >= 0) return;
        var writes = x.accesses.some(function (a) { return a.buffer === v.buffer && a.mode.indexOf("w") >= 0; });
        if (!writes) return;
        var lo2 = Math.max(s(x.id), v.start), hi2 = Math.min(e(x.id), v.end);
        if (!(lo2 < hi2)) return;
        v.violated = true;
        lifetime.push({ writer: x.id, buffer: v.buffer, tile: v.tile, version: v.writer, lastReader: v.lastReader,
          live: [v.start, v.end], write: [s(x.id), e(x.id)], from: lo2, to: hi2,
          message: x.id + " 쓰기 [" + s(x.id) + "," + e(x.id) + ")가 " + v.buffer + "의 tile " + v.tile +
            " 값 수명 [" + v.start + "," + v.end + ")과 겹침 (정의 " + v.writer + " → 마지막 사용 " + (v.lastReader || v.writer) + ")" });
      });
    });
    function res(list) { return { ok: list.length === 0, violations: list, first: list.length ? list[0].message : null }; }
    var toyMsg = token.length ? token[0].message : pairFirst ? pairFirst.message : null;
    return {
      token: res(token), engine: res(engine), interval: res(interval), lifetime: res(lifetime),
      versions: versions,
      toy: { ok: toyMsg === null, message: toyMsg },
      ok: !token.length && !engine.length && !interval.length && !lifetime.length
    };
  }

  /* ==================================================================
   * Numeric execution with tile tags (accelerator.py execute_tiles + check)
   * Operands are captured at issue, outputs committed at completion; at one
   * time point completions commit before new tasks read. Unlike the toy, this
   * does not call validate_timeline first: the checks above are reported
   * separately, and this runs on any timeline.
   * ================================================================== */
  var WEIGHTS = [[2, 1], [1, 3]];
  function inputTile(k) { return [[k + 1, -k - 2], [k + 3, k - 1]]; }
  function matmul(x) {
    return [0, 1].map(function (i) { return [0, 1].map(function (j) { return x[i][0] * WEIGHTS[0][j] + x[i][1] * WEIGHTS[1][j]; }); });
  }
  function epilogue(x) { return x.map(function (row) { return row.map(function (v) { return Math.max(0, v + 1); }); }); }
  function referenceTiles(tiles) {
    var m = {};
    for (var k = 0; k < tiles; k++) m[k] = [[k + 1, 0], [3 * k + 6, 4 * k + 1]];
    return m;
  }

  function executeTiles(tasks, tl) {
    var startsAt = new Map(), completions = new Map(), timesSet = new Set();
    tasks.forEach(function (t) {
      var st = tl.starts[t.id];
      if (!startsAt.has(st)) startsAt.set(st, []);
      startsAt.get(st).push(t);
      timesSet.add(st); timesSet.add(endOf(tl, t.id));
    });
    var times = Array.from(timesSet).sort(function (a, b) { return a - b; });
    var memory = {}, output = {};
    for (var n = 0; n < times.length; n++) {
      var now = times[n];
      (completions.get(now) || []).forEach(function (c) {
        if (c.task.kind === "S") output[c.task.tile] = c.value;
        else memory[c.dest] = { tile: c.task.tile, value: c.value };
      });
      var list = startsAt.get(now) || [];
      for (var i = 0; i < list.length; i++) {
        var task = list[i], value, dest;
        if (task.kind === "L") {
          value = inputTile(task.tile);
          dest = task.accesses[0].buffer;
        } else {
          var source = task.accesses.filter(function (a) { return a.mode.indexOf("r") >= 0; })[0].buffer;
          if (!(source in memory) || memory[source].tile !== task.tile) {
            return { ok: false, task: task.id, buffer: source, time: now, output: output,
              found: source in memory ? memory[source].tile : null,
              message: task.id + ": stale/unavailable tile in " + source };
          }
          value = memory[source].value;
          if (task.kind === "T") value = matmul(value);
          else if (task.kind === "V") value = epilogue(value);
          var w = task.accesses.filter(function (a) { return a.mode.indexOf("w") >= 0; })[0];
          dest = w ? w.buffer : null;
        }
        var end = endOf(tl, task.id);
        if (!completions.has(end)) completions.set(end, []);
        completions.get(end).push({ task: task, dest: dest, value: value });
      }
    }
    var tiles = tasks.reduce(function (m, t) { return Math.max(m, t.tile + 1); }, 0);
    var expected = referenceTiles(tiles);
    if (JSON.stringify(output) !== JSON.stringify(expected)) {
      return { ok: false, output: output, expected: expected, message: "tile output mismatch" };
    }
    return { ok: true, output: output, expected: expected, message: tiles + " tiles 일치" };
  }

  /* ==================================================================
   * II_tile lower bound: per engine, the busy cycles one tile needs.
   * Shared DMA carries both L and S, so its occupancy is L+S.
   * ================================================================== */
  function lowerBoundII(o) {
    o = o || {};
    var d = Object.assign({}, NOMINAL, o.durations || {});
    var occ = flag(o.shared, false)
      ? { DMA: d.L + d.S, TENSOR: d.T, VECTOR: d.V }
      : { LOAD: d.L, TENSOR: d.T, VECTOR: d.V, STORE: d.S };
    var best = null;
    Object.keys(occ).forEach(function (k) { if (best === null || occ[k] > occ[best]) best = k; });
    return { value: occ[best], engine: best, perEngine: occ };
  }

  /* fixed counter-example for the toy checker: buffers=1, no reuse edges */
  function gapScenario() {
    var tasks = tileTasks({ tiles: 2, buffers: 1, shared: false, reuse: false });
    var starts = { L0: 0, L1: 4, T0: 8, V0: 14, S0: 16, T1: 19, V1: 25, S1: 27 };
    return { tasks: tasks, timeline: timeline(starts, nominalDurations(tasks)),
      options: { tiles: 2, buffers: 1, shared: false, reuse: false } };
  }

  function engineOrder(shared) { return shared ? ["DMA", "TENSOR", "VECTOR"] : ["LOAD", "TENSOR", "VECTOR", "STORE"]; }

  /* One-call driver used by the widget: options as in CONTRACT §7. */
  function simulateTiles(o) {
    o = o || {};
    var opts = {
      tiles: def(o.tiles, 6), buffers: def(o.buffers, 2), shared: flag(o.shared, false), reuse: flag(o.reuse, true),
      mode: o.mode === "tokens" ? "tokens" : "static", jitter: flag(o.jitter, false), seed: def(o.seed, DEFAULT_SEED),
      durations: Object.assign({}, NOMINAL, o.durations || {}), policy: o.policy === "store-first" ? "store-first" : "source",
      scenario: o.scenario === "gap" ? "gap" : null,
      sample: o.sample === "table9-1" ? "table9-1" : "generated"
    };
    var tasks, tl, plan = null, actual;
    if (opts.scenario === "gap") {
      var g = gapScenario();
      tasks = g.tasks; tl = g.timeline;
      Object.assign(opts, g.options, { mode: "static", jitter: false, durations: Object.assign({}, NOMINAL) });
    } else {
      if (opts.sample === "table9-1") {
        if (opts.tiles > 6) throw new Error("Table 9.1 supports at most six tiles");
        opts.durations = Object.assign({}, NOMINAL);
      }
      tasks = tileTasks(opts);
      actual = opts.sample === "table9-1" ? table91Durations(tasks) : opts.jitter ? jitterDurations(tasks, opts.seed) : nominalDurations(tasks);
      if (opts.mode === "static") {
        plan = staticPlan(tasks, { policy: opts.policy });
        tl = timeline(plan.starts, actual);
      } else {
        tl = tokenSchedule(tasks, actual, { policy: opts.policy });
      }
    }
    var tStarts = tasks.filter(function (t) { return t.kind === "T"; }).map(function (t) { return tl.starts[t.id]; });
    var gaps = [];
    for (var i = 1; i < tStarts.length; i++) gaps.push(tStarts[i] - tStarts[i - 1]);
    return {
      options: opts, tasks: tasks, timeline: tl, plan: plan, makespan: tl.makespan,
      checks: validateTimeline(tasks, tl), numeric: executeTiles(tasks, tl),
      lowerBound: lowerBoundII(opts), tensorStarts: tStarts, tensorGaps: gaps,
      steadyInterval: gaps.length ? gaps[gaps.length - 1] : null,
      engines: engineOrder(opts.shared)
    };
  }

  /* text listing identical to accelerator.py format_timeline */
  function formatTimeline(tasks, tl) {
    var lines = ["makespan=" + tl.makespan + " cycles"];
    tasks.slice().sort(function (a, b) { return tl.starts[a.id] - tl.starts[b.id] || cmpStr(a.id, b.id); }).forEach(function (t) {
      lines.push(t.id.padEnd(4) + " " + t.engine.padEnd(6) + " [" + String(tl.starts[t.id]).padStart(3) + "," +
        String(endOf(tl, t.id)).padStart(3) + ") after=" + (t.deps.join(",") || "-"));
    });
    return lines.join("\n");
  }

  /* ==================================================================
   * Static block + completion flag model (course only, not in the toy)
   *
   * One asynchronous DMA engine loads block inputs in order. Load k starts
   * when the DMA is idle (load k-1 finished) and its buffer slot k % buffers
   * is free, i.e. block k-buffers has ended on the core. Actual DMA time is
   * dma + randInt(0, jitter) from mulberry32(seed), one draw per block in
   * order. flag_k = end of load k.
   * The core runs blocks in order. A block is a fixed bundle sequence of
   * length blen; its internal ops issue at T_B + δ (δ fixed, below).
   *   mode "flag"  : T_B(k) = max(flag_k, end(k-1)).
   *   mode "static": a plan is computed once with nominal DMA time (the same
   *                  rule, no jitter); the core then starts each block at its
   *                  planned T_B no matter when the flag actually rises. A
   *                  block whose planned start < actual flag_k is a violation.
   * stall_k = T_B(k) - end(k-1) (end(-1) = 0): core cycles spent waiting.
   * ================================================================== */
  /* Korean subject particle after a number read aloud in Sino-Korean:
   * 이/가 depends on the last syllable (2 이, 4 사, 5 오, 9 구 -> 가). */
  function subjectParticle(n) {
    var d = Math.abs(n) % 10;
    return d === 2 || d === 4 || d === 5 || d === 9 ? "가" : "이";
  }

  function blockOps(blen) {
    return [{ op: "VLD", d: 0 }, { op: "PUSH", d: 1 }, { op: "MMA", d: 2 }, { op: "POP", d: blen - 2 }, { op: "VST", d: blen - 1 }];
  }

  function blockRun(n, B, blen, durs, fixedTB) {
    var blocks = [], loadEnd = 0, prevEnd = 0;
    for (var k = 0; k < n; k++) {
      var slotFree = k >= B ? blocks[k - B].end : 0;
      var ls = Math.max(loadEnd, slotFree), le = ls + durs[k];
      loadEnd = le;
      var tb = fixedTB ? fixedTB[k] : Math.max(le, prevEnd);
      var blk = { k: k, loadStart: ls, loadEnd: le, flag: le, slotFree: slotFree, dma: durs[k],
        start: tb, end: tb + blen, stall: tb - prevEnd, violation: tb < le };
      blocks.push(blk);
      prevEnd = blk.end;
    }
    return blocks;
  }

  function blockFlag(o) {
    o = o || {};
    var n = def(o.blocks, 6), B = def(o.buffers, 2), dma = def(o.dma, 5), jitter = def(o.jitter, 4);
    var seed = def(o.seed, DEFAULT_SEED), blen = def(o.blen, 6), mode = o.mode === "static" ? "static" : "flag";
    if (!(n >= 1) || !(B >= 1) || !(dma >= 1) || !(jitter >= 0) || !(blen >= 5)) throw new Error("blocks, buffers, dma >= 1, jitter >= 0, blen >= 5 required");
    var rng = mulberry32(seed), actual = [], nominal = [];
    for (var k = 0; k < n; k++) { nominal.push(dma); actual.push(dma + randInt(rng, 0, jitter)); }
    var plan = blockRun(n, B, blen, nominal, null);
    var blocks = mode === "flag" ? blockRun(n, B, blen, actual, null)
      : blockRun(n, B, blen, actual, plan.map(function (b) { return b.start; }));
    var violations = [];
    blocks.forEach(function (b, i) {
      b.planned = plan[i].start;
      if (b.violation) {
        b.message = "블록 " + b.k + subjectParticle(b.k) + " 입력 준비 전 시작 (T_B=" + b.start + ", flag=" + b.flag + ")";
        violations.push(b.message);
      }
    });
    var makespan = blocks.reduce(function (m, b) { return Math.max(m, b.end, b.loadEnd); }, 0);
    var totalStall = blocks.reduce(function (m, b) { return m + b.stall; }, 0);
    return { mode: mode, blocks: blocks, plan: plan, makespan: makespan, totalStall: totalStall,
      violations: violations, ops: blockOps(blen), dmaDurations: actual, blen: blen };
  }

  /* ==================================================================
   * Bounded FIFO admission (queues.py run_queues), exact port.
   * Maps keep insertion order like Python dicts, so trace order matches.
   * snapshots[0] is the initial state; snapshots[i] is the state right after
   * trace line i (1-based). They are extra and do not affect the trace.
   * ================================================================== */
  function runQueues(commands, depth) {
    if (!(depth >= 1)) throw new Error("queue depth must be positive");
    var ids = new Set(commands.map(function (c) { return c.id; }));
    if (ids.size !== commands.length || commands.some(function (c) {
      return !(def(c.duration, 1) >= 1) || !(c.deps || []).every(function (d) { return ids.has(d); });
    })) throw new Error("invalid command stream");
    var engines = [];
    commands.forEach(function (c) { if (engines.indexOf(c.engine) < 0) engines.push(c.engine); });
    var queues = new Map(), running = new Map(), done = new Set(), trace = [], snapshots = [];
    var pc = 0, now = 0, total = commands.length;
    function q(e) { if (!queues.has(e)) queues.set(e, []); return queues.get(e); }
    function deps(c) { return c.deps || []; }
    function snap() {
      var rq = {}, rr = {};
      engines.forEach(function (e) { rq[e] = (queues.get(e) || []).map(function (c) { return c.id; }); });
      running.forEach(function (v, e) { rr[e] = { id: v.cmd.id, end: v.end }; });
      snapshots.push({ step: trace.length, line: trace.length ? trace[trace.length - 1] : null, now: now, pc: pc,
        queues: rq, running: rr, done: Array.from(done).sort(cmpStr) });
    }
    function log(line) { trace.push(line); snap(); }
    function result(status) {
      return { status: status, cycles: now, completed: Array.from(done).sort(cmpStr), trace: trace,
        snapshots: snapshots, engines: engines, commands: commands, depth: depth };
    }
    snap();
    while (done.size < total) {
      Array.from(running.entries()).forEach(function (e) {
        if (e[1].end === now) {
          done.add(e[1].cmd.id);
          running.delete(e[0]);
          log(now + ": complete " + e[1].cmd.id);
        }
      });
      while (pc < total) {
        var c = commands[pc];
        if (q(c.engine).length >= depth) {
          log(now + ": producer blocked at " + c.id + ": " + c.engine + " FIFO full");
          break;
        }
        q(c.engine).push(c);
        pc += 1;
        log(now + ": enqueue " + c.id);
      }
      var started = false;
      queues.forEach(function (queue, engine) {
        if (!running.has(engine) && queue.length && deps(queue[0]).every(function (d) { return done.has(d); })) {
          var cmd = queue.shift();
          running.set(engine, { cmd: cmd, end: now + def(cmd.duration, 1) });
          log(now + ": start " + cmd.id);
          started = true;
        }
      });
      if (done.size === total) break;
      if (!running.size) {
        queues.forEach(function (queue, engine) {
          if (queue.length) {
            var waits = deps(queue[0]).filter(function (d) { return !done.has(d); });
            waits = Array.from(new Set(waits)).sort(cmpStr);
            log(now + ": " + engine + " head " + queue[0].id + " waits for " + pyList(waits));
          }
        });
        return result("deadlock");
      }
      if (started && pc < total) now += 1;
      else now = Math.min.apply(null, Array.from(running.values()).map(function (r) { return r.end; }));
    }
    return result("completed");
  }

  function cmd(id, engine, deps) { return { id: id, engine: engine, deps: deps || [], duration: 1 }; }

  /* admission: queues.py admission_example.
   * pipeline : two engines, M (matrix) and V (vector), three tiles, emitted
   *            grouped by engine: the first matmul of every tile (M0-M2), then
   *            the second matmul of every tile (M3-M5, each waiting for that
   *            tile's vector result V0-V2), then the vector work (Vk waits Mk).
   *            The M FIFO must hold M3, M4, M5 while M3 waits for V0, so
   *            depth 1 and 2 deadlock and depth 3 completes. */
  var QUEUE_PRESETS = {
    admission: [cmd("A0", "A", ["B0"]), cmd("A1", "A"), cmd("B0", "B")],
    pipeline: [cmd("M0", "M"), cmd("M1", "M"), cmd("M2", "M"),
      cmd("M3", "M", ["V0"]), cmd("M4", "M", ["V1"]), cmd("M5", "M", ["V2"]),
      cmd("V0", "V", ["M0"]), cmd("V1", "V", ["M1"]), cmd("V2", "V", ["M2"])]
  };

  /* Stable producer-first order: repeatedly emit the first not-yet-emitted
   * command (in source order) whose deps have all been emitted. */
  function producerFirstOrder(commands) {
    var left = commands.slice(), out = [], emitted = new Set();
    while (left.length) {
      var i = left.findIndex(function (c) { return (c.deps || []).every(function (d) { return emitted.has(d); }); });
      if (i < 0) throw new Error("cyclic command dependencies");
      emitted.add(left[i].id);
      out.push(left.splice(i, 1)[0]);
    }
    return out;
  }

  /* order "producer-first": admission uses the toy's exact reorder
   * (commands[2], commands[0], commands[1]) = B0, A0, A1 (__main__.py);
   * other presets use producerFirstOrder. */
  function queuePreset(name, order) {
    var base = (QUEUE_PRESETS[name] || QUEUE_PRESETS.admission).map(function (c) {
      return { id: c.id, engine: c.engine, deps: c.deps.slice(), duration: c.duration };
    });
    if (order !== "producer-first") return base;
    if (!QUEUE_PRESETS[name] || name === "admission") return [base[2], base[0], base[1]];
    return producerFirstOrder(base);
  }

  return {
    NOMINAL: NOMINAL, DEFAULT_SEED: DEFAULT_SEED,
    mulberry32: mulberry32, randInt: randInt,
    tileTasks: tileTasks, tokenSchedule: tokenSchedule, staticPlan: staticPlan, jitterDurations: jitterDurations,
    validateTimeline: validateTimeline, valueVersions: valueVersions, executeTiles: executeTiles,
    referenceTiles: referenceTiles, lowerBoundII: lowerBoundII, gapScenario: gapScenario,
    simulateTiles: simulateTiles, formatTimeline: formatTimeline, engineOrder: engineOrder,
    blockFlag: blockFlag, blockOps: blockOps,
    runQueues: runQueues, QUEUE_PRESETS: QUEUE_PRESETS, producerFirstOrder: producerFirstOrder, queuePreset: queuePreset
  };
});
