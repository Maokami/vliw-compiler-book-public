/* VLIW course — core engine (pure computation, no DOM).
 *
 * A line-by-line port of the toy compiler in ../../vliw_lab/:
 *   model.py      reservations, capacity, dependencies, tiny_machine, axpy
 *   schedule.py   topological, heights, fits/reserve, list_schedule, serial, makespan, validate
 *   exact.py      resource_bound, lower_bound, exact_schedule (horizon loop, node counting)
 *   modulo.py     recurrence_bound, modulo_schedule (search order, limits, node counting), validate_modulo
 *   registers.py  live_intervals, peak_pressure, allocate
 * Additions that the toy does not have (marked "course extension"): strict-LEQ and EQ lifetime contracts,
 * per-cycle trace of list scheduling, modulo MRT / unrolled grid / MaxLive / MVE factor,
 * the "dot" kernel, the instruction-encoding cost model, the chapter 8 region module (CFG, profile,
 * trace selection, tail duplication, block / superblock / if-converted schedules, timed path executor), and the
 * chapter 9 loop module (alias / speculative / unroll-and-jam / scalar-replaced bodies, timed pointer AXPY).
 *
 * Conventions: a schedule is a plain object {opId: issueCycle}. Intervals are half-open.
 * Errors that the toy raises as LabError are thrown as Error here; schedule checks
 * (validate, validateModulo) return a list of violation strings instead of throwing.
 */
