/* Chapter 2: move two independent operations; inspect their shared WB only. */
(function () {
  "use strict";

  function mount(el) {
    var h = window.VL.h;
    var controls = h("div", { class: "w-controls" });
    var stats = h("div", { class: "w-stats", role: "status", "aria-live": "polite" });
    var out = h("div", { class: "w-out" });
    var mul = h("input", { type: "number", min: 0, max: 8, step: 1, value: 2 });
    var add = h("input", { type: "number", min: 0, max: 8, step: 1, value: 4 });
    controls.appendChild(h("label", null, "MUL 발행 cycle", mul));
    controls.appendChild(h("label", null, "ADD 발행 cycle", add));
    controls.appendChild(h("button", { type: "button", onclick: function () {
      mul.value = 2;
      add.value = 4;
      render();
    } }, "책의 예제로 초기화"));
    el.appendChild(h("div", { class: "w-title" }, "두 예약표를 실제 cycle 위에 놓기"));
    el.appendChild(controls);
    el.appendChild(stats);
    el.appendChild(out);
    el.appendChild(h("p", { class: "w-note" },
      "MUL 지연 3 · ADD 지연 1 · WB 용량 1. 입력은 모두 준비되어 있다. WB 충돌만 검사하며, 전체 스케줄의 합법성을 판정하는 위젯은 아니다."));

    function cycle(input) {
      var n = Number(input.value);
      n = Number.isFinite(n) ? Math.max(0, Math.min(8, Math.round(n))) : 0;
      input.value = n;
      return n;
    }

    function render() {
      var m = cycle(mul), a = cycle(add);
      var mw = m + 3, aw = a + 1;
      var clash = mw === aw;
      stats.replaceChildren(
        h("span", null, "M의 WB: ", h("b", null, m + " + 3 = " + mw)),
        h("span", null, "A의 WB: ", h("b", null, a + " + 1 = " + aw)),
        h("span", { class: clash ? "msg-bad" : "msg-ok" },
          clash ? "cycle " + mw + ": WB 수요 2 > 용량 1 — 충돌" : "WB 충돌 없음")
      );
      var table = h("table", { class: "sched", "aria-label": "실제 cycle별 발행과 WB 사용" });
      var head = h("tr", null, h("th", { scope: "col" }, "cycle t"));
      var last = Math.max(mw, aw) + 1;
      for (var t = 0; t <= last; t++) head.appendChild(h("th", { scope: "col", class: "num" }, t));
      table.appendChild(h("thead", null, head));
      var body = h("tbody");
      [["M 발행", m, "M", "mul"], ["M의 WB", mw, "M", "mul"],
        ["A 발행", a, "A", "add"], ["A의 WB", aw, "A", "add"]].forEach(function (row) {
        var tr = h("tr", null, h("th", { scope: "row" }, row[0]));
        for (var t = 0; t <= last; t++) {
          tr.appendChild(h("td", { class: "num" }, t === row[1] ? h("span", { class: "op " + row[3] }, row[2]) : "—"));
        }
        body.appendChild(tr);
      });
      var demand = h("tr", null, h("th", { scope: "row" }, "WB 수요 / 용량"));
      for (var t = 0; t <= last; t++) {
        var n = (t === mw ? 1 : 0) + (t === aw ? 1 : 0);
        demand.appendChild(h("td", { class: "num" + (n > 1 ? " msg-bad" : "") }, n + " / 1"));
      }
      body.appendChild(demand);
      table.appendChild(body);
      out.replaceChildren(table);
    }

    mul.addEventListener("input", render);
    add.addEventListener("input", render);
    render();
  }

  function init() {
    document.querySelectorAll("[data-reservation-demo]").forEach(mount);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
