/* Shared helpers for the planner, popup and VTOP content script. */
(function (root) {
  "use strict";

  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  // Period start times for VIT Chennai / Vellore (standard catalog, same as ffcsmaker).
  const PERIODS = ["08:00", "08:55", "09:50", "10:45", "11:40", "12:35", "14:00", "14:55", "15:50", "16:45", "17:40", "18:35"];
  const PERIOD_ENDS = ["08:50", "09:45", "10:40", "11:35", "12:30", "13:25", "14:50", "15:45", "16:40", "17:35", "18:30", "19:25"];

  // Theory grid: THEORY_GRID[day][period] = slot label
  const THEORY_GRID = [
    ["A1", "F1", "D1", "TB1", "TG1", "S11", "A2", "F2", "D2", "TB2", "TG2", "S3"],
    ["B1", "G1", "E1", "TC1", "TAA1", null, "B2", "G2", "E2", "TC2", "TAA2", "S1"],
    ["C1", "A1", "F1", "TD1", "TBB1", null, "C2", "A2", "F2", "TD2", "TBB2", "S4"],
    ["D1", "B1", "G1", "TE1", "TCC1", null, "D2", "B2", "G2", "TE2", "TCC2", "S2"],
    ["E1", "C1", "TA1", "TF1", "TDD1", "S15", "E2", "C2", "TA2", "TF2", "TDD2", null],
  ];

  const THEORY_CELLS = {};
  THEORY_GRID.forEach((row, d) =>
    row.forEach((label, p) => {
      if (label) (THEORY_CELLS[label] = THEORY_CELLS[label] || []).push([d, p]);
    })
  );

  // L1..L30 are mornings (6 per day), L31..L60 afternoons.
  function labCell(n) {
    if (n >= 1 && n <= 30) return [Math.floor((n - 1) / 6), (n - 1) % 6];
    if (n >= 31 && n <= 60) return [Math.floor((n - 31) / 6), ((n - 31) % 6) + 6];
    return null;
  }

  function splitSlot(slot) {
    return String(slot || "")
      .toUpperCase()
      .replace(/\s+/g, "")
      .split(/[+,/]/)
      .filter(Boolean);
  }

  function normSlot(slot) {
    return splitSlot(slot).join("+");
  }

  function isLabSlot(slot) {
    const parts = splitSlot(slot);
    return parts.length > 0 && parts.every((p) => /^L\d+$/.test(p));
  }

  /** Grid cells [day, period] a slot string occupies. Unknown labels are ignored. */
  function cellsOf(slot) {
    const out = [];
    for (const part of splitSlot(slot)) {
      const m = /^L(\d+)$/.exec(part);
      if (m) {
        const c = labCell(Number(m[1]));
        if (c) out.push(c);
      } else if (THEORY_CELLS[part]) {
        out.push(...THEORY_CELLS[part]);
      }
    }
    return out;
  }

  /** "Morning" theory (…1) pairs with afternoon labs (L31+), and vice versa. */
  function theoryHalf(slot) {
    const m = /(\d)$/.exec(splitSlot(slot)[0] || "");
    return m ? (m[1] === "1" ? "M" : "A") : null;
  }
  function labHalf(slot) {
    const m = /^L(\d+)/.exec(splitSlot(slot)[0] || "");
    return m ? (Number(m[1]) >= 31 ? "A" : "M") : null;
  }

  /** Name key that survives VTOP vs PDF spacing/punctuation differences. */
  function nameKey(name) {
    return String(name || "")
      .toUpperCase()
      .replace(/^(DR|PROF|MR|MRS|MS)\.?\s+/, "")
      .replace(/[^A-Z0-9]/g, "");
  }

  /** Name words without titles, the school suffix ("- SCOPE") or the employee id ("- 52227"). */
  function nameTokens(name) {
    return String(name || "")
      .toUpperCase()
      .replace(/\s+-\s+[A-Z0-9&.()\s]{2,14}$/, "")
      .replace(/^(DR|PROF|MR|MRS|MS)\.?\s+/, "")
      .split(/[^A-Z0-9]+/)
      .filter(Boolean);
  }

  function facultyMatches(want, got) {
    const a = nameKey(want);
    const b = nameKey(got);
    if (!a || !b) return false;
    if (a === b) return true;
    // VTOP sometimes appends the school or employee id, or trims long names.
    if ((a.length >= 6 && b.includes(a)) || (b.length >= 6 && a.includes(b))) return true;
    // Same words in another order ("K P VIJAYAKUMAR" vs "VIJAYAKUMAR K P"): every word of the shorter name,
    // with initials allowed to match a word's first letter, and at least one full word (4+ letters) in common.
    const x = nameTokens(want);
    const y = nameTokens(got);
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    if (!short.length) return false;
    const pool = [...long];
    for (const w of short) {
      const i = pool.findIndex((v) => v === w || (w.length === 1 && v[0] === w) || (v.length === 1 && w[0] === v));
      if (i < 0) return false;
      pool.splice(i, 1);
    }
    return short.some((w) => w.length >= 4 && long.includes(w));
  }

  /** Same slot regardless of order: "TB2+B2" equals "B2+TB2". */
  function sameSlot(a, b) {
    const k = (s) => splitSlot(s).sort().join("+");
    return !!a && !!b && k(a) === k(b);
  }

  /* ---------------- catalog ---------------- */

  function loadCatalog(raw) {
    const byCode = new Map();
    for (const [code, classId, slot, credits, erp, faculty, school] of raw.classes) {
      if (!byCode.has(code)) byCode.set(code, { code, title: raw.titles[code] || code, theory: [], lab: [] });
      const c = byCode.get(code);
      const cls = { code, classId, slot: normSlot(slot), credits: Number(credits) || 0, erp, faculty, school };
      (isLabSlot(slot) ? c.lab : c.theory).push(cls);
    }
    return byCode;
  }

  function classNum(id) {
    const m = /(\d+)$/.exec(id || "");
    return m ? Number(m[1]) : 0;
  }

  /**
   * Every registrable option for a course: theory-only, lab-only, or a theory+lab
   * pair taught by the same faculty with the lab in the opposite half of the day.
   */
  function optionsFor(course) {
    const opts = [];
    if (course.theory.length && course.lab.length) {
      for (const t of course.theory) {
        // Same teacher, no clash. The offered list prints each theory class right
        // before its lab, so the adjacent class number is the "official" pairing.
        const tCells = new Set(cellsOf(t.slot).map(String));
        const half = theoryHalf(t.slot);
        const rank = (l) => (classNum(l.classId) === classNum(t.classId) + 1 ? 0 : labHalf(l.slot) !== half ? 1 : 2);
        const labs = course.lab
          .filter((l) => l.erp === t.erp && !cellsOf(l.slot).some((c) => tCells.has(String(c))))
          .sort((x, y) => rank(x) - rank(y) || classNum(x.classId) - classNum(y.classId));
        if (labs.length) for (const l of labs) opts.push({ theory: t, lab: l });
        else opts.push({ theory: t, lab: null });
      }
      const usedLabs = new Set(opts.map((o) => o.lab && o.lab.classId));
      for (const l of course.lab) if (!usedLabs.has(l.classId)) opts.push({ theory: null, lab: l });
    } else {
      for (const t of course.theory) opts.push({ theory: t, lab: null });
      for (const l of course.lab) opts.push({ theory: null, lab: l });
    }
    return opts.map((o) => ({ ...o, id: optionId(o) }));
  }

  function optionId(o) {
    return [o.theory && o.theory.classId, o.lab && o.lab.classId].filter(Boolean).join("|");
  }

  function choiceSlots(choice) {
    return [choice.theory && choice.theory.slot, choice.lab && choice.lab.slot].filter(Boolean).join("+");
  }

  /* ---------------- plan ---------------- */

  const DEFAULT_SETTINGS = {
    armed: false,
    mode: "assist", // assist: pre-select + highlight. auto: also press Register and move on.
    // registration
    autoAdvance: true,
    acceptDialogs: true,
    clickDelay: 180, // ms between selecting a class and pressing Register
    retryWhenClosed: true,
    retrySeconds: 5,
    fallbackAnySeat: false,
    // seat watch (add/drop): re-check seats in the background and grab better ones
    watch: false,
    watchGap: 1, // seconds between rounds; each round checks every course you still want, in parallel
    priorityEmpty: true, // courses you hold nothing in are checked twice as often
    allowSwap: true, // drop the class you hold when a better-ranked one opens
    swapMinGain: 1, // ranks a class must beat yours by before swapping
    skipClashes: true, // never take a class that clashes with another course you hold
    watchFrom: "", // "HH:MM"; empty = all day
    watchUntil: "",
    blindRetry: 45, // s: retry interval when VTOP shows no seat counts
    grabTimeout: 25, // s
    backoffMax: 60, // s
    scanParallel: 6, // requests in flight during "Scan all"
    rescanMins: 1, // while watching: re-scan every course VTOP offers this often (0 = off)
    // timetable shape
    theoryTime: "any", // "any" | "morning" (8:00–13:25) | "evening" (14:00–19:25)
    theoryStrict: false, // true: leave out theory classes in the other half entirely
    progOnly: true, // plan only the classes on your programme sheet (VTOP shows a programme only its own sections) or seen on VTOP
    teacherPref: "lenient", // how teachers are rated: "lenient" (generous marks, not a topper class) | "balanced" | "teaching"
    // schedule
    startAt: "", // "YYYY-MM-DDTHH:MM" local time: arm automatically then ("" = off)
    startMode: "auto", // mode to arm in at startAt
    startWatch: true, // also turn on seat watch at startAt
    stopAt: "", // disarm then ("" = never)
    remindMins: 5, // nudge to log in this many minutes before startAt
    captchaAssist: true, // local Chennai captcha solver, with manual assistance as fallback
    captchaAutoLogin: true, // submit a ready Chennai login, with duplicate/retry guards
    // alerts
    sound: true,
    soundVolume: 60,
    notify: true,
    notifyGrab: true,
    notifyOpen: true,
    notifySession: true,
    flashTitle: true,
    // VTOP panel
    panelPos: "br",
    startCollapsed: false,
    pageMarks: true,
    logLines: 12,
    logBig: false, // larger log text on the VTOP panel
    // seat watch, continued
    peekDrop: true, // a course you hold hides its seats: drop it now and then to look, and take the best open class at once
    peekMins: 5, // how often each course you hold gets such a look
    peekMargin: 5, // only when your own class had at least this many free seats (so you can surely take it back)
    autoAddBetter: true, // teachers VTOP shows that rate better than your picks join your ranks by themselves
    minCredits: 0, // below this many credits: any teacher, then the other theory half, then courses you switched off (0 = off)
    directRegister: true, // Auto: register seats the watch finds straight away with VTOP's own Register request, several at once
    // more
    phoneTopic: "", // ntfy.sh topic: the same alerts as desktop notifications, pushed to your phone ("" = off)
    maxCredits: 0, // the most credits VTOP lets you register (0 = not set): Build and Ready? warn past it
    keepAwake: true, // keep the laptop from sleeping from the reminder until the stop time
    recordPages: false, // keep copies of the VTOP pages FFCS Sniper reads (no passwords, no cookies) to build tests from
  };
  // Settings whose defaults changed: applied once to plans saved before.
  const SETTINGS_REV = 3;
  const SETTINGS_UPGRADES = { 2: { watchGap: 1, rescanMins: 1, allowSwap: true, theoryStrict: true, logLines: 12 }, 3: { directRegister: true } };

  function emptyPlan() {
    return { version: 1, courses: [], status: {}, settings: { ...DEFAULT_SETTINGS }, updatedAt: Date.now() };
  }

  function storage() {
    return (root.browser && root.browser.storage) || root.chrome.storage;
  }

  async function getPlan() {
    const got = await storage().local.get("plan");
    const plan = got.plan || emptyPlan();
    plan.settings = { ...DEFAULT_SETTINGS, ...(plan.settings || {}) };
    for (let r = (plan.settingsRev || 1) + 1; r <= SETTINGS_REV; r++) Object.assign(plan.settings, SETTINGS_UPGRADES[r] || {});
    plan.settingsRev = SETTINGS_REV;
    plan.status = plan.status || {};
    return plan;
  }

  async function savePlan(plan) {
    plan.updatedAt = Date.now();
    await storage().local.set({ plan });
    return plan;
  }

  /** Milliseconds since epoch for a "YYYY-MM-DDTHH:MM" local time, or null. */
  function whenOf(local) {
    if (!local) return null;
    const t = new Date(local).getTime();
    return Number.isFinite(t) ? t : null;
  }

  root.FFCS = {
    whenOf,
    DAYS, PERIODS, PERIOD_ENDS, THEORY_GRID,
    splitSlot, normSlot, isLabSlot, cellsOf, theoryHalf, labHalf,
    nameKey, facultyMatches, sameSlot,
    loadCatalog, optionsFor, optionId, choiceSlots,
    DEFAULT_SETTINGS, emptyPlan, getPlan, savePlan,
  };
})(globalThis);
