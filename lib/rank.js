/* Theory halves and the live catalog, shared by the planner and the VTOP content script.
 * Add/drop build: no teacher ratings or reviews. Every teacher scores the same, so the order is always yours. */
(function (root) {
  "use strict";
  const F = () => root.FFCS;

  const NEUTRAL = Object.freeze({ a: null, b: null, n: 0, raw: null, adj: 3, tier: "unknown", note: null, flags: Object.freeze({ highAvg: false, lenient: false, harsh: false, avoid: false, oneSays: false }) });
  /** Same for everyone: ratings were removed. */
  function scoreOf() {
    return NEUTRAL;
  }
  function optionScore() {
    return 3;
  }

  const tokenKey = (name) =>
    String(name || "").toUpperCase().replace(/\s+-\s+[A-Z&.\s]{2,12}$/, "").replace(/^(DR|PROF|MR|MRS|MS)\.?\s*/, "").split(/[^A-Z]+/).filter(Boolean).sort().join(" ");

  /** "M" if a slot's periods are mostly before lunch, "A" if after (by the grid, so S1–S4 at 18:35 count as evening). */
  function halfOf(slot) {
    const cells = F().cellsOf(slot);
    if (!cells.length) return null;
    return cells.filter(([, p]) => p < 6).length * 2 >= cells.length ? "M" : "A";
  }

  /** 1 when the option's theory is in the other half from the one you asked for ("morning" / "evening"), else 0. */
  function offHalf(o, pref) {
    if (!pref || pref === "any" || !o || !o.theory) return 0;
    const h = halfOf(o.theory.slot);
    return h && h !== (pref === "morning" ? "M" : "A") ? 1 : 0;
  }

  /** Offered-list catalog plus whatever VTOP has shown since (new teachers, new classes, new courses). */
  function liveCatalog(raw, seats, liveCourses) {
    const FF = F();
    const catalog = FF.loadCatalog(raw);
    const count = { classes: 0, courses: 0 };
    const ensure = (code, title) => {
      if (!catalog.has(code)) {
        catalog.set(code, { code, title: title || code, theory: [], lab: [], live: true });
        count.courses++;
      }
      return catalog.get(code);
    };
    for (const [code, t] of Object.entries(liveCourses || {})) ensure(code, t.title);
    for (const [code, snap] of Object.entries(seats || {})) {
      const c = ensure(code, snap.title || ((liveCourses || {})[code] || {}).title);
      const all = [...c.theory, ...c.lab];
      for (const r of snap.rows || []) {
        if (!r.fac || !r.slots.length) continue;
        const slot = FF.normSlot(r.slots[0]);
        const fac = r.fac.replace(/\s+-\s+[A-Z][A-Z&.\s]{1,12}$/, "").trim();
        if (all.some((x) => r.ids.includes(x.classId) || (x.slot === slot && FF.facultyMatches(x.faculty, fac)))) continue;
        const lab = FF.isLabSlot(slot);
        const twin = all.find((x) => FF.facultyMatches(x.faculty, fac)); // same teacher already known: reuse their id so theory+lab pair up
        const sib = (lab ? c.lab : c.theory)[0];
        const cls = {
          code,
          classId: r.ids[0] || `NEW-${slot}-${FF.nameKey(fac).slice(0, 16)}`,
          slot,
          credits: sib ? sib.credits : 0,
          erp: twin ? twin.erp : `NEW-${FF.nameKey(fac)}`,
          faculty: fac,
          school: twin ? twin.school : "",
          live: true,
        };
        (lab ? c.lab : c.theory).push(cls);
        all.push(cls);
        count.classes++;
      }
    }
    return { catalog, count };
  }

  root.FFCS_RANK = { tokenKey, scoreOf, optionScore, halfOf, offHalf, liveCatalog };
})(typeof globalThis !== "undefined" ? globalThis : this);