(function (root, f) {
  if (typeof module === "object" && module.exports) module.exports = f();
  else root.VLCore = f();
})(this, function () {
  "use strict";

  /* ------------------------------------------------------------------ helpers */
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function copy(o) { var r = {}; for (var k in o) if (has(o, k)) r[k] = o[k]; return r; }
  function ceilDiv(a, b) { return Math.floor((a + b - 1) / b); }
  function isInt(v) { return typeof v === "number" && isFinite(v) && Math.floor(v) === v; }
  function indexBy(ops) { var m = {}; ops.forEach(function (op) { m[op.id] = op; }); return m; }
  function fail(msg) { throw new Error(msg); }

  /* ------------------------------------------------------------------ model.py */
  function use(resource, offset, duration, amount) {
    return { resource: resource, offset: offset || 0, duration: duration || 1, amount: amount || 1 };
  }
  function spec(latency, uses) { return { latency: latency, uses: uses }; }
  function extent(s) {
    var e = s.latency;
    s.uses.forEach(function (u) { e = Math.max(e, u.offset + u.duration); });
    return e;
  }

  /* tiny_machine(shared_memory, mul_interval) plus course knobs for LD/MUL latency. */
  function tinyMachine(o) {
    o = o || {};
    var mi = o.mulInterval == null ? 1 : o.mulInterval;
    var ld = o.ldLat == null ? 2 : o.ldLat;
    var ml = o.mulLat == null ? 3 : o.mulLat;
    [mi, ld, ml].forEach(function (v) { if (!isInt(v) || v < 1) fail("latency and multiply interval must be positive integers"); });
    return {
      issueWidth: 4,
      specs: {
        load: spec(ld, [use("LD")]),
        mul: spec(ml, [use("MUL", 0, mi)]),
        add: spec(1, [use("ADD")]),
        store: spec(1, [use("ST")]),
        copy: spec(1, [use("ADD")])
      },
      capacities: { LD: 1, MUL: 1, ADD: 1, ST: 1, bank0: 1, bank1: 1 },
      banks: { x: "bank0", y: o.shared ? "bank0" : "bank1" }
    };
  }

  /* Does op access memory (and so take the bank of op.array at issue)? A spec may say so with
   * `memory: true|false` (course extension, ch. 10: clustered opcodes such as "load.1"). A spec that says
   * nothing keeps the toy's rule: the opcode is load or store. */
  function accessesMemory(op, machine) {
    var s = machine.specs[op.opcode];
    if (s && s.memory != null) return s.memory === true;
    return op.opcode === "load" || op.opcode === "store";
  }

  /* Every occupied [resource, relative cycle, amount], including the issue slot. */
  function reservations(op, machine) {
    var out = [["issue", 0, 1]];
    machine.specs[op.opcode].uses.forEach(function (u) {
      for (var off = u.offset; off < u.offset + u.duration; off++) out.push([u.resource, off, u.amount]);
    });
    if (accessesMemory(op, machine) && op.array != null && has(machine.banks, op.array))
      out.push([machine.banks[op.array], 0, 1]);
    return out;
  }
  function capacity(machine, resource) {
    return resource === "issue" ? machine.issueWidth : machine.capacities[resource];
  }

  /* The toy's AXPY program: L_i load x[i]; M_i = L_i*a; A_i = M_i+b; S_i store y[i]. */
  function axpy(n, a, b) {
    n = n == null ? 8 : n; a = a == null ? 3 : a; b = b == null ? 7 : b;
    if (!isInt(n) || n < 0) fail("iteration count must be nonnegative");
    var ops = [], x = [], y = [];
    for (var i = 0; i < n; i++) {
      ops.push({ id: "L" + i, opcode: "load", args: [], array: "x", index: i });
      ops.push({ id: "M" + i, opcode: "mul", args: ["L" + i, a], array: null, index: null });
      ops.push({ id: "A" + i, opcode: "add", args: ["M" + i, b], array: null, index: null });
      ops.push({ id: "S" + i, opcode: "store", args: ["A" + i], array: "y", index: i });
      x.push(i + 1); y.push(0);
    }
    return { ops: ops, memory: { x: x, y: y } };
  }

  /* examples/greedy-trap.json */
  function greedyTrap() {
    function op(id, opcode, args, array, index) {
      return { id: id, opcode: opcode, args: args, array: array == null ? null : array, index: index == null ? null : index };
    }
    return {
      ops: [
        op("n0", "copy", [1]), op("n1", "copy", ["n0"]), op("n2", "copy", [2]),
        op("n3", "mul", [2, "n2"]), op("n4", "mul", ["n1", "n2"]), op("n5", "mul", ["n2", "n0"]),
        op("s0", "store", ["n3"], "y", 0), op("s1", "store", ["n4"], "y", 1), op("s2", "store", ["n5"], "y", 2)
      ],
      memory: { y: [0, 0, 0] }
    };
  }

  /* Data edges (producer latency) + exact-address memory edges involving a store.
   * Insertion order follows the Python dict (a re-set key keeps its first position). */
  function dependencies(program, machine) {
    var byId = indexBy(program.ops);
    var keys = [], edges = {};
    function put(src, dst, latency, reason) {
      var k = src + "\u0000" + dst;
      if (!has(edges, k)) keys.push(k);
      edges[k] = { src: src, dst: dst, latency: latency, distance: 0, reason: reason };
    }
    program.ops.forEach(function (op, i) {
      (op.args || []).forEach(function (arg) {
        if (typeof arg === "string") {
          if (!has(byId, arg)) fail(op.id + ": use before definition");
          put(arg, op.id, machine.specs[byId[arg].opcode].latency, "data");
        }
      });
      if (op.opcode !== "load" && op.opcode !== "store") return;
      for (var j = 0; j < i; j++) {
        var pred = program.ops[j];
        if ((pred.opcode === "load" || pred.opcode === "store") && pred.array === op.array &&
            pred.index === op.index && (pred.opcode === "store" || op.opcode === "store"))
          put(pred.id, op.id, machine.specs[pred.opcode].latency, "memory");
      }
    });
    return keys.map(function (k) { return edges[k]; });
  }

  /* ------------------------------------------------------------------ schedule.py */
  /* Repeated ready waves, each wave in source order. */
  function topological(ops, edges) {
    var ids = ops.map(function (op) { return op.id; });
    var preds = {};
    ids.forEach(function (i) { if (has(preds, i)) fail("duplicate operation id"); preds[i] = []; });
    edges.forEach(function (e) {
      if (!has(preds, e.src) || !has(preds, e.dst) || (e.distance || 0) !== 0 || e.latency < 0)
        fail("invalid finite dependence edge");
      if (preds[e.dst].indexOf(e.src) < 0) preds[e.dst].push(e.src);
    });
    var order = [], done = {};
    while (order.length < ids.length) {
      var ready = ids.filter(function (i) {
        return !done[i] && preds[i].every(function (p) { return done[p]; });
      });
      if (!ready.length) fail("cyclic finite dependence graph");
      ready.forEach(function (i) { order.push(i); done[i] = true; });
    }
    return order;
  }

  /* Longest dependence latency to the end, including final resource drain (extent). */
  function heights(ops, edges, machine) {
    var order = topological(ops, edges), byId = indexBy(ops), out = {}, h = {};
    edges.forEach(function (e) { (out[e.src] = out[e.src] || []).push(e); });
    for (var i = order.length - 1; i >= 0; i--) {
      var node = order[i], best = extent(machine.specs[byId[node].opcode]);
      (out[node] || []).forEach(function (e) { best = Math.max(best, e.latency + h[e.dst]); });
      h[node] = best;
    }
    return h;
  }

  function slotKey(resource, t, period) { return resource + "@" + (period == null ? t : ((t % period) + period) % period); }

  /* First over-capacity (resource, cycle) if op were placed at start, else null. */
  function conflict(op, start, used, machine, period) {
    var delta = {}, keys = [], res = {};
    reservations(op, machine).forEach(function (r) {
      var k = slotKey(r[0], start + r[1], period);
      if (!has(delta, k)) { keys.push(k); delta[k] = 0; res[k] = r[0]; }
      delta[k] += r[2];
    });
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if ((used[k] || 0) + delta[k] > capacity(machine, res[k]))
        return { resource: res[k], cycle: Number(k.slice(k.lastIndexOf("@") + 1)) };
    }
    return null;
  }
  function fits(op, start, used, machine, period) { return conflict(op, start, used, machine, period) === null; }
  function reserve(op, start, used, machine, sign, period) {
    sign = sign == null ? 1 : sign;
    reservations(op, machine).forEach(function (r) {
      var k = slotKey(r[0], start + r[1], period);
      used[k] = (used[k] || 0) + sign * r[2];
    });
  }

  /* Cycle-driven list scheduling, priority (-height, topological rank).
   * If `trace` is an array, one entry per cycle is pushed (course extension):
   *   {t, ready:[{id,h,placed,conflict}], placed:[ids], waiting:[{id, readyAt}]} */
  function listSchedule(ops, edges, machine, trace) {
    var order = topological(ops, edges), h = heights(ops, edges, machine);
    ops.forEach(function (op) {
      if (!fits(op, 0, {}, machine)) fail(op.id + ": operation exceeds resource capacity even in isolation");
    });
    var rank = {};
    order.forEach(function (n, i) { rank[n] = i; });
    var preds = {};
    edges.forEach(function (e) { (preds[e.dst] = preds[e.dst] || []).push(e); });
    var pending = ops.slice(), starts = {}, used = {}, t = 0;
    function readyAt(op) {
      var r = 0;
      var ps = preds[op.id] || [];
      for (var i = 0; i < ps.length; i++) {
        if (!has(starts, ps[i].src)) return null;
        r = Math.max(r, starts[ps[i].src] + ps[i].latency);
      }
      return r;
    }
    while (pending.length) {
      var ready = pending.filter(function (op) { var r = readyAt(op); return r !== null && r <= t; });
      ready.sort(function (a, b) { return (h[b.id] - h[a.id]) || (rank[a.id] - rank[b.id]); });
      var step = trace ? { t: t, ready: [], placed: [], waiting: [] } : null;
      if (step) pending.forEach(function (op) {
        var r = readyAt(op);
        if (r !== null && r > t) step.waiting.push({ id: op.id, readyAt: r });
      });
      ready.forEach(function (op) {
        var c = conflict(op, t, used, machine);
        if (!c) {
          starts[op.id] = t;
          reserve(op, t, used, machine);
          pending.splice(pending.indexOf(op), 1);
        }
        if (step) {
          step.ready.push({ id: op.id, h: h[op.id], placed: !c, conflict: c });
          if (!c) step.placed.push(op.id);
        }
      });
      if (step) trace.push(step);
      t += 1;
    }
    var bad = validate(ops, edges, machine, starts);
    if (bad.length) fail("internal: list schedule failed its own check: " + bad[0]);
    return starts;
  }

  /* Deliberately conservative baseline: each op waits for the previous op's extent. */
  function serialSchedule(program, machine) {
    var starts = {}, t = 0;
    program.ops.forEach(function (op) { starts[op.id] = t; t += extent(machine.specs[op.opcode]); });
    return starts;
  }

  function compileProgram(program, machine, trace) {
    return listSchedule(program.ops, dependencies(program, machine), machine, trace);
  }

  function makespan(ops, machine, starts) {
    var m = 0;
    ops.forEach(function (op) { m = Math.max(m, starts[op.id] + extent(machine.specs[op.opcode])); });
    return m;
  }

  /* Independent checker. Returns a list of violation strings (empty = valid).
   * Order mirrors the toy: coverage, dependences in edge order, resources by (name, cycle). */
  function validate(ops, edges, machine, starts) {
    var out = [], ids = {};
    ops.forEach(function (op) { ids[op.id] = true; });
    var missing = ops.filter(function (op) { return !has(starts, op.id) || !isInt(starts[op.id]) || starts[op.id] < 0; });
    missing.forEach(function (op) { out.push(op.id + ": 시작 cycle이 0 이상의 정수가 아님"); });
    if (missing.length) return out;
    edges.forEach(function (e) {
      if (!ids[e.src] || !ids[e.dst]) { out.push("알 수 없는 의존성 " + e.src + "→" + e.dst); return; }
      var gap = starts[e.dst] - starts[e.src];
      if (gap < e.latency)
        out.push("의존성 " + e.src + "→" + e.dst + ": 간격 " + e.latency + " 필요, 실제 " + gap);
    });
    var occ = {}, keys = [];
    ops.forEach(function (op) {
      reservations(op, machine).forEach(function (r) {
        var t = starts[op.id] + r[1], k = r[0] + "\u0000" + t;
        if (!has(occ, k)) { occ[k] = { resource: r[0], t: t, users: [] }; keys.push(k); }
        for (var a = 0; a < r[2]; a++) occ[k].users.push(op.id);
      });
    });
    keys.map(function (k) { return occ[k]; })
      .sort(function (a, b) { return a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : a.t - b.t; })
      .forEach(function (o) {
        var cap = capacity(machine, o.resource);
        if (o.users.length > cap)
          out.push("자원 " + o.resource + " @ cycle " + o.t + ": " + o.users.join(", ") + " (용량 " + cap + ")");
      });
    return out;
  }

  /* Ops issued per cycle (course helper for bundle tables). */
  function bundles(ops, starts, length) {
    var rows = [];
    for (var t = 0; t < length; t++) rows.push([]);
    ops.forEach(function (op) { var t = starts[op.id]; if (t >= 0 && t < length) rows[t].push(op.id); });
    return rows;
  }

  /* ------------------------------------------------------------------ exact.py */
  /* Per-resource demand in first-seen order (course extension of resource_bound). */
  function resourceDemand(ops, machine) {
    var demand = {}, order = [];
    ops.forEach(function (op) {
      reservations(op, machine).forEach(function (r) {
        if (!has(demand, r[0])) { demand[r[0]] = 0; order.push(r[0]); }
        demand[r[0]] += r[2];
      });
    });
    return order.map(function (r) {
      var cap = capacity(machine, r);
      return { resource: r, demand: demand[r], capacity: cap, bound: ceilDiv(demand[r], cap) };
    });
  }
  function resourceBound(ops, machine) {
    return resourceDemand(ops, machine).reduce(function (m, x) { return Math.max(m, x.bound); }, 0);
  }
  function criticalPath(ops, edges, machine) {
    var h = heights(ops, edges, machine), m = 0;
    for (var k in h) if (has(h, k)) m = Math.max(m, h[k]);
    return m;
  }
  function lowerBound(ops, edges, machine) {
    return Math.max(resourceBound(ops, machine), criticalPath(ops, edges, machine));
  }

  /* Horizon loop from the lower bound; DFS in topological order; one node per tried start.
   * Returns {starts, status, lower, upper, nodes, incumbent, horizons:[{horizon,result,nodes}]}. */
  function exactSchedule(ops, edges, machine, budget) {
    if (budget == null) budget = 100000;
    if (!isInt(budget) || budget < 0) fail("search budget must be nonnegative");
    var incumbent = listSchedule(ops, edges, machine);
    var upper = makespan(ops, machine, incumbent);
    var lower = lowerBound(ops, edges, machine);
    var order = topological(ops, edges), byId = indexBy(ops);
    var remaining = heights(ops, edges, machine);
    var preds = {};
    edges.forEach(function (e) { (preds[e.dst] = preds[e.dst] || []).push(e); });
    var nodes = 0, horizons = [], EXHAUSTED = { exhausted: true };
    function base(starts, status, lo, hi) {
      return { starts: starts, status: status, lower: lo, upper: hi, nodes: nodes,
               incumbent: incumbent, horizons: horizons, lowerBound: lower,
               resourceBound: resourceBound(ops, machine), criticalPath: criticalPath(ops, edges, machine) };
    }
    for (var horizon = lower; horizon < upper; horizon++) {
      var starts = {}, used = {}, before = nodes;
      var search = (function (H) {
        return function search(index) {
          if (index === order.length) return copy(starts);
          var node = order[index], op = byId[node];
          var release = 0;
          (preds[node] || []).forEach(function (e) { release = Math.max(release, starts[e.src] + e.latency); });
          var latest = H - remaining[node];
          for (var t = release; t <= latest; t++) {
            if (nodes >= budget) throw EXHAUSTED;
            nodes += 1;
            if (!fits(op, t, used, machine)) continue;
            starts[node] = t;
            reserve(op, t, used, machine, 1);
            var answer = search(index + 1);
            if (answer) return answer;
            reserve(op, t, used, machine, -1);
            delete starts[node];
          }
          return null;
        };
      })(horizon);
      var answer;
      try { answer = search(0); }
      catch (x) {
        if (x !== EXHAUSTED) throw x;
        horizons.push({ horizon: horizon, result: "budget_exhausted", nodes: nodes - before });
        return base(incumbent, "budget_exhausted", horizon, upper);
      }
      if (answer) {
        horizons.push({ horizon: horizon, result: "found", nodes: nodes - before });
        if (validate(ops, edges, machine, answer).length) fail("internal: exact schedule failed check");
        return base(answer, "optimal", horizon, horizon);
      }
      horizons.push({ horizon: horizon, result: "infeasible", nodes: nodes - before });
    }
    return base(incumbent, "optimal", upper, upper);
  }

  /* ------------------------------------------------------------------ modulo.py */
  function edge(src, dst, latency, distance) {
    return { src: src, dst: dst, latency: latency, distance: distance || 0, reason: "data" };
  }
  function axpyLoop() {
    return {
      ops: [{ id: "L", opcode: "load", array: "x" }, { id: "M", opcode: "mul" },
            { id: "A", opcode: "add" }, { id: "S", opcode: "store", array: "y" }],
      edges: [edge("L", "M", 2), edge("M", "A", 3), edge("A", "S", 1)]
    };
  }
  function recurrenceLoop() {
    return { ops: [{ id: "R", opcode: "mul" }], edges: [edge("R", "R", 3, 1)] };
  }
  /* Course extension: s += x[i]*y[i]; both loads use the single LD slot. */
  function dotLoop() {
    return {
      ops: [{ id: "Lx", opcode: "load", array: "x" }, { id: "Ly", opcode: "load", array: "y" },
            { id: "M", opcode: "mul" }, { id: "A", opcode: "add" }],
      edges: [edge("Lx", "M", 2), edge("Ly", "M", 2), edge("M", "A", 3), edge("A", "A", 1, 1)]
    };
  }
  var KERNELS = {
    "axpy": { label: "상수 곱-덧셈", toy: "modulo", make: function () { return { loop: axpyLoop(), machine: tinyMachine() }; } },
    "axpy-shared": { label: "상수 곱-덧셈, x·y 같은 bank", toy: "modulo --shared-memory",
      make: function () { return { loop: axpyLoop(), machine: tinyMachine({ shared: true }) }; } },
    "axpy-mul3": { label: "상수 곱-덧셈, MUL 점유 3", toy: "modulo --mul-interval 3",
      make: function () { return { loop: axpyLoop(), machine: tinyMachine({ mulInterval: 3 }) }; } },
    "recurrence": { label: "recurrence R→R (3, d=1)", toy: "modulo --kernel recurrence",
      make: function () { return { loop: recurrenceLoop(), machine: tinyMachine() }; } },
    "dot": { label: "dot (s += x·y)", toy: null,
      make: function () { return { loop: dotLoop(), machine: tinyMachine() }; } }
  };
  function moduloKernel(name) {
    var k = KERNELS[name];
    if (!k) fail("unknown kernel " + name);
    var made = k.make();
    return { name: name, label: k.label, toy: k.toy, loop: made.loop, machine: made.machine };
  }

  function loopCheck(loop, machine) {
    var ids = {};
    loop.ops.forEach(function (op) {
      if (has(ids, op.id)) fail("duplicate loop operation");
      if (!has(machine.specs, op.opcode)) fail("unknown loop opcode");
      ids[op.id] = true;
    });
    loop.edges.forEach(function (e) {
      if (!has(ids, e.src) || !has(ids, e.dst) || e.latency < 0 || e.distance < 0) fail("invalid loop dependence");
    });
  }

  /* Difference constraints; an improvement on pass |V| implies a positive cycle. */
  function dependenceFeasible(loop, ii) {
    var s = {};
    loop.ops.forEach(function (op) { s[op.id] = 0; });
    for (var pass = 0; pass < loop.ops.length; pass++) {
      var changed = false;
      loop.edges.forEach(function (e) {
        var bound = s[e.src] + e.latency - e.distance * ii;
        if (s[e.dst] < bound) { s[e.dst] = bound; changed = true; }
      });
      if (!changed) return true;
    }
    return loop.ops.length === 0;
  }
  function recurrenceBound(loop) {
    var sum = 0;
    loop.edges.forEach(function (e) { sum += e.latency; });
    for (var ii = 0; ii < sum + 2; ii++) if (dependenceFeasible(loop, ii)) return ii;
    fail("unsatisfiable zero-distance dependence cycle");
  }
  function resMII(loop, machine) { return resourceDemand(loop.ops, machine); }

  function validateModulo(loop, machine, starts, ii) {
    var out = [];
    if (!isInt(ii) || ii < 1) return ["II must be a positive integer"];
    loop.ops.forEach(function (op) {
      if (!has(starts, op.id) || !isInt(starts[op.id]) || starts[op.id] < 0) out.push(op.id + ": invalid modulo issue time");
    });
    if (out.length) return out;
    loop.edges.forEach(function (e) {
      var gap = starts[e.dst] + e.distance * ii - starts[e.src];
      if (gap < e.latency)
        out.push("modulo 의존성 " + e.src + "→" + e.dst + ", d=" + e.distance + ": " + e.latency + " 필요, 실제 " + gap);
    });
    var occ = {}, keys = [];
    loop.ops.forEach(function (op) {
      reservations(op, machine).forEach(function (r) {
        var k = slotKey(r[0], starts[op.id] + r[1], ii);
        if (!has(occ, k)) { occ[k] = { resource: r[0], n: 0 }; keys.push(k); }
        occ[k].n += r[2];
      });
    });
    keys.forEach(function (k) {
      var cap = capacity(machine, occ[k].resource);
      if (occ[k].n > cap) out.push("modulo 자원 " + k + ": 수요 " + occ[k].n + ", 용량 " + cap);
    });
    return out;
  }

  /* Bounded finite-domain search. Window per II: s(v) in [0, maxStages*II - 1].
   * Returns {starts, ii, resMII, recMII, mii, status, nodes, maxStages, rateOptimal,
   *          demand, tries:[{ii, window, nodes, result}]}. */
  function moduloSchedule(loop, machine, o) {
    o = o || {};
    var maxII = o.maxII == null ? 12 : o.maxII;
    var maxStages = o.maxStages == null ? 8 : o.maxStages;
    var budget = o.budget == null ? 200000 : o.budget;
    loopCheck(loop, machine);
    if (!(maxII >= 1) || !(maxStages >= 1) || !(budget >= 0)) fail("invalid modulo search limits");
    var demand = resourceDemand(loop.ops, machine);
    var res = demand.reduce(function (m, x) { return Math.max(m, x.bound); }, 0);
    var rec = recurrenceBound(loop);
    var mii = Math.max(1, res, rec);
    var nodes = 0, byId = indexBy(loop.ops), ids = loop.ops.map(function (op) { return op.id; });
    var tries = [], EXHAUSTED = { exhausted: true };
    function result(starts, ii, status) {
      return { starts: starts, ii: ii, resMII: res, recMII: rec, mii: mii, status: status, nodes: nodes,
               maxStages: maxStages, maxII: maxII, budget: budget, demand: demand, tries: tries,
               rateOptimal: ii != null && ii === mii };
    }
    for (var ii = mii; ii <= maxII; ii++) {
      var starts = {}, used = {}, limit = maxStages * ii - 1, before = nodes;
      var search = (function (II, LIMIT) {
        return function search(index) {
          if (index === ids.length) return copy(starts);
          var node = ids[index], low = 0, high = LIMIT;
          loop.edges.forEach(function (e) {
            var gap = e.latency - e.distance * II;
            if (e.dst === node && has(starts, e.src)) low = Math.max(low, starts[e.src] + gap);
            if (e.src === node && has(starts, e.dst)) high = Math.min(high, starts[e.dst] - gap);
          });
          for (var t = low; t <= high; t++) {
            if (nodes >= budget) throw EXHAUSTED;
            nodes += 1;
            // A self recurrence has both ends in the current variable.
            if (loop.edges.some(function (e) { return e.src === node && e.dst === node && e.latency > e.distance * II; })) continue;
            var op = byId[node];
            if (!fits(op, t, used, machine, II)) continue;
            starts[node] = t;
            reserve(op, t, used, machine, 1, II);
            var r = search(index + 1);
            if (r) return r;
            reserve(op, t, used, machine, -1, II);
            delete starts[node];
          }
          return null;
        };
      })(ii, limit);
      var found;
      try { found = search(0); }
      catch (x) {
        if (x !== EXHAUSTED) throw x;
        tries.push({ ii: ii, window: limit, nodes: nodes - before, result: "budget_exhausted" });
        return result(null, null, "budget_exhausted");
      }
      if (found) {
        tries.push({ ii: ii, window: limit, nodes: nodes - before, result: "found" });
        var bad = validateModulo(loop, machine, found, ii);
        if (bad.length) fail("internal: modulo schedule failed check: " + bad[0]);
        return result(found, ii, "found");
      }
      tries.push({ ii: ii, window: limit, nodes: nodes - before, result: "none" });
    }
    return result(null, null, "no_solution_in_window");
  }

  /* ---- course extensions on top of a modulo schedule ---- */
  function stageOf(s, ii) { return Math.floor(s / ii); }
  function stageCount(starts, ii) {
    var m = 0;
    for (var k in starts) if (has(starts, k)) m = Math.max(m, stageOf(starts[k], ii));
    return m + 1;
  }

  /* Modulo reservation table: rows = resources, cols = residues 0..II-1, cell = op ids. */
  function mrt(loop, machine, starts, ii) {
    var rows = {}, order = [];
    loop.ops.forEach(function (op) {
      reservations(op, machine).forEach(function (r) {
        if (!has(rows, r[0])) {
          rows[r[0]] = [];
          for (var i = 0; i < ii; i++) rows[r[0]].push([]);
          order.push(r[0]);
        }
        var res = ((starts[op.id] + r[1]) % ii + ii) % ii;
        for (var a = 0; a < r[2]; a++) rows[r[0]][res].push(op.id);
      });
    });
    return order.map(function (r) { return { resource: r, capacity: capacity(machine, r), cells: rows[r] }; });
  }

  /* Flat schedule of `iters` overlapped iterations. SC = max stage + 1.
   * Prologue = first (SC-1)*II cycles, epilogue = last (SC-1)*II cycles of (iters+SC-1)*II. */
  function unrolled(loop, starts, ii, iters) {
    var sc = stageCount(starts, ii), total = (iters + sc - 1) * ii;
    var pro = (sc - 1) * ii, epi = iters * ii, rows = [];
    for (var t = 0; t < total; t++) {
      var cells = [];
      for (var k = 0; k < iters; k++) cells.push([]);
      var region = t < pro && t >= epi ? "overlap" : t < pro ? "prologue" : t >= epi ? "epilogue" : "kernel";
      rows.push({ t: t, region: region, cells: cells });
    }
    for (var k2 = 0; k2 < iters; k2++) loop.ops.forEach(function (op) {
      var t2 = starts[op.id] + k2 * ii;
      if (t2 < total) rows[t2].cells[k2].push(op.id);
    });
    return { stages: sc, total: total, prologue: pro, kernelStart: pro, epilogueStart: epi,
             kernelCycles: Math.max(0, epi - pro), rows: rows };
  }

  /* Value lifetimes of one iteration (absolute cycles of iteration 0). Three contracts:
   *   issue (toy registers.py): [issue,     max(commit, lastUse) + 1)
   *   leq   (strict LEQ):       [issue + 1, max(commit, lastUse) + 1)  result may land at any cycle in (issue, commit]
   *   eq    (EQ):               [commit,    lastUse + 1)               no consumer -> [commit, commit + 1)
   * lastUse defaults to issue when there is no consumer (as in the toy).
   * A consumer over an edge of distance d reads at s(dst) + d*II. */
  function moduloLifetimes(loop, machine, starts, ii, contract) {
    contract = checkContract(contract == null ? "issue" : contract);
    var out = [];
    loop.ops.forEach(function (op) {
      if (op.opcode === "store") return;
      var issue = starts[op.id], lat = machine.specs[op.opcode].latency, commit = issue + lat;
      var lastUse = null;
      loop.edges.forEach(function (e) {
        if (e.src === op.id && e.reason !== "memory") {
          var u = starts[e.dst] + e.distance * ii;
          lastUse = lastUse === null ? u : Math.max(lastUse, u);
        }
      });
      out.push(lifetime(op, issue, commit, lastUse, contract, ii));
    });
    return out;
  }
  var CONTRACTS = ["issue", "leq", "eq"];
  function checkContract(c) {
    if (CONTRACTS.indexOf(c) < 0) fail("unknown lifetime contract " + JSON.stringify(c) + " (issue|leq|eq)");
    return c;
  }
  function lifetime(op, issue, commit, lastUse, contract, ii) {
    var start, end;
    if (contract === "eq") { start = commit; end = (lastUse === null ? commit : Math.max(lastUse, commit)) + 1; }
    else {
      start = contract === "leq" ? issue + 1 : issue;
      end = Math.max(lastUse === null ? issue : lastUse, commit) + 1;
    }
    var r = { value: op.id, opcode: op.opcode, issue: issue, commit: commit, lastUse: lastUse,
              start: start, end: end, length: end - start };
    if (ii) r.copies = ceilDiv(end - start, ii);
    return r;
  }

  /* Steady-state live values at each residue, counted by brute force over iterations. */
  function maxLive(lifetimes, ii) {
    var far = 0;
    lifetimes.forEach(function (l) { far = Math.max(far, l.end); });
    var M = Math.ceil(far / ii) + 2, per = [];
    for (var r = 0; r < ii; r++) {
      var T = r + M * ii, n = 0;
      lifetimes.forEach(function (l) {
        for (var k = 0; k * ii <= T; k++) if (l.start + k * ii <= T && T < l.end + k * ii) n++;
      });
      per.push(n);
    }
    return { perResidue: per, max: per.reduce(function (a, b) { return Math.max(a, b); }, 0) };
  }
  function mveFactor(lifetimes, ii) {
    return lifetimes.reduce(function (m, l) { return Math.max(m, ceilDiv(l.end - l.start, ii)); }, 1);
  }

  /* ------------------------------------------------------------------ registers.py */
  function liveIntervals(program, machine, starts, contract) {
    contract = checkContract(contract == null ? "issue" : contract);
    var out = [];
    program.ops.forEach(function (op) {
      if (op.opcode === "store") return;
      var issue = starts[op.id], commit = issue + machine.specs[op.opcode].latency, lastUse = null;
      program.ops.forEach(function (u) {
        if ((u.args || []).indexOf(op.id) >= 0) lastUse = lastUse === null ? starts[u.id] : Math.max(lastUse, starts[u.id]);
      });
      out.push(lifetime(op, issue, commit, lastUse, contract));
    });
    return out;
  }
  function peakPressure(intervals) {
    var changes = {};
    intervals.forEach(function (i) {
      if (i.start >= i.end) fail("empty or reversed live interval");
      changes[i.start] = (changes[i.start] || 0) + 1;
      changes[i.end] = (changes[i.end] || 0) - 1;
    });
    var live = 0, peak = 0;
    Object.keys(changes).map(Number).sort(function (a, b) { return a - b; })
      .forEach(function (t) { live += changes[t]; peak = Math.max(peak, live); });
    return peak;
  }
  function liveCounts(intervals, length) {
    var c = [];
    for (var t = 0; t < length; t++) c.push(0);
    intervals.forEach(function (i) { for (var t = Math.max(0, i.start); t < Math.min(length, i.end); t++) c[t]++; });
    return c;
  }
  /* Interval allocation in (start, value) order, lowest free register first. */
  function allocate(intervals, count) {
    if (!isInt(count) || count < 0) fail("register budget must be nonnegative");
    var active = [], assignment = {};
    var sorted = intervals.slice().sort(function (a, b) {
      return (a.start - b.start) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
    });
    for (var n = 0; n < sorted.length; n++) {
      var iv = sorted[n];
      active = active.filter(function (x) { return x.end > iv.start; });
      var usedRegs = {};
      active.forEach(function (x) { usedRegs[x.reg] = true; });
      var reg = null;
      for (var r = 0; r < count; r++) if (!usedRegs[r]) { reg = r; break; }
      if (reg === null) return { ok: false, cycle: iv.start, need: active.length + 1, have: count, value: iv.value };
      assignment[iv.value] = reg;
      active.push({ end: iv.end, reg: reg });
    }
    for (var a = 0; a < intervals.length; a++) for (var b = a + 1; b < intervals.length; b++) {
      var x = intervals[a], y = intervals[b];
      if (assignment[x.value] === assignment[y.value] && Math.max(x.start, y.start) < Math.min(x.end, y.end))
        fail("internal: register overlap " + x.value + ", " + y.value);
    }
    var regs = {};
    for (var k in assignment) if (has(assignment, k)) regs[assignment[k]] = true;
    return { ok: true, assignment: assignment, used: Object.keys(regs).length };
  }

  /* ------------------------------------------------------------------ regions (course extension, ch. 8)
   * Control-flow graph, edge profile, trace selection, tail duplication, three ways of scheduling a
   * region (block by block, superblock, if-conversion) and a timed executor that runs every path of the
   * scheduled code and compares its observation with the sequential reference.
   *
   * CFG: {entry, order:[block names, topological], blocks:{B:{ops, next}}, profile:{"A>B": count},
   *       liveOut:[registers observed after the region]}. "entry>B" is the number of region entries and
   *       "B>exit" leaves the region. An op is {id, opcode, dst, src:[register|number], array, index, pred,
   *       neg, target}. A branch {opcode:"br", src:[p], neg, target} is the last op of its block: it goes to
   *       target when p (or !p if neg) holds, else falls through to `next`. pred = {reg, neg} guards an op.
   * Timed code: {entry, blocks:{B:{cycles:[[op...]...], length, next}}}. A taken branch issued at cycle c
   *       of a block starts its target at c + 1 (no delay slot); results already in flight keep their
   *       commit times (exposed pipeline, EQ: an op issued at t reads at t and writes at t + latency). */
  function regionMachine(o) {
    var m = tinyMachine(o);
    m.issueWidth = 5;
    m.specs.cmp = spec(1, [use("ADD")]);
    m.specs.br = spec(1, [use("BR")]);
    m.capacities.BR = 1;
    return m;
  }

  function rop(id, opcode, dst, src, extra) {
    var op = { id: id, opcode: opcode, dst: dst == null ? null : dst, src: src || [] };
    if (extra) for (var k in extra) if (has(extra, k)) op[k] = extra[k];
    return op;
  }
  /* The running example: val = x[i]; k = i + 1; if (val > 0) res = val*a; else res = val + b; y[i] = res.
   * Register names avoid the book's general symbols v, u, w, t. Out = {k, a, b}: the next iteration reads
   * k as i and reads a, b again. hot = number of entries (per `entries`) that take B0 -> B1. */
  function condLoop(o) {
    o = o || {};
    var n = o.entries == null ? 100 : o.entries, hot = o.hot == null ? 90 : o.hot;
    if (!isInt(n) || !isInt(hot) || n < 1 || hot < 0 || hot > n) fail("invalid profile counts");
    return {
      entry: "B0", order: ["B0", "B1", "B2", "B3"],
      blocks: {
        B0: { ops: [rop("ld", "load", "val", [], { array: "x", index: "i" }), rop("k", "add", "k", ["i", 1]),
                    rop("cmp", "cmp", "p", ["val", 0]), rop("br", "br", null, ["p"], { neg: true, target: "B2" })],
              next: "B1" },
        B1: { ops: [rop("mul", "mul", "res", ["val", "a"])], next: "B3" },
        B2: { ops: [rop("add", "add", "res", ["val", "b"])], next: "B3" },
        B3: { ops: [rop("st", "store", null, ["res"], { array: "y", index: "i" })], next: "exit" }
      },
      profile: { "entry>B0": n, "B0>B1": hot, "B0>B2": n - hot, "B1>B3": hot, "B2>B3": n - hot, "B3>exit": n },
      liveOut: ["k", "a", "b"]
    };
  }
  /* Inputs that drive each path of condLoop: x[0] = 5 takes B1, x[0] = -2 takes B2. */
  function condLoopInputs() {
    return [{ regs: { i: 0, a: 3, b: 7 }, mem: { x: [5], y: [0] } },
            { regs: { i: 0, a: 3, b: 7 }, mem: { x: [-2], y: [0] } }];
  }

  function cfgCopy(cfg) { return JSON.parse(JSON.stringify(cfg)); }
  function lastBranch(block) {
    var l = block.ops[block.ops.length - 1];
    return l && l.opcode === "br" ? l : null;
  }
  /* Control edges [{src, dst, count}] in block order: taken edge before fall-through. */
  function cfgEdges(cfg) {
    var out = [];
    cfg.order.forEach(function (b) {
      var B = cfg.blocks[b], br = lastBranch(B), succ = [];
      if (br) succ.push(br.target);
      if (B.next && succ.indexOf(B.next) < 0) succ.push(B.next);
      succ.forEach(function (c) { out.push({ src: b, dst: c, count: cfg.profile[b + ">" + c] || 0 }); });
    });
    return out;
  }
  function blockFreq(cfg) {
    var f = {};
    cfg.order.forEach(function (b) { f[b] = cfg.profile["entry>" + b] || 0; });
    cfgEdges(cfg).forEach(function (e) { if (e.dst !== "exit") f[e.dst] += e.count; });
    return f;
  }

  /* Mutual most likely trace selection (Lowney et al. 1993 §9.1.2). succ*(b) is the head of b's most
   * frequent out edge, exit included (a trace stops when succ*(b) = exit, as in Lowney et al. and GCC's
   * find_best_successor); pred*(c) is the tail of c's most frequent in edge from a block. The trace ending
   * at b grows by c iff c = succ*(b) is a block, b = pred*(c), c is unvisited, (b, c) is a forward edge and
   * Pr(b, c) = f(b, c) / f(b) >= minProb (Pr = 0 when f(b) = 0); it grows backwards symmetrically.
   * Seeds: the most frequent unvisited block. Every tie goes to the block earlier in cfg.order (exit last).
   * O(|Blk|^2 + |Blk|·|Arc|) as written (a heap and per-block edge lists give O(|Blk| log |Blk| + |Arc|)). */
  function selectTraces(cfg, o) {
    o = o || {};
    var minProb = o.minProb == null ? 0 : o.minProb;
    var f = blockFreq(cfg), edges = cfgEdges(cfg), pos = {};
    cfg.order.forEach(function (b, i) { pos[b] = i; });
    pos.exit = cfg.order.length;
    function best(list, end) {           // largest count; ties go to the block earlier in cfg.order
      var r = null;
      list.forEach(function (e) {
        if (!r || e.count > r.count || (e.count === r.count && pos[e[end]] < pos[r[end]])) r = e;
      });
      return r;
    }
    function succStar(b) {
      return best(edges.filter(function (e) { return e.src === b; }), "dst");
    }
    function predStar(c) {
      return best(edges.filter(function (e) { return e.dst === c; }), "src");
    }
    function prob(e) { return f[e.src] > 0 ? e.count / f[e.src] : 0; }   // Pr = 0 when f(b) = 0
    function forward(e) { return pos[e.dst] > pos[e.src]; }
    var visited = {}, traces = [];
    while (true) {
      var seed = null;
      cfg.order.forEach(function (b) { if (!visited[b] && (seed === null || f[b] > f[seed])) seed = b; });
      if (seed === null) break;
      var tr = [seed];
      visited[seed] = true;
      for (var b = seed; ;) {
        var e = succStar(b);
        if (!e || e.dst === "exit" || visited[e.dst] || !forward(e) || predStar(e.dst) !== e || prob(e) < minProb) break;
        tr.push(e.dst); visited[e.dst] = true; b = e.dst;
      }
      for (var c = seed; ;) {
        var d = predStar(c);
        if (!d || visited[d.src] || !forward(d) || succStar(d.src) !== d || prob(d) < minProb) break;
        tr.unshift(d.src); visited[d.src] = true; c = d.src;
      }
      traces.push(tr);
    }
    return { traces: traces, freq: f };
  }

  /* Tail duplication: copy trace[k..] from the first side entrance k (k >= 1) and redirect every side
   * entrance to the copies. Copies are named B′ and their ops id′. Counts of the copied tail are split
   * in proportion to the redirected flow, block by block from k on (algorithm 8.2): every out edge of
   * b_j, including a side entrance from b_j that now leads to a copy, keeps the share f(b_j) / (f(b_j) +
   * f(b′_j)) and the copy's edge gets the rest, so flow is conserved at every block. maxGrowth (ops) cuts
   * the trace before k instead of copying. */
  function tailDuplicate(cfg, trace, o) {
    o = o || {};
    var g = cfgCopy(cfg), edges = cfgEdges(cfg), f = blockFreq(cfg);
    var k = -1, entrances = [];
    for (var j = 1; j < trace.length; j++) {
      edges.forEach(function (e) {
        if (e.dst === trace[j] && e.src !== trace[j - 1]) {
          entrances.push({ src: e.src, dst: e.dst, count: e.count });
          if (k < 0) k = j;
        }
      });
    }
    if (k < 0) return { cfg: g, trace: trace.slice(), growth: 0, copies: [], entrances: [], cut: false };
    var growth = 0;
    for (var t = k; t < trace.length; t++) growth += cfg.blocks[trace[t]].ops.length;
    if (o.maxGrowth != null && growth > o.maxGrowth)
      return { cfg: g, trace: trace.slice(0, k), growth: 0, copies: [], entrances: entrances, cut: true };
    function prime(b) { return b + "′"; }
    var copies = [];
    for (t = k; t < trace.length; t++) {
      var B = cfg.blocks[trace[t]], nb = cfgCopy(B), name = prime(trace[t]);
      var inTail = function (x) { return trace.indexOf(x) >= k; };   // edges into the copied tail go to copies
      nb.ops.forEach(function (op) {
        op.id = prime(op.id);
        if (op.opcode === "br" && inTail(op.target)) op.target = prime(op.target);
      });
      if (inTail(B.next)) nb.next = prime(B.next);
      g.blocks[name] = nb;
      g.order.push(name);
      copies.push(name);
    }
    // Redirect side entrances. A side entrance whose tail is in the copied tail gets its count when that
    // tail block is split below; the others carry their whole count to the copy.
    var inTailK = function (x) { return trace.indexOf(x) >= k; };
    entrances.forEach(function (e) {
      var S = g.blocks[e.src], br = lastBranch(S);
      if (br && br.target === e.dst) br.target = prime(e.dst);
      if (S.next === e.dst) S.next = prime(e.dst);
      delete g.profile[e.src + ">" + e.dst];
      if (!inTailK(e.src))
        g.profile[e.src + ">" + prime(e.dst)] = (g.profile[e.src + ">" + prime(e.dst)] || 0) + e.count;
    });
    // Split the tail's out-edge counts: copy share = redirected inflow / original inflow.
    var share = {};
    for (t = k; t < trace.length; t++) {
      var name2 = trace[t], inCopy = 0;
      Object.keys(g.profile).forEach(function (key) {
        var p = key.split(">");
        if (p[1] === prime(name2)) inCopy += g.profile[key];
      });
      share[name2] = f[name2] > 0 ? inCopy / f[name2] : 0;
      cfgEdges(cfg).filter(function (e) { return e.src === name2; }).forEach(function (e) {
        var c = e.count * share[name2];
        var dst = inTailK(e.dst) ? prime(e.dst) : e.dst;
        var redirected = entrances.some(function (x) { return x.src === name2 && x.dst === e.dst; });
        g.profile[prime(name2) + ">" + dst] = c;
        g.profile[name2 + ">" + (redirected ? prime(e.dst) : e.dst)] = e.count - c;
      });
    }
    return { cfg: g, trace: trace.slice(), growth: growth, copies: copies, entrances: entrances, cut: false };
  }

  /* -------- dependences among region ops (registers by name, EQ, predicates) */
  function opReads(op) {
    var r = [];
    op.src.forEach(function (s) { if (typeof s === "string") r.push(s); });
    if (op.index) r.push(op.index);
    return r;
  }
  function disjoint(u, v) {
    return !!(u.pred && v.pred && u.pred.reg === v.pred.reg && !!u.pred.neg !== !!v.pred.neg);
  }
  function sideEffect(op) { return op.opcode === "store" || op.opcode === "br"; }
  /* predRead: "issue" (guard read with the operands) or "write" (guard read when the result is written). */
  function regionDeps(ops, machine, o) {
    o = o || {};
    var predRead = o.predRead || "issue", lat = function (op) { return machine.specs[op.opcode].latency; };
    var out = [], key = {};
    function put(src, dst, l, reason) {
      var k2 = src + "\u0000" + dst;
      if (has(key, k2)) { key[k2].latency = Math.max(key[k2].latency, l); return; }
      key[k2] = { src: src, dst: dst, latency: l, distance: 0, reason: reason };
      out.push(key[k2]);
    }
    for (var j = 0; j < ops.length; j++) for (var i = 0; i < j; i++) {
      var u = ops[i], v = ops[j];
      if (disjoint(u, v)) continue;
      if (u.dst) {
        if (opReads(v).indexOf(u.dst) >= 0) put(u.id, v.id, lat(u), "RAW");
        if (v.pred && v.pred.reg === u.dst)
          put(u.id, v.id, predRead === "write" ? lat(u) - lat(v) : lat(u), "RAW(pred)");
        if (v.dst === u.dst) put(u.id, v.id, Math.max(0, lat(u) - lat(v) + 1), "WAW");
      }
      if (v.dst && (opReads(u).indexOf(v.dst) >= 0 || (u.pred && u.pred.reg === v.dst)))
        put(u.id, v.id, 0, "WAR");
      if ((u.opcode === "load" || u.opcode === "store") && (v.opcode === "load" || v.opcode === "store") &&
          u.array === v.array && (u.opcode === "store" || v.opcode === "store"))
        put(u.id, v.id, u.opcode === "store" ? lat(u) : 0, "memory");
      if (u.opcode === "br") {
        if (sideEffect(v) || o.noSpeculation) put(u.id, v.id, 1, "control");
      } else if (v.opcode === "br") put(u.id, v.id, 0, "control");
    }
    return out;
  }

  /* Cycle-driven list scheduling as in listSchedule (priority: height, then program order), extended so
   * that an edge of latency <= 0 lets the successor issue in the same cycle (the ready set is rescanned
   * within a cycle) and `release[id]` gives an earliest issue cycle. */
  function regionList(ops, edges, machine, release) {
    release = release || {};
    var byId = indexBy(ops), order = ops.map(function (op) { return op.id; }), rank = {};
    order.forEach(function (n, i) { rank[n] = i; });
    var preds = {}, succs = {};
    edges.forEach(function (e) {
      if (!has(byId, e.src) || !has(byId, e.dst) || rank[e.src] >= rank[e.dst]) fail("region edges must follow program order");
      (preds[e.dst] = preds[e.dst] || []).push(e); (succs[e.src] = succs[e.src] || []).push(e);
    });
    var h = {};
    for (var i = order.length - 1; i >= 0; i--) {
      var id = order[i], best = extent(machine.specs[byId[id].opcode]);
      (succs[id] || []).forEach(function (e) { best = Math.max(best, e.latency + h[e.dst]); });
      h[id] = best;
    }
    var pending = ops.slice(), starts = {}, used = {}, t = 0;
    function readyAt(op) {
      var r = release[op.id] || 0, ps = preds[op.id] || [];
      for (var k = 0; k < ps.length; k++) {
        if (!has(starts, ps[k].src)) return null;
        r = Math.max(r, starts[ps[k].src] + ps[k].latency);
      }
      return r;
    }
    while (pending.length) {
      if (t > 10000) fail("region schedule did not converge");
      for (var placed = true; placed;) {
        placed = false;
        var ready = pending.filter(function (op) { var r = readyAt(op); return r !== null && r <= t; });
        ready.sort(function (a, b) { return (h[b.id] - h[a.id]) || (rank[a.id] - rank[b.id]); });
        ready.forEach(function (op) {
          if (pending.indexOf(op) < 0 || conflict(op, t, used, machine)) return;
          starts[op.id] = t; reserve(op, t, used, machine);
          pending.splice(pending.indexOf(op), 1); placed = true;
        });
      }
      t += 1;
    }
    var bad = validate(ops, edges, machine, starts);
    if (bad.length) fail("internal: region schedule failed its own check: " + bad[0]);
    return starts;
  }
  function toCycles(ops, starts, length) {
    var cycles = [];
    for (var c = 0; c < length; c++) cycles.push([]);
    ops.forEach(function (op) { cycles[starts[op.id]].push(op); });
    return cycles;
  }

  /* Block by block: every block is scheduled alone, its branch sits in its last cycle, and its length
   * makes every result committed by the cycle the next block starts: length = max(σ(v) + ℓ(v)). */
  function scheduleBlocks(cfg, machine) {
    var code = { entry: cfg.entry, blocks: {}, starts: {} };
    cfg.order.forEach(function (b) {
      var B = cfg.blocks[b], deps = regionDeps(B.ops, machine), br = lastBranch(B), len = 0;
      // The branch goes in the block's last cycle: u -> br with latency ℓ(u) − 1.
      if (br) B.ops.forEach(function (u) {
        if (u !== br) deps.push({ src: u.id, dst: br.id, latency: machine.specs[u.opcode].latency - 1, distance: 0, reason: "block end" });
      });
      var s = regionList(B.ops, deps, machine);
      B.ops.forEach(function (op) { len = Math.max(len, s[op.id] + machine.specs[op.opcode].latency); });
      code.blocks[b] = { cycles: toCycles(B.ops, s, len), length: len, next: B.next };
      code.starts[b] = s;
    });
    return code;
  }

  /* Fresh register for a renamed or promoted result: prod for a product, sum for a sum, t otherwise;
   * a number is appended when the name is taken. */
  var FRESH = { mul: "prod", add: "sum" };
  function freshReg(op, used) {
    var base = FRESH[op.opcode] || "t", name = base, n = 1;
    while (has(used, name)) { n += 1; name = base + n; }
    used[name] = true;
    return name;
  }
  /* Superblock scheduling of `trace`: tail duplication, one list schedule for the merged trace (ops below
   * a side exit may move above it unless they are stores or branches), then one schedule for each exit
   * chain. rename: an op moved above a side exit whose destination is read or written on that exit chain
   * gets a fresh register (freshReg; property 8.4, S1–S2), and later uses on the trace follow the rename. */
  function scheduleSuperblock(cfg, machine, trace, o) {
    o = o || {};
    var td = tailDuplicate(cfg, trace, o), g = td.cfg, tr = td.trace;
    var ops = [], exits = [];
    tr.forEach(function (b, j) {
      cfgCopy(g.blocks[b]).ops.forEach(function (op) {
        if (op.opcode === "br") {
          var nxt = tr[j + 1];
          if (nxt != null && op.target === nxt) {          // trace follows the taken edge: invert
            op.target = g.blocks[b].next; op.neg = !op.neg;
          }
          exits.push({ br: op.id, target: op.target });
        }
        ops.push(op);
      });
    });
    var last = g.blocks[tr[tr.length - 1]];
    if (last.next !== "exit" || lastBranch(last)) fail("the trace must end with the region exit");
    var s = regionList(ops, regionDeps(ops, machine), machine);
    var lat = function (op) { return machine.specs[op.opcode].latency; };
    // Exit chains: the target and the following single-predecessor blocks (tail copies).
    var preds = {};
    cfgEdges(g).forEach(function (e) { (preds[e.dst] = preds[e.dst] || []).push(e.src); });
    function chain(b) {
      var list = [];
      while (b !== "exit" && list.indexOf(b) < 0) {
        list.push(b);
        var B = g.blocks[b];
        if (lastBranch(B)) break;
        if (B.next === "exit" || (preds[B.next] || []).length !== 1) break;
        b = B.next;
      }
      return list;
    }
    var speculated = [], renamed = {}, used = {};
    exits.forEach(function (x) {
      var bi = ops.map(function (op) { return op.id; }).indexOf(x.br);
      x.chain = chain(x.target);
      var chainOps = [];
      x.chain.forEach(function (b) { chainOps = chainOps.concat(g.blocks[b].ops); });
      x.chainOps = chainOps;
      ops.forEach(function (op, i) {
        if (i <= bi || s[op.id] > s[x.br] || !op.dst) return;
        speculated.push({ op: op.id, above: x.br });
        var touched = chainOps.some(function (c) { return c.dst === op.dst || opReads(c).indexOf(op.dst) >= 0; });
        if (o.rename && touched && !has(renamed, op.id)) {
          var old = op.dst, nn = freshReg(op, used);
          renamed[op.id] = nn; op.dst = nn;
          for (var q = i + 1; q < ops.length; q++) {
            ops[q].src = ops[q].src.map(function (a) { return a === old ? nn : a; });
            if (ops[q].pred && ops[q].pred.reg === old) ops[q].pred.reg = nn;
            if (ops[q].dst === old) break;
          }
        }
      });
    });
    var len = 0;
    ops.forEach(function (op) { len = Math.max(len, s[op.id] + 1); });
    var code = { entry: "SB", blocks: {}, starts: { SB: s }, trace: tr, tail: td, speculated: speculated, renamed: renamed };
    code.blocks.SB = { cycles: toCycles(ops, s, len), length: len, next: last.next };
    exits.forEach(function (x) {
      var name = x.chain.join("+"), start = s[x.br] + 1, bi = ops.map(function (op) { return op.id; }).indexOf(x.br);
      var commit = {};
      ops.forEach(function (op, i) {           // writes on this path: program-order ops before the branch
        if (i < bi && op.dst) commit[op.dst] = Math.max(commit[op.dst] || 0, s[op.id] + lat(op));
      });
      var rel = {};
      x.chainOps.forEach(function (c) {
        var r = 0;
        opReads(c).concat(c.pred ? [c.pred.reg] : []).forEach(function (reg) {
          if (has(commit, reg)) r = Math.max(r, commit[reg] - start);
        });
        if (c.dst && has(commit, c.dst)) r = Math.max(r, commit[c.dst] - lat(c) + 1 - start);
        rel[c.id] = Math.max(0, r);
      });
      var cs = regionList(x.chainOps, regionDeps(x.chainOps, machine), machine, rel), clen = 0;
      x.chainOps.forEach(function (c) { clen = Math.max(clen, cs[c.id] + extent(machine.specs[c.opcode])); });
      var endB = g.blocks[x.chain[x.chain.length - 1]];
      code.blocks[name] = { cycles: toCycles(x.chainOps, cs, clen), length: clen, next: endB.next };
      code.starts[name] = cs;
      code.blocks.SB.cycles[s[x.br]].forEach(function (op) { if (op.id === x.br) op.target = name; });
    });
    return code;
  }

  /* If-conversion of the diamond entry -> {then, else} -> join: one block, the arms guarded by the
   * branch predicate (definition 8.13: the entry block has no guard, so the compare p is the predicate-
   * defining op, the fall-through arm gets p and the taken arm !p). promote: arm ops without side effects
   * lose their guard and write fresh registers (freshReg: prod, sum); join ops reading the merged register
   * are duplicated under each guard. */
  function ifConvert(cfg, o) {
    o = o || {};
    var head = cfg.blocks[cfg.entry], br = lastBranch(head);
    if (!br) fail("if-conversion needs a branch");
    var fallArm = head.next, takenArm = br.target, join = cfg.blocks[fallArm].next;
    if (cfg.blocks[takenArm].next !== join) fail("if-conversion expects a diamond");
    var takenGuard = { reg: br.src[0], neg: !!br.neg }, fallGuard = { reg: br.src[0], neg: !br.neg };
    var ops = head.ops.slice(0, -1).map(function (op) { return cfgCopy(op); });
    var renameFall = {}, renameTaken = {}, used = {};
    function arm(name, guard, rename) {
      cfg.blocks[name].ops.forEach(function (op0) {
        var op = cfgCopy(op0);
        if (o.promote && !sideEffect(op) && op.dst) { var nn = freshReg(op, used); rename[op.dst] = nn; op.dst = nn; }
        else op.pred = guard;
        ops.push(op);
      });
    }
    arm(fallArm, fallGuard, renameFall);
    arm(takenArm, takenGuard, renameTaken);
    cfg.blocks[join].ops.forEach(function (op0) {
      var reads = opReads(op0), merged = reads.filter(function (r) { return has(renameFall, r) || has(renameTaken, r); });
      if (!merged.length) { ops.push(cfgCopy(op0)); return; }
      [[takenGuard, renameTaken, "!"], [fallGuard, renameFall, ""]].forEach(function (x) {
        var op = cfgCopy(op0);
        op.id = op0.id + (x[0].neg ? "!" : "") + x[0].reg;
        op.src = op.src.map(function (a) { return has(x[1], a) ? x[1][a] : a; });
        op.pred = x[0];
        ops.push(op);
      });
    });
    return { entry: "IC", order: ["IC"], blocks: { IC: { ops: ops, next: cfg.blocks[join].next } },
             profile: { "entry>IC": cfg.profile["entry>" + cfg.entry] || 0 }, liveOut: cfg.liveOut };
  }
  function scheduleIfConverted(cfg, machine, o) {
    o = o || {};
    var ic = ifConvert(cfg, o), ops = ic.blocks.IC.ops;
    var s = regionList(ops, regionDeps(ops, machine, { predRead: o.predRead }), machine), len = 0;
    ops.forEach(function (op) { len = Math.max(len, s[op.id] + 1); });
    return { entry: "IC", blocks: { IC: { cycles: toCycles(ops, s, len), length: len, next: ic.blocks.IC.next } },
             starts: { IC: s }, predRead: o.predRead || "issue" };
  }

  /* -------- semantics */
  function aluValue(op, val) {
    var a = op.src.map(val);
    if (a.some(function (x) { return x === null || x === undefined; })) return null;
    switch (op.opcode) {
      case "add": return a[0] + a[1];
      case "mul": return a[0] * a[1];
      case "cmp": return a[0] > a[1] ? 1 : 0;
      case "copy": return a[0];
      default: fail("unknown region opcode " + op.opcode);
    }
  }
  function guardHolds(pred, regs) {
    if (!pred) return true;
    var v = regs[pred.reg];
    if (v === null || v === undefined) return null;
    return pred.neg ? !v : !!v;
  }
  /* Sequential reference: ops one at a time in block order. */
  function regionReference(cfg, input) {
    var regs = copy(input.regs), mem = JSON.parse(JSON.stringify(input.mem)), path = [], b = cfg.entry;
    function val(x) { return typeof x === "string" ? regs[x] : x; }
    while (b !== "exit") {
      if (path.length > 1000) fail("reference did not leave the region");
      path.push(b);
      var B = cfg.blocks[b], nextB = B.next;
      for (var i = 0; i < B.ops.length; i++) {
        var op = B.ops[i], g = guardHolds(op.pred, regs);
        if (g === false) continue;
        if (op.opcode === "br") { if (guardHolds({ reg: op.src[0], neg: op.neg }, regs)) { nextB = op.target; } break; }
        if (op.opcode === "load") regs[op.dst] = mem[op.array][regs[op.index]];
        else if (op.opcode === "store") mem[op.array][regs[op.index]] = val(op.src[0]);
        else regs[op.dst] = aluValue(op, val);
      }
      b = nextB;
    }
    var live = {};
    (cfg.liveOut || []).forEach(function (r) { live[r] = has(regs, r) ? regs[r] : null; });
    return { mem: mem, live: live, path: path };
  }
  /* Timed execution of scheduled code (EQ, write-before-read, same-cycle double write = undefined).
   * predRead "issue": a false guard nullifies the op at issue (it still holds its slot);
   * "write": the guard is read when the result would be written, after that cycle's unguarded writes and
   * after the same cycle's guarded writes to the guard register itself (a guarded predicate-defining op
   * (p) q = ... and an op guarded by q may commit in one cycle; the op reads the new q, definition 2.3).
   * predDef marks a predicate-defining op (definition 8.13): a false guard does not nullify it, it writes
   * 0 (false) instead, like HPL-PD's unconditional compare (UN).
   * Diagnostics, each of which makes regionPaths report a mismatch: conflicts (two writes to one location
   * in one cycle, guarded or not) and undefinedGuards (a guard or branch condition read before anything
   * wrote it; the op's results are then undefined and a branch is not taken). */
  function regionRun(code, machine, input, o) {
    o = o || {};
    var predRead = o.predRead || code.predRead || "issue";
    var regs = copy(input.regs), mem = JSON.parse(JSON.stringify(input.mem));
    var pending = [], conflicts = [], undefinedGuards = [], path = [], g = 0, end = 0, b = code.entry, issued = 0;
    function val(x) { return typeof x === "string" ? (has(regs, x) ? regs[x] : null) : x; }
    function holds(pred, t, id) {
      var h = guardHolds(pred, regs);
      if (h === null) undefinedGuards.push({ cycle: t, op: id, reg: pred.reg });
      return h;
    }
    function locKey(w) { return w.kind === "reg" ? "r:" + w.reg : "m:" + w.array + "[" + w.idx + "]"; }
    function put(w, v) { if (w.kind === "reg") regs[w.reg] = v; else mem[w.array][w.idx] = v; }
    function withValue(w, v) { return { kind: w.kind, reg: w.reg, array: w.array, idx: w.idx, value: v, op: w.op }; }
    function commit(t) {
      var now = pending.filter(function (w) { return w.due === t; });
      pending = pending.filter(function (w) { return w.due !== t; });
      var byLoc = {}, keys = [];
      function apply(w) {                // one effective write; a second write to the location makes it undefined
        var k = locKey(w);
        if (!has(byLoc, k)) { byLoc[k] = []; keys.push(k); }
        byLoc[k].push(w);
        put(w, byLoc[k].length === 1 ? w.value : null);
      }
      now.filter(function (w) { return !w.pred; }).forEach(apply);
      // Guarded writes ("write" mode): read a guard only after this cycle's guarded writes to that register.
      var todo = now.filter(function (w) { return w.pred; });
      while (todo.length) {
        var ready = todo.filter(function (w) {   // no other pending write of this cycle targets w's guard
          return !todo.some(function (u) { return u !== w && u.kind === "reg" && u.reg === w.pred.reg; });
        });
        if (!ready.length) ready = todo;  // guards written by each other in one cycle: no order, read the old values
        ready.map(function (w) { return [w, holds(w.pred, t, w.op)]; }).forEach(function (x) {
          var w = x[0], h = x[1];
          if (h === false) { if (w.predDef) apply(withValue(w, 0)); return; }
          apply(h === null ? withValue(w, null) : w);
        });
        todo = todo.filter(function (w) { return ready.indexOf(w) < 0; });
      }
      keys.forEach(function (k) {
        var ws = byLoc[k];
        if (ws.length > 1) conflicts.push({ cycle: t, location: k.slice(2), ops: ws.map(function (w) { return w.op; }) });
      });
    }
    while (b !== "exit") {
      if (path.length > 1000) fail("timed run did not leave the region");
      path.push(b);
      var B = code.blocks[b], start = g, nextB = B.next, stop = B.length;
      for (var c = 0; c < B.length; c++) {
        var t = start + c, taken = null;
        commit(t);
        (B.cycles[c] || []).forEach(function (op) {
          issued += 1;
          end = Math.max(end, t + extent(machine.specs[op.opcode]));
          var l = machine.specs[op.opcode].latency, unknown = false;
          if (predRead === "issue" && op.pred) {
            var h = holds(op.pred, t, op.id);
            if (h === false) {
              if (op.predDef && op.dst) pending.push({ due: t + l, kind: "reg", reg: op.dst, value: 0, pred: null, op: op.id });
              return;
            }
            unknown = h === null;
          }
          var wp = predRead === "write" ? op.pred || null : null;
          if (op.opcode === "br") {
            if (!unknown && holds({ reg: op.src[0], neg: op.neg }, t, op.id)) taken = op.target;
          } else if (op.opcode === "store") {
            pending.push({ due: t + l, kind: "mem", array: op.array, idx: val(op.index), value: unknown ? null : val(op.src[0]),
                           pred: wp, predDef: false, op: op.id });
          } else {
            var v = op.opcode === "load" ? mem[op.array][val(op.index)] : aluValue(op, val);
            pending.push({ due: t + l, kind: "reg", reg: op.dst, value: unknown || v === undefined ? null : v,
                           pred: wp, predDef: !!op.predDef, op: op.id });
          }
        });
        if (taken) { nextB = taken; stop = c + 1; break; }
      }
      g = start + stop;
      b = nextB;
    }
    var last = g;
    pending.forEach(function (w) { last = Math.max(last, w.due); });
    for (var t2 = g; t2 <= last; t2++) commit(t2);
    var live = {};
    (o.liveOut || []).forEach(function (r) { live[r] = has(regs, r) ? regs[r] : null; });
    return { mem: mem, live: live, path: path, cycles: Math.max(end, g), conflicts: conflicts,
             undefinedGuards: undefinedGuards, issued: issued };
  }
  function sameObservation(a, b) { return JSON.stringify([a.mem, a.live]) === JSON.stringify([b.mem, b.live]); }
  /* Run every input on the reference and on the scheduled code. P(π) multiplies the branch probabilities
   * f(b, c) / f(b) of `profileCfg` along the reference path including the edge to exit (definition 8.3);
   * expected = Σ P(π)·T(π) over distinct paths. */
  function regionPaths(cfg, code, machine, inputs, o) {
    o = o || {};
    var pcfg = o.profileCfg || cfg, f = blockFreq(pcfg), seen = {}, rows = [], expected = 0, mass = 0;
    inputs.forEach(function (input) {
      var ref = regionReference(cfg, input);
      var run = regionRun(code, machine, input, { predRead: o.predRead, liveOut: cfg.liveOut });
      var key = ref.path.join(">"), p = 1, hops = ref.path.concat(["exit"]);
      for (var i = 0; i + 1 < hops.length; i++)          // P(π) = Π Pr(b_i, b_{i+1}), b_{m+1} = exit
        p *= f[hops[i]] > 0 ? (pcfg.profile[hops[i] + ">" + hops[i + 1]] || 0) / f[hops[i]] : 0;
      rows.push({ path: ref.path, scheduledPath: run.path, cycles: run.cycles, probability: p,
                  ok: sameObservation(ref, run) && run.conflicts.length === 0 && run.undefinedGuards.length === 0,
                  conflicts: run.conflicts, undefinedGuards: run.undefinedGuards,
                  reference: { mem: ref.mem, live: ref.live }, observed: { mem: run.mem, live: run.live } });
      if (!seen[key]) { seen[key] = true; expected += p * run.cycles; mass += p; }
    });
    return { paths: rows, expected: Math.round(expected * 1e9) / 1e9, mass: Math.round(mass * 1e9) / 1e9,
             ok: rows.every(function (r) { return r.ok; }) };
  }
  function codeSize(code) {
    var n = 0;
    Object.keys(code.blocks).forEach(function (b) { code.blocks[b].cycles.forEach(function (c) { n += c.length; }); });
    return n;
  }
  /* Block selection value of Mahlke et al. 1992 §3.1 for block b against the main path M:
   * BSV(b) = K · (f(b) / |ops(b)|) · (|ops(M)| / f(M)) · char(b). f(M) = f(entry, b₁) · P(M) is the number of
   * entries that follow M (definition 8.3), |ops(M)| the number of ops on M; char(b) <= 1 (o.char, default 1)
   * is lowered for hazardous ops such as calls; K (o.K, default 1) reflects the issue rate. */
  function blockSelectionValue(cfg, mainPath, b, o) {
    o = o || {};
    var f = blockFreq(cfg), K = o.K == null ? 1 : o.K, ch = o.char == null ? 1 : o.char;
    var hops = mainPath.concat(["exit"]), p = 1, size = 0, entries = cfg.profile["entry>" + mainPath[0]] || 0;
    for (var i = 0; i + 1 < hops.length; i++)
      p *= f[hops[i]] > 0 ? (cfg.profile[hops[i] + ">" + hops[i + 1]] || 0) / f[hops[i]] : 0;
    mainPath.forEach(function (x) { size += cfg.blocks[x].ops.length; });
    var fM = entries * p, nb = cfg.blocks[b].ops.length;
    if (!(fM > 0) || nb === 0) fail("the main path must be executed and the block must have ops");
    return { value: K * (f[b] / nb) * (size / fM) * ch, mainFreq: fM, mainSize: size, freq: f[b], size: nb };
  }
  /* The if-converted body as a modulo loop (branch-free, guards ignored: a nullified op keeps its slot).
   * K: k = i + 1 feeds the next iteration's address and the loop count; hwloop drops it. promote: the
   * two guarded stores of the promoted form. */
  function ifConvertedLoop(o) {
    o = o || {};
    var ops = [{ id: "L", opcode: "load", array: "x" }, { id: "P", opcode: "cmp" },
               { id: "M", opcode: "mul" }, { id: "A", opcode: "add" }];
    var e = [edge("L", "P", 2), edge("L", "M", 2), edge("L", "A", 2)];
    if (o.promote) {
      ops.push({ id: "Sp", opcode: "store", array: "y" }, { id: "Sn", opcode: "store", array: "y" });
      e.push(edge("P", "Sp", 1), edge("P", "Sn", 1), edge("M", "Sp", 3), edge("A", "Sn", 1));
    } else {
      ops.push({ id: "S", opcode: "store", array: "y" });
      e.push(edge("P", "M", 1), edge("P", "A", 1), edge("M", "S", 3), edge("A", "S", 1));
    }
    if (!o.hwloop) { ops.unshift({ id: "K", opcode: "add" }); e.push(edge("K", "K", 1, 1), edge("K", "L", 1, 1)); }
    return { ops: ops, edges: e };
  }

  /* ------------------------------------------------------------------ loops (course extension, ch. 9)
   * Loop bodies for the chapter on loop transformations and memory dependences, a brute-force check of
   * unroll-and-jam legality on a 2-deep nest, and a timed executor for the pointer AXPY of example 4.5
   * (dst = src + k) that runs a modulo schedule cycle by cycle, with an optional ALAT-style check of
   * data-speculative loads and the recovery of section 9.3, plus value checks for scalar replacement (definition 9.8)
 * and back-substitution (definition 9.9).
   *
   * loopMachine: the chapter 8 machine (example machine + BR slot, issue width 5) plus `chk`, the check of a
   * data-speculative load, on the BR slot with latency 1. A store writes memory one cycle after issue; a
   * load and a check read at issue; writes that land in a cycle are applied before the reads of that cycle. */
  function loopMachine(o) {
    var m = regionMachine(o);
    m.specs.chk = spec(1, [use("BR")]);
    return m;
  }
  /* AXPY of example 4.5 with the memory edge S -> L <1, k> (k >= 1): the store of iteration i may write the
   * element that the load of iteration i + k reads. k = 1 is the may-alias edge of example 4.5. */
  function aliasAxpyLoop(k) {
    k = k == null ? 1 : k;
    if (!isInt(k) || k < 1) fail("alias distance must be a positive integer");
    var l = axpyLoop();
    l.edges.push({ src: "S", dst: "L", latency: 1, distance: k, reason: "memory" });
    return l;
  }
  /* Data-speculative AXPY: the load runs above the earlier iterations' stores and a check C at the load's
   * original place (after the previous iteration's store) guards the store of its own iteration. The check is
   * named Ck so that C stays the book's symbol for a dependence cycle. */
  function specAxpyLoop(o) {
    o = o || {};
    var gate = o.gate == null ? 1 : o.gate, l = axpyLoop();   // gate = latency of Ck -> S
    l.ops.splice(3, 0, { id: "Ck", opcode: "chk" });
    l.edges.push(edge("L", "Ck", 0), { src: "S", dst: "Ck", latency: 1, distance: 1, reason: "memory" }, edge("Ck", "S", gate));
    return l;
  }
  /* GEMV y[i] = sum_j a[i][j]*x[j], inner loop over j after unroll-and-jam of the i loop by U.
   * Lx = load x[j] (shared by the U rows unless o.share === false), La<u> = load a[i+u][j], M<u>, A<u> with the
   * accumulator recurrence A<u> -> A<u> <1, 1>. U = 1 is the plain inner loop. */
  function gemvJamLoop(U, o) {
    o = o || {};
    if (!isInt(U) || U < 1) fail("unroll-and-jam factor must be a positive integer");
    var ops = [], e = [], share = o.share !== false, addLat = o.addLat == null ? 1 : o.addLat;   // addLat: latency of the accumulation
    if (share) ops.push({ id: "Lx", opcode: "load", array: "x" });
    for (var u = 0; u < U; u++) {
      var x = share ? "Lx" : "Lx" + u;
      if (!share) ops.push({ id: x, opcode: "load", array: "x" });
      ops.push({ id: "La" + u, opcode: "load", array: "a" }, { id: "M" + u, opcode: "mul" }, { id: "A" + u, opcode: "add" });
      e.push(edge(x, "M" + u, 2), edge("La" + u, "M" + u, 2), edge("M" + u, "A" + u, 3), edge("A" + u, "A" + u, addLat, 1));
    }
    return { ops: ops, edges: e };
  }
  /* Example 4.9, y[i] = y[i-2]*3: Ld -> M <2,0>, M -> St <3,0>, St -> Ld <1,2>. With o.replaced the load is
   * removed by scalar replacement and the product of iteration i-2 is read from a register: M -> M <3,2>. */
  function shiftLoop(o) {
    o = o || {};
    if (o.replaced)
      return { ops: [{ id: "M", opcode: "mul" }, { id: "St", opcode: "store", array: "y" }],
               edges: [edge("M", "St", 3), edge("M", "M", 3, 2)] };
    return { ops: [{ id: "Ld", opcode: "load", array: "y" }, { id: "M", opcode: "mul" }, { id: "St", opcode: "store", array: "y" }],
             edges: [edge("Ld", "M", 2), edge("M", "St", 3), { src: "St", dst: "Ld", latency: 1, distance: 2, reason: "memory" }] };
  }
  /* Back-substitution of the multiply recurrence acc = acc*a (table 6.1's recurrence R -> R <3,1>):
   * acc_i = acc_{i-U} * a^(U) gives R -> R <3, U>. */
  function backSubstLoop(U) {
    if (!isInt(U) || U < 1) fail("back-substitution depth must be a positive integer");
    return { ops: [{ id: "R", opcode: "mul" }], edges: [edge("R", "R", 3, U)] };
  }

  /* Unroll-and-jam of a 2-deep nest i in [0,N), j in [0,M) by U: instance (i, j) runs at key
   * (floor(i/U), j, i mod U) when i < B*U (B = floor(N/U)), and the leftover outer iterations run afterwards in
   * the original order. Returns the instances in the new order. */
  function jamKey(i, j, U, B) { return i < B * U ? [Math.floor(i / U), j, i % U] : [B + i - B * U, j, 0]; }
  function keyLess(a, b) { for (var t = 0; t < a.length; t++) if (a[t] !== b[t]) return a[t] < b[t]; return false; }
  function jamOrder(N, M, U) {
    if (![N, M, U].every(isInt) || N < 0 || M < 0 || U < 1) fail("invalid nest");
    var B = Math.floor(N / U), out = [];
    for (var i = 0; i < N; i++) for (var j = 0; j < M; j++) out.push([i, j]);
    return out.sort(function (p, q) {
      var a = jamKey(p[0], p[1], U, B), b = jamKey(q[0], q[1], U, B);
      return keyLess(a, b) ? -1 : keyLess(b, a) ? 1 : 0;
    });
  }
  /* Dependence pairs (i, j) -> (i + d1, j + d2) inside the nest whose order unroll-and-jam by U reverses. */
  function jamViolations(N, M, U, dists) {
    var B = Math.floor(N / U), out = [];
    dists.forEach(function (d) {
      if (!(d[0] > 0 || (d[0] === 0 && d[1] > 0))) fail("a dependence distance must be lexicographically positive");
      for (var i = 0; i < N; i++) for (var j = 0; j < M; j++) {
        var i2 = i + d[0], j2 = j + d[1];
        if (i2 < 0 || i2 >= N || j2 < 0 || j2 >= M) continue;
        if (!keyLess(jamKey(i, j, U, B), jamKey(i2, j2, U, B))) out.push({ from: [i, j], to: [i2, j2], dist: d });
      }
    });
    return out;
  }
  /* Runs stmt(a, i, j) over a 2-deep nest in the original order and in the unroll-and-jam order. */
  function runNest(N, M, U, init, stmt) {
    function go(order) { var a = JSON.parse(JSON.stringify(init)); order.forEach(function (p) { stmt(a, p[0], p[1]); }); return a; }
    var orig = [];
    for (var i = 0; i < N; i++) for (var j = 0; j < M; j++) orig.push([i, j]);
    var o = go(orig), jm = go(jamOrder(N, M, U));
    return { original: o, jammed: jm, same: JSON.stringify(o) === JSON.stringify(jm) };
  }
  /* GCD test (Hennessy & Patterson H.2): accesses x[a*i + b] and x[c*i + d] can touch the same element for
   * integer i only if gcd(a, c) divides d - b. */
  function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { var t = a % b; a = b; b = t; } return a; }
  function gcdTest(a, b, c, d) { var g = gcd(a, c); return g === 0 ? d === b : (d - b) % g === 0; }

  /* Value checks for definitions 9.8 and 9.9. A depth-1 loop body over one memory is a list of ops:
   *   {id, kind: "load", addr: f(i)}                 reads mem[addr(i)]
   *   {id, kind: "store", addr: f(i), val: f(r, i)}  writes val(r, i) to mem[addr(i)]; its value is the value written
   *   {id, kind: "calc", val: f(r, i)}               a register value
   * r(id) is the value op id produced earlier in the same iteration, r(id, k) the value of iteration i - k (k >= 1).
   * Every value has its own name per iteration (definition 9.1). Addresses depend on i only, so the accesses of the
   * instance sequence are known before the run. */
  function bodyRun(ops, n, mem0, repl) {
    var mem = mem0.slice(), vals = {}, pre = [];
    ops.forEach(function (op) { vals[op.id] = []; });
    if (repl) for (var p = 0; p < Math.min(repl.d, n); p++) pre.push(mem[byId(ops, repl.v).addr(p)]);   // loads before the loop
    function value(id, j) {
      if (j < 0) fail("value of " + id + " read before iteration 0");
      if (repl && id === repl.v) return j < repl.d ? pre[j] : value(repl.w, j - repl.d);
      if (!(j in vals[id])) fail("value of " + id + j + " read before it is produced");
      return vals[id][j];
    }
    for (var i = 0; i < n; i++) {
      var r = function (id, k) { return value(id, i - (k || 0)); };
      ops.forEach(function (op) {
        if (repl && op.id === repl.v) return;
        if (op.kind === "load") vals[op.id][i] = mem[op.addr(i)];
        else if (op.kind === "store") { var x = op.val(r, i); mem[op.addr(i)] = x; vals[op.id][i] = x; }
        else vals[op.id][i] = op.val(r, i);
      });
    }
    return mem;
  }
  function byId(ops, id) { for (var k = 0; k < ops.length; k++) if (ops[k].id === id) return ops[k]; fail("no op " + id); }
  /* The conditions of definition 9.8 on the instance sequence of n iterations: v is a load, w a load or a store,
   * d >= 0 (w before v in the body when d = 0); for i >= d, v_i reads the address w_{i-d} accessed and no store
   * between them in the instance sequence writes it; for i < d, no store before v_i in the instance sequence
   * (of any iteration, the same one included) writes the address v_i reads. */
  function scalarReplaceCheck(ops, n, v, w, d) {
    var V = byId(ops, v), W = byId(ops, w), kv = ops.indexOf(V), kw = ops.indexOf(W);
    if (V.kind !== "load" || W.kind === "calc" || v === w || !isInt(d) || d < 0 || (d === 0 && kw > kv)) return { ok: false, why: "shape" };
    var seq = [];
    for (var i = 0; i < n; i++) ops.forEach(function (op, k) { seq.push({ i: i, k: k, op: op }); });
    function pos(i, k) { return i * ops.length + k; }
    for (var i2 = 0; i2 < n; i2++) {
      var a = V.addr(i2), from;
      if (i2 >= d) {
        if (W.addr(i2 - d) !== a) return { ok: false, why: "address", iter: i2 };
        from = pos(i2 - d, kw) + 1;
      } else from = 0;
      for (var q = from; q < pos(i2, kv); q++)
        if (seq[q].op.kind === "store" && seq[q].op.addr(seq[q].i) === a) return { ok: false, why: "store between", iter: i2, store: [seq[q].op.id, seq[q].i] };
    }
    return { ok: true };
  }
  function scalarReplaceRun(ops, n, mem0, v, w, d) {
    var o = bodyRun(ops, n, mem0), t = bodyRun(ops, n, mem0, { v: v, w: w, d: d });
    return { original: o, replaced: t, same: JSON.stringify(o) === JSON.stringify(t) };
  }
  /* Definition 9.9: acc_i = acc_{i-1} (+) a for i = 1..n, and the back-substitution of factor U, which computes
   * a^(U) = ((a (+) a) (+) ...) (+) a (U copies, left to right) and acc_1..acc_min(U-1,n) before the loop, then
   * acc_i = acc_{i-U} (+) a^(U) for i >= U. */
  function backSubstValues(n, U, acc0, a, op) {
    if (!isInt(U) || U < 1 || !isInt(n) || n < 0) fail("invalid back-substitution");
    var orig = [acc0], sub = [acc0], aU = a;
    for (var k = 1; k < U; k++) aU = op(aU, a);
    for (var i = 1; i <= n; i++) { orig.push(op(orig[i - 1], a)); sub.push(i < U ? op(sub[i - 1], a) : op(sub[i - U], aU)); }
    return { original: orig, substituted: sub, same: orig.every(function (x, t) { return Object.is(x, sub[t]); }) };
  }

  /* Timed executor for the pointer AXPY dst[i] = 3*src[i] + 7 over one flat memory, dst = src + k.
   * mem[t] = t + 1 initially; src starts at `base` (default 16). o = {n, k, loop, starts, ii, start (first
   * cycle, default 0), first (first iteration, default 0), alat (bool)}. Ops L, M, A, S (and Ck when alat) of
   * iteration i issue at start + s(op) + (i - first)*II. Register values are kept per iteration (renamed, as
   * MVE or rotating registers would). With alat, L records (iteration, address); a store's memory write
   * removes the entries with its address; Ck passes iff its iteration's entry is present. At the first failed
   * check of iteration j (cycle tf) no later operation of iterations >= j issues; the run reports
   * {failed: {iter: j, cycle: tf}} so that the caller can resume the original loop from j at tf + 1.
   * Every check also verifies (V1): the stores of all earlier iterations have written memory; a violation is an
   * error. alatMax is the largest number of ALAT entries alive at the end of a cycle.
   * Returns {mem, cycles (max issue + extent), failed, errors, alatMax}. */
  function axpyMemory(n, k, base, fill) {   // fill(t): initial value of mem[t] (default t + 1)
    base = base == null ? 16 : base;
    var size = base + Math.abs(k) + n + 16, mem = [];
    for (var t = 0; t < size; t++) mem.push(fill ? fill(t) : t + 1);
    return { mem: mem, src: base, dst: base + k };
  }
  function axpyReference(n, k, base, fill) {
    var m = axpyMemory(n, k, base, fill);
    for (var i = 0; i < n; i++) m.mem[m.dst + i] = 3 * m.mem[m.src + i] + 7;
    return m.mem;
  }
  function axpyTimed(machine, o, memState) {
    var n = o.n, first = o.first || 0, start = o.start || 0, ii = o.ii, s = o.starts, loop = o.loop;
    var mem = memState.mem, src = memState.src, dst = memState.dst;
    var ops = loop.ops.slice().sort(function (p, q) { return s[p.id] - s[q.id]; });
    var events = [], last = start, regs = {}, pendingMem = [], pendingReg = [], alat = {}, failed = null, errors = [], stored = [], landed = {}, alatMax = 0;
    for (var i = first; i < n; i++) ops.forEach(function (op) { events.push({ t: start + s[op.id] + (i - first) * ii, op: op, i: i }); });
    events.sort(function (a, b) { return a.t - b.t; });
    var horizon = events.length ? events[events.length - 1].t + 8 : start;
    var ev = 0;
    for (var t = start; t <= horizon; t++) {
      // writes that land at t, first
      pendingReg = pendingReg.filter(function (w) { if (w.t === t) { regs[w.key] = w.val; return false; } return true; });
      pendingMem = pendingMem.filter(function (w) {
        if (w.t !== t) return true;
        mem[w.addr] = w.val; landed[w.i] = true;
        for (var key in alat) if (has(alat, key) && alat[key] === w.addr) delete alat[key];
        return false;
      });
      while (ev < events.length && events[ev].t === t) {
        var e = events[ev++], op = e.op, i2 = e.i;
        if (failed && i2 >= failed.iter) continue;
        var lat = machine.specs[op.opcode].latency;
        last = Math.max(last, t + extent(machine.specs[op.opcode]));
        function rd(id) { var key = id + "@" + i2; if (!has(regs, key)) errors.push(t + ": " + op.id + i2 + " reads " + id + i2 + " before it is written"); return regs[key]; }
        if (op.id === "L") { pendingReg.push({ t: t + lat, key: "L@" + i2, val: mem[src + i2] }); if (o.alat) alat[i2] = src + i2; }
        else if (op.id === "M") pendingReg.push({ t: t + lat, key: "M@" + i2, val: 3 * rd("L") });
        else if (op.id === "A") pendingReg.push({ t: t + lat, key: "A@" + i2, val: rd("M") + 7 });
        else if (op.id === "S") { pendingMem.push({ t: t + 1, addr: dst + i2, val: rd("A"), i: i2 }); stored.push(i2); }
        else if (op.id === "Ck") {
          for (var j0 = first; j0 < i2; j0++) if (!landed[j0]) errors.push(t + ": (V1) the check of iteration " + i2 + " runs before the store of iteration " + j0 + " has written");
          if (has(alat, i2)) delete alat[i2];
          else if (!failed) {
            failed = { iter: i2, cycle: t };
            stored.forEach(function (j) { if (j >= i2) errors.push(t + ": the store of iteration " + j + " issued before the failed check of iteration " + i2); });
          }
        }
      }
      if (o.alat) alatMax = Math.max(alatMax, Object.keys(alat).length);
    }
    if (pendingMem.length || pendingReg.length) errors.push("writes still pending after the horizon");
    return { mem: mem, cycles: last, failed: failed, errors: errors, alatMax: alatMax };
  }
  /* One way of running the pointer AXPY for n iterations with dst = src + k. way:
   *   "sequential"      the may-alias loop, modulo scheduled (II 7)
   *   "restrict"        the loop without the memory edge (II 1); wrong when 1 <= k <= 6 and n > k
   *   "version"         guard phi = (k <= 0 or k >= m), m = 7 by default, then the fast or the safe loop; the fast
   *                     loop has no memory edge unless o.fastDistance gives it S -> L <1, fastDistance>
   *   "speculate"       the speculative loop (II 2) with checks; on a failed check of iteration j at cycle tf,
   *                     the safe loop runs iterations j..n-1 from cycle tf + 1
   * o.fill(t) gives the initial memory (default mem[t] = t + 1).
   * Returns {mem, cycles, ok (same memory as the sequential reference), ...}. */
  function axpyWays(way, n, k, o) {
    o = o || {};
    var M = loopMachine(), ref = axpyReference(n, k, o.base, o.fill), st = axpyMemory(n, k, o.base, o.fill);
    function sched(loop) { var r = moduloSchedule(loop, M); return { loop: loop, starts: r.starts, ii: r.ii }; }
    var safe = sched(aliasAxpyLoop(1)), fast = sched(o.fastDistance ? aliasAxpyLoop(o.fastDistance) : axpyLoop()), spec2 = sched(specAxpyLoop());
    var out;
    if (way === "sequential" || way === "restrict") {
      var c = way === "restrict" ? fast : safe;
      var r = axpyTimed(M, { n: n, loop: c.loop, starts: c.starts, ii: c.ii }, st);
      out = { mem: r.mem, cycles: r.cycles, ii: c.ii, errors: r.errors };
    } else if (way === "version") {
      var m = o.m == null ? 7 : o.m, guard = versionGuardCycles(M);
      var take = k <= 0 || k >= m, cv = take ? fast : safe;
      var rv = axpyTimed(M, { n: n, loop: cv.loop, starts: cv.starts, ii: cv.ii, start: guard }, st);
      out = { mem: rv.mem, cycles: rv.cycles, ii: cv.ii, fast: take, guard: guard, errors: rv.errors };
    } else if (way === "speculate") {
      var rs = axpyTimed(M, { n: n, loop: spec2.loop, starts: spec2.starts, ii: spec2.ii, alat: true }, st), cyc = rs.cycles, errs = rs.errors;
      if (rs.failed) {
        var rr = axpyTimed(M, { n: n, loop: safe.loop, starts: safe.starts, ii: safe.ii, first: rs.failed.iter, start: rs.failed.cycle + 1 }, st);
        cyc = Math.max(rs.cycles, rr.cycles); errs = errs.concat(rr.errors);
      }
      out = { mem: st.mem, cycles: cyc, ii: spec2.ii, failed: rs.failed, errors: errs, alatMax: rs.alatMax };
    } else fail("unknown way " + way);
    out.ok = out.errors.length === 0 && JSON.stringify(out.mem) === JSON.stringify(ref);
    return out;
  }
  /* Kernels for the modulo widget's chapter 9 list (data-kernels="loops"). The default list is unchanged. */
  var LOOP_KERNELS = {
    "axpy": { label: "상수 곱-덧셈, restrict(alias edge 없음)", make: function () { return { loop: axpyLoop(), machine: tinyMachine() }; } },
    "axpy-alias": { label: "상수 곱-덧셈, may-alias(S→L ⟨1, 1⟩)", make: function () { return { loop: aliasAxpyLoop(1), machine: tinyMachine() }; } },
    "axpy-alias4": { label: "상수 곱-덧셈, 겹침 거리 4(S→L ⟨1, 4⟩)", make: function () { return { loop: aliasAxpyLoop(4), machine: tinyMachine() }; } },
    "axpy-spec": { label: "상수 곱-덧셈, 데이터 투기와 검사 Ck", make: function () { return { loop: specAxpyLoop(), machine: loopMachine() }; } },
    "gemv1": { label: "GEMV, U = 1", make: function () { return { loop: gemvJamLoop(1), machine: tinyMachine() }; } },
    "gemv2": { label: "GEMV, unroll-and-jam U = 2", make: function () { return { loop: gemvJamLoop(2), machine: tinyMachine() }; } },
    "gemv4": { label: "GEMV, unroll-and-jam U = 4", make: function () { return { loop: gemvJamLoop(4), machine: tinyMachine() }; } },
    "gemv4-noshare": { label: "GEMV, U = 4, x load 합치지 않음", make: function () { return { loop: gemvJamLoop(4, { share: false }), machine: tinyMachine() }; } },
    "shift": { label: "y[i] = y[i−2]·3", make: function () { return { loop: shiftLoop(), machine: tinyMachine() }; } },
    "shift-replaced": { label: "y[i] = y[i−2]·3, 중복 load 제거", make: function () { return { loop: shiftLoop({ replaced: true }), machine: tinyMachine() }; } },
    "backsub2": { label: "acc = acc·a, back-substitution 배수 2", make: function () { return { loop: backSubstLoop(2), machine: tinyMachine() }; } },
    "backsub3": { label: "acc = acc·a, back-substitution 배수 3", make: function () { return { loop: backSubstLoop(3), machine: tinyMachine() }; } }
  };
  function loopKernel(name) {
    var k = LOOP_KERNELS[name];
    if (!k) fail("unknown loop kernel " + name);
    var made = k.make();
    return { name: name, label: k.label, toy: null, loop: made.loop, machine: made.machine };
  }
  /* The versioning guard before the loop: g = dst - src; t = g - 1; p = (t <u m - 1); br p -> safe loop.
   * Three ADD-slot operations in a chain and a branch; the first loop bundle issues the cycle after the branch. */
  function versionGuardCycles(machine) {
    var ops = [{ id: "g", opcode: "add", args: [] }, { id: "t", opcode: "add", args: ["g"] },
               { id: "p", opcode: "cmp", args: ["t"] }, { id: "b", opcode: "br", args: ["p"] }];
    var prog = { ops: ops.map(function (op) { return { id: op.id, opcode: op.opcode, args: op.args, array: null, index: null }; }), memory: {} };
    var e = dependencies(prog, machine), s = listSchedule(prog.ops, e, machine);
    return makespan(prog.ops, machine, s);
  }

  /* ------------------------------------------------------------------ encoding (course extension) */
  var ENCODING_SLOTS = ["TENSOR", "VECTOR", "LDST", "SCALAR"];
  function encodingDemo() {
    return [["QK0", "SMX0", "LD.K", "CNT"], ["", "", "LD.V", ""], ["", "", "", ""], ["", "", "", ""], ["PV0", "SMX1", "", ""]];
  }
  function encodingTemplatesDefault(slots) {
    slots = slots || ENCODING_SLOTS;
    var d = [slots.slice(), ["LDST"], ["TENSOR", "VECTOR"], ["LDST", "SCALAR"]];
    return d.map(function (t) { return t.filter(function (s) { return slots.indexOf(s) >= 0; }); })
            .filter(function (t) { return t.length; });
  }
  function isNop(cell) {
    var c = cell == null ? "" : String(cell).trim();
    return c === "" || c === "-" || c.toLowerCase() === "nop";
  }
  /* Costs in slot-width words ("칸"). Empty bundles in a run collapse to one wait word for
   * every method except 압축 없음. Template ids are assumed to fit in spare bits. */
  function encodingCost(grid, slots, templates) {
    slots = slots || ENCODING_SLOTS;
    templates = templates || encodingTemplatesDefault(slots);
    var S = slots.length, C = grid.length;
    var tpl = templates.map(function (t) {
      var idx = [];
      t.forEach(function (name) { var i = slots.indexOf(name); if (i >= 0 && idx.indexOf(i) < 0) idx.push(i); });
      return idx;
    });
    var ops = 0, emptyBundles = 0, runs = 0;
    var cost = { none: C * S, waitN: 0, mask: 0, stop: 0, template: 0 };
    var unencodable = [], per = [];
    for (var c = 0; c < C; c++) {
      var filled = [];
      for (var j = 0; j < S; j++) if (!isNop(grid[c][j])) filled.push(j);
      var k = filled.length;
      ops += k;
      var row = { cycle: c, ops: k, empty: k === 0, none: S };
      if (k === 0) {
        emptyBundles++;
        var runStart = c === 0 || per[c - 1].ops > 0;
        if (runStart) runs++;
        row.runStart = runStart;
        row.waitN = row.mask = row.stop = row.template = runStart ? 1 : 0;
        row.templateIndex = null;
      } else {
        row.waitN = S; row.mask = 1 + k; row.stop = k;
        var best = null;
        tpl.forEach(function (t, ti) {
          if (filled.every(function (j) { return t.indexOf(j) >= 0; }) && (best === null || t.length < tpl[best].length)) best = ti;
        });
        row.templateIndex = best;
        if (best === null) { unencodable.push(c); row.template = null; }
        else row.template = tpl[best].length;
      }
      ["waitN", "mask", "stop"].forEach(function (m) { cost[m] += row[m]; });
      if (row.template != null) cost.template += row.template;
      per.push(row);
    }
    return {
      cycles: C, slots: S, ops: ops, nops: C * S - ops, emptyBundles: emptyBundles, emptyRuns: runs,
      words: cost, stopBits: ops + runs, templateOk: unencodable.length === 0, unencodable: unencodable,
      perBundle: per
    };
  }

  /* ------------------------------------------------------------------ clusters (ch. 10, course extension) */
  /* Clustered example machine (definition 10.1). Cluster k in K = {0, ..., n-1} has its own register file and
   * one each of the example machine's units, named LDk, MULk, ADDk, STk. Shared: bank0/bank1 (one port each)
   * and the issue resource (width 4n). Every ordered pair a != b has a directed inter-cluster path "Xa>b" of
   * capacity pathCap. Opcode "op.k" is the example machine's op on cluster k (same latency and table, unit
   * renamed); load/store opcodes declare memory: true so reservations() attaches the bank of op.array.
   * "copy.a>b" moves a value from cluster a to b: it takes Xa>b at issue, no unit, latency copyLat.
   * A consumer on b may instead read an operand of a over Xa>b at its own issue (path read): the edge
   * latency grows by pathLat and one op reads at most perOp operands over paths (copies do not count).
   * pathCap >= 1: every ordered pair is connected directly (definition 10.1). */
  var CLUSTER_BASE = ["load", "mul", "add", "store"];
  function clusterMachine(o) {
    o = o || {};
    var n = o.clusters == null ? 2 : o.clusters;
    var cfg = { copyLat: o.copyLat == null ? 1 : o.copyLat, pathLat: o.pathLat == null ? 0 : o.pathLat,
                pathCap: o.pathCap == null ? 1 : o.pathCap, perOp: o.perOp == null ? 1 : o.perOp };
    if (!isInt(n) || n < 1) fail("cluster count must be a positive integer");
    if (!isInt(cfg.copyLat) || cfg.copyLat < 1) fail("copy latency must be a positive integer");
    if (!isInt(cfg.pathLat) || cfg.pathLat < 0 || !isInt(cfg.perOp) || cfg.perOp < 0)
      fail("path latency and per-op limit must be nonnegative integers");
    // Definition 10.1 connects every ordered pair directly: a path of capacity 0 would need multi-hop moves.
    if (!isInt(cfg.pathCap) || cfg.pathCap < 1) fail("path capacity must be a positive integer");
    var base = tinyMachine({ shared: o.shared, mulInterval: o.mulInterval, ldLat: o.ldLat, mulLat: o.mulLat });
    var m = { issueWidth: 4 * n, specs: {}, capacities: { bank0: 1, bank1: 1 }, banks: copy(base.banks),
              clusters: n, copyLat: cfg.copyLat, pathLat: cfg.pathLat, pathCap: cfg.pathCap, perOp: cfg.perOp };
    for (var k = 0; k < n; k++) {
      CLUSTER_BASE.forEach(function (name) {
        var b = base.specs[name];
        m.specs[name + "." + k] = { latency: b.latency, cluster: k, base: name,
          memory: name === "load" || name === "store",
          uses: b.uses.map(function (u) { return use(u.resource + k, u.offset, u.duration, u.amount); }) };
      });
      ["LD", "MUL", "ADD", "ST"].forEach(function (r) { m.capacities[r + k] = base.capacities[r]; });
      for (var j = 0; j < n; j++) if (j !== k) {
        m.specs["copy." + k + ">" + j] = { latency: cfg.copyLat, cluster: j, from: k, base: "copy", memory: false,
                                           uses: [use("X" + k + ">" + j)] };
        m.capacities["X" + k + ">" + j] = cfg.pathCap;
      }
    }
    return m;
  }
  /* The relaxation of property 10.2: one cluster whose unit capacities are the sums over clusters. */
  function mergedMachine(o) {
    o = o || {};
    var n = o.clusters == null ? 2 : o.clusters;
    var m = tinyMachine({ shared: o.shared, mulInterval: o.mulInterval, ldLat: o.ldLat, mulLat: o.mulLat });
    m.issueWidth = 4 * n;
    ["LD", "MUL", "ADD", "ST"].forEach(function (r) { m.capacities[r] *= n; });
    return m;
  }

  /* Loops of chapter 10 on base opcodes. Unrolled copies carry a prime: L, L' ... (cluster names are 0, 1). */
  function axpyUnrolled2() {
    return {
      ops: [{ id: "L", opcode: "load", array: "x" }, { id: "M", opcode: "mul" }, { id: "A", opcode: "add" },
            { id: "S", opcode: "store", array: "y" },
            { id: "L'", opcode: "load", array: "x" }, { id: "M'", opcode: "mul" }, { id: "A'", opcode: "add" },
            { id: "S'", opcode: "store", array: "y" }],
      edges: [edge("L", "M", 2), edge("M", "A", 3), edge("A", "S", 1),
              edge("L'", "M'", 2), edge("M'", "A'", 3), edge("A'", "S'", 1)]
    };
  }
  /* s += x[i]*y[i] unrolled twice. split: two accumulators (A -> A <1,1>, A' -> A' <1,1>, partial sums added
   * after the loop); otherwise one accumulator in program order (A -> A' <1,0>, A' -> A <1,1>). */
  function dotUnrolled2(split) {
    var ops = [{ id: "Lx", opcode: "load", array: "x" }, { id: "Ly", opcode: "load", array: "y" },
               { id: "M", opcode: "mul" }, { id: "A", opcode: "add" },
               { id: "Lx'", opcode: "load", array: "x" }, { id: "Ly'", opcode: "load", array: "y" },
               { id: "M'", opcode: "mul" }, { id: "A'", opcode: "add" }];
    var e = [edge("Lx", "M", 2), edge("Ly", "M", 2), edge("M", "A", 3),
             edge("Lx'", "M'", 2), edge("Ly'", "M'", 2), edge("M'", "A'", 3)];
    if (split) e.push(edge("A", "A", 1, 1), edge("A'", "A'", 1, 1));
    else e.push(edge("A", "A'", 1, 0), edge("A'", "A", 1, 1));
    return { ops: ops, edges: e };
  }

  /* G^{kappa,mu} (definition 10.3). kappa: {opId: cluster}. Transfer of a cross edge u -> v:
   * o.via["u>v"] if given, else o.transfer: "copy" (default), "path", or "none" (left as a bad cross read
   * for clusterOperands to report). One copy per (value, destination cluster), shared by its consumers.
   * Returns {loop, machine, kappa, copies, paths, cross}; machine is a copy with path-read opcode variants. */
  function assignLoop(loop, machine, kappa, o) {
    o = o || {};
    var dflt = o.transfer == null ? "copy" : o.transfer, via = o.via || {};
    var m = copy(machine); m.specs = copy(machine.specs); m.capacities = copy(machine.capacities);
    var ops = [], byId = {}, extra = [], edges = [], copies = {}, nCopies = 0, nPaths = 0, cross = 0;
    loop.ops.forEach(function (op) {
      if (!has(kappa, op.id)) fail(op.id + ": no cluster");
      var k = kappa[op.id];
      if (!isInt(k) || k < 0 || k >= machine.clusters) fail(op.id + ": cluster out of range");
      var opcode = op.opcode + "." + k;
      if (!has(m.specs, opcode)) fail("unknown clustered opcode " + opcode);
      var r = { id: op.id, opcode: opcode, base: op.opcode, cluster: k, path: [] };
      if (op.array != null) r.array = op.array;
      ops.push(r); byId[op.id] = r;
    });
    loop.edges.forEach(function (e) {
      var u = byId[e.src], v = byId[e.dst];
      if (!u || !v) fail("edge outside the loop");
      if (u.cluster === v.cluster || e.reason === "memory") { edges.push(copy(e)); return; }
      cross += 1;
      var how = has(via, e.src + ">" + e.dst) ? via[e.src + ">" + e.dst] : dflt;
      if (how === "none") { var bad = copy(e); bad.via = "none"; edges.push(bad); return; }
      if (how === "path") {
        v.path.push({ from: u.cluster, value: u.id });
        var pe = copy(e); pe.latency = e.latency + machine.pathLat; pe.via = "path"; edges.push(pe);
        nPaths += 1; return;
      }
      if (how !== "copy") fail("unknown transfer " + how);
      var key = u.id + ">" + v.cluster;
      if (!has(copies, key)) {
        var cid = machine.clusters === 2 ? "cp(" + u.id + ")" : "cp(" + u.id + ">" + v.cluster + ")";
        copies[key] = { id: cid, opcode: "copy." + u.cluster + ">" + v.cluster, base: "copy", cluster: v.cluster,
                        from: u.cluster, src: u.id, path: [] };
        extra.push(copies[key]); nCopies += 1;
        edges.push({ src: u.id, dst: cid, latency: e.latency, distance: 0, reason: "data", via: "copy" });
      }
      edges.push({ src: copies[key].id, dst: v.id, latency: machine.copyLat, distance: e.distance || 0,
                   reason: "data", via: "copy" });
    });
    ops.forEach(function (op) {
      if (!op.path.length) return;
      var name = op.opcode + "+" + op.path.map(function (p) { return "X" + p.from + ">" + op.cluster; }).join("+");
      if (!has(m.specs, name)) {
        var s = m.specs[op.opcode];
        m.specs[name] = { latency: s.latency, cluster: s.cluster, base: s.base, memory: s.memory,
          uses: s.uses.concat(op.path.map(function (p) { return use("X" + p.from + ">" + op.cluster); })) };
      }
      op.opcode = name;
    });
    return { loop: { ops: ops.concat(extra), edges: edges }, machine: m, kappa: copy(kappa),
             copies: nCopies, paths: nPaths, cross: cross };
  }

  /* Operand-location legality (definition 10.4, the part beyond (D_II) and (R_II)): every value is read in
   * the cluster where it lives, over a declared path read, or after a copy into the reader's cluster;
   * path reads per op <= perOp, and per source cluster a <= c(Xa>b) (an op's own table would break (R_II)
   * otherwise); copies are not path reads; copies start from the producer's cluster. Returns violations. */
  function clusterOperands(assigned) {
    var out = [], m = assigned.machine, byId = indexBy(assigned.loop.ops);
    assigned.loop.ops.forEach(function (op) {
      var s = m.specs[op.opcode];
      if (!s || s.cluster !== op.cluster) out.push(op.id + ": opcode " + op.opcode + " is not on cluster " + op.cluster);
      if (op.path.length > m.perOp) out.push(op.id + ": " + op.path.length + " path operands > " + m.perOp);
      var fromCount = {};
      op.path.forEach(function (p) { fromCount[p.from] = (fromCount[p.from] || 0) + 1; });
      Object.keys(fromCount).forEach(function (a) {
        var x = "X" + a + ">" + op.cluster, cap = m.capacities[x];
        if (has(m.capacities, x) && fromCount[a] > cap)
          out.push(op.id + ": " + fromCount[a] + " path operands from cluster " + a + " > capacity " + cap + " of " + x);
      });
      op.path.forEach(function (p) {
        if (p.from === op.cluster) out.push(op.id + ": path read from its own cluster");
        if (!assigned.loop.edges.some(function (e) { return e.src === p.value && e.dst === op.id; }))
          out.push(op.id + ": path read of " + p.value + " without a dependence");
      });
      if (op.base === "copy") {
        if (!has(byId, op.src) || byId[op.src].cluster !== op.from) out.push(op.id + ": copy does not start at " + op.src + "'s cluster");
        else if (op.from === op.cluster) out.push(op.id + ": copy to its own cluster");
      }
    });
    assigned.loop.edges.forEach(function (e) {
      if (e.reason === "memory") return;
      var u = byId[e.src], v = byId[e.dst], at = v.base === "copy" ? v.from : v.cluster;
      if (u.cluster === at) return;
      var viaPath = v.path.some(function (p) { return p.value === u.id && p.from === u.cluster; });
      if (!viaPath) out.push(v.id + " (cluster " + at + ") reads " + u.id + " of cluster " + u.cluster + " without a path or copy");
    });
    return out;
  }
  function clusterLegal(assigned, starts, ii) {
    return validateModulo(assigned.loop, assigned.machine, starts, ii).concat(clusterOperands(assigned));
  }
  /* Property 10.1 on G^{kappa,mu}: ResMII (all resources: units, paths, banks, issue), RecMII, and a modulo
   * schedule. The search is moduloSchedule's (ops in list order, start times ascending, window [0, maxStages*II-1],
   * same budget), with three sound prunings that keep its first answer and only cut subtrees without one:
   *   - windows from longest paths of latency - distance*II (Floyd-Warshall), not only from direct edges;
   *   - forward check: every unplaced op must still have a start in its window that fits the MRT;
   *   - shift symmetry: a legal schedule moved earlier by its minimum start is legal and earlier in the search
   *     order, so the first answer has an op at 0; a subtree that cannot put any op at 0 is cut.
   * assignLoop appends copies after the original ops, so without these the plain search often ran out of budget.
   * A (P) violation (clusterOperands) has no legal schedule: status "operand_violation", no search. */
  function clusterModulo(assigned, o) {
    o = o || {};
    var loop = assigned.loop, machine = assigned.machine;
    var maxII = o.maxII == null ? 12 : o.maxII, maxStages = o.maxStages == null ? 8 : o.maxStages;
    var budget = o.budget == null ? 200000 : o.budget;
    loopCheck(loop, machine);
    if (!(maxII >= 1) || !(maxStages >= 1) || !(budget >= 0)) fail("invalid modulo search limits");
    var demand = resourceDemand(loop.ops, machine);
    var res = demand.reduce(function (m, x) { return Math.max(m, x.bound); }, 0);
    var rec = recurrenceBound(loop), mii = Math.max(1, res, rec), operands = clusterOperands(assigned);
    var n = loop.ops.length, at = {}, nodes = 0, tries = [], NONE = -Infinity, EXHAUSTED = { exhausted: true };
    loop.ops.forEach(function (op, i) { at[op.id] = i; });
    function result(starts, ii, status) {
      return { starts: starts, ii: ii, resMII: res, recMII: rec, mii: mii, status: status, nodes: nodes,
               maxStages: maxStages, maxII: maxII, budget: budget, demand: demand, tries: tries,
               rateOptimal: ii != null && ii === mii, copies: assigned.copies, paths: assigned.paths, operands: operands };
    }
    if (operands.length) return result(null, null, "operand_violation");
    for (var ii = mii; ii <= maxII; ii++) {
      var limit = maxStages * ii - 1, before = nodes, D = [], s = [], starts = {}, used = {}, i, j, k;
      for (i = 0; i < n; i++) { D.push([]); for (j = 0; j < n; j++) D[i].push(NONE); }
      loop.edges.forEach(function (e) {
        var w = e.latency - e.distance * ii, a = at[e.src], b = at[e.dst];
        if (w > D[a][b]) D[a][b] = w;
      });
      for (k = 0; k < n; k++) for (i = 0; i < n; i++) if (D[i][k] > NONE) for (j = 0; j < n; j++)
        if (D[k][j] > NONE && D[i][k] + D[k][j] > D[i][j]) D[i][j] = D[i][k] + D[k][j];
      // An op that does not fit an empty MRT on its own can never be placed at this II.
      if (loop.ops.some(function (op) { return !fits(op, 0, {}, machine, ii); })) {
        tries.push({ ii: ii, window: limit, nodes: 0, result: "none" }); continue;
      }
      var windowOf = (function (II, LIMIT, Dm) {
        return function (v) {
          var lo = 0, hi = LIMIT;
          for (var u = 0; u < n; u++) {
            if (Dm[u][v] > NONE) lo = Math.max(lo, s[u] != null ? s[u] + Dm[u][v] : Dm[u][v]);
            if (Dm[v][u] > NONE) hi = Math.min(hi, s[u] != null ? s[u] - Dm[v][u] : LIMIT - Dm[v][u]);
          }
          return [lo, hi];
        };
      })(ii, limit, D);
      var alive = (function (II) {
        return function (index) {
          var zero = false, x, w, t;
          for (x = 0; x <= index; x++) if (s[x] === 0) zero = true;
          for (x = index + 1; x < n; x++) {
            w = windowOf(x);
            if (w[0] > w[1]) return false;
            if (w[0] === 0) zero = true;
            var any = false;
            for (t = w[0]; t <= w[1] && t < w[0] + II; t++) if (fits(loop.ops[x], t, used, machine, II)) { any = true; break; }
            if (!any) return false;
          }
          return zero;
        };
      })(ii);
      var search = (function (II) {
        return function search(index) {
          if (index === n) return copy(starts);
          var op = loop.ops[index], w = windowOf(index);
          for (var t = w[0]; t <= w[1]; t++) {
            if (nodes >= budget) throw EXHAUSTED;
            nodes += 1;
            if (!fits(op, t, used, machine, II)) continue;
            s[index] = t; starts[op.id] = t; reserve(op, t, used, machine, 1, II);
            if (alive(index)) { var r = search(index + 1); if (r) return r; }
            reserve(op, t, used, machine, -1, II); s[index] = null; delete starts[op.id];
          }
          return null;
        };
      })(ii);
      var found;
      try { found = search(0); }
      catch (x) {
        if (x !== EXHAUSTED) throw x;
        tries.push({ ii: ii, window: limit, nodes: nodes - before, result: "budget_exhausted" });
        return result(null, null, "budget_exhausted");
      }
      if (found) {
        tries.push({ ii: ii, window: limit, nodes: nodes - before, result: "found" });
        var bad = clusterLegal(assigned, found, ii);
        if (bad.length) fail("internal: cluster schedule failed check: " + bad[0]);
        return result(found, ii, "found");
      }
      tries.push({ ii: ii, window: limit, nodes: nodes - before, result: "none" });
    }
    return result(null, null, "no_solution_in_window");
  }

  /* MaxLive per register file (definition 7.7 counted by value location): a value lives in its op's cluster
   * (a copy's value in its destination). Stores make no value. Returns {perCluster:[...], total}. */
  function clusterMaxLive(assigned, starts, ii, contract) {
    var L = { ops: assigned.loop.ops.filter(function (op) { return op.base !== "store"; }), edges: assigned.loop.edges };
    var lt = moduloLifetimes(L, assigned.machine, starts, ii, contract), byId = indexBy(assigned.loop.ops), per = [];
    for (var k = 0; k < assigned.machine.clusters; k++)
      per.push(maxLive(lt.filter(function (l) { return byId[l.value].cluster === k; }), ii).max);
    return { perCluster: per, total: maxLive(lt, ii).max };
  }

  /* Algorithm 10.1: greedy assignment in a given order. For each op and each cluster, assign tentatively,
   * build G^{kappa,mu} of the ops assigned so far and take cost (bound, copies + paths, cluster), lexicographic.
   * bound = max(ResMII, RecMII) (o.cost "bound", default) or ResMII alone (o.cost "resource"); a candidate whose
   * graph breaks the limits of (P) (clusterOperands: path reads per op or per source path) costs Infinity.
   * With copies (P) always holds; with path reads a step may have only Infinity candidates (bound Infinity:
   * no legal schedule extends that partial assignment, property 10.3).
   * Returns {kappa, bound, steps:[{op, tried:[{cluster, res, rec, bound, moves, violations}], chosen}]}. */
  function greedyAssign(loop, machine, o) {
    o = o || {};
    var order = o.order || loop.ops.map(function (op) { return op.id; });
    var byId = indexBy(loop.ops), kappa = {}, done = {}, steps = [], mode = o.cost || "bound";
    if (mode !== "bound" && mode !== "resource") fail("unknown cost " + mode);
    order.forEach(function (id) {
      if (!has(byId, id) || has(done, id)) fail("bad assignment order");
      done[id] = true;
      var sub = { ops: loop.ops.filter(function (op) { return has(done, op.id); }),
                  edges: loop.edges.filter(function (e) { return has(done, e.src) && has(done, e.dst); }) };
      var tried = [], best = null;
      for (var k = 0; k < machine.clusters; k++) {
        kappa[id] = k;
        var a = assignLoop(sub, machine, kappa, o);
        var res = resourceBound(a.loop.ops, a.machine), rec = mode === "bound" ? recurrenceBound(a.loop) : 0;
        var viol = clusterOperands(a);
        var t = { cluster: k, res: res, rec: rec, bound: viol.length ? Infinity : Math.max(res, rec),
                  moves: a.copies + a.paths, violations: viol };
        tried.push(t);
        if (!best || t.bound < best.bound || (t.bound === best.bound && t.moves < best.moves)) best = t;
      }
      kappa[id] = best.cluster;
      steps.push({ op: id, tried: tried, chosen: best.cluster });
    });
    return { kappa: kappa, steps: steps, bound: steps.length ? steps[steps.length - 1].tried[steps[steps.length - 1].chosen].bound : 0 };
  }

  /* ------------------------------------------------------------------ exports */
  /* Chapter 11: ISA costs of the same AXPY. Resource/dependence schedules do not
   * encode a real control-flow loop; branch placement and exits are checked separately. */
  function isaKernel(extended) {
    var l = axpyLoop(), m = regionMachine();
    m.issueWidth = 4;
    if (extended) {
      l.edges.push(edge("L", "L", 1, 1), edge("S", "S", 1, 1));
      return { loop: l, machine: m, starts: { L: 0, M: 2, A: 5, S: 6 }, ii: 1 };
    }
    ["PX", "PY", "C"].forEach(function (id) { l.ops.push({ id: id, opcode: "add" }); });
    l.ops.push({ id: "B", opcode: "br" });
    l.edges = l.edges.concat([edge("PX", "PX", 1, 1), edge("PY", "PY", 1, 1),
      edge("PX", "L", 1, 1), edge("PY", "S", 1, 1), edge("L", "PX", 0),
      edge("S", "PY", 0), edge("C", "C", 1, 1), edge("C", "B", 1), edge("B", "C", 0, 1)]);
    return { loop: l, machine: m, starts: { L: 0, PX: 0, M: 2, C: 3, B: 4, A: 5, S: 6, PY: 6 }, ii: 4 };
  }
  function isaCosts(n, extended) {
    if (!isInt(n) || n < 0) fail("iteration count must be a nonnegative integer");
    var k = isaKernel(extended), len = 0;
    k.loop.ops.forEach(function (v) { len = Math.max(len, k.starts[v.id] + extent(k.machine.specs[v.opcode])); });
    var demands = resMII(k.loop, k.machine);
    return { operations: k.loop.ops.length, demands: demands, resMII: Math.max.apply(null, demands.map(function (d) { return d.bound; })), recMII: recurrenceBound(k.loop),
      ii: k.ii, cycles: n === 0 ? 0 : (n - 1) * k.ii + len, len: len,
      errors: validateModulo(k.loop, k.machine, k.starts, k.ii) };
  }
  function delayedBranchTrace(latency) {
    if (!isInt(latency) || latency < 1) fail("branch latency must be a positive integer");
    // A taken branch at cycle 0. Every delay-slot instruction executes regardless of its outcome.
    var trace = [{ cycle: 0, event: "BR" }];
    for (var t = 1; t < latency; t++) trace.push({ cycle: t, event: "delay slot" });
    trace.push({ cycle: latency, event: "target" });
    return trace;
  }
  function hardwareLoopTrace(n) {
    if (!isInt(n) || n < 0) fail("iteration count must be a nonnegative integer");
    // The caller's zero-trip guard is part of this model, not an ISA-wide assumption.
    var trace = [], lc = n;
    while (lc > 0) { trace.push(lc); lc--; }
    return trace;
  }
  function generationReplay(n, mulLatency, reschedule) {
    if (!isInt(n) || n < 0 || !isInt(mulLatency) || mulLatency < 1) fail("invalid generation parameters");
    var m = tinyMachine({ mulLat: mulLatency }), l = axpyLoop();
    var a = reschedule ? 2 + mulLatency : 5;
    var starts = { L: 0, M: 2, A: a, S: a + 1 };
    var run = axpyTimed(m, { n: n, ii: 1, starts: starts, loop: l }, axpyMemory(n, n + 2));
    var expected = axpyReference(n, n + 2);
    return { starts: starts, cycles: n === 0 ? 0 : run.cycles, errors: run.errors,
      same: run.errors.length === 0 && run.mem.every(function (v, i) { return Object.is(v, expected[i]); }) };
  }

  return {
    isaKernel: isaKernel, isaCosts: isaCosts, delayedBranchTrace: delayedBranchTrace, hardwareLoopTrace: hardwareLoopTrace, generationReplay: generationReplay,
    // model
    extent: extent, tinyMachine: tinyMachine, reservations: reservations, capacity: capacity,
    axpy: axpy, greedyTrap: greedyTrap, dependencies: dependencies,
    // schedule
    topological: topological, heights: heights, fits: fits, conflict: conflict, reserve: reserve,
    listSchedule: listSchedule, serialSchedule: serialSchedule, compileProgram: compileProgram,
    makespan: makespan, validate: validate, bundles: bundles,
    // exact
    resourceDemand: resourceDemand, resourceBound: resourceBound, criticalPath: criticalPath,
    lowerBound: lowerBound, exactSchedule: exactSchedule,
    // modulo
    KERNELS: Object.keys(KERNELS), moduloKernel: moduloKernel,
    axpyLoop: axpyLoop, recurrenceLoop: recurrenceLoop, dotLoop: dotLoop,
    resMII: resMII, recurrenceBound: recurrenceBound, dependenceFeasible: dependenceFeasible,
    moduloSchedule: moduloSchedule, validateModulo: validateModulo,
    stageCount: stageCount, mrt: mrt, unrolled: unrolled,
    CONTRACTS: CONTRACTS, moduloLifetimes: moduloLifetimes, maxLive: maxLive, mveFactor: mveFactor,
    // registers
    liveIntervals: liveIntervals, peakPressure: peakPressure, liveCounts: liveCounts, allocate: allocate,
    // encoding
    ENCODING_SLOTS: ENCODING_SLOTS, encodingDemo: encodingDemo,
    encodingTemplatesDefault: encodingTemplatesDefault, encodingCost: encodingCost, isNop: isNop,
    // regions (ch. 8)
    regionMachine: regionMachine, condLoop: condLoop, condLoopInputs: condLoopInputs, cfgEdges: cfgEdges,
    blockFreq: blockFreq, selectTraces: selectTraces, tailDuplicate: tailDuplicate, regionDeps: regionDeps,
    regionList: regionList, scheduleBlocks: scheduleBlocks, scheduleSuperblock: scheduleSuperblock,
    ifConvert: ifConvert, scheduleIfConverted: scheduleIfConverted, regionReference: regionReference,
    regionRun: regionRun, regionPaths: regionPaths, codeSize: codeSize, ifConvertedLoop: ifConvertedLoop,
    blockSelectionValue: blockSelectionValue,
    // loops (ch. 9)
    loopMachine: loopMachine, aliasAxpyLoop: aliasAxpyLoop, specAxpyLoop: specAxpyLoop, gemvJamLoop: gemvJamLoop,
    shiftLoop: shiftLoop, backSubstLoop: backSubstLoop, jamOrder: jamOrder, jamViolations: jamViolations,
    scalarReplaceCheck: scalarReplaceCheck, scalarReplaceRun: scalarReplaceRun, backSubstValues: backSubstValues,
    runNest: runNest, gcdTest: gcdTest, axpyReference: axpyReference, axpyTimed: axpyTimed, axpyMemory: axpyMemory,
    axpyWays: axpyWays, versionGuardCycles: versionGuardCycles,
    LOOP_KERNELS: Object.keys(LOOP_KERNELS), loopKernelLabels: Object.keys(LOOP_KERNELS).map(function (k) { return [k, LOOP_KERNELS[k].label]; }),
    loopKernel: loopKernel,
    // clusters (ch. 10)
    accessesMemory: accessesMemory, clusterMachine: clusterMachine, mergedMachine: mergedMachine,
    axpyUnrolled2: axpyUnrolled2, dotUnrolled2: dotUnrolled2, assignLoop: assignLoop,
    clusterOperands: clusterOperands, clusterLegal: clusterLegal, clusterModulo: clusterModulo,
    clusterMaxLive: clusterMaxLive, greedyAssign: greedyAssign
  };
});
