(async () => {
  "use strict";
  const F = globalThis.FFCS;
  const R = globalThis.FFCS_RANK;
  const api = globalThis.browser || globalThis.chrome;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const MAX_RANKS = 80; // every teacher of a course, fully ranked
  const COLORS = ["#6fcb95", "#5fb3d9", "#d8a23a", "#c58af0", "#e07a8a", "#7fd1c7", "#b5c95a", "#e39a5b", "#8fa8ff", "#d6d27a"];

  const RAW = globalThis.FFCS_CATALOG;
  const PROG = globalThis.FFCS_PROGRAMME;
  let catalog = F.loadCatalog(RAW);
  const programme = new Map((PROG ? PROG.courses : []).map((c) => [c.code, c]));
  const optionCache = new Map();
  const optionsOf = (code) => {
    if (!optionCache.has(code)) optionCache.set(code, catalog.has(code) ? F.optionsFor(catalog.get(code)) : []);
    return optionCache.get(code);
  };

  let plan = await F.getPlan();
  R.setPref(plan.settings.teacherPref);
  const stored = await api.storage.local.get(["seats", "liveCourses"]);
  let seats = stored.seats || {};
  let liveCourses = stored.liveCourses || {};
  let liveCount = { classes: 0, courses: 0 };

  /** Catalog = offered-list PDF + whatever VTOP has shown since (new teachers, new classes, new courses). */
  function mergeLive() {
    const merged = R.liveCatalog(RAW, seats, liveCourses);
    catalog = merged.catalog;
    const count = merged.count;
    optionCache.clear();
    allCourses = [...catalog.values()].map((c) => ({ ...c, n: c.theory.length + c.lab.length, key: `${c.code} ${c.title}`.toUpperCase() }));
    const grew = count.classes > liveCount.classes || count.courses > liveCount.courses;
    liveCount = count;
    renderMeta();
    return grew;
  }

  function renderMeta() {
    const extra = liveCount.classes || liveCount.courses
      ? ` · <b class="live">+${liveCount.classes} class${liveCount.classes === 1 ? "" : "es"}${liveCount.courses ? `, ${liveCount.courses} course${liveCount.courses === 1 ? "" : "s"}` : ""} from VTOP</b>`
      : "";
    $("meta").innerHTML = `${esc(RAW.semester)} · VIT ${esc(cap(RAW.campus))} · ${RAW.classes.length.toLocaleString()} classes${PROG ? ` · ${esc(PROG.programme)} programme` : ""}${extra}`;
  }
  const ui = { selected: null, q: "", slot: "", hideClash: false, progOnly: false, byRating: false, preview: null };

  let allCourses = [];
  mergeLive();

  function cap(s) {
    return s ? s[0].toUpperCase() + s.slice(1) : "";
  }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 3200);
  }

  async function save() {
    // Picks of an "any time of day" course carry the flag, so the sniper on VTOP lets them through "evening/morning only".
    // Only a course you tick yourself gets it; everything else stays in your half.
    for (const c of plan.courses) for (const ch of c.choices) {
      if (c.anyHalf) ch.anyHalf = true;
      else delete ch.anyHalf;
    }
    await F.savePlan(plan);
  }

  /* ---------------- plan helpers ---------------- */

  /** You took this teacher out: the seat watch must not add it back as a "better teacher". */
  function forget(course, choice) {
    if (!choice) return;
    course.removed = [...new Set([...(course.removed || []), choice.id])].slice(-60);
  }

  function toChoice(opt) {
    const part = (c) => c && { classId: c.classId, slot: c.slot, faculty: c.faculty, erp: c.erp };
    return { id: opt.id, theory: part(opt.theory), lab: part(opt.lab) };
  }

  function courseColor(code) {
    const i = plan.courses.findIndex((c) => c.code === code);
    return COLORS[(i < 0 ? 0 : i) % COLORS.length];
  }

  function creditsOf(course) {
    const c = course.choices[0];
    if (c) {
      const opt = optionsOf(course.code).find((o) => o.id === c.id);
      if (opt) return (opt.theory ? opt.theory.credits : 0) + (opt.lab ? opt.lab.credits : 0);
    }
    const first = optionsOf(course.code)[0];
    return first ? (first.theory ? first.theory.credits : 0) + (first.lab ? first.lab.credits : 0) : 0;
  }

  /** Latest seat count the VTOP watcher saw for one class (null if never seen). */
  function seatOf(code, part) {
    const snap = seats[code];
    if (!snap || !part) return null;
    const same = (r) => r.slots.some((s) => F.sameSlot(s, part.slot)) && F.facultyMatches(part.faculty, r.fac);
    // Exact class first; else another section of the same teacher in the same slot, preferring one with seats.
    const row = snap.rows.find((r) => r.ids.includes(part.classId) && !r.full) || snap.rows.find((r) => same(r) && !r.full) ||
      snap.rows.find((r) => r.ids.includes(part.classId)) || snap.rows.find(same);
    if (row) return { n: row.seats, full: row.full };
    // Not on the page. For theory that means "not offered". Labs are often listed only after a theory is
    // picked (and then only that teacher's), so a lab that wasn't shown is simply unknown.
    if (F.isLabSlot(part.slot)) return null;
    return snap.rows.some((r) => !F.isLabSlot(r.slots[0] || "")) ? { missing: true } : null;
  }

  function seatTag(code, part) {
    const s = seatOf(code, part);
    if (!s) return "";
    if (s.missing) return `<span class="seat none" title="Not on VTOP's list when last checked">—</span>`;
    if (s.full) return `<span class="seat full" title="Full when last checked">full</span>`;
    if (s.n == null) return "";
    return `<span class="seat ${s.n <= 5 ? "low" : ""}" title="Seats left when last checked">${s.n}</span>`;
  }

  /* ---------------- teacher ratings (VITRATE) ---------------- */

  const RATINGS = globalThis.FFCS_RATINGS || null; // VITRATE
  const VITFAC = globalThis.FFCS_RATINGS_VITFAC || null; // vitfac.pages.dev (also what amazecc.com shows)
  const HAVE_RATINGS = !!(RATINGS || VITFAC);
  const scoreOf = R.scoreOf;

  const NOTES = globalThis.FFCS_NOTES || null; // what students said in the WhatsApp groups (data/notes.js)

  /** Rating chip: the score used for ranking under your teacher preference, plus lenient / high-average / avoid flags. */
  function rateTag(fac, code, erp, noAdd) {
    if (!HAVE_RATINGS && !NOTES) return "";
    const s = scoreOf(fac, code, erp);
    const f = (v) => (v == null ? "–" : Number(v).toFixed(1));
    const lines = [];
    if (s.b && s.b.n) {
      lines.push(`vitfac · ${s.b.n} reviews · ${s.b.wPct}% W (${s.b.wins}W/${s.b.losses}L)`, `Lecture ${f(s.b.lecture)} · DA ${f(s.b.da)} · Vibe ${f(s.b.vibe)}`);
      if (s.b.tags && Object.keys(s.b.tags).length) lines.push(Object.entries(s.b.tags).map(([t, k]) => `${t} ×${k}`).join(" · "));
      else {
        if (s.b.green && s.b.green.length) lines.push(`+ ${s.b.green.join(", ")}`);
        if (s.b.red && s.b.red.length) lines.push(`− ${s.b.red.join(", ")}`);
      }
    }
    if (s.a && s.a.n) lines.push(`VITRATE · ${s.a.n} ratings · Teaching ${f(s.a.teach)} · Marks ${f(s.a.marks)} · Attendance ${f(s.a.att)}`);
    const who = (n) => (n == null ? "" : n >= 2 ? ` (${n} people)` : " (only one person: counted at half weight)");
    if (s.note) lines.push(`${s.note.mine ? "WhatsApp groups + your reviews" : "WhatsApp groups"}${who(s.note.people)}: ${s.note.says.map((x) => `“${x}”`).join(" ")}`);
    if (!s.n && !s.note) lines.push("No reviews anywhere. Counted as neutral (3★): above badly rated teachers.");
    lines.push(`Score used for ranking (${R.PREFS[s.pref]}): ${s.adj.toFixed(2)} / 5`);
    const win = s.b && s.b.n && s.b.wPct != null ? `<b>${s.b.wPct}%W</b>` : "";
    const flags = [
      s.flags.avoid ? `<span class="flag avoid" title="Students in the group said not to take this teacher">avoid</span>` : "",
      s.flags.highAvg ? `<span class="flag high" title="Reviewers say the class average runs high (topper-heavy class): costs you under relative grading">high avg</span>` : "",
      s.flags.lenient && !s.flags.avoid ? `<span class="flag len" title="Reviewers say this teacher marks generously / is chill">lenient</span>` : "",
      s.flags.harsh && !s.flags.avoid ? `<span class="flag harsh" title="Reviewers say this teacher gatekeeps marks, mass-fails or grades with bias">strict</span>` : "",
      s.note ? `<span class="flag note${s.flags.oneSays ? " one" : ""}" title="${esc(`${s.note.mine ? "WhatsApp groups + your reviews" : "WhatsApp groups"}${who(s.note.people)}:\n` + s.note.says.join("\n"))}">${s.note.mine ? "✍" : "💬"}${s.note.people ? `<i>${s.note.people}</i>` : ""}</span>` : "",
    ].join("");
    const star = s.n || s.note ? `★ ${s.adj.toFixed(1)}${win}<i>${s.n || ""}</i>` : "no reviews";
    const add = !noAdd && erp && !/^NEW-/.test(String(erp)) ? `<button type="button" class="addrev" data-erp="${esc(erp)}" title="Add a review of ${esc(fac)}: paste messages or screenshots">＋</button>` : "";
    return `<span class="rate ${s.tier}${s.n || s.note ? "" : " none"}" title="${esc(lines.join("\n"))}">${star}</span>${flags}${add}`;
  }

  const optionScore = R.optionScore;

  /** Known to have no seat right now (full, or not offered on VTOP when last checked). */
  function knownFull(code, o) {
    return [o.theory, o.lab].filter(Boolean).some((p) => {
      const s = seatOf(code, p);
      return s && (s.missing || s.full || s.n === 0);
    });
  }

  /** The class you'd actually get right now: first pick that isn't known to be full. */
  function expectedChoice(c) {
    if (!c.choices.length) return null;
    const s = plan.status[c.code];
    if (s && s.state === "registered") return c.choices.find((x) => x.id === s.choiceId) || c.choices[0];
    return c.choices.find((x) => !knownFull(c.code, x)) || c.choices[0];
  }

  /** Options ordered best-first: no clash, then rating, then the programme sheet's pairing, then most seats. */
  const halfOf = R.halfOf;
  /** 0 = theory in the half you asked for (or no preference / no theory), 1 = the other half. */
  const offHalf = (o) => R.offHalf(o, plan.settings.theoryTime);

  /** On your programme sheet (VTOP shows a programme only its own sections), or VTOP has shown it to you. */
  function visibleToYou(code, o) {
    const p = programme.get(code);
    if (!p || !p.classes || !p.classes.length) return true;
    const ok = (part, kind) => {
      if (!part || part.live) return true;
      if (p.classes.some(([k, slot, erp]) => k === kind && F.sameSlot(slot, part.slot) && String(erp) === String(part.erp))) return true;
      const s = seatOf(code, part);
      return !!(s && !s.missing);
    };
    return ok(o.theory, "T") && ok(o.lab, "L");
  }

  /** Options ordered best-first: no clash, then your theory half, then rating, then the programme pairing. */
  function rankedOptions(code, occ) {
    const anyHalf = plan.courses.some((c) => c.code === code && c.anyHalf); // "any time of day" for this course
    let list = optionsOf(code).map((o) => ({
      o, clash: occ ? clashWith(F.choiceSlots(o), occ).length > 0 : false, off: anyHalf ? 0 : offHalf(o), s: optionScore(o), prog: isProgPair(code, o), full: knownFull(code, o),
    }));
    // "Only" mode drops the other half outright: the sniper on VTOP never registers one either.
    if (plan.settings.theoryStrict) list = list.filter((x) => !x.off);
    if (plan.settings.progOnly) list = list.filter((x) => visibleToYou(code, x.o));
    return list.sort((a, b) => a.clash - b.clash || a.off - b.off || b.s - a.s || b.prog - a.prog || a.full - b.full);
  }

  /**
   * Clash-free timetable over every enabled course, in registration order: for each course the
   * best-rated option with seats that still lets the remaining courses fit (backtracking).
   * Courses with nothing open fall back to the best option that fits, marked as waiting.
   */
  function buildTimetable() {
    // ★ priority courses are placed first, so in a clash they keep their best teacher and the others move.
    const courses = plan.courses
      .filter((c) => c.enabled && optionsOf(c.code).length)
      .map((c, i) => [c, i])
      .sort((a, b) => !!b[0].priority - !!a[0].priority || a[1] - b[1])
      .map(([c]) => c);
    const cand = courses.map((c) => {
      const gone = new Set(c.removed || []); // teachers you took out stay out
      const all = rankedOptions(c.code, null).filter((x) => !gone.has(x.o.id));
      // A course you're registered in stays put; better teachers are added later as upgrade targets.
      const held = heldOption(c);
      // Taken straight from the options: "only evening" must not drop a class you already hold.
      if (held) return [{ o: held, clash: false, off: 0, s: optionScore(held), prog: isProgPair(c.code, held), full: false }];
      const open = all.filter((x) => !x.full).slice(0, 25);
      return open.length ? open : all.slice(0, 25);
    });
    // One search over "this option or leave the course out" for every course, keeping the best timetable:
    // ★ courses placed first, then as many courses and credits as possible, then the fewest theory classes
    // outside your half (★ exempt), then the best ratings. Branch and bound with a step cap, seeded with the
    // greedy timetable, so it answers at once even when many switched-on courses can't all fit.
    const cellIds = (o) => F.cellsOf(F.choiceSlots(o)).map(([d, p]) => d * 12 + p);
    const valueOf = (c, x) => (c.priority ? 1e9 : 0) + 1e6 + creditsOf(c) * 1e4 - (c.priority ? 0 : x.off * 1e3) + x.s * 10 + (x.prog ? 1 : 0) + (x.full ? 0 : 2);
    const opts = cand.map((list, i) => list.map((x) => ({ x, cells: cellIds(x.o), v: valueOf(courses[i], x) })).sort((p, q) => q.v - p.v));
    const order = courses.map((_, i) => i).sort((i, j) => !!courses[j].priority - !!courses[i].priority || opts[i].length - opts[j].length || i - j);
    const bestOf = order.map((i) => (opts[i].length ? opts[i][0].v : 0));
    const bound = new Array(order.length + 1).fill(0);
    for (let k = order.length - 1; k >= 0; k--) bound[k] = bound[k + 1] + bestOf[k];
    const used = new Uint8Array(60);
    const fits = (cells) => cells.every((k) => !used[k]);
    const mark = (cells, on) => cells.forEach((k) => (used[k] = on ? 1 : 0));
    const chosen = new Array(courses.length).fill(null);
    const pickNow = new Array(courses.length).fill(null);
    // Greedy first (★ first, each course's best option that still fits): the answer to beat.
    let best = 0;
    for (const i of order) {
      const y = opts[i].find((z) => fits(z.cells));
      if (!y) continue;
      mark(y.cells, true);
      chosen[i] = y.x;
      best += y.v;
    }
    used.fill(0);
    let steps = 0;
    const dfs = (k, acc) => {
      if (++steps > 300000 || acc + bound[k] <= best) return;
      if (k === order.length) {
        best = acc;
        for (let i = 0; i < chosen.length; i++) chosen[i] = pickNow[i];
        return;
      }
      const i = order[k];
      for (const y of opts[i]) {
        if (!fits(y.cells)) continue;
        mark(y.cells, true);
        pickNow[i] = y.x;
        dfs(k + 1, acc + y.v);
        pickNow[i] = null;
        mark(y.cells, false);
      }
      dfs(k + 1, acc); // leave this course out
    };
    dfs(0, 0);
    return courses.map((c, i) => ({
      course: c,
      pick: chosen[i],
      why: chosen[i] ? "" : !cand[i].length ? (plan.settings.theoryStrict && plan.settings.theoryTime !== "any" ? `No ${plan.settings.theoryTime} theory class is offered.` : "No class offered.") : "Every class clashes with your other courses.",
    }));
  }

  /** The option you're registered in, if it's a known class. */
  function heldOption(c) {
    const s = plan.status[c.code];
    if (!s || s.state !== "registered") return null;
    return optionsOf(c.code).find((o) => o.id === s.choiceId) || null;
  }

  /** Apply a built timetable: per course, every option that fits around the others, best rated first. */
  function applyTimetable(result) {
    const cellsOfPick = new Map(result.filter((r) => r.pick).map((r) => [r.course.code, F.cellsOf(F.choiceSlots(r.pick.o)).map(cellKey)]));
    for (const { course, pick, why } of result) {
      course.why = why || "";
      if (!pick) {
        if (!heldOption(course)) course.choices = []; // stale picks would clash or break your theory half
        continue;
      }
      const others = new Map();
      for (const [code, cells] of cellsOfPick) if (code !== course.code) cells.forEach((k) => others.set(k, code));
      const gone = new Set(course.removed || []);
      const all = rankedOptions(course.code, others).filter((x) => !gone.has(x.o.id));
      const ranked = all.filter((x) => !x.clash);
      // Every teacher of the course, ranked. First the ones that fit this timetable: better-rated ones (even full)
      // above your pick, so the seat watch can upgrade you later, then the backups below it. Last, everyone whose
      // class clashes with another course's planned pick: only taken if that course ends up elsewhere.
      const keep = ranked.filter((x) => x.s > pick.s || x.o.id === pick.o.id);
      if (!keep.some((x) => x.o.id === pick.o.id)) keep.push(pick);
      const held = !!heldOption(course); // you never swap down from a class you hold
      const tail = held ? [] : ranked.filter((x) => !keep.includes(x));
      const rest = held ? all.filter((x) => x.clash && x.s > pick.s) : all.filter((x) => x.clash);
      // `alt`: clashes with the plan today; the seat watch moves it up by rating once your real timetable leaves it room.
      course.choices = [...keep, ...tail, ...rest].slice(0, MAX_RANKS).map((x) => ({ ...toChoice(x.o), ...(rest.includes(x) ? { alt: true } : {}) }));
    }
  }

  function cellKey([d, p]) {
    return `${d},${p}`;
  }

  /** cell -> course code for every enabled course's #1 pick (optionally skipping one course). */
  /** Cells taken by your other courses. For a ★ course (`onlyPriority`), only other ★ courses count: the rest move for it. */
  function occupied(except, onlyPriority) {
    const map = new Map();
    for (const c of plan.courses) {
      if (onlyPriority && !c.priority && !(plan.status[c.code] && plan.status[c.code].state === "registered")) continue;
      const pick = c.enabled && c.code !== except ? expectedChoice(c) : null;
      if (!pick) continue;
      for (const cell of F.cellsOf(F.choiceSlots(pick))) map.set(cellKey(cell), c.code);
    }
    return map;
  }

  function clashWith(slots, occ) {
    const hits = new Set();
    for (const cell of F.cellsOf(slots)) if (occ.has(cellKey(cell))) hits.add(occ.get(cellKey(cell)));
    return [...hits];
  }

  function isProgPair(code, opt) {
    const p = programme.get(code);
    if (!p) return false;
    const th = opt.theory ? opt.theory.slot : "";
    const lb = opt.lab ? opt.lab.slot : "";
    return p.pairs.some(([a, b]) => F.normSlot(a) === th && (F.normSlot(b) === lb || (!b && !lb)));
  }

  function seedFromProgramme() {
    const missing = [];
    for (const p of PROG ? PROG.courses : []) {
      if (plan.courses.some((c) => c.code === p.code)) continue;
      if (!catalog.has(p.code)) {
        missing.push(p.code);
        continue;
      }
      // 3xx courses are discipline electives: listed, but off until you choose one.
      const elective = /^[A-Z]+3\d\d/.test(p.code);
      plan.courses.push({ code: p.code, title: catalog.get(p.code).title, enabled: !elective, choices: [] });
    }
    return missing;
  }

  /* ---------------- course list ---------------- */

  function renderCourses() {
    const list = $("courseList");
    const total = plan.courses.filter((c) => c.enabled).reduce((n, c) => n + creditsOf(c), 0);
    const planned = plan.courses.filter((c) => c.enabled && c.choices.length).reduce((n, c) => n + creditsOf(c), 0);
    $("creditTotal").textContent = planned === total ? `${total} credits` : `${planned} credits planned`;
    $("creditTotal").title = planned === total ? "" : `${total} credits switched on; the rest have nothing that fits`;
    let ord = 0;
    list.innerHTML = plan.courses
      .map((c, i) => {
        const status = plan.status[c.code];
        const n = c.choices.length;
        let meta = n ? `${n} pick${n > 1 ? "s" : ""}` : c.why && c.enabled ? `<span class="muted" title="${esc(c.why)}">left out: nothing fits</span>` : `<span class="warn">no picks yet</span>`;
        if (status && status.state === "registered") {
          const r = c.choices.findIndex((x) => x.id === status.choiceId);
          meta = `<span class="ok">✓ have ${r >= 0 ? `#${r + 1}` : "it"}</span> · ${meta}`;
        } else if (status && status.state === "dropped") meta = `<span class="bad">dropped — re-adding</span> · ${meta}`;
        else if (status && status.state === "failed") meta = `<span class="bad">last try failed</span> · ${meta}`;
        if (c.priority) meta = `<span class="prio">PRIORITY</span> · ${meta}`;
        if (c.enabled) ord++;
        return `<li class="course ${c.code === ui.selected ? "active" : ""} ${c.enabled ? "" : "off"}" data-i="${i}" draggable="true" tabindex="0">
          <span class="grip" aria-hidden="true">⋮⋮</span>
          <span class="ord">${c.enabled ? ord : "–"}</span>
          <span class="info"><span class="code">${esc(c.code)} <span class="muted">· ${creditsOf(c)} cr</span>${regCatOf(c) ? `<span class="cat ${c.cat ? "chosen" : ""}" title="${c.cat ? "Registers under" : "Listed on VTOP under"} ${esc(CAT_NAMES[regCatOf(c)] || regCatOf(c))}${catsOf(c.code).length > 1 ? ` (also listed under ${esc(catsOf(c.code).filter((x) => x !== regCatOf(c)).map((x) => CAT_NAMES[x] || x).join(", "))})` : ""}">${esc(regCatOf(c))}${catsOf(c.code).length > 1 ? "+" : ""}</span>` : ""}</span><span class="title" title="${esc(c.title)}">${esc(c.title)}</span><span class="meta">${meta}</span></span>
          <span class="side">
            <button class="star ${c.priority ? "on" : ""}" data-prio="${i}" title="${c.priority ? "Priority course: in a clash it keeps its best teacher and the others move. Click to unset." : "Make this a priority course (wins clashes)"}" aria-label="Priority">${c.priority ? "★" : "☆"}</button>
            <label class="mini-switch" title="${c.enabled ? "Included" : "Skipped"} — toggle"><input type="checkbox" data-toggle="${i}" ${c.enabled ? "checked" : ""} aria-label="Include ${esc(c.code)}"><span></span></label>
            <button class="x" data-remove="${i}" title="Remove course" aria-label="Remove ${esc(c.code)}">✕</button>
          </span>
        </li>`;
      })
      .join("");
  }

  $("courseList").addEventListener("click", async (e) => {
    const pr = e.target.closest("[data-prio]");
    if (pr) {
      const c = plan.courses[Number(pr.dataset.prio)];
      c.priority = !c.priority;
      await save();
      renderAll();
      return toast(c.priority ? `${c.code} is a priority course: Build timetable gives it its best teacher first, the others work around it.` : `${c.code} is a normal course again.`);
    }
    const rm = e.target.closest("[data-remove]");
    if (rm) {
      const [c] = plan.courses.splice(Number(rm.dataset.remove), 1);
      if (ui.selected === c.code) ui.selected = plan.courses[0] ? plan.courses[0].code : null;
      await save();
      return renderAll();
    }
    if (e.target.closest(".mini-switch")) return;
    const li = e.target.closest(".course");
    if (li) select(plan.courses[Number(li.dataset.i)].code);
  });
  $("courseList").addEventListener("keydown", (e) => {
    const li = e.target.closest(".course");
    if (li && (e.key === "Enter" || e.key === " ") && e.target === li) {
      e.preventDefault();
      select(plan.courses[Number(li.dataset.i)].code);
    }
  });
  $("courseList").addEventListener("change", async (e) => {
    const t = e.target.closest("[data-toggle]");
    if (!t) return;
    const course = plan.courses[Number(t.dataset.toggle)];
    course.enabled = t.checked;
    // Switched on with nothing ranked yet: rank it straight away (best rated, your theory half, fits the rest).
    let ranked = 0;
    if (t.checked && !course.choices.length) {
      course.choices = rankedOptions(course.code, occupied(course.code, course.priority)).slice(0, MAX_RANKS).map((x) => toChoice(x.o));
      ranked = course.choices.length;
    }
    await save();
    renderAll();
    if (ranked) toast(`${course.code}: ranked ${ranked} teachers for you (best rated first). Adjust them on the right.`);
    else if (t.checked && !optionsOf(course.code).length) toast(`${course.code}: no classes known yet. Scan VTOP to load its teachers.`);
  });

  /* ---------------- every course VTOP offers ---------------- */

  const CAT_NAMES = { COMP: "Compulsory", NC: "Non Credit", UCC: "University Core", OEC: "Open Elective", PCC: "Programme Core", CON: "Concentration", RR: "Re-Registration" };
  const catOf = (code) => (liveCourses[code] || {}).cat || "";
  /** Every category VTOP listed a course in (one course can be in University Core and Open Elective). */
  const catsOf = (code) => {
    const lc = liveCourses[code] || {};
    return [...new Set([...(lc.cats || []), lc.cat].filter(Boolean))];
  };
  /** The category it will be registered under: yours if you chose one, else where VTOP listed it. */
  const regCatOf = (c) => c.cat || catOf(c.code);

  /** Add every course VTOP has listed for you (switched off), grouped by category; switch on the ones you want. */
  $("addAll").addEventListener("click", async () => {
    const codes = Object.keys(liveCourses);
    if (!codes.length) return toast("No VTOP course lists seen yet. Log in on VTOP and press Scan VTOP (it reads every category), then try again.");
    const order = ["COMP", "PCC", "UCC", "CON", "OEC", "NC", "RR", ""];
    codes.sort((a, b) => order.indexOf(catOf(a)) - order.indexOf(catOf(b)) || a.localeCompare(b));
    let added = 0;
    for (const code of codes) {
      if (plan.courses.some((c) => c.code === code)) continue;
      const title = (catalog.get(code) || {}).title || liveCourses[code].title || code;
      plan.courses.push({ code, title, enabled: false, choices: [] });
      added++;
    }
    await save();
    renderAll();
    const noClasses = codes.filter((c) => !optionsOf(c).length).length;
    toast(added ? `Added ${added} courses VTOP offers you (switched off). Switch on the ones you want; they rank themselves.${noClasses ? ` ${noClasses} have no classes yet: Scan VTOP loads them.` : ""}` : "Every course VTOP offers you is already in the list.");
  });

  sortable($("courseList"), ".course", async (from, to) => {
    const [c] = plan.courses.splice(from, 1);
    plan.courses.splice(to, 0, c);
    await save();
    renderAll();
  });

  /* ---------------- course search ---------------- */

  let sugIndex = 0;
  let sugItems = [];

  function renderSuggest() {
    const q = $("courseSearch").value.trim().toUpperCase();
    const box = $("suggest");
    if (!q) {
      box.hidden = true;
      return;
    }
    const words = q.split(/\s+/);
    sugItems = allCourses
      .filter((c) => words.every((w) => c.key.includes(w)))
      .sort((a, b) => (b.code.startsWith(q) - a.code.startsWith(q)) || a.code.localeCompare(b.code))
      .slice(0, 30);
    sugIndex = Math.min(sugIndex, Math.max(0, sugItems.length - 1));
    box.innerHTML = sugItems.length
      ? sugItems
          .map((c, i) => {
            const inPlan = plan.courses.some((p) => p.code === c.code);
            return `<li class="${i === sugIndex ? "active" : ""}" data-code="${c.code}"><span class="code">${c.code}</span><span class="t">${esc(c.title)}</span><span class="n">${c.theory.length} theory · ${c.lab.length} lab classes${inPlan ? " · in plan" : ""}</span></li>`;
          })
          .join("")
      : `<li class="muted">No course matches “${esc(q)}”.</li>`;
    box.hidden = false;
  }

  async function addCourse(code) {
    if (!plan.courses.some((c) => c.code === code)) {
      plan.courses.push({ code, title: catalog.get(code).title, enabled: true, choices: [] });
      await save();
    }
    $("courseSearch").value = "";
    $("suggest").hidden = true;
    select(code);
  }

  $("courseSearch").addEventListener("input", () => {
    sugIndex = 0;
    renderSuggest();
  });
  $("courseSearch").addEventListener("keydown", (e) => {
    if ($("suggest").hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      sugIndex = (sugIndex + (e.key === "ArrowDown" ? 1 : -1) + sugItems.length) % Math.max(1, sugItems.length);
      renderSuggest();
    } else if (e.key === "Enter" && sugItems[sugIndex]) {
      e.preventDefault();
      addCourse(sugItems[sugIndex].code);
    } else if (e.key === "Escape") {
      $("suggest").hidden = true;
    }
  });
  $("suggest").addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-code]");
    if (li) {
      e.preventDefault();
      addCourse(li.dataset.code);
    }
  });
  $("courseSearch").addEventListener("blur", () => setTimeout(() => ($("suggest").hidden = true), 120));

  /* ---------------- options ---------------- */

  function select(code) {
    if (ui.selected !== code) {
      ui.selected = code;
      ui.slot = "";
      ui.q = "";
      $("facultySearch").value = "";
    }
    renderAll();
  }

  function currentCourse() {
    return plan.courses.find((c) => c.code === ui.selected) || null;
  }

  function renderOptions() {
    const course = currentCourse();
    const head = $("courseHead");
    const tbody = $("opts").querySelector("tbody");
    const empty = $("optsEmpty");
    if (!course) {
      head.innerHTML = `<div class="title-block"><h2>Pick a course</h2><span class="muted small">Choose one on the left, or add one with the search box.</span></div>`;
      tbody.innerHTML = "";
      $("filters").hidden = true;
      empty.hidden = false;
      empty.textContent = "Nothing selected.";
      return;
    }
    $("filters").hidden = false;
    const cat = catalog.get(course.code);
    const prog = programme.get(course.code);
    const opts = optionsOf(course.code);
    const ltpjc = prog ? prog.ltpjc : null;
    const teachers = new Set(opts.map((o) => (o.theory || o.lab).erp)).size;
    const snap = seats[course.code];
    head.innerHTML = `
      <div class="title-block"><span class="code">${esc(course.code)}</span><h2>${esc(course.title)}</h2></div>
      <div class="facts">
        ${ltpjc ? `<span class="fact">L T P J C <b>${ltpjc.join(" ")}</b></span>` : ""}
        <span class="fact"><b>${teachers}</b> teachers</span>
        <span class="fact"><b>${cat ? cat.theory.length : 0}</b> theory · <b>${cat ? cat.lab.length : 0}</b> lab</span>
        ${snap ? `<span class="fact live" title="Seat counts from the VTOP seat watch">seats ${ago(snap.at)} ago</span>` : ""}
        <label class="fact catsel" title="The category VTOP registers it under decides which credit basket it counts in. If VTOP refuses it there, the sniper tries the other categories it's listed in.">Register under <select id="catSel"><option value="">${catOf(course.code) ? `Where VTOP listed it (${esc(CAT_NAMES[catOf(course.code)] || catOf(course.code))})` : "Where VTOP lists it"}</option>${[...new Set([...catsOf(course.code), ...Object.keys(CAT_NAMES)])].map((k) => `<option value="${esc(k)}" ${course.cat === k ? "selected" : ""}>${esc(CAT_NAMES[k] || k)}${catsOf(course.code).includes(k) ? " ✓ listed" : ""}</option>`).join("")}</select></label>
        ${plan.settings.theoryStrict && plan.settings.theoryTime !== "any" ? `<label class="check fact" title="Let this course's theory be in the ${plan.settings.theoryTime === "evening" ? "morning" : "evening"} too, despite “${plan.settings.theoryTime} only” (e.g. a re-take that's only offered then). Only for this course: every other course stays ${plan.settings.theoryTime} only."><input type="checkbox" id="anyHalf" ${course.anyHalf ? "checked" : ""}> any time of day</label>` : ""}
        <button class="btn small ghost" id="compareBtn" title="Teachers of this course side by side: scores, tags, what people said, seats over time">Compare</button>
        <button class="btn small ghost" id="autoRank" title="Rank every teacher that fits your timetable: best rated first (no reviews counts as neutral, above bad ones)">Auto-rank</button>
      </div>`;

    $("progOnlyWrap").hidden = !prog;
    // slot chips (theory slot, or lab slot for lab-only courses)
    const groupKey = (o) => (o.theory ? o.theory.slot : o.lab.slot);
    const slots = [...new Set(opts.map(groupKey))].sort(slotSort);
    const progSlots = new Set(prog ? prog.pairs.map((p) => F.normSlot(p[0])) : []);
    $("slotChips").innerHTML = [`<button class="chip ${ui.slot ? "" : "on"}" data-slot="">All</button>`]
      .concat(slots.map((s) => `<button class="chip ${ui.slot === s ? "on" : ""} ${progSlots.has(s) ? "prog" : ""}" data-slot="${s}" ${progSlots.has(s) ? `title="${esc(PROG.programme)} programme slot"` : ""}>${s}</button>`))
      .join("");

    const occ = occupied(course.code);
    const picked = new Map(course.choices.map((c, i) => [c.id, i + 1]));
    const q = F.nameKey(ui.q);
    const rows = opts
      .filter((o) => !ui.slot || groupKey(o) === ui.slot)
      .filter((o) => !q || F.nameKey((o.theory || o.lab).faculty).includes(q))
      .filter((o) => !ui.progOnly || !prog || isProgPair(course.code, o))
      .map((o) => ({ o, clash: clashWith(F.choiceSlots(o), occ), prog: isProgPair(course.code, o) }))
      .filter((r) => !ui.hideClash || !r.clash.length)
      .sort((a, b) => offHalf(a.o) - offHalf(b.o) || slotSort(groupKey(a.o), groupKey(b.o)) || (ui.byRating ? offHalf(a.o) - offHalf(b.o) || optionScore(b.o) - optionScore(a.o) : 0) || (b.prog - a.prog) || (a.o.theory || a.o.lab).faculty.localeCompare((b.o.theory || b.o.lab).faculty));

    let lastGroup = null;
    const html = [];
    for (const { o, clash, prog: isProg } of rows) {
      const g = groupKey(o);
      if (g !== lastGroup) {
        const n = rows.filter((r) => groupKey(r.o) === g).length;
        html.push(`<tr class="group"><td colspan="5"><b>${g}</b> · ${n} option${n > 1 ? "s" : ""}${progSlots.has(g) ? ` <span class="tag prog">${esc(PROG.programme)}</span>` : ""}</td></tr>`);
        lastGroup = g;
      }
      const main = o.theory || o.lab;
      const rank = picked.get(o.id);
      const labFac = o.lab && o.theory && F.nameKey(o.lab.faculty) !== F.nameKey(o.theory.faculty) ? ` / ${esc(o.lab.faculty)}` : "";
      const isNew = (o.theory && o.theory.live) || (o.lab && o.lab.live);
      const foreign = !visibleToYou(course.code, o);
      html.push(`<tr class="${clash.length ? "clash" : ""} ${rank ? "picked" : ""} ${offHalf(o) || foreign ? "offhalf" : ""}" data-id="${esc(o.id)}" draggable="true" title="Drag into your picks, or hover and press 1–9 to rank, 0 to remove">
        <td class="fac"><b>${facLink(main.faculty, main.erp, course.code)}${labFac}</b>${rateTag(main.faculty, course.code, main.erp)}${isNew ? `<span class="tag new" title="Seen on VTOP, not in the offered-list PDF">NEW</span>` : ""}${foreign ? `<span class="tag other" title="Not on your ${esc(PROG.programme)} programme sheet: VTOP likely won't show you this section${plan.settings.progOnly ? ", so Build and Auto-rank leave it out" : ""}">other programme</span>` : ""}<small>${main.live && /^NEW-/.test(main.erp) ? "seen on VTOP" : `${esc(main.school)} · ${esc(main.erp)}`}</small></td>
        <td><span class="slot ${o.theory ? "" : "none"}">${o.theory ? o.theory.slot : "—"}</span>${o.theory ? `<span class="half ${halfOf(o.theory.slot) === "A" ? "pm" : "am"}">${halfOf(o.theory.slot) === "A" ? "PM" : "AM"}</span>` : ""}${seatTag(course.code, o.theory)}</td>
        <td><span class="slot ${o.lab ? "" : "none"}">${o.lab ? o.lab.slot : "—"}</span>${seatTag(course.code, o.lab)}${isProg ? `<span class="tag prog" title="Matches your programme sheet's theory/lab pairing">${esc(PROG.programme)}</span>` : ""}${clash.length ? `<span class="tag clash" title="Clashes with your #1 pick">✕ ${clash.map(esc).join(", ")}</span>` : ""}</td>
        <td class="cid">${o.theory ? `<span>${o.theory.classId}</span>` : ""}${o.lab ? `<span>${o.lab.classId}</span>` : ""}</td>
        <td class="act"><span class="addgrp">${rank === 1 ? "" : `<button class="btn small ghost top" data-top="${esc(o.id)}" title="Make this teacher #1">#1</button>`}<button class="btn small add ${rank ? "added" : "primary"}" data-add="${esc(o.id)}" title="${rank ? "Remove from picks" : "Add as the last pick"}">${rank ? `#${rank} ✓` : "Add"}</button></span></td>
      </tr>`);
    }
    tbody.innerHTML = html.join("");
    empty.hidden = rows.length > 0;
    empty.textContent = opts.length ? "No options match these filters." : "This course has no classes in the offered list.";
  }

  function slotSort(a, b) {
    const k = (s) => {
      const p = F.splitSlot(s)[0] || "";
      const lab = /^L(\d+)/.exec(p);
      if (lab) return [1, Number(lab[1]), ""];
      return [0, Number((/(\d)$/.exec(p) || [0, 9])[1]), p];
    };
    const x = k(a);
    const y = k(b);
    return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]) || a.localeCompare(b);
  }

  $("slotChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-slot]");
    if (!b) return;
    ui.slot = b.dataset.slot;
    renderOptions();
  });
  $("facultySearch").addEventListener("input", (e) => {
    ui.q = e.target.value;
    renderOptions();
  });
  $("byRating").addEventListener("change", (e) => {
    ui.byRating = e.target.checked;
    renderOptions();
  });


  $("courseHead").addEventListener("change", async (e) => {
    if (e.target.id === "catSel") {
      const course = currentCourse();
      if (e.target.value) course.cat = e.target.value;
      else delete course.cat;
      await save();
      renderAll();
      return toast(course.cat ? `${course.code} registers under ${CAT_NAMES[course.cat] || course.cat}${catsOf(course.code).length && !catsOf(course.code).includes(course.cat) ? " (VTOP hasn't shown it there yet: Scan VTOP to check)" : ""}.` : `${course.code} registers where VTOP lists it.`);
    }
    if (e.target.id !== "anyHalf") return;
    const course = currentCourse();
    course.anyHalf = e.target.checked;
    await save();
    renderAll();
    toast(course.anyHalf ? `${course.code}: any time of day. Press Auto-rank to add its classes in the other half.` : `${course.code}: follows your theory time again.`);
  });

  $("courseHead").addEventListener("click", (e) => {
    if (e.target.closest("#compareBtn") && currentCourse()) openCompare(currentCourse().code);
  });

  // Auto-rank the selected course: everything that fits around your other courses, best rated first.
  $("courseHead").addEventListener("click", async (e) => {
    if (!e.target.closest("#autoRank")) return;
    const course = currentCourse();
    const gone = new Set(course.removed || []);
    const ranked = rankedOptions(course.code, occupied(course.code, course.priority)).filter((x) => !gone.has(x.o.id)); // clashing ones sort last
    if (!ranked.length) return toast(plan.settings.theoryStrict && plan.settings.theoryTime !== "any" ? `No ${plan.settings.theoryTime} theory class in this course.` : "No classes for this course.");
    course.choices = ranked.slice(0, MAX_RANKS).map((x) => toChoice(x.o));
    course.enabled = true;
    await save();
    renderAll();
    const top = ranked[0];
    toast(`${course.code}: ${course.choices.length} picks ranked. #1 ${(top.o.theory || top.o.lab).faculty}${top.full ? " (full now; the next open one is what you'd get)" : ""}.`);
  });

  /* ---------------- build timetable + result ---------------- */

  function renderHalf() {
    for (const b of document.querySelectorAll("#theoryTime button")) b.classList.toggle("on", b.dataset.half === (plan.settings.theoryTime || "any"));
  }
  $("theoryTime").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    plan.settings.theoryTime = b.dataset.half;
    await save();
    renderHalf();
    renderOptions();
    toast(
      b.dataset.half === "any"
        ? "Theory at any time of day."
        : `${b.dataset.half === "evening" ? "Evening (14:00–19:25)" : "Morning (8:00–13:25)"} theory ${plan.settings.theoryStrict ? "only" : "first"}. Press Build timetable to re-plan.`
    );
  });

  $("buildBtn").addEventListener("click", () => rebuild(false));
  $("redoAll").addEventListener("click", (e) => {
    e.preventDefault();
    rebuild(true);
  });

  /** Build timetable: every enabled course re-planned from scratch. `fresh` also brings back teachers you removed. */
  /** Courses in registration order past your maximum credits (VTOP refuses those). */
  function overCap(list) {
    const cap = Number(plan.settings.maxCredits) || 0;
    if (!cap) return [];
    let sum = 0;
    const out = [];
    for (const c of list) {
      sum += creditsOf(c);
      if (sum > cap) out.push(c.code);
    }
    return out;
  }

  /**
   * "What if": for each course in the timetable, build again without it and see what the others gain:
   * a better teacher, a class that's no longer "if room", or a course that now fits at all.
   */
  function whatIf(base) {
    const byCode = new Map(base.map((r) => [r.course.code, r]));
    const out = [];
    for (const r of base) {
      if (!r.pick) continue;
      const c = r.course;
      c.enabled = false;
      let res;
      try {
        res = buildTimetable();
      } finally {
        c.enabled = true;
      }
      const gains = [];
      for (const x of res) {
        const was = byCode.get(x.course.code);
        if (!was || !x.pick) continue;
        if (!was.pick) gains.push({ code: x.course.code, html: `${esc(x.course.code)} fits: ${esc((x.pick.o.theory || x.pick.o.lab).faculty)} ★${x.pick.s.toFixed(1)}`, w: 2 + x.pick.s });
        else if (x.pick.s - was.pick.s >= 0.2) gains.push({ code: x.course.code, html: `${esc(x.course.code)}: ${esc((was.pick.o.theory || was.pick.o.lab).faculty)} ★${was.pick.s.toFixed(1)} → <b>${esc((x.pick.o.theory || x.pick.o.lab).faculty)}</b> ★${x.pick.s.toFixed(1)}`, w: x.pick.s - was.pick.s });
      }
      if (gains.length) out.push({ code: c.code, title: c.title, credits: creditsOf(c), gains, w: gains.reduce((a, g) => a + g.w, 0) });
    }
    return out.sort((a, b) => b.w - a.w).slice(0, 5);
  }

  async function rebuild(fresh) {
    if ($("resultDlg").open) $("resultDlg").close();
    // While the sniper runs, a rebuild swaps out the picks it is working from: only on purpose.
    if (plan.settings.armed && !confirm("The sniper is armed and working from your current picks.\n\nBuild timetable replaces every course's picks (courses that share one slot get left out), and the sniper switches to the new ones at once.\n\nRebuild anyway?")) {
      showResult();
      return;
    }
    if (fresh) for (const c of plan.courses) delete c.removed;
    const result = buildTimetable();
    if (!result.length) return toast("Add some courses first.");
    applyTimetable(result);
    await save();
    renderAll();
    showResult(result);
    if (fresh) toast("Rebuilt every course from scratch.");
  }

  function showResult(result) {
    result = result || plan.courses.filter((c) => c.enabled && c.choices.length).map((c) => ({ course: c }));
    const occ = occupied(null);
    const cells = [`<span></span>`];
    F.PERIODS.forEach((t, p) => {
      if (p === 6) cells.push(`<span class="gap"></span>`);
      cells.push(`<span class="h">${t}–${F.PERIOD_ENDS[p]}</span>`);
    });
    F.DAYS.forEach((day, d) => {
      cells.push(`<span class="d">${day}</span>`);
      for (let p = 0; p < 12; p++) {
        if (p === 6) cells.push(`<span class="gap"></span>`);
        const code = occ.get(`${d},${p}`);
        const theory = F.THEORY_GRID[d][p] || "";
        const lab = `L${p < 6 ? d * 6 + p + 1 : 30 + d * 6 + (p - 6) + 1}`;
        if (!code) {
          cells.push(`<span class="c"><span>${theory}</span><span class="lb">${lab}</span></span>`);
          continue;
        }
        const c = plan.courses.find((x) => x.code === code);
        const x = expectedChoice(c);
        const isLab = x.lab && F.cellsOf(x.lab.slot).some(([dd, pp]) => dd === d && pp === p);
        const fac = ((isLab ? x.lab : x.theory) || x.theory || x.lab).faculty;
        cells.push(`<span class="c busy" style="background:${courseColor(code)}" title="${esc(code)} · ${esc(fac)}"><b>${esc(code)}</b><span class="lb">${esc(fac.split(/\s+/).slice(0, 2).join(" "))}</span><span class="lb">${isLab ? lab : theory}</span></span>`);
      }
    });
    $("resultTT").innerHTML = cells.join("");

    let credits = 0;
    let waiting = 0;
    let running = 0;
    let heldCr = 0;
    let outCr = 0;
    const cap = Number(plan.settings.maxCredits) || 0;
    const parts = []; // [code, credits] for the bar
    let thCells = 0, labCells = 0;
    $("resultRows").innerHTML = result
      .map(({ course }) => {
        const x = expectedChoice(course);
        if (!x) {
          const cr = creditsOf(course);
          outCr += cr;
          return `<tr class="none"><td></td><td><b>${esc(course.code)}</b> ${esc(course.title)}</td><td class="cr muted">${cr} cr<small>not counted</small></td><td colspan="4">${esc(course.why || "Nothing fits around your other courses.")} Left out, so it can't block the others.</td></tr>`;
        }
        const opt = optionsOf(course.code).find((o) => o.id === x.id);
        const thCr = opt && opt.theory ? opt.theory.credits : 0;
        const labCr = opt && opt.lab ? opt.lab.credits : 0;
        const cr = opt ? thCr + labCr : creditsOf(course);
        credits += cr;
        running += cr;
        parts.push([course.code, cr]);
        if (x.theory) thCells += F.cellsOf(x.theory.slot).length;
        if (x.lab) labCells += F.cellsOf(x.lab.slot).length;
        const over = cap && running > cap;
        const idx = course.choices.indexOf(x);
        const better = course.choices.slice(0, Math.max(0, idx));
        const held = plan.status[course.code] && plan.status[course.code].state === "registered";
        if (held) heldCr += cr;
        const full = !held && knownFull(course.code, x);
        if (full) waiting++;
        const fac = (x.theory || x.lab).faculty;
        const seatsTxt = [x.theory, x.lab].filter(Boolean).map((p) => seatTag(course.code, p)).join("") || `<span class="muted">not scanned</span>`;
        const split = thCr && labCr ? `${thCr} theory + ${labCr} lab` : labCr ? "lab" : "theory";
        return `<tr class="${full ? "waiting" : ""} ${over ? "overcap" : ""}">
          <td><i style="background:${courseColor(course.code)}"></i></td>
          <td><b>${esc(course.code)}</b><small>${esc(course.title)}</small></td>
          <td class="cr"><b>${cr}</b> cr<small>${split} · Σ ${running}${over ? ` · <span class="tag clash">past cap</span>` : ""}</small></td>
          <td>${facLink(fac, (x.theory || x.lab).erp, course.code)} ${rateTag(fac, course.code, (x.theory || x.lab).erp)}${held ? ` <span class="tag prog">registered</span>` : full ? ` <span class="tag clash">full: waiting</span>` : ""}</td>
          <td class="mono">${esc(F.choiceSlots(x))}</td>
          <td>${seatsTxt}</td>
          <td>${better.length ? better.map((b) => `${facLink((b.theory || b.lab).faculty, (b.theory || b.lab).erp, course.code)} ${rateTag((b.theory || b.lab).faculty, course.code, (b.theory || b.lab).erp)}`).join("<br>") : `<span class="muted">already your #1</span>`}</td>
        </tr>`;
      })
      .join("");

    // Credits at a glance: the bar (one piece per course, in registration order), min / cap marks, weekly load.
    const min = Number(plan.settings.minCredits) || 0;
    const scale = Math.max(credits, cap, min, 1) * 1.08;
    const pct = (v) => `${((v / scale) * 100).toFixed(2)}%`;
    const perDay = F.DAYS.map((d, i) => [d, [...occupied(null).keys()].filter((k) => k.startsWith(`${i},`)).length]);
    const busiest = Math.max(...perDay.map(([, n]) => n), 1);
    $("resultCredits").innerHTML = `
      <div class="cs-top">
        <div class="cs-big"><b>${credits}</b><span>credits planned${heldCr ? ` · <b class="ok">${heldCr}</b> registered` : ""}</span></div>
        <div class="cs-facts">
          <span><b>${parts.length}</b> courses</span>
          <span><b>${thCells}</b> theory hours/week</span>
          <span><b>${labCells}</b> lab hours/week</span>
          ${outCr ? `<span class="muted"><b>${outCr}</b> cr left out</span>` : ""}
          ${min ? `<span class="${credits >= min ? "ok" : "warn"}">min ${min} ${credits >= min ? "✓" : "✕"}</span>` : ""}
          ${cap ? `<span class="${credits <= cap ? "ok" : "warn"}">cap ${cap} ${credits <= cap ? "✓" : `✕ (${credits - cap} over)`}</span>` : `<span class="muted" title="Settings → Registration → Maximum credits">no cap set</span>`}
        </div>
      </div>
      <div class="cs-bar">${parts.map(([code, cr]) => `<i style="width:${pct(cr)};background:${courseColor(code)}" title="${esc(code)}: ${cr} cr"><span>${esc(code.replace(/^[A-Z]{2}/, ""))}</span></i>`).join("")}
        ${min ? `<em class="mark min" style="left:${pct(min)}" title="Minimum ${min} credits"><span>min ${min}</span></em>` : ""}
        ${cap ? `<em class="mark cap" style="left:${pct(cap)}" title="Cap ${cap} credits"><span>cap ${cap}</span></em>` : ""}
      </div>
      <div class="cs-days">${perDay.map(([d, n]) => `<span title="${n} class hours on ${d}"><i style="height:${Math.round((n / busiest) * 100)}%"></i><b>${d}</b><small>${n}h</small></span>`).join("")}</div>`;
    const scanned = Object.keys(seats).length;
    const capped = overCap(result.filter((r) => r.pick || r.course.choices.length).map((r) => r.course));
    $("resultMeta").textContent = `${result.length} courses · ${credits} credits${waiting ? ` · ${waiting} waiting for a seat` : ""}${capped.length ? ` · past your ${plan.settings.maxCredits}-credit cap: ${capped.join(", ")}` : ""}`;
    // What if you dropped a course? Only when there's something to gain.
    const wi = result.some((r) => r.pick && r.pick.o) ? whatIf(result) : [];
    $("resultWhatIf").hidden = !wi.length;
    $("resultWhatIf").innerHTML = wi.length
      ? `<b>What if you dropped one course?</b><ul>${wi.map((w) => `<li><span class="code">Without ${esc(w.code)}</span> <span class="muted">(${esc(w.title)}, ${w.credits} cr)</span>: ${w.gains.map((g) => g.html).join(" · ")}</li>`).join("")}</ul><span class="muted small">Just information: nothing changes unless you switch that course off and build again.</span>`
      : "";
    $("resultNote").textContent =
      `No clashes. "Teacher you get now" is your best-ranked class with seats${scanned ? "" : " (seat counts unknown: press Scan VTOP for live seats)"}. ` +
      `"Watching for" lists better-rated teachers ranked above it: with Seat watch + swaps on, the sniper moves you up when one frees a seat. ` +
      [VITFAC && `${VITFAC.source}, ${VITFAC.fetched}`, RATINGS && `${RATINGS.source}, ${RATINGS.fetched}`].filter(Boolean).map((x) => `Ratings: ${x}.`).join(" ");
    $("resultDlg").showModal();
  }

  /* ---------------- scan from the planner ---------------- */

  $("scanBtn").addEventListener("click", (e) => {
    api.runtime.sendMessage({ type: "scan", scope: e.shiftKey ? "plan" : "all" });
    toast(e.shiftKey ? "Scanning your planned courses on VTOP…" : "Scanning every course VTOP offers you…");
  });

  function renderScan(scan) {
    const bar = $("scanBar");
    if (!scan || !scan.running) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    $("scanText").textContent = `${scan.phase || "Scanning"} · ${scan.done}/${scan.total || "…"}`;
    $("scanFill").style.width = `${scan.total ? Math.round((scan.done / scan.total) * 100) : 5}%`;
  }

  $("hideClash").addEventListener("change", (e) => {
    ui.hideClash = e.target.checked;
    renderOptions();
  });
  $("progOnly").addEventListener("change", (e) => {
    ui.progOnly = e.target.checked;
    renderOptions();
  });

  /** Put option `id` at 1-based `rank` (adding it if needed); rank 0 removes it. */
  async function placeChoice(id, rank) {
    const course = currentCourse();
    if (!course) return;
    const ch = course.choices;
    const at = ch.findIndex((c) => c.id === id);
    let item = at >= 0 ? ch.splice(at, 1)[0] : null;
    if (rank <= 0) forget(course, item);
    if (rank > 0) {
      if (course.removed) course.removed = course.removed.filter((x) => x !== id);
      if (!item) {
        const opt = optionsOf(course.code).find((o) => o.id === id);
        if (!opt) return;
        item = toChoice(opt);
      }
      ch.splice(Math.min(rank, ch.length + 1) - 1, 0, item);
      if (!course.enabled) course.enabled = true;
    }
    await save();
    renderAll();
    if (item && rank > 0) flashPick(ch.indexOf(item));
  }

  function flashPick(i) {
    const li = $("picks").querySelector(`.pick[data-i="${i}"]`);
    if (!li) return;
    li.classList.add("moved");
    setTimeout(() => li.classList.remove("moved"), 700);
  }

  // Hover a teacher (in the list or in your picks) and press 1–9 to rank it there, 0 to remove.
  let hoverId = null;
  document.addEventListener("keydown", (e) => {
    if (!hoverId || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || $("settings").open) return;
    if (/^[1-9]$/.test(e.key)) placeChoice(hoverId, Number(e.key));
    else if (e.key === "0" || e.key === "Delete" || e.key === "Backspace") placeChoice(hoverId, 0);
    else return;
    e.preventDefault();
  });
  $("opts").addEventListener("mouseover", (e) => {
    const tr = e.target.closest("tr[data-id]");
    hoverId = tr ? tr.dataset.id : hoverId;
  });
  $("opts").addEventListener("mouseleave", () => (hoverId = null));

  // Drag a teacher from the list straight into the picks.
  $("opts").addEventListener("dragstart", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (!tr) return;
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("application/x-ffcs-opt", tr.dataset.id);
    $("picks").classList.add("drop-target");
  });
  $("opts").addEventListener("dragend", () => $("picks").classList.remove("drop-target"));

  $("opts").addEventListener("click", async (e) => {
    const top = e.target.closest("[data-top]");
    if (top) return placeChoice(top.dataset.top, 1);
    const b = e.target.closest("[data-add]");
    if (!b) return;
    const course = currentCourse();
    const id = b.dataset.add;
    const at = course.choices.findIndex((c) => c.id === id);
    if (at >= 0) forget(course, course.choices.splice(at, 1)[0]);
    else {
      const opt = optionsOf(course.code).find((o) => o.id === id);
      course.choices.push(toChoice(opt));
      if (course.removed) course.removed = course.removed.filter((x) => x !== id);
      if (!course.enabled) course.enabled = true;
    }
    await save();
    renderAll();
  });

  $("opts").addEventListener("mouseover", (e) => {
    const tr = e.target.closest("tr[data-id]");
    const id = tr ? tr.dataset.id : null;
    if (id === ui.preview) return;
    ui.preview = id;
    renderTimetable();
  });
  $("opts").addEventListener("mouseleave", () => {
    ui.preview = null;
    renderTimetable();
  });

  /* ---------------- picks ---------------- */

  function renderPicks() {
    const course = currentCourse();
    $("picksFor").textContent = course ? `· ${course.code}` : "";
    const list = $("picks");
    if (!course || !course.choices.length) {
      list.innerHTML = `<li class="none">${course ? "Click Add or #1, drag a teacher here, or hover one and press 1–9." : "Select a course."}</li>`;
      return;
    }
    const occ = occupied(course.code);
    const status = plan.status[course.code];
    const holdsOther = status && status.state === "registered" && !course.choices.some((c) => c.id === status.choiceId);
    list.innerHTML = course.choices
      .map((c, i) => {
        const main = c.theory || c.lab;
        const clash = clashWith(F.choiceSlots(c), occ);
        const got = status && status.state === "registered" && status.choiceId === c.id;
        return `<li class="pick ${got ? "have" : ""}" data-i="${i}" draggable="true">
          <span class="grip" aria-hidden="true">⋮⋮</span>
          <button class="rank" data-rank="${i}" title="Click to type a new rank">${got ? "✓" : i + 1}</button>
          <span class="who"><b>${facLink(main.faculty, main.erp, course.code)}</b><small class="rates">${rateTag(main.faculty, course.code, main.erp)}</small><small>${esc(F.choiceSlots(c))}${seatTag(course.code, c.theory)}${c.lab && c.theory ? seatTag(course.code, c.lab) : ""}${got ? ` <span class="havetag">you have this</span>` : ""}${c.alt ? ` <span class="autotag" title="Clashes with another course's planned class; moves up by itself if your real timetable leaves room">if room</span>` : ""}${c.auto ? ` <span class="autotag" title="Added by the seat watch: VTOP showed this teacher and they rate better than the class you'd get">auto-added</span>` : ""}${clash.length ? ` <span class="clash">✕ clashes ${clash.map(esc).join(", ")}</span>` : ""}</small></span>
          <span class="ctl">
            <button class="hv ${got ? "on" : ""}" data-have="${i}" title="${got ? "I don't have this class" : "I'm registered in this class now"}" aria-label="Mark as registered">★</button>
            <button data-first="${i}" title="Move to #1" aria-label="Move to top" ${i === 0 ? "disabled" : ""}>⤒</button>
            <button data-up="${i}" title="Move up" aria-label="Move up" ${i === 0 ? "disabled" : ""}>▲</button>
            <button data-down="${i}" title="Move down" aria-label="Move down" ${i === course.choices.length - 1 ? "disabled" : ""}>▼</button>
            <button class="rm" data-rm="${i}" title="Remove" aria-label="Remove">✕</button>
          </span>
        </li>`;
      })
      .join("") +
      `<li class="have-other"><label class="check"><input type="checkbox" id="haveOther" ${holdsOther ? "checked" : ""}> I'm registered with a teacher not in this list</label></li>`;
  }

  $("picks").addEventListener("change", async (e) => {
    const course = currentCourse();
    if (!course || e.target.id !== "haveOther") return;
    if (e.target.checked) plan.status[course.code] = { state: "registered", choiceId: "other", at: Date.now(), msg: "marked in planner" };
    else delete plan.status[course.code];
    await save();
    renderAll();
  });

  $("picks").addEventListener("click", async (e) => {
    const course = currentCourse();
    const b = e.target.closest("button");
    if (!course || !b) return;
    const ch = course.choices;
    if (b.dataset.have) {
      const c = ch[Number(b.dataset.have)];
      const s = plan.status[course.code];
      if (s && s.state === "registered" && s.choiceId === c.id) delete plan.status[course.code];
      else plan.status[course.code] = { state: "registered", choiceId: c.id, at: Date.now(), msg: "marked in planner" };
      await save();
      return renderAll();
    }
    if (b.dataset.rank) return editRank(b, Number(b.dataset.rank));
    if (b.dataset.first) return placeChoice(ch[Number(b.dataset.first)].id, 1);
    if (b.dataset.rm) forget(course, ch.splice(Number(b.dataset.rm), 1)[0]);
    else if (b.dataset.up) move(ch, Number(b.dataset.up), Number(b.dataset.up) - 1);
    else if (b.dataset.down) move(ch, Number(b.dataset.down), Number(b.dataset.down) + 1);
    else return;
    await save();
    renderAll();
  });

  function editRank(btn, i) {
    const course = currentCourse();
    const id = course.choices[i].id;
    const input = document.createElement("input");
    input.type = "number";
    input.min = 1;
    input.max = course.choices.length;
    input.value = i + 1;
    input.className = "rank-edit";
    btn.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (apply) => {
      if (done) return;
      done = true;
      const n = Math.round(Number(input.value));
      if (apply && n >= 1 && n !== i + 1) placeChoice(id, n);
      else renderPicks();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
      e.stopPropagation();
    });
    input.addEventListener("blur", () => finish(true));
  }

  $("picks").addEventListener("mouseover", (e) => {
    const li = e.target.closest(".pick");
    const course = currentCourse();
    hoverId = li && course && course.choices[Number(li.dataset.i)] ? course.choices[Number(li.dataset.i)].id : hoverId;
  });
  $("picks").addEventListener("mouseleave", () => (hoverId = null));

  // Drop target for teachers dragged from the list (reordering within picks is handled by sortable()).
  $("picks").addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("application/x-ffcs-opt")) return;
    e.preventDefault();
    const items = [...$("picks").querySelectorAll(".pick")];
    items.forEach((el) => el.classList.remove("drop-before", "drop-after"));
    const item = e.target.closest(".pick");
    if (item) item.classList.add(e.clientY > item.getBoundingClientRect().top + item.offsetHeight / 2 ? "drop-after" : "drop-before");
    else if (items.length) items[items.length - 1].classList.add("drop-after");
  });
  $("picks").addEventListener("drop", (e) => {
    const id = e.dataTransfer.getData("application/x-ffcs-opt");
    if (!id) return;
    e.preventDefault();
    $("picks").classList.remove("drop-target");
    const course = currentCourse();
    const item = e.target.closest(".pick");
    let rank = course.choices.length + 1;
    if (item) rank = Number(item.dataset.i) + 1 + (e.clientY > item.getBoundingClientRect().top + item.offsetHeight / 2 ? 1 : 0);
    const at = course.choices.findIndex((c) => c.id === id);
    if (at >= 0 && at < rank - 1) rank--; // moving down past itself
    placeChoice(id, rank);
  });

  sortable($("picks"), ".pick", async (from, to) => {
    move(currentCourse().choices, from, to);
    await save();
    renderAll();
  });

  function move(arr, from, to) {
    if (to < 0 || to >= arr.length) return;
    const [x] = arr.splice(from, 1);
    arr.splice(to, 0, x);
  }

  /* ---------------- timetable ---------------- */

  /** Registration-order number shown in timetable cells (codes don't fit). */
  function orderOf(code) {
    return plan.courses.filter((c) => c.enabled).findIndex((c) => c.code === code) + 1;
  }

  function renderTimetable() {
    const occ = occupied(null);
    const course = currentCourse();
    const previewOpt = ui.preview && course ? optionsOf(course.code).find((o) => o.id === ui.preview) : null;
    const preview = new Set(previewOpt ? F.cellsOf(F.choiceSlots(previewOpt)).map(cellKey) : []);
    const cells = [`<span></span>`];
    F.PERIODS.forEach((t, p) => {
      if (p === 6) cells.push(`<span class="gap"></span>`);
      cells.push(`<span class="h">${t}</span>`);
    });
    F.DAYS.forEach((day, d) => {
      cells.push(`<span class="d">${day}</span>`);
      for (let p = 0; p < 12; p++) {
        if (p === 6) cells.push(`<span class="gap"></span>`);
        const key = `${d},${p}`;
        const code = occ.get(key);
        const theory = F.THEORY_GRID[d][p] || "";
        const lab = `L${p < 6 ? d * 6 + p + 1 : 30 + d * 6 + (p - 6) + 1}`;
        const busy = code && !(previewOpt && code === course.code);
        const style = busy ? ` style="background:${courseColor(code)}"` : "";
        const label = busy ? orderOf(code) : theory;
        const who = busy && slotTeacher(code);
        cells.push(`<span class="c ${busy ? "busy" : ""} ${preview.has(key) ? "preview" : ""}"${style}${who ? ` data-slotcode="${esc(code)}"` : ""} title="${theory}${theory ? " / " : ""}${lab}${code ? ` — ${code}` : ""}${who ? `\n${who.faculty}\nClick: teacher profile, reviews and search` : ""}"><span>${label}</span><span class="lb">${lab}</span>${who ? `<button type="button" class="addrev slot" data-erp="${esc(who.erp)}" title="Add a review of ${esc(who.faculty)}">＋</button>` : ""}</span>`);
      }
    });
    $("tt").innerHTML = cells.join("");

    $("legend").innerHTML = plan.courses
      .filter((c) => c.enabled && c.choices[0])
      .map((c) => {
        const x = expectedChoice(c);
        return `<li><i style="background:${courseColor(c.code)}">${orderOf(c.code)}</i><span class="code">${esc(c.code)}</span><span class="t">${facLink((x.theory || x.lab).faculty, (x.theory || x.lab).erp, c.code)}<button type="button" class="addrev" data-erp="${esc((x.theory || x.lab).erp)}" title="Add a review of this teacher">＋</button></span><span class="mono">${esc(F.choiceSlots(x))}</span></li>`;
      })
      .join("");
  }

  /* ---------------- top bar ---------------- */

  function renderTop() {
    const s = plan.settings;
    $("armed").checked = s.armed;
    $("armedLabel").textContent = s.armed ? "ARMED" : "OFF";
    $("armedLabel").classList.toggle("on", s.armed);
    for (const b of document.querySelectorAll("#mode button")) b.classList.toggle("on", b.dataset.mode === s.mode);
    $("watch").checked = !!s.watch;
    for (const b of document.querySelectorAll("#teacherPref button")) b.classList.toggle("on", b.dataset.pref === (s.teacherPref || "lenient"));
    renderHalf();
    renderReadyCount();
  }

  $("teacherPref").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b || b.dataset.pref === plan.settings.teacherPref) return;
    plan.settings.teacherPref = b.dataset.pref;
    R.setPref(b.dataset.pref);
    await save();
    renderAll();
    toast(`Rating teachers as “${R.PREFS[b.dataset.pref]}”. Press Build timetable to re-rank every course with it.`);
  });

  $("watch").addEventListener("change", async (e) => {
    plan.settings.watch = e.target.checked;
    await save();
    toast(e.target.checked ? `Seat watch on. Arm in Auto mode and keep a VTOP tab on Course Registration.` : "Seat watch off.");
  });

  function ago(t) {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
  }

  $("armed").addEventListener("change", async (e) => {
    plan.settings.armed = e.target.checked;
    await save();
    renderTop();
    toast(e.target.checked ? `Armed in ${plan.settings.mode} mode — open VTOP course registration.` : "Disarmed.");
  });
  $("mode").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    plan.settings.mode = b.dataset.mode;
    await save();
    renderTop();
  });

  /* ---------------- settings ---------------- */

  const settingsForm = $("settings").querySelector("form");
  // Setting -> the switch it depends on (dimmed while that one is off).
  const DEPENDS = {
    watchGap: "watch", rescanMins: "watch", priorityEmpty: "watch", allowSwap: "watch", skipClashes: "watch", watchFrom: "watch", watchUntil: "watch",
    blindRetry: "watch", grabTimeout: "watch", backoffMax: "watch", swapMinGain: "allowSwap",
    peekDrop: "allowSwap", peekMins: "peekDrop", peekMargin: "peekDrop", autoAddBetter: "watch",
    retrySeconds: "retryWhenClosed", startMode: "startAt", startWatch: "startAt", remindMins: "startAt", soundVolume: "sound", notifyGrab: "notify", notifyOpen: "notify", notifySession: "notify",
  };

  function fillSettings() {
    for (const el of settingsForm.elements) {
      if (!el.name || !(el.name in F.DEFAULT_SETTINGS)) continue;
      if (el.type === "checkbox") el.checked = !!plan.settings[el.name];
      else el.value = plan.settings[el.name] ?? "";
    }
    dimSettings();
  }

  function dimSettings() {
    for (const [name, parent] of Object.entries(DEPENDS)) {
      const el = settingsForm.elements[name];
      if (el) el.closest(".set").classList.toggle("off", !plan.settings[parent] || !!(DEPENDS[parent] && !plan.settings[DEPENDS[parent]]));
    }
  }

  function readSetting(el) {
    if (el.type === "checkbox") return el.checked;
    if (el.type === "number") {
      const n = Number(el.value);
      if (el.value === "" || !Number.isFinite(n)) return F.DEFAULT_SETTINGS[el.name];
      return Math.min(Number(el.max), Math.max(Number(el.min), n));
    }
    return el.value;
  }

  async function refreshDataInfo() {
    const got = await api.storage.local.get(["probes", "seats"]);
    const probes = Object.keys(got.probes || {});
    const seatCodes = Object.keys(got.seats || {});
    $("probeInfo").textContent = probes.length
      ? `Checking ${probes.length} course${probes.length > 1 ? "s" : ""} in the background: ${probes.join(", ")}. Clear if checks keep failing after VTOP changes.`
      : "Nothing learned yet. Open Course Registration on VTOP with the watch on and it learns each course.";
    $("seatInfo").textContent = seatCodes.length
      ? `Seen ${seatCodes.length} course page${seatCodes.length > 1 ? "s" : ""} on VTOP; ${liveCount.classes} class${liveCount.classes === 1 ? "" : "es"} and ${liveCount.courses} course${liveCount.courses === 1 ? "" : "s"} not in the PDF.`
      : "Nothing seen on VTOP yet.";
    const rec = (await api.storage.local.get("vtopRec")).vtopRec || [];
    const kb = Math.round(JSON.stringify(rec).length / 1024);
    $("recInfo").textContent = rec.length
      ? `${rec.length} page${rec.length > 1 ? "s" : ""} and answer${rec.length > 1 ? "s" : ""} (${kb} KB), ${new Date(rec[0].t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} to ${new Date(rec[rec.length - 1].t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.`
      : plan.settings.recordPages ? "Recording: pages appear here as FFCS Sniper reads them." : "None yet. Switch on Record VTOP pages above.";
  }

  async function renderLoginState() {
    const { savedLogin } = await api.storage.local.get("savedLogin");
    $("loginState").innerHTML = savedLogin && savedLogin.u ? `<b class="ok">Saved for ${esc(savedLogin.u)}.</b>` : "Not saved.";
    $("loginForget").disabled = !(savedLogin && savedLogin.u);
  }
  $("loginSave").addEventListener("click", async () => {
    const u = $("loginU").value.trim(), p = $("loginP").value;
    if (!u || !p) return toast("Type your register number and VTOP password first.");
    await api.storage.local.set({ savedLogin: { u, p, at: Date.now() } });
    $("loginU").value = "";
    $("loginP").value = "";
    if (!plan.settings.captchaAssist || !plan.settings.captchaAutoLogin) {
      plan.settings.captchaAssist = true;
      plan.settings.captchaAutoLogin = true;
      await save();
      fillSettings();
    }
    renderLoginState();
    toast("Saved. The VTOP login page now signs in by itself (captcha included).");
  });
  $("loginForget").addEventListener("click", async () => {
    await api.storage.local.remove("savedLogin");
    renderLoginState();
    toast("Forgotten. Automatic login works again only when you or your browser fill the fields.");
  });

  $("recSave").addEventListener("click", async () => {
    const rec = (await api.storage.local.get("vtopRec")).vtopRec || [];
    if (!rec.length) return toast("Nothing recorded yet.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ kind: "ffcs-sniper-recording", version: 1, made: Date.now(), pages: rec }, null, 1)], { type: "application/json" }));
    a.download = `ffcs-vtop-recording-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("recClear").addEventListener("click", async () => {
    if (!confirm("Delete the recorded VTOP pages?")) return;
    await api.storage.local.remove("vtopRec");
    refreshDataInfo();
  });
  $("phoneNew").addEventListener("click", async () => {
    const rnd = crypto.getRandomValues(new Uint8Array(9));
    const topic = `ffcs-${[...rnd].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 16)}`;
    settingsForm.elements.phoneTopic.value = topic;
    plan.settings.phoneTopic = topic;
    await save();
    navigator.clipboard.writeText(topic).catch(() => {});
    toast(`Topic ${topic} copied. In the ntfy app: + → subscribe to it, then press “Send a test to my phone”.`);
  });
  $("phoneTest").addEventListener("click", async () => {
    const topic = String(settingsForm.elements.phoneTopic.value || "").trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(topic)) return toast("Set a topic first (6–64 letters, digits, - or _), or press Random.");
    const r = await api.runtime.sendMessage({ type: "phone-test", topic }).catch(() => null);
    toast(r && r.ok ? "Sent. It should pop up on your phone in a few seconds." : "Couldn't reach ntfy.sh (network or firewall).");
  });

  function renderSchedInfo() {
    const t = F.whenOf(plan.settings.startAt);
    const el = $("schedInfo");
    if (!el) return;
    if (!t) el.textContent = "No scheduled start.";
    else if (plan.settings.startDone === plan.settings.startAt) el.textContent = `Started at ${new Date(t).toLocaleString()}.`;
    else if (t < Date.now()) el.textContent = "That time has passed; pick a future time.";
    else el.textContent = `Starts ${new Date(t).toLocaleString([], { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}. Keep this browser running; the computer must stay awake.`;
  }

  $("settingsBtn").addEventListener("click", () => {
    fillSettings();
    renderLoginState();
    renderSchedInfo();
    refreshDataInfo();
    $("settings").showModal();
  });
  settingsForm.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    for (const t of settingsForm.querySelectorAll(".tabs button")) t.classList.toggle("on", t === b);
    for (const pane of settingsForm.querySelectorAll(".tab")) pane.hidden = pane.dataset.pane !== b.dataset.tab;
  });
  // Saved as you go, so the VTOP tab picks changes up immediately.
  settingsForm.addEventListener("change", async (e) => {
    const el = e.target;
    if (!el.name || !(el.name in F.DEFAULT_SETTINGS)) return;
    plan.settings[el.name] = readSetting(el);
    if (el.type === "number") el.value = plan.settings[el.name];
    if (el.name === "teacherPref") R.setPref(plan.settings.teacherPref);
    dimSettings();
    await save();
    renderTop();
    renderOptions();
    renderSchedInfo();
  });
  $("testAlert").addEventListener("click", () => {
    try {
      const ctx = new AudioContext();
      const vol = 0.3 * (Number(plan.settings.soundVolume) / 100);
      [660, 880, 1320].forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.12);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), ctx.currentTime + i * 0.12 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.11);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + i * 0.12);
        o.stop(ctx.currentTime + i * 0.12 + 0.12);
      });
    } catch (_) {
      /* no audio */
    }
    api.notifications.create({ type: "basic", iconUrl: api.runtime.getURL("icons/icon128.png"), title: "FFCS Sniper", message: "This is what a seat alert looks like." });
  });
  $("clearProbes").addEventListener("click", async () => {
    await api.storage.local.remove("probes");
    refreshDataInfo();
    toast("Learned requests cleared. Reload the VTOP tab to relearn.");
  });
  $("clearSeats").addEventListener("click", async () => {
    await api.storage.local.remove(["seats", "liveCourses"]);
    seats = {};
    liveCourses = {};
    mergeLive();
    refreshDataInfo();
    renderAll();
  });
  $("resetStatus2").addEventListener("click", () => $("resetStatus").click());
  $("restoreDefaults").addEventListener("click", async () => {
    if (!confirm("Restore every setting to its default? Your plan and picks stay.")) return;
    plan.settings = { ...F.DEFAULT_SETTINGS, armed: plan.settings.armed, mode: plan.settings.mode };
    await save();
    fillSettings();
    renderTop();
    toast("Settings restored.");
  });

  $("loadProgramme").addEventListener("click", async () => {
    const missing = seedFromProgramme();
    await save();
    renderAll();
    toast(missing.length ? `Not in the offered list: ${missing.join(", ")} — add those with the search box.` : "Programme courses loaded.");
  });

  $("resetStatus").addEventListener("click", async () => {
    if (!confirm("Forget which courses were registered? Your picks stay.")) return;
    plan.status = {};
    await save();
    renderAll();
  });

  $("exportBtn").addEventListener("click", () => {
    // Your reviews go along (text and choices; screenshots stay on this computer).
    const blob = new Blob([JSON.stringify({ ...plan, settings: { ...plan.settings, armed: false }, ...(reviewCount() ? { myReviews } : {}) }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ffcs-sniper-plan-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $("importBtn").addEventListener("click", () => $("importDlg").showModal());
  $("importDlg").addEventListener("close", () => {
    if ($("importDlg").returnValue === "pick") $("importFile").click();
  });
  $("importFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const msg = await importData(data);
      await save();
      renderAll();
      toast(msg);
    } catch (err) {
      toast(`Couldn't import: ${err.message}`);
    }
  });

  /** Accepts an FFCS Sniper plan, or ffcsmaker timetables (single, saved, or a list). */
  async function importData(data) {
    if (data && data.version && Array.isArray(data.courses)) {
      if (!confirm(`Replace your plan with ${data.courses.length} courses from this file?`)) return "Import cancelled.";
      plan.courses = data.courses;
      plan.status = data.status || {};
      plan.settings = { ...plan.settings, ...(data.settings || {}), armed: false };
      R.setPref(plan.settings.teacherPref);
      ui.selected = plan.courses[0] ? plan.courses[0].code : null;
      let gotReviews = 0;
      if (data.myReviews && typeof data.myReviews === "object") {
        // Add the file's reviews to yours (same review twice is kept once).
        const next = { ...myReviews };
        for (const [erp, r] of Object.entries(data.myReviews)) {
          if (!r || !Array.isArray(r.entries)) continue;
          const have = next[erp] || { name: r.name, codes: r.codes || [], entries: [] };
          const ids = new Set(have.entries.map((e) => e.id));
          const add = r.entries.filter((e) => e && !ids.has(e.id)).map((e) => ({ ...e, imgs: [] }));
          gotReviews += add.length;
          next[erp] = { ...have, entries: [...have.entries, ...add] };
        }
        myReviews = next;
        await api.storage.local.set({ myReviews });
        R.setMyReviews(myReviews);
      }
      // A fresh plan must not inherit the mock registration's learned requests, seat counts or login page.
      const m = await mockLeftovers();
      if (m.any) await clearLeftovers();
      return `Plan imported — ${plan.courses.length} courses${gotReviews ? `, ${gotReviews} reviews added` : ""}${m.any ? ", mock-registration leftovers cleared" : ""}. Press Ready? to check everything.`;
    }
    const tables = [];
    const collect = (x) => {
      if (!x) return;
      if (Array.isArray(x)) x.forEach(collect);
      else if (Array.isArray(x.selections)) tables.push(x);
      else if (x.timetable) collect(x.timetable);
      else if (x.schedules) collect(x.schedules);
      else if (x.activeSchedule) collect(x.activeSchedule);
    };
    collect(data);
    if (!tables.length) throw new Error("no ffcsmaker timetable or plan found in this file");

    const imported = new Map(); // code -> [choices in timetable order]
    let missed = 0;
    for (const tt of tables) {
      for (const sel of tt.selections) {
        const code = String(sel.courseCode || "").toUpperCase();
        if (!catalog.has(code)) {
          missed++;
          continue;
        }
        const slots = selectionSlots(sel);
        const want = new Set(F.cellsOf(slots).map(cellKey));
        const opts = optionsOf(code).filter((o) => F.facultyMatches(sel.professorName, (o.theory || o.lab).faculty));
        const sameCells = (o) => {
          const got = F.cellsOf(F.choiceSlots(o)).map(cellKey);
          return got.length === want.size && got.every((k) => want.has(k));
        };
        const opt = opts.find(sameCells) || opts.find((o) => o.theory && slots.includes(o.theory.slot)) || null;
        if (!opt) {
          missed++;
          continue;
        }
        const list = imported.get(code) || [];
        if (!list.some((c) => c.id === opt.id)) list.push(toChoice(opt));
        imported.set(code, list);
      }
    }
    for (const [code, choices] of imported) {
      let course = plan.courses.find((c) => c.code === code);
      if (!course) {
        course = { code, title: catalog.get(code).title, enabled: true, choices: [] };
        plan.courses.push(course);
      }
      course.enabled = true;
      course.choices = choices.concat(course.choices.filter((c) => !choices.some((x) => x.id === c.id)));
    }
    return `Imported ${tables.length} timetable${tables.length > 1 ? "s" : ""} into ${imported.size} courses${missed ? ` · ${missed} selection${missed > 1 ? "s" : ""} not found in this semester's list` : ""}.`;
  }

  function selectionSlots(sel) {
    if (Array.isArray(sel.displaySlots) && sel.displaySlots.length) return F.normSlot(sel.displaySlots.join("+"));
    // ffcsmaker slot ids look like "theory-b1-monday-0" and "lab-l29-l30"
    const ids = [...(sel.theorySlotIds || []), ...(sel.labSlotIds || [])];
    const labels = ids.map((id) => {
      const lab = /^lab-(.+)$/.exec(id);
      if (lab) return lab[1].toUpperCase().replace(/-/g, "+");
      const th = /^theory-([a-z0-9]+)-/.exec(id);
      return th ? th[1].toUpperCase() : "";
    });
    return F.normSlot([...new Set(labels.filter(Boolean))].join("+"));
  }

  /* ---------------- drag & drop ---------------- */

  function sortable(list, itemSel, onMove) {
    let from = null;
    list.addEventListener("dragstart", (e) => {
      const item = e.target.closest(itemSel);
      if (!item) return;
      from = Number(item.dataset.i);
      item.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(from));
    });
    list.addEventListener("dragend", () => {
      from = null;
      list.querySelectorAll(".dragging, .drop-before, .drop-after").forEach((el) => el.classList.remove("dragging", "drop-before", "drop-after"));
    });
    list.addEventListener("dragover", (e) => {
      const item = e.target.closest(itemSel);
      if (from === null || !item) return;
      e.preventDefault();
      const r = item.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      list.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
      item.classList.add(after ? "drop-after" : "drop-before");
    });
    list.addEventListener("drop", (e) => {
      const item = e.target.closest(itemSel);
      if (from === null || !item) return;
      e.preventDefault();
      const r = item.getBoundingClientRect();
      let to = Number(item.dataset.i) + (e.clientY > r.top + r.height / 2 ? 1 : 0);
      if (to > from) to--;
      if (to !== from) onMove(from, to);
    });
  }

  /* ---------------- plan as text ---------------- */

  /** Your timetable and ranked teachers as plain text, for WhatsApp or a note. */
  function planText() {
    const on = plan.courses.filter((c) => c.enabled);
    const lines = [`FFCS plan · ${RAW.semester} · theory ${plan.settings.theoryTime === "any" ? "any time" : plan.settings.theoryTime}`];
    let credits = 0;
    for (const c of on) {
      credits += creditsOf(c);
      const x = expectedChoice(c);
      lines.push("", `${c.code} ${c.title}${c.priority ? " ★" : ""} (${creditsOf(c)} cr)`);
      if (!x) {
        lines.push(`  nothing planned${c.why ? `: ${c.why}` : ""}`);
        continue;
      }
      c.choices.slice(0, 5).forEach((ch, i) => {
        const m = ch.theory || ch.lab;
        lines.push(`  ${i + 1}. ${m.faculty} · ${F.choiceSlots(ch)}${ch === x ? "  ← planned" : ""}`);
      });
      if (c.choices.length > 5) lines.push(`  … ${c.choices.length - 5} more ranked`);
    }
    lines.push("", `${on.length} courses · ${credits} credits`);
    return lines.join("\n");
  }

  async function copyPlan() {
    try {
      await navigator.clipboard.writeText(planText());
      toast("Plan copied as text.");
    } catch (_) {
      toast("Couldn't copy: the browser blocked the clipboard.");
    }
  }
  $("copyTtBtn").addEventListener("click", copyPlan);
  $("copyResultBtn").addEventListener("click", copyPlan);
  $("readyCopy").addEventListener("click", copyPlan);

  /* ---------------- how to use ---------------- */

  $("guideBtn").addEventListener("click", () => $("guideDlg").showModal());
  $("guideTabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-guide-tab]");
    if (!b) return;
    for (const t of $("guideTabs").querySelectorAll("button")) t.classList.toggle("on", t === b);
    for (const pane of $("guideDlg").querySelectorAll("[data-guide-pane]")) pane.hidden = pane.dataset.guidePane !== b.dataset.guideTab;
  });

  /* ---------------- ready check ---------------- */

  const REG_URL = "https://vtopregcc.vit.ac.in/LiveRegistration/"; // from VIT's notice for WinSem 2026-27
  const catalogDay = F.whenOf(RAW.generated ? `${RAW.generated}T00:00` : "") || 0;
  const when = (t) => new Date(t).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

  /** Left over from the mock registration (or an older offered list): progress, seat counts and learned requests. */
  async function mockLeftovers() {
    const got = await api.storage.local.get(["probes", "lastVtopUrl", "seats"]);
    const probes = Object.values(got.probes || {});
    const mockProbes = probes.filter((x) => /MockRegistration/i.test(JSON.stringify(x))).length;
    const oldStatus = Object.entries(plan.status).filter(([, v]) => v && v.at && v.at < catalogDay).map(([k]) => k);
    const seatSnaps = Object.values(got.seats || {});
    const oldSeats = seatSnaps.length && seatSnaps.every((x) => !x.at || x.at < catalogDay) ? seatSnaps.length : 0;
    // The mock's login, or "/RegistrationNew/" (a guess passed around; the live page is /LiveRegistration/)
    const mockUrl = /MockRegistration|RegistrationNew/i.test(got.lastVtopUrl || "");
    return { mockProbes, oldStatus, oldSeats, mockUrl, any: !!(mockProbes || oldStatus.length || oldSeats || mockUrl) };
  }

  async function clearLeftovers() {
    const m = await mockLeftovers();
    for (const code of m.oldStatus) delete plan.status[code];
    const drop = ["scan"];
    if (m.mockProbes || m.mockUrl) drop.push("probes");
    if (m.oldSeats || m.mockUrl) drop.push("seats", "liveCourses");
    await api.storage.local.remove(drop);
    await api.storage.local.set({ lastVtopUrl: REG_URL });
    if (drop.includes("seats")) {
      seats = {};
      liveCourses = {};
      mergeLive();
    }
    await save();
    renderAll();
  }

  /** Picks whose class isn't in this semester's list (or what VTOP showed): left from an older plan. */
  function stalePicks() {
    const out = [];
    for (const c of plan.courses) {
      if (!c.enabled) continue;
      const ids = new Set(optionsOf(c.code).map((o) => o.id));
      const bad = c.choices.filter((x) => !ids.has(x.id));
      if (bad.length) out.push([c, bad]);
    }
    return out;
  }

  /** Every check, worst first: [{ level: "bad" | "warn" | "ok" | "info", html, fix?: { label, run } }]. */
  /**
   * Can this browser reach VTOP right now, and does VTOP's clock agree with this laptop's? Reads the Date header
   * (whole seconds) from a few light HEAD requests: server − laptop lies in [Date − received, Date + 1 s − sent].
   */
  let probeCache = null; // { at, r }: one probe a minute at most; the badge only reuses it
  async function vtopProbe(fresh) {
    if (probeCache && (!fresh || Date.now() - probeCache.at < 60000)) return probeCache.r;
    if (!fresh) return null;
    let lo = -Infinity, hi = Infinity, ok = 0, ms = [], err = "";
    for (let i = 0; i < 4; i++) {
      const t0 = Date.now();
      try {
        const r = await fetch(REG_URL, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(8000) });
        const t1 = Date.now();
        ms.push(t1 - t0);
        ok++;
        const d = Date.parse(r.headers.get("date") || "");
        if (Number.isFinite(d)) {
          lo = Math.max(lo, d - t1);
          hi = Math.min(hi, d + 1000 - t0);
        }
      } catch (e) {
        err = e.name === "TimeoutError" ? "timed out" : e.message || String(e);
      }
      if (i < 3) await new Promise((r) => setTimeout(r, 150));
    }
    const offset = Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : null;
    probeCache = { at: Date.now(), r: null };
    return (probeCache.r = { ok, tries: 4, ms: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null, err, offset, err2: Number.isFinite(lo) && Number.isFinite(hi) ? (hi - lo) / 2 : null });
  }

  async function readyChecks(fresh) {
    const s = plan.settings;
    const out = [];
    const on = plan.courses.filter((c) => c.enabled);
    const build = { label: "Build timetable", run: () => rebuild(false) };

    // Schedule
    const start = F.whenOf(s.startAt);
    const stop = F.whenOf(s.stopAt);
    const openSchedule = { label: "Set times", run: () => openSettings("schedule") };
    if (!start) out.push({ level: "warn", html: `<b>No scheduled start.</b> Nothing happens by itself: set the second your slot opens (Settings → Schedule), or arm it by hand.`, fix: openSchedule });
    else if (s.startDone === s.startAt) out.push({ level: "info", html: `Started at <b>${when(start)}</b>.${stop ? ` Stops ${when(stop)}.` : ""}` });
    else if (start < Date.now()) out.push({ level: "bad", html: `<b>The start time has passed</b> (${when(start)}) without starting. Set a new one.`, fix: openSchedule });
    else out.push({ level: "ok", html: `Starts by itself <b>${when(start)}</b> in <b>${s.startMode === "assist" ? "Assist" : "Auto"}</b> mode${s.startWatch ? " with Seat watch" : ""}${stop ? `, stops <b>${when(stop)}</b>` : ", never stops"}. A reminder comes ${s.remindMins || 0} min before.` });
    if (start && s.startDone !== s.startAt && start > Date.now()) {
      if (s.startMode !== "auto") out.push({ level: "warn", html: `It starts in <b>Assist</b> mode: it only highlights; you press Register.`, fix: { label: "Start in Auto", run: async () => { plan.settings.startMode = "auto"; await save(); } } });
      if (!s.startWatch) out.push({ level: "warn", html: `Seat watch won't come on at the start: no upgrades to better teachers during add/drop.`, fix: { label: "Turn it on at start", run: async () => { plan.settings.startWatch = true; await save(); } } });
      if ((Number(s.remindMins) || 0) < 10) out.push({ level: "warn", html: `The reminder is only ${s.remindMins || 0} min before: little time to log in if the captcha or VTOP is slow.`, fix: { label: "Remind 15 min before", run: async () => { plan.settings.remindMins = 15; await save(); } } });
      if (stop && stop <= start) out.push({ level: "bad", html: `<b>Stop at</b> is before the start.`, fix: openSchedule });
    }
    if (!s.captchaAssist || !s.captchaAutoLogin) out.push({ level: "info", html: `Automatic login is off: you'll type the captcha and press Sign In yourself.` });

    // Network and clock
    const probe = await vtopProbe(fresh);
    if (!probe) { /* the badge doesn't probe; Ready? does */ }
    else if (!probe.ok) out.push({ level: "bad", html: `<b>Can't reach VTOP</b> from this browser (${esc(probe.err || "no answer")}). Check Wi-Fi / VPN. On campus, the network's DNS sometimes fails for vtopregcc.vit.ac.in: see How to use → Troubleshooting.` });
    else if (probe.ok < probe.tries) out.push({ level: "warn", html: `<b>VTOP answered ${probe.ok} of ${probe.tries} tries</b> (${probe.ms} ms): the connection or DNS is flaky. If it fails at the start, the sniper retries, but a steadier network is safer.` });
    else out.push({ level: "ok", html: `VTOP reachable: ${probe.tries}/${probe.tries} answers, about <b>${probe.ms} ms</b>.` });
    if (probe && probe.offset != null) {
      const sec = probe.offset / 1000;
      const near = Math.abs(probe.offset) <= 1500 + (probe.err2 || 0);
      const at = start ? new Date(start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "a time";
      if (near) out.push({ level: "ok", html: `Your clock matches VTOP's (within ${Math.max(1, Math.round((Math.abs(probe.offset) + (probe.err2 || 0)) / 1000))} s): ${at} here is ${at} there.` });
      else out.push({ level: "warn", html: `<b>Your clock is ${Math.abs(sec).toFixed(1)} s ${sec > 0 ? "behind" : "ahead of"} VTOP's.</b> ${sec > 0 ? "The sniper would start late." : "The sniper would start early and wait."} Turn on automatic time (Settings → Date & Time → set automatically) and press Ready? again.` });
    }

    // Leftovers from the mock
    const m = await mockLeftovers();
    if (m.any) {
      const bits = [
        m.oldStatus.length && `${m.oldStatus.length} course${m.oldStatus.length > 1 ? "s" : ""} marked registered before this offered list (${m.oldStatus.join(", ")}): it would think you already hold them`,
        m.mockProbes && `${m.mockProbes} learned request${m.mockProbes > 1 ? "s" : ""} pointing at the mock site`,
        m.oldSeats && `seat counts from the mock (they'd make open classes look full)`,
        m.mockUrl && `the 17:00 reminder would open an old address (the mock, or /RegistrationNew/) instead of the live page /LiveRegistration/`,
      ].filter(Boolean);
      out.push({ level: "bad", html: `<b>Leftovers from the mock registration:</b> ${bits.join("; ")}. Your picks and settings stay.`, fix: { label: "Clear mock leftovers", run: clearLeftovers } });
    }

    // Courses and picks
    if (!on.length) out.push({ level: "bad", html: `<b>No courses switched on.</b> Toggle on the courses you're taking on the left.` });
    // Left out by Build timetable (nothing fits around the rest) is a decision; never ranked at all is a gap.
    const empty = on.filter((c) => !c.choices.length && !c.why);
    const leftOut = on.filter((c) => !c.choices.length && c.why);
    if (empty.length) out.push({ level: "bad", html: `<b>No teachers ranked</b> for ${empty.map((c) => esc(c.code)).join(", ")}.`, fix: build });
    if (leftOut.length) out.push({ level: "info", html: `Left out because nothing fits around your other courses: ${leftOut.map((c) => `${esc(c.code)} (${esc(c.why.replace(/\.$/, "").toLowerCase())})`).join(", ")}. Switch off the ones you don't want.` });
    const stale = stalePicks();
    if (stale.length) out.push({ level: "warn", html: `Picks that aren't in this semester's list: ${stale.map(([c, b]) => `${esc(c.code)} ×${b.length}`).join(", ")}.`, fix: { label: "Remove them", run: async () => { for (const [c, b] of stale) c.choices = c.choices.filter((x) => !b.includes(x)); await save(); } } });
    const occ = new Map();
    const clashes = new Set();
    for (const c of on) {
      const x = expectedChoice(c);
      if (!x) continue;
      for (const cell of F.cellsOf(F.choiceSlots(x))) {
        const k = cellKey(cell);
        if (occ.has(k) && occ.get(k) !== c.code) clashes.add(`${occ.get(k)} × ${c.code}`);
        occ.set(k, c.code);
      }
    }
    if (clashes.size) out.push({ level: "warn", html: `Your planned classes clash: ${[...clashes].map(esc).join(", ")}. Only one of each pair can be registered.`, fix: build });
    const avoided = [];
    const topper = [];
    for (const c of on) {
      const x = c.choices[0];
      if (!x) continue;
      const m0 = x.theory || x.lab;
      const sc = scoreOf(m0.faculty, c.code, m0.erp);
      if (sc.flags.avoid) avoided.push(`${c.code}: ${m0.faculty}`);
      else if (sc.flags.highAvg && plan.settings.teacherPref === "lenient") topper.push(`${c.code}: ${m0.faculty}`);
    }
    if (avoided.length) out.push({ level: "warn", html: `Your #1 is a teacher the group said to avoid: ${avoided.map(esc).join(", ")}.`, fix: build });
    if (topper.length) out.push({ level: "info", html: `Your #1 has a high class average (topper class): ${topper.map(esc).join(", ")}. Fine if you chose them on purpose.` });
    const planned = on.filter((c) => c.choices.length);
    const plannedCredits = planned.reduce((n, c) => n + creditsOf(c), 0);
    if (planned.length && !empty.length && !clashes.size && !avoided.length) out.push({ level: "ok", html: `<b>${planned.length} courses, ${plannedCredits} credits</b> planned, no clashes. Registration order: ${planned.map((c) => esc(c.code)).join(" → ")}.` });
    const capped = overCap(planned);
    if (capped.length) out.push({ level: "warn", html: `<b>${plannedCredits} credits planned, but your cap is ${s.maxCredits}.</b> VTOP will refuse the last course${capped.length > 1 ? "s" : ""} in your order: ${capped.map(esc).join(", ")}. Drag the ones you care about higher, or switch some off.` });
    if (s.minCredits && plannedCredits < s.minCredits) out.push({ level: "warn", html: `Minimum credits is ${s.minCredits} but your planned courses add up to ${plannedCredits}: it will switch on other courses from your list to reach it.` });
    if (s.theoryTime === "any") out.push({ level: "info", html: `Theory time is <b>Any</b>: morning and evening classes are mixed by rating. Pick AM or PM in the top bar for a compact day.` });

    // Ratings
    const fetched = [VITFAC && `vitfac ${VITFAC.fetched}`, RATINGS && `VITRATE ${RATINGS.fetched}`].filter(Boolean).join(", ");
    out.push({ level: "info", html: `Teachers rated as <b>${R.PREFS[plan.settings.teacherPref] || R.PREFS.lenient}</b> (${fetched || "no ratings"}${NOTES ? `, ${Object.keys(NOTES.notes).length} notes from the WhatsApp groups` : ""}).` });
    out.push({ level: "info", html: `On the day: keep the browser running, the laptop plugged in and awake, and use <b>one</b> VTOP tab.` });
    const rank = { bad: 0, warn: 1, ok: 2, info: 3 };
    return out.sort((a, b) => rank[a.level] - rank[b.level]);
  }

  let readyFixes = [];
  async function renderReady(fresh) {
    if (fresh) $("readyMeta").textContent = "Checking VTOP…";
    const checks = await readyChecks(fresh);
    readyFixes = checks.map((c) => c.fix || null);
    const problems = checks.filter((c) => c.level === "bad" || c.level === "warn").length;
    $("readyMeta").textContent = problems ? `${problems} thing${problems > 1 ? "s" : ""} to look at` : "All set";
    $("readyList").innerHTML = checks
      .map((c, i) => `<li class="check-${c.level}"><i aria-hidden="true">${{ bad: "✕", warn: "!", ok: "✓", info: "i" }[c.level]}</i><span>${c.html}</span>${c.fix ? `<button type="button" class="btn small ${c.level === "bad" ? "primary" : "ghost"}" data-fix="${i}">${esc(c.fix.label)}</button>` : ""}</li>`)
      .join("");
  }
  async function renderReadyCount() {
    const n = (await readyChecks()).filter((c) => c.level === "bad" || c.level === "warn").length;
    $("readyCount").hidden = !n;
    $("readyCount").textContent = n;
    $("readyBtn").classList.toggle("needs", n > 0);
    if ($("readyDlg").open) renderReady();
  }
  $("readyBtn").addEventListener("click", async () => {
    await renderReady();
    $("readyDlg").showModal();
    renderReady(true); // then test VTOP's reachability and clock (a second or two)
  });
  $("readyList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-fix]");
    if (!b) return;
    const fix = readyFixes[Number(b.dataset.fix)];
    if (!fix) return;
    b.disabled = true;
    await fix.run();
    if ($("readyDlg").open) await renderReady();
  });

  function openSettings(tab) {
    if ($("readyDlg").open) $("readyDlg").close();
    $("settingsBtn").click();
    const b = settingsForm.querySelector(`[data-tab="${tab}"]`);
    if (b) b.click();
  }

  /* ---------------- your reviews ---------------- */

  // { erp: { name, codes: [..], entries: [{ id, at, lenient, avg, avoid, people, mine, text, imgs: [imgId] }] } }.
  // Screenshots live under their own keys ("revimg:<id>") so the VTOP page never loads them.
  let myReviews = {};
  const rv = { teacher: null, imgs: [], dirty: false, editing: null }; // editing: { erp, id } of the review in the form
  const reviewCount = () => Object.values(myReviews).reduce((n, r) => n + ((r && r.entries) || []).length, 0);

  /** Every teacher in the offered list, your planned courses' teachers first. */
  function teacherIndex() {
    const planned = new Set(plan.courses.filter((c) => c.enabled).map((c) => c.code));
    const by = new Map();
    for (const [code, c] of catalog) {
      for (const cls of [...c.theory, ...c.lab]) {
        if (!cls.erp || !cls.faculty) continue;
        const t = by.get(cls.erp) || { erp: cls.erp, name: cls.faculty, codes: new Set(), mine: false };
        t.codes.add(code);
        if (planned.has(code)) t.mine = true;
        by.set(cls.erp, t);
      }
    }
    return [...by.values()].sort((a, b) => b.mine - a.mine || a.name.localeCompare(b.name));
  }
  let teacherList = null;
  const teacherLabel = (t) => `${t.name} · ${[...t.codes].slice(0, 3).join(", ")} · ${t.erp}`;

  function fillTeacherList() {
    teacherList = teacherIndex();
    $("revTeachers").innerHTML = teacherList.map((t) => `<option value="${esc(teacherLabel(t))}"></option>`).join("");
  }
  function pickTeacher(value) {
    const v = String(value || "").trim();
    const erp = (/·\s*([A-Z0-9-]+)\s*$/.exec(v) || [])[1];
    let t = erp && teacherList.find((x) => x.erp === erp);
    if (!t && v) {
      const key = F.nameKey(v);
      const hits = teacherList.filter((x) => F.nameKey(x.name) === key);
      if (hits.length === 1) t = hits[0];
    }
    rv.teacher = t || null;
    const keep = $("revCourse").value;
    $("revCourse").innerHTML = `<option value="">Any course</option>${t ? [...t.codes].map((c) => `<option value="${esc(c)}">${esc(c)} ${esc(((catalog.get(c) || {}).title || "").slice(0, 40))}</option>`).join("") : ""}`;
    if (t && [...t.codes].includes(keep)) $("revCourse").value = keep;
    else if (t) {
      const planned = [...t.codes].find((c) => plan.courses.some((p) => p.enabled && p.code === c));
      if (planned && t.codes.size > 1) $("revCourse").value = planned;
    }
    const info = $("revTeacherInfo");
    if (!t) {
      info.innerHTML = v ? "Pick a teacher from the list (type part of the name, then choose)." : "";
      return;
    }
    const code = [...t.codes].find((c) => plan.courses.some((p) => p.enabled && p.code === c)) || [...t.codes][0];
    info.innerHTML = `${[...t.codes].map((c) => `${esc(c)} ${esc((catalog.get(c) || {}).title || "")}`).join(" · ")}<br>Now: ${rateTag(t.name, code, t.erp, true)}`;
  }

  /** Shrink a screenshot to at most 1400 px and JPEG it, so dozens fit in storage. */
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1400 / Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * k);
        cv.height = Math.round(img.height * k);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        resolve(cv.toDataURL("image/jpeg", 0.8));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("not an image")); };
      img.src = url;
    });
  }
  async function addImages(files) {
    const list = [...files].filter((f) => f && /^image\//.test(f.type));
    for (const f of list) {
      try {
        rv.imgs.push({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, data: await shrinkImage(f) });
      } catch (e) { /* skip files that aren't images */ }
    }
    if (list.length) renderDraftImgs();
  }
  function renderDraftImgs() {
    $("revImgs").innerHTML = rv.imgs.map((im, i) => `<span class="rev-thumb" data-src="draft:${i}"><img src="${im.data}" alt="screenshot"><button type="button" data-undraft="${i}" title="Remove">✕</button></span>`).join("");
  }

  function setSeg(id, v) {
    for (const b of document.querySelectorAll(`#${id} button`)) b.classList.toggle("on", b.dataset.v === String(v));
  }
  const segVal = (id) => (document.querySelector(`#${id} button.on`) || {}).dataset?.v ?? "";
  function setStars(v) {
    for (const b of document.querySelectorAll("#revTeach button[data-v]")) b.classList.toggle("on", !!v && !b.classList.contains("clear") && Number(b.dataset.v) <= Number(v));
    $("revTeach").dataset.v = v || "";
  }
  const starVal = () => $("revTeach").dataset.v || "";
  /** "I had them" counts as two people and fixes the count; the others let you say how many. */
  function setSource(v) {
    setSeg("revSource", v);
    const me = v === "me";
    $("revMine").checked = me;
    $("revPeople").disabled = me;
    if (me) $("revPeople").value = 2;
  }

  /** Little chips for everything a review says (used in the list, profiles and compare). */
  const MARK_TXT = { "-2": ["harsh", "very strict"], "-1": ["harsh", "strict"], 0: ["", "fair marking"], 1: ["len", "lenient"], 2: ["len", "very lenient"] };
  const AVG_TXT = { low: ["len", "low avg"], mid: ["len", "avg ok"], high: ["high", "high avg"], topper: ["high", "topper class"] };
  const SRC_TXT = { me: "you had them", friend: "a friend had them", senior: "a senior", group: "group chat", other: "" };
  function reviewChips(e) {
    const m = e.marking != null && e.marking !== "" ? MARK_TXT[String(e.marking)] : e.lenient ? MARK_TXT[String(e.lenient)] : null;
    const a = AVG_TXT[e.avg];
    const lv = { easy: "easy", relaxed: "relaxed", normal: "normal", hard: "hard", strict: "strict" };
    return [
      m && `<span class="flag ${m[0]}">${m[1]}</span>`,
      a && `<span class="flag ${a[0]}">${a[1]}${e.avgNum ? ` · ${esc(e.avgNum)}` : ""}</span>`,
      !a && e.avgNum && `<span class="flag">avg ${esc(e.avgNum)}</span>`,
      e.teach && `<span class="flag stars" title="Teaching">${"★".repeat(e.teach)}${"☆".repeat(5 - e.teach)}</span>`,
      e.attendance && `<span class="flag ${e.attendance === "strict" ? "harsh" : e.attendance === "relaxed" ? "len" : ""}">attendance ${lv[e.attendance]}</span>`,
      e.da && `<span class="flag ${e.da === "hard" ? "harsh" : e.da === "easy" ? "len" : ""}">DAs ${lv[e.da]}</span>`,
      e.exams && `<span class="flag ${e.exams === "hard" ? "harsh" : e.exams === "easy" ? "len" : ""}">papers ${lv[e.exams]}</span>`,
      ...(e.tags || []).map((t) => `<span class="flag ${(R.REVIEW_TAGS[t] || 0) > 0 ? "len" : (R.REVIEW_TAGS[t] || 0) < 0 ? "harsh" : ""}">${esc(t)}</span>`),
      e.grade && `<span class="flag">got ${esc(e.grade)}</span>`,
      e.course && `<span class="flag">${esc(e.course)}</span>`,
      e.avoid && `<span class="flag avoid">avoid</span>`,
    ].filter(Boolean).join("");
  }
  const whoSaid = (e) => (e.mine ? "you had them (counts as 2)" : `${SRC_TXT[e.source] ? `${SRC_TXT[e.source]} · ` : ""}${e.people || 1} ${(e.people || 1) > 1 ? "people" : "person: counts half"}`);

  function resetReviewForm(keepTeacher) {
    if (!keepTeacher) {
      $("revTeacher").value = "";
      rv.teacher = null;
      $("revTeacherInfo").innerHTML = "";
    }
    setSeg("revLenient", "");
    setSeg("revAvg", "");
    setStars("");
    for (const id of ["revAttend", "revDA", "revExams"]) setSeg(id, null);
    setSeg("revSource", "group");
    for (const b of document.querySelectorAll("#revTags button")) b.classList.remove("on");
    $("revCourse").value = "";
    $("revGrade").value = "";
    $("revAvgNum").value = "";
    $("revPeople").value = 1;
    $("revPeople").disabled = false;
    $("revMine").checked = false;
    $("revAvoid").checked = false;
    $("revText").value = "";
    rv.imgs = [];
    renderDraftImgs();
    setEditing(null);
  }

  /** The form edits a saved review (Save becomes Update) or adds a new one. */
  function setEditing(ed) {
    rv.editing = ed;
    $("revSave").textContent = ed ? "Update review" : "Save review";
    $("revCancelEdit").hidden = !ed;
    $("revForm").classList.toggle("editing", !!ed);
    $("revFormTitle").textContent = ed ? "Editing a saved review" : "New review";
  }

  /** Load a saved review back into the form. */
  async function editReview(erp, id) {
    const rec = myReviews[erp];
    const e = rec && rec.entries.find((x) => x.id === id);
    if (!e) return;
    if (!teacherList) fillTeacherList();
    const t = teacherList.find((x) => x.erp === erp);
    $("revTeacher").value = t ? teacherLabel(t) : rec.name;
    pickTeacher($("revTeacher").value);
    setSeg("revLenient", e.marking != null && e.marking !== "" ? String(e.marking) : e.lenient ? String(e.lenient) : "");
    setSeg("revAvg", e.avg || "");
    setStars(e.teach || "");
    setSeg("revAttend", e.attendance || null);
    setSeg("revDA", e.da || null);
    setSeg("revExams", e.exams || null);
    for (const b of document.querySelectorAll("#revTags button")) b.classList.toggle("on", (e.tags || []).includes(b.dataset.tag));
    $("revCourse").value = e.course || "";
    $("revGrade").value = e.grade || "";
    $("revAvgNum").value = e.avgNum || "";
    setSource(e.mine ? "me" : e.source || "group");
    $("revPeople").value = e.people || 1;
    $("revMine").checked = !!e.mine;
    $("revAvoid").checked = !!e.avoid;
    $("revText").value = e.text || "";
    const keys = (e.imgs || []).map((x) => `revimg:${x}`);
    const got = keys.length ? await api.storage.local.get(keys) : {};
    rv.imgs = (e.imgs || []).filter((x) => got[`revimg:${x}`]).map((x) => ({ id: x, data: got[`revimg:${x}`], saved: true }));
    renderDraftImgs();
    setEditing({ erp, id });
    $("revForm").scrollIntoView({ block: "nearest" });
    $("revText").focus();
  }

  async function saveReview() {
    if (!rv.teacher) {
      pickTeacher($("revTeacher").value);
      if (!rv.teacher) return toast("Pick the teacher first: type part of the name and choose from the list.");
    }
    const text = $("revText").value.trim();
    const mk = segVal("revLenient");
    const marking = mk === "" ? null : Number(mk);
    const lenient = marking == null ? 0 : Math.sign(marking);
    const avg = segVal("revAvg") || null;
    const avoid = $("revAvoid").checked;
    const detail = {
      marking,
      teach: Number(starVal()) || null,
      attendance: segVal("revAttend") || null,
      da: segVal("revDA") || null,
      exams: segVal("revExams") || null,
      tags: [...document.querySelectorAll("#revTags button.on")].map((b) => b.dataset.tag),
      course: $("revCourse").value || null,
      grade: $("revGrade").value || null,
      avgNum: $("revAvgNum").value.trim() || null,
      source: segVal("revSource") || "group",
    };
    const anything = text || rv.imgs.length || marking != null || avg || avoid || detail.teach || detail.attendance || detail.da || detail.exams || detail.tags.length || detail.grade || detail.avgNum;
    if (!anything) return toast("Add something: marking, class average, a tag, the messages or a screenshot.");
    const t = rv.teacher;
    const ed = rv.editing;
    const old = ed && myReviews[ed.erp] && myReviews[ed.erp].entries.find((x) => x.id === ed.id);
    const entry = {
      id: old ? old.id : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: old ? old.at : Date.now(),
      ...(old ? { edited: Date.now() } : {}),
      lenient, avg, avoid,
      ...detail,
      people: Math.max(1, Math.min(50, Number($("revPeople").value) || 1)),
      mine: detail.source === "me",
      text,
      imgs: rv.imgs.map((im) => im.id),
    };
    const imgs = Object.fromEntries(rv.imgs.filter((im) => !im.saved).map((im) => [`revimg:${im.id}`, im.data]));
    const next = { ...myReviews };
    let dropImgs = [];
    if (old) {
      // Take the old version out (it may even move to another teacher); screenshots removed in the form go too.
      const was = next[ed.erp];
      was.entries = was.entries.filter((x) => x.id !== ed.id);
      if (!was.entries.length) delete next[ed.erp];
      dropImgs = (old.imgs || []).filter((x) => !entry.imgs.includes(x)).map((x) => `revimg:${x}`);
    }
    const rec = next[t.erp] || { name: t.name, codes: [...t.codes], entries: [] };
    rec.entries = old && ed.erp === t.erp
      ? [...rec.entries, entry].sort((a, b) => (a.at || 0) - (b.at || 0))
      : [...(rec.entries || []), entry];
    next[t.erp] = rec;
    try {
      await api.storage.local.set({ ...imgs, myReviews: next });
      if (dropImgs.length) await api.storage.local.remove(dropImgs);
    } catch (e) {
      return toast(`Couldn't save: ${e.message}`);
    }
    myReviews = next;
    R.setMyReviews(myReviews);
    rv.dirty = true;
    resetReviewForm(true);
    pickTeacher(teacherLabel(t));
    renderReviews();
    renderAll();
    toast(`${old ? "Updated" : "Saved"} for ${t.name}. Press “Re-rank and rebuild timetable” to put it to work in your picks.`);
  }

  async function deleteReview(erp, id) {
    const rec = myReviews[erp];
    if (!rec) return;
    const e = rec.entries.find((x) => x.id === id);
    if (!e || !confirm(`Delete this review of ${rec.name}?`)) return;
    rec.entries = rec.entries.filter((x) => x.id !== id);
    if (rv.editing && rv.editing.id === id) resetReviewForm(true);
    const next = { ...myReviews };
    if (rec.entries.length) next[erp] = rec;
    else delete next[erp];
    myReviews = next;
    await api.storage.local.set({ myReviews });
    if (e.imgs && e.imgs.length) await api.storage.local.remove(e.imgs.map((x) => `revimg:${x}`));
    R.setMyReviews(myReviews);
    rv.dirty = true;
    renderReviews();
    renderAll();
  }

  const LEN_TXT = { 1: ["len", "chill"], "-1": ["harsh", "strict"] };
  async function renderReviews() {
    const recs = Object.entries(myReviews).filter(([, r]) => r && r.entries && r.entries.length);
    const n = reviewCount();
    $("revListMeta").textContent = n ? `${n} review${n === 1 ? "" : "s"} of ${recs.length} teacher${recs.length === 1 ? "" : "s"}` : "";
    $("revRebuildHint").hidden = !rv.dirty;
    if (!recs.length) {
      $("revList").innerHTML = `<div class="rev-empty">Nothing yet. Pick a teacher on the left, paste what people said (or a screenshot), mark chill/strict and the class average, and save. Tip: the small <b>＋</b> next to any teacher's rating opens this with them picked.</div>`;
      return;
    }
    const imgKeys = recs.flatMap(([, r]) => r.entries.flatMap((e) => (e.imgs || []).map((x) => `revimg:${x}`)));
    const got = imgKeys.length ? await api.storage.local.get(imgKeys) : {};
    recs.sort((a, b) => Math.max(...b[1].entries.map((e) => e.at || 0)) - Math.max(...a[1].entries.map((e) => e.at || 0)));
    $("revList").innerHTML = recs.map(([erp, r]) => {
      const code = (r.codes || []).find((c) => plan.courses.some((p) => p.enabled && p.code === c)) || (r.codes || [])[0] || "";
      return `<div class="rev-card">
        <div class="rev-card-head"><b>${facLink(r.name, erp, code)}</b><span class="muted">${esc((r.codes || []).slice(0, 3).join(", "))} · ${esc(erp)}</span>${rateTag(r.name, code, erp, true)}
          <button type="button" class="btn small ghost" data-revadd="${esc(erp)}" style="margin-left:auto">Add another</button></div>
        ${r.entries.map((e) => {
          const meta = `${reviewChips(e)}<span class="muted">${whoSaid(e)} · ${new Date(e.at || 0).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}${e.edited ? " · edited" : ""}</span>`;
          const thumbs = (e.imgs || []).filter((x) => got[`revimg:${x}`]).map((x) => `<span class="rev-thumb" data-src="revimg:${esc(x)}"><img src="${got[`revimg:${x}`]}" alt="screenshot"></span>`).join("");
          return `<div class="rev-entry"><div class="rev-meta">${meta}</div><span class="rev-btns"><button type="button" class="rev-del" data-revedit="${esc(erp)}|${esc(e.id)}" title="Change this review">Edit</button><button type="button" class="rev-del" data-revdel="${esc(erp)}|${esc(e.id)}" title="Delete this review">Delete</button></span>${e.text ? `<p>${esc(e.text)}</p>` : ""}${thumbs ? `<div class="rev-imgs">${thumbs}</div>` : ""}</div>`;
        }).join("")}
      </div>`;
    }).join("");
  }
  function renderReviewsCount() {
    const n = reviewCount();
    $("reviewsCount").hidden = !n;
    $("reviewsCount").textContent = n;
  }

  function openReviews(erp) {
    if (!teacherList) fillTeacherList();
    if (erp) {
      const t = teacherList.find((x) => x.erp === erp);
      if (t) {
        resetReviewForm();
        $("revTeacher").value = teacherLabel(t);
        pickTeacher($("revTeacher").value);
      }
    }
    renderReviews();
    if (!$("reviewsDlg").open) $("reviewsDlg").showModal();
    setTimeout(() => (rv.teacher ? $("revText") : $("revTeacher")).focus(), 30);
  }

  $("reviewsBtn").addEventListener("click", () => openReviews());
  $("revTeacher").addEventListener("input", (e) => pickTeacher(e.target.value));
  $("revTeacher").addEventListener("change", (e) => pickTeacher(e.target.value));
  for (const id of ["revLenient", "revAvg", "revAttend", "revDA", "revExams"]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      // the three-way ones can be cleared by clicking the chosen button again
      if (["revAttend", "revDA", "revExams"].includes(id) && b.classList.contains("on")) setSeg(id, null);
      else setSeg(id, b.dataset.v);
    });
  }
  $("revSource").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) setSource(b.dataset.v);
  });
  $("revTeach").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) setStars(b.dataset.v === starVal() ? "" : b.dataset.v);
  });
  $("revTags").innerHTML = Object.entries(R.REVIEW_TAGS).map(([t, w]) => `<button type="button" class="${w > 0 ? "good" : "bad"}" data-tag="${esc(t)}">${esc(t)}</button>`).join("");
  $("revTags").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) b.classList.toggle("on");
  });
  $("revAvoid").addEventListener("change", (e) => {
    if (e.target.checked && segVal("revLenient") === "") setSeg("revLenient", "-1");
  });
  $("revFiles").addEventListener("change", (e) => {
    addImages(e.target.files);
    e.target.value = "";
  });
  $("revForm").addEventListener("paste", (e) => {
    const files = [...(e.clipboardData || {}).items || []].filter((i) => i.kind === "file").map((i) => i.getAsFile());
    if (files.length) {
      e.preventDefault();
      addImages(files);
    }
  });
  $("revForm").addEventListener("dragover", (e) => { e.preventDefault(); $("revForm").classList.add("drag"); });
  $("revForm").addEventListener("dragleave", () => $("revForm").classList.remove("drag"));
  $("revForm").addEventListener("drop", (e) => {
    e.preventDefault();
    $("revForm").classList.remove("drag");
    addImages(e.dataTransfer.files);
  });
  $("revSave").addEventListener("click", saveReview);
  $("revCancelEdit").addEventListener("click", () => resetReviewForm(true));
  $("revText").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) saveReview();
  });
  $("reviewsDlg").addEventListener("click", (e) => {
    const un = e.target.closest("[data-undraft]");
    if (un) {
      rv.imgs.splice(Number(un.dataset.undraft), 1);
      return renderDraftImgs();
    }
    const ed = e.target.closest("[data-revedit]");
    if (ed) {
      const [erp, id] = ed.dataset.revedit.split("|");
      return editReview(erp, id);
    }
    const del = e.target.closest("[data-revdel]");
    if (del) {
      const [erp, id] = del.dataset.revdel.split("|");
      return deleteReview(erp, id);
    }
    const add = e.target.closest("[data-revadd]");
    if (add) return openReviews(add.dataset.revadd);
    const th = e.target.closest(".rev-thumb");
    if (th) {
      $("lightboxImg").src = th.querySelector("img").src;
      $("lightbox").showModal();
    }
  });
  $("lightbox").addEventListener("click", () => $("lightbox").close());
  $("lightbox").addEventListener("close", () => ($("lightboxImg").src = ""));
  $("revRebuild").addEventListener("click", () => {
    rv.dirty = false;
    $("reviewsDlg").close();
    $("buildBtn").click();
  });
  // The ＋ next to every rating chip: review that teacher.
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".addrev");
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    openReviews(b.dataset.erp);
  }, true);

  /* ---------------- WhatsApp import + sharing reviews ---------------- */

  const wa = { file: "", msgs: null, found: [], pick: new Map() };

  function waTeachers(all) {
    if (!teacherList) fillTeacherList();
    const planned = new Set(plan.courses.filter((c) => c.enabled).map((c) => c.code));
    return teacherList.filter((t) => all || [...t.codes].some((c) => planned.has(c))).map((t) => ({ erp: t.erp, name: t.name, codes: [...t.codes] }));
  }
  function waRun() {
    const W = globalThis.FFCS_WHATSAPP;
    wa.found = W.findTeachers(wa.msgs, waTeachers($("waAll").checked));
    wa.pick = new Map(wa.found.filter((f) => f.opinion).map((f) => [f.erp, { on: true, lenient: f.lenient, avg: f.avg || "", avoid: f.avoid, people: Math.max(1, f.people) }]));
    renderWa();
  }
  function renderWa() {
    const list = wa.found.filter((f) => !$("waOpinion").checked || f.opinion);
    $("waMeta").textContent = `${wa.file}: ${wa.msgs.length} messages · ${list.length} teacher${list.length === 1 ? "" : "s"}`;
    const seg = (erp, key, opts, val) => `<span class="seg mini" data-wa="${esc(erp)}" data-key="${key}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(val) === String(v) ? "on" : ""}">${l}</button>`).join("")}</span>`;
    $("waList").innerHTML = list.length ? list.map((f) => {
      const p = wa.pick.get(f.erp) || { on: false, lenient: f.lenient, avg: f.avg || "", avoid: f.avoid, people: Math.max(1, f.people) };
      wa.pick.set(f.erp, p);
      const code = f.codes.find((c) => plan.courses.some((x) => x.enabled && x.code === c)) || f.codes[0];
      return `<div class="wa-card ${p.on ? "on" : ""}">
        <div class="wa-head"><label class="rev-check"><input type="checkbox" data-waon="${esc(f.erp)}" ${p.on ? "checked" : ""}></label><b>${facLink(f.name, f.erp, code)}</b><span class="muted small">${esc(f.codes.slice(0, 3).join(", "))}</span>${rateTag(f.name, code, f.erp, true)}
          <span class="wa-guess">${seg(f.erp, "lenient", [[1, "chill"], [0, "–"], [-1, "strict"]], p.lenient)}${seg(f.erp, "avg", [["mid", "avg ok"], ["", "–"], ["high", "high avg"]], p.avg)}<label class="rev-check small"><input type="checkbox" data-waavoid="${esc(f.erp)}" ${p.avoid ? "checked" : ""}> avoid</label><label class="small muted">people <input type="number" class="wa-people" data-wapeople="${esc(f.erp)}" min="1" max="50" value="${p.people}"></label></span></div>
        <ul class="wa-msgs">${f.hits.slice(0, 8).map((h) => `<li class="${h.question ? "q" : ""}"><span>${esc(h.text.slice(0, 300))}</span>${h.replies.length ? `<ul>${h.replies.map((r) => `<li>${esc(r.slice(0, 220))}</li>`).join("")}</ul>` : ""}</li>`).join("")}${f.hits.length > 8 ? `<li class="muted">…and ${f.hits.length - 8} more</li>` : ""}</ul>
      </div>`;
    }).join("") : `<p class="muted">No teacher of ${$("waAll").checked ? "any course" : "your planned courses"} is discussed in this chat${$("waOpinion").checked ? " with an opinion" : ""}.</p>`;
    const n = [...wa.pick.values()].filter((p) => p.on).length;
    $("waCount").textContent = n ? `${n} ticked` : "Nothing ticked";
    $("waAdd").disabled = !n;
  }
  $("waFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const W = globalThis.FFCS_WHATSAPP;
      wa.file = file.name;
      wa.msgs = W.parseChat(await W.chatText(file));
      if (!wa.msgs.length) return toast("That doesn't look like a WhatsApp export (Export chat → Without media).");
      waRun();
      $("waDlg").showModal();
    } catch (err) {
      toast(`Couldn't read it: ${err.message}`);
    }
  });
  $("waAll").addEventListener("change", waRun);
  $("waOpinion").addEventListener("change", renderWa);
  $("waList").addEventListener("click", (e) => {
    const b = e.target.closest(".seg.mini button");
    if (!b) return;
    const box = b.closest("[data-wa]");
    const p = wa.pick.get(box.dataset.wa);
    p[box.dataset.key] = box.dataset.key === "lenient" ? Number(b.dataset.v) : b.dataset.v;
    p.on = true;
    renderWa();
  });
  $("waList").addEventListener("change", (e) => {
    const t = e.target;
    const erp = t.dataset.waon || t.dataset.waavoid || t.dataset.wapeople;
    if (!erp) return;
    const p = wa.pick.get(erp);
    if (t.dataset.waon) p.on = t.checked;
    if (t.dataset.waavoid) (p.avoid = t.checked), (p.on = true);
    if (t.dataset.wapeople) (p.people = Math.max(1, Math.min(50, Number(t.value) || 1))), (p.on = true);
    renderWa();
  });
  $("waAdd").addEventListener("click", async () => {
    const next = { ...myReviews };
    let n = 0;
    for (const f of wa.found) {
      const p = wa.pick.get(f.erp);
      if (!p || !p.on) continue;
      const text = f.hits.slice(0, 8).map((h) => (h.question ? `Q: ${h.text}${h.replies.length ? `\n→ ${h.replies.join("\n→ ")}` : ""}` : `“${h.text}”`)).join("\n").slice(0, 3000);
      const id = `wa${(f.erp + wa.file).split("").reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;
      const rec = next[f.erp] || { name: f.name, codes: f.codes, entries: [] };
      rec.entries = [...(rec.entries || []).filter((x) => x.id !== id), { id, at: Date.now(), lenient: p.lenient, avg: p.avg || null, avoid: p.avoid, people: p.people, mine: false, text: `[${wa.file}]\n${text}`, imgs: [], source: "whatsapp" }];
      next[f.erp] = rec;
      n++;
    }
    myReviews = next;
    await api.storage.local.set({ myReviews });
    R.setMyReviews(myReviews);
    rv.dirty = true;
    $("waDlg").close();
    renderReviews();
    renderAll();
    toast(`${n} review${n === 1 ? "" : "s"} added from ${wa.file}. Importing the same chat again replaces them, not doubles them.`);
  });

  $("revExport").addEventListener("click", async () => {
    if (!reviewCount()) return toast("No reviews to share yet.");
    const keys = Object.values(myReviews).flatMap((r) => r.entries.flatMap((e) => (e.imgs || []).map((x) => `revimg:${x}`)));
    const imgs = keys.length ? await api.storage.local.get(keys) : {};
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ kind: "ffcs-sniper-reviews", version: 1, made: Date.now(), reviews: myReviews, images: imgs })], { type: "application/json" }));
    a.download = `ffcs-reviews-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("Saved. Send the file to friends: they press “Add a friend's reviews”.");
  });
  $("revImport").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const src = data && (data.kind === "ffcs-sniper-reviews" ? data.reviews : data.myReviews);
      if (!src || typeof src !== "object") throw new Error("not a reviews file");
      const next = { ...myReviews };
      const imgs = {};
      let n = 0;
      for (const [erp, r] of Object.entries(src)) {
        if (!r || !Array.isArray(r.entries)) continue;
        const have = next[erp] || { name: r.name, codes: r.codes || [], entries: [] };
        const ids = new Set(have.entries.map((x) => x.id));
        for (const en of r.entries) {
          if (!en || ids.has(en.id)) continue;
          const keep = (en.imgs || []).filter((x) => data.images && data.images[`revimg:${x}`]);
          keep.forEach((x) => (imgs[`revimg:${x}`] = data.images[`revimg:${x}`]));
          // A friend's own experience counts like any other person's word: 2 people at most, never "you".
          have.entries.push({ ...en, mine: false, people: en.mine ? 2 : en.people || 1, from: file.name, imgs: keep });
          n++;
        }
        next[erp] = have;
      }
      myReviews = next;
      await api.storage.local.set({ ...imgs, myReviews });
      R.setMyReviews(myReviews);
      rv.dirty = true;
      renderReviews();
      renderAll();
      toast(n ? `Added ${n} review${n === 1 ? "" : "s"} from ${file.name}.` : "Nothing new in that file.");
    } catch (err) {
      toast(`Couldn't add it: ${err.message}`);
    }
  });

  /* ---------------- seat history + compare teachers ---------------- */

  let seatHist = {}; // from the VTOP tab: { "CODE|classIds": [[t, seats], …] }

  /** Little line of free seats over time for one class (empty when nothing was seen yet). */
  function sparkline(code, cls) {
    if (!cls) return "";
    const key = Object.keys(seatHist).find((k) => k.startsWith(`${code}|`) && k.slice(code.length + 1).split("+").includes(cls.classId));
    const h = key && seatHist[key];
    if (!h || h.length < 2) return "";
    const W = 90, H = 22;
    const t0 = h[0][0], t1 = h[h.length - 1][0] || t0 + 1;
    const max = Math.max(1, ...h.map((x) => x[1]));
    const pts = h.map(([t, v]) => `${(((t - t0) / Math.max(1, t1 - t0)) * W).toFixed(1)},${(H - 2 - (v / max) * (H - 4)).toFixed(1)}`).join(" ");
    const last = h[h.length - 1][1];
    const mins = Math.max(1, Math.round((t1 - t0) / 60000));
    const firstZero = h.find((x) => x[1] === 0);
    const tip = `Free seats over the last ${mins >= 120 ? `${Math.round(mins / 60)} h` : `${mins} min`}: ${h[0][1]} → ${last}${firstZero ? `; full since ${new Date(firstZero[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`;
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(tip)}"><title>${esc(tip)}</title><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
  }

  const cmp = { code: null, sel: [] };
  /** Every teacher of a course (one entry per teacher), best score first. */
  function courseTeachers(code) {
    const by = new Map();
    for (const o of optionsOf(code)) {
      const m = o.theory || o.lab;
      if (!m || !m.erp) continue;
      const t = by.get(m.erp) || { erp: m.erp, name: m.faculty, opts: [], visible: false };
      t.opts.push(o);
      if (visibleToYou(code, o)) t.visible = true;
      by.set(m.erp, t);
    }
    return [...by.values()].map((t) => ({ ...t, sc: scoreOf(t.name, code, t.erp) })).sort((a, b) => b.visible - a.visible || b.sc.adj - a.sc.adj);
  }

  function openCompare(code) {
    cmp.code = code;
    const all = courseTeachers(code);
    const off = plan.settings.theoryStrict && plan.settings.theoryTime !== "any" && !plan.courses.some((c) => c.code === code && c.anyHalf);
    const fits = all.filter((t) => t.visible && (!off || t.opts.some((o) => !offHalf(o))));
    cmp.sel = (fits.length ? fits : all).slice(0, 4).map((t) => t.erp);
    renderCompare();
    if (!$("cmpDlg").open) $("cmpDlg").showModal();
  }

  function renderCompare() {
    const code = cmp.code;
    const course = catalog.get(code) || {};
    const all = courseTeachers(code);
    $("cmpTitle").textContent = `${code} ${course.title || ""}`;
    $("cmpChips").innerHTML = all.map((t) => `<button type="button" class="cmp-chip ${cmp.sel.includes(t.erp) ? "on" : ""} ${t.visible ? "" : "other"}" data-cmp="${esc(t.erp)}" title="${t.visible ? "" : "Not on your programme sheet. "}Score ${t.sc.adj.toFixed(2)}">${esc(t.name)} <i>${t.sc.adj.toFixed(1)}</i></button>`).join("");
    const cols = cmp.sel.map((e) => all.find((t) => t.erp === e)).filter(Boolean);
    if (!cols.length) {
      $("cmpTable").innerHTML = `<p class="muted">Pick up to 5 teachers above.</p>`;
      return;
    }
    const best = (t) => t.opts.slice().sort((a, b) => offHalf(a) - offHalf(b) || optionScore(b) - optionScore(a))[0];
    const tags = (b) => (b && b.tags ? Object.entries(b.tags).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([tag, k]) => {
      const w = R.LENIENT_TAGS[tag] || 0;
      return `<span class="ftag ${w > 0 ? "good" : w < 0 ? "bad" : ""}">${esc(tag)} <b>×${k}</b></span>`;
    }).join("") : "");
    const num = (v) => (v == null || !Number(v) ? "–" : Number(v).toFixed(1));
    const row = (label, f) => `<tr><th>${label}</th>${cols.map((t) => `<td>${f(t)}</td>`).join("")}</tr>`;
    const g = (t) => R.groupNoteOf(t.name, t.erp);
    const mine = (t) => ((myReviews[t.erp] && myReviews[t.erp].entries) || []);
    $("cmpTable").innerHTML = `<table class="cmp"><thead><tr><th></th>${cols.map((t) => `<th><div class="cmp-photo"><span>${esc(initials(t.name))}</span>${/^\d+$/.test(t.erp) ? `<img alt="" src="${PHOTO(t.erp)}">` : ""}</div>${facLink(t.name, t.erp, code)}<button type="button" class="addrev" data-erp="${esc(t.erp)}" title="Add a review">＋</button></th>`).join("")}</tr></thead><tbody>
      ${row("Score", (t) => rateTag(t.name, code, t.erp, true))}
      ${row("vitfac", (t) => (t.sc.b && t.sc.b.n ? `<b>${t.sc.b.wPct}%</b> W · ${t.sc.b.n} reviews<br><span class="muted">Lecture ${num(t.sc.b.lecture)} · DA ${num(t.sc.b.da)} · Vibe ${num(t.sc.b.vibe)}</span>` : `<span class="muted">no reviews</span>`))}
      ${row("vitfac tags", (t) => `<div class="ftags">${tags(t.sc.b) || `<span class="muted">–</span>`}</div>`)}
      ${row("VITRATE", (t) => (t.sc.a && t.sc.a.n ? `Marks ${num(t.sc.a.marks)} · Attendance ${num(t.sc.a.att)} · Teaching ${num(t.sc.a.teach)} <span class="muted">(${t.sc.a.n})</span>` : `<span class="muted">–</span>`))}
      ${row("WhatsApp", (t) => (g(t) ? `<span class="muted">${g(t).people == null ? "" : `${g(t).people} ${g(t).people === 1 ? "person" : "people"}: `}</span>${g(t).says.slice(0, 2).map((x) => esc(x)).join("<br>")}` : `<span class="muted">–</span>`))}
      ${row("Your reviews", (t) => (mine(t).length ? mine(t).slice(-2).map((e) => esc(e.text || "(screenshot)").slice(0, 120)).join("<br>") : `<span class="muted">–</span>`))}
      ${row("Classes", (t) => t.opts.map((o) => `<span class="mono ${offHalf(o) ? "muted" : ""}">${esc(F.choiceSlots(o))}</span>${seatTag(code, o.theory || o.lab)}`).join("<br>"))}
      ${row("Seats over time", (t) => sparkline(code, (best(t) || {}).theory || (best(t) || {}).lab) || `<span class="muted">not watched yet</span>`)}
    </tbody></table>`;
    for (const img of $("cmpTable").querySelectorAll(".cmp-photo img")) img.addEventListener("error", () => img.remove());
  }

  $("cmpChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cmp]");
    if (!b) return;
    const erp = b.dataset.cmp;
    if (cmp.sel.includes(erp)) cmp.sel = cmp.sel.filter((x) => x !== erp);
    else if (cmp.sel.length >= 5) return toast("Up to 5 at once: unselect one first.");
    else cmp.sel = [...cmp.sel, erp];
    renderCompare();
  });

  /* ---------------- teacher profile ---------------- */

  /** A teacher's name that opens their profile (click). */
  function facLink(name, erp, code) {
    if (!name) return "";
    return `<span class="faclink" data-erp="${esc(erp || "")}" data-fac="${esc(name)}" data-code="${esc(code || "")}" title="Click: profile, all reviews, photo, Google/Reddit search, add a review">${esc(name)}</span>`;
  }
  /** Who teaches the class your plan expects for a course (for the timetable cells). */
  function slotTeacher(code) {
    const c = plan.courses.find((x) => x.code === code);
    const x = c && c.choices && c.choices.length ? expectedChoice(c) : null;
    const p = x && (x.theory || x.lab);
    return p && p.faculty ? { faculty: p.faculty, erp: p.erp, code } : null;
  }

  const PHOTO = (erp) => `https://blfxhlmpvdhcpdwgrffr.supabase.co/storage/v1/object/public/images/${encodeURIComponent(erp)}.webp`;
  const google = (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  const initials = (n) => String(n || "").replace(/^(DR|PROF)\.?\s+/i, "").split(/[\s.]+/).filter((w) => w.length > 1).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const stars = (v) => (v == null || !Number(v) ? `<span class="muted">–</span>` : `<span class="bar5"><i style="width:${Math.max(0, Math.min(100, (Number(v) / 5) * 100))}%"></i></span><b>${Number(v).toFixed(1)}</b>`);
  let facCurrent = null;

  async function openProfile(fac, erp, code) {
    if (!teacherList) fillTeacherList();
    const t = (erp && teacherList.find((x) => x.erp === erp)) || teacherList.find((x) => F.nameKey(x.name) === F.nameKey(fac));
    erp = erp || (t && t.erp) || "";
    const name = (t && t.name) || fac;
    const codes = t ? [...t.codes] : code ? [code] : [];
    code = code || codes.find((c) => plan.courses.some((p) => p.enabled && p.code === c)) || codes[0] || "";
    facCurrent = { fac: name, erp, code };
    const sc = scoreOf(name, code, erp);
    const a = sc.a, b = sc.b, note = sc.note;
    const group = R.groupNoteOf(name, erp);
    const mineRec = myReviews[erp];
    const clean = name.replace(/\s+/g, " ").trim();

    // ---- header: photo, name, score, search buttons
    const flags = rateTag(name, code, erp, true);
    $("facHead").innerHTML = `
      <div class="fac-photo"><span>${esc(initials(clean))}</span>${erp && /^\d+$/.test(erp) ? `<img id="facPhoto" alt="" src="${PHOTO(erp)}">` : ""}</div>
      <div class="fac-id">
        <h2>${esc(clean)}</h2>
        <div class="muted small">${[erp && `ERP ${esc(erp)}`, a && a.desig && esc(a.desig), b && b.dept && esc(b.dept), t && [...t.codes].length && `${t.codes.size} course${t.codes.size > 1 ? "s" : ""} this semester`].filter(Boolean).join(" · ")}</div>
        <div class="fac-score">${flags}<span class="muted small">score used for ranking (${esc(R.PREFS[sc.pref])}): <b>${sc.adj.toFixed(2)}</b> / 5</span></div>
        <div class="fac-search">
          <a class="btn small" target="_blank" rel="noopener" href="${google(`"${clean}" VIT Chennai`)}">Google</a>
          <a class="btn small" target="_blank" rel="noopener" href="${google(`"${clean}" VIT reddit`)}">Google + Reddit</a>
          <a class="btn small" target="_blank" rel="noopener" href="${google(`${clean} VIT Chennai faculty review class average`)}">Reviews search</a>
          <a class="btn small" target="_blank" rel="noopener" href="${google(`"${clean}" site:chennai.vit.ac.in OR site:vit.ac.in`)}">VIT profile</a>
          <a class="btn small" target="_blank" rel="noopener" href="https://scholar.google.com/scholar?q=${encodeURIComponent(`"${clean}" VIT`)}">Scholar</a>
          <button type="button" class="btn small ghost" id="facVitfac" title="Opens vitfac with the name copied: paste it into its search">vitfac ↗</button>
          <button type="button" class="btn small ghost" id="facCopy">Copy name</button>
        </div>
      </div>`;
    const img = $("facPhoto");
    if (img) {
      img.addEventListener("error", () => img.remove());
      img.addEventListener("click", () => {
        $("lightboxImg").src = img.src;
        $("lightbox").showModal();
      });
    }

    // ---- what they teach this semester
    const rows = [];
    for (const c of codes) {
      const cc = catalog.get(c);
      if (!cc) continue;
      const mine = plan.courses.find((p) => p.code === c);
      for (const cls of [...cc.theory, ...cc.lab].filter((x) => x.erp === erp)) {
        const rank = mine ? mine.choices.findIndex((ch) => (ch.theory && ch.theory.classId === cls.classId) || (ch.lab && ch.lab.classId === cls.classId)) : -1;
        const onSheet = (() => {
          const pg = programme.get(c);
          return pg && pg.classes && pg.classes.some(([, slot, e]) => F.sameSlot(slot, cls.slot) && String(e) === String(erp));
        })();
        rows.push(`<tr><td><b>${esc(c)}</b> <span class="muted">${esc(cc.title)}</span></td><td class="mono">${esc(cls.slot)}</td><td class="mono muted">${esc(cls.classId)}</td><td>${seatTag(c, cls) || `<span class="muted">not scanned</span>`}${sparkline(c, cls)}</td><td>${onSheet ? `<span class="tag prog">${esc(PROG.programme)}</span>` : ""}${rank >= 0 ? ` <span class="tag prog">your #${rank + 1}${mine && mine.enabled ? "" : " (off)"}</span>` : ""}</td></tr>`);
      }
    }

    // ---- vitfac tags
    const tagHtml = b && b.tags && Object.keys(b.tags).length
      ? Object.entries(b.tags).sort((x, y) => y[1] - x[1]).map(([tag, k]) => {
          const w = R.LENIENT_TAGS[tag] || 0;
          const cls = w > 0 ? "good" : w < 0 ? "bad" : (b.red || []).includes(tag) ? "bad" : (b.green || []).includes(tag) ? "good" : "";
          return `<span class="ftag ${cls}">${esc(tag)} <b>×${k}</b></span>`;
        }).join("")
      : [...(b ? b.green || [] : []).map((x) => `<span class="ftag good">${esc(x)}</span>`), ...(b ? b.red || [] : []).map((x) => `<span class="ftag bad">${esc(x)}</span>`)].join("");

    // ---- your reviews (with screenshots)
    const entries = (mineRec && mineRec.entries) || [];
    const imgKeys = entries.flatMap((e) => (e.imgs || []).map((x) => `revimg:${x}`));
    const got = imgKeys.length ? await api.storage.local.get(imgKeys) : {};
    const yours = entries.map((e) => {
      return `<li><div class="rev-meta">${reviewChips(e)}<span class="muted">${whoSaid(e)} · ${new Date(e.at || 0).toLocaleString([], { day: "numeric", month: "short" })}</span></div>${e.text ? `<p>${esc(e.text)}</p>` : ""}${(e.imgs || []).filter((x) => got[`revimg:${x}`]).length ? `<div class="rev-imgs">${e.imgs.filter((x) => got[`revimg:${x}`]).map((x) => `<span class="rev-thumb"><img src="${got[`revimg:${x}`]}" alt="screenshot"></span>`).join("")}</div>` : ""}</li>`;
    }).join("");

    const sec = (title, sub, body) => `<section class="fac-sec"><h3>${title}${sub ? ` <span class="muted small">${sub}</span>` : ""}</h3>${body}</section>`;
    $("facBody").innerHTML = [
      sec("Teaching this semester", rows.length ? `${rows.length} class${rows.length > 1 ? "es" : ""}` : "", rows.length ? `<table class="fac-classes"><tbody>${rows.join("")}</tbody></table>` : `<p class="muted">Not in the offered list under this employee number.</p>`),
      `<div class="fac-cols">`,
      sec("vitfac", b && b.n ? `${b.n} student reviews (auto)` : "auto", b && b.n
        ? `<div class="fac-big"><b>${b.wPct}%</b> W <span class="muted">(${b.wins} W / ${b.losses} L)</span></div>
           <div class="fac-bars"><span>Lecture</span>${stars(b.lecture)}<span>DA marks</span>${stars(b.da)}<span>Vibe</span>${stars(b.vibe)}</div>
           ${tagHtml ? `<div class="ftags">${tagHtml}</div>` : ""}${b.courses && b.courses.length ? `<p class="muted small">Reviewed for: ${esc(b.courses.join(", "))}</p>` : ""}`
        : `<p class="muted">No vitfac reviews for this teacher${b ? "" : " (not on vitfac)"}.</p>`),
      sec("VITRATE", a && a.n ? `${a.n} ratings (auto)` : "auto", a && a.n
        ? `<div class="fac-bars"><span>Marks</span>${stars(a.marks)}<span>Attendance</span>${stars(a.att)}<span>Teaching</span>${stars(a.teach)}<span>Research</span>${stars(a.research)}</div>`
        : `<p class="muted">No VITRATE ratings${a ? "" : " (not on VITRATE)"}.</p>`),
      `</div>`,
      sec("WhatsApp groups", group ? `${group.people == null ? "" : `${group.people} ${group.people === 1 ? "person (counts half)" : "people"}`}` : "", group
        ? `<div class="rev-meta">${group.lenient > 0 ? `<span class="flag len">chill</span>` : group.lenient < 0 ? `<span class="flag harsh">strict</span>` : ""}${group.avg === "high" ? `<span class="flag high">high avg</span>` : group.avg ? `<span class="flag len">avg ${esc(group.avg)}</span>` : ""}${group.avoid ? `<span class="flag avoid">avoid</span>` : ""}</div><ul class="fac-says">${group.says.map((x) => `<li>${/^["“(]/.test(x) ? esc(x) : `“${esc(x)}”`}</li>`).join("")}</ul>`
        : `<p class="muted">Nobody in the exported groups mentioned them. Paste what you hear with “Add a review”.</p>`),
      sec("Your reviews", entries.length ? `${entries.length} (manual)` : "manual", entries.length ? `<ul class="fac-yours">${yours}</ul>` : `<p class="muted">None yet. Press “＋ Add a review” to paste messages or screenshots.</p>`),
      note && note.mine ? sec("Combined", "", `<p class="small">Group + your reviews: ${note.people} people · marking ${note.lenient > 0 ? "chill" : note.lenient < 0 ? "strict" : "mixed / not said"} · class average ${note.avg || "not said"}${note.avoid ? " · avoid" : ""}</p>`) : "",
    ].join("");
    $("facFoot").textContent = `Photo from vitfac. Ratings fetched ${(VITFAC && VITFAC.fetched) || "–"} (vitfac), ${(RATINGS && RATINGS.fetched) || "–"} (VITRATE).`;
    if (!$("facDlg").open) $("facDlg").showModal();
  }

  $("facDlg").addEventListener("click", async (e) => {
    if (e.target.closest("#facCopy")) {
      await navigator.clipboard.writeText(facCurrent.fac).catch(() => {});
      return toast("Name copied.");
    }
    if (e.target.closest("#facVitfac")) {
      await navigator.clipboard.writeText(facCurrent.fac).catch(() => {});
      window.open("https://vitfac.pages.dev/", "_blank", "noopener");
      return toast("Name copied: paste it into vitfac's search.");
    }
    const th = e.target.closest(".rev-thumb");
    if (th) {
      $("lightboxImg").src = th.querySelector("img").src;
      $("lightbox").showModal();
    }
  });
  $("facReview").addEventListener("click", () => {
    const erp = facCurrent && facCurrent.erp;
    facCurrent.reopen = true;
    $("facDlg").close();
    openReviews(erp);
  });
  // Re-open the profile with fresh data after a review is saved from it.
  $("reviewsDlg").addEventListener("close", () => {
    if (facCurrent && facCurrent.reopen) {
      facCurrent.reopen = false;
      openProfile(facCurrent.fac, facCurrent.erp, facCurrent.code);
    }
  });
  // Teacher names everywhere, and the classes in the timetable grid.
  document.addEventListener("click", (e) => {
    if (e.target.closest(".addrev")) return; // the ＋ has its own handler
    const n = e.target.closest(".faclink");
    const cell = !n && e.target.closest("#tt [data-slotcode]");
    if (!n && !cell) return;
    e.preventDefault();
    e.stopPropagation();
    if (n) return openProfile(n.dataset.fac, n.dataset.erp, n.dataset.code);
    const who = slotTeacher(cell.dataset.slotcode);
    if (who) openProfile(who.faculty, who.erp, who.code);
  }, true);

  // The More menu: close after choosing, on a click outside, or Esc.
  $("moreMenu").addEventListener("click", (e) => {
    if (e.target.closest(".menu-item")) $("moreMenu").open = false;
  });
  document.addEventListener("click", (e) => {
    if ($("moreMenu").open && !e.target.closest("#moreMenu")) $("moreMenu").open = false;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("moreMenu").open) $("moreMenu").open = false;
  });

  /* ---------------- countdown + keyboard ---------------- */

  function renderCountdown() {
    const s = plan.settings;
    const start = F.whenOf(s.startAt);
    const stop = F.whenOf(s.stopAt);
    const now = Date.now();
    const el = $("countdown");
    const two = (n) => String(n).padStart(2, "0");
    const span = (ms) => {
      const x = Math.max(0, Math.floor(ms / 1000));
      const d = Math.floor(x / 86400), h = Math.floor((x % 86400) / 3600), m = Math.floor((x % 3600) / 60), sec = x % 60;
      return d ? `${d}d ${h}h ${two(m)}m` : h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
    };
    let label = "", clock = "", cls = "";
    if (start && s.startDone !== s.startAt && start > now) {
      const remind = start - (Number(s.remindMins) || 0) * 60000;
      label = now >= remind ? "Log in now · starts in" : "Starts in";
      clock = span(start - now);
      cls = now >= remind ? "soon" : "";
    } else if (s.armed) {
      label = stop && stop > now ? "Running · stops in" : "Running";
      clock = stop && stop > now ? span(stop - now) : "";
      cls = "running";
    }
    el.hidden = !label;
    el.className = `countdown ${cls}`;
    $("cdLabel").textContent = label;
    $("cdClock").textContent = clock;
  }
  setInterval(renderCountdown, 1000);
  $("countdown").addEventListener("click", () => $("readyBtn").click());

  // Single-key shortcuts (not while typing, not with a dialog open).
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.querySelector("dialog[open]")) return;
    const k = e.key;
    if (k === "/") $("facultySearch").focus();
    else if (k === "b" || k === "B") $("buildBtn").click();
    else if (k === "r" || k === "R") $("readyBtn").click();
    else if (k === "v" || k === "V") openReviews();
    else if ((k === "c" || k === "C") && currentCourse()) openCompare(currentCourse().code);
    else if (k === "?") $("guideBtn").click();
    else if (k === "j" || k === "k") {
      const codes = plan.courses.map((c) => c.code);
      const i = codes.indexOf(ui.selected);
      const next = codes[Math.max(0, Math.min(codes.length - 1, i + (k === "j" ? 1 : -1)))];
      if (next && next !== ui.selected) {
        ui.selected = next;
        ui.preview = null;
        renderAll();
        const li = document.querySelector("#courseList li.active");
        if (li) li.scrollIntoView({ block: "nearest" });
      }
    } else return;
    e.preventDefault();
  });

  /* ---------------- boot ---------------- */

  function renderAll() {
    renderReviewsCount();
    renderCountdown();
    renderTop();
    renderCourses();
    renderOptions();
    renderPicks();
    renderTimetable();
  }

  // Keep in sync with the popup / VTOP panel (arming, status updates).
  (globalThis.browser || globalThis.chrome).storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.seatHist) seatHist = changes.seatHist.newValue || {};
    if (changes.myReviews) {
      myReviews = changes.myReviews.newValue || {};
      R.setMyReviews(myReviews);
      renderReviewsCount();
      if ($("reviewsDlg").open) renderReviews();
    }
    if (changes.scan) {
      const was = changes.scan.oldValue && changes.scan.oldValue.running;
      renderScan(changes.scan.newValue);
      if (was && changes.scan.newValue && !changes.scan.newValue.running) toast("Scan finished. Press Build timetable to use the live seats.");
    }
    if (changes.seats || changes.liveCourses) {
      if (changes.seats) seats = changes.seats.newValue || {};
      if (changes.liveCourses) liveCourses = changes.liveCourses.newValue || {};
      if (mergeLive()) toast(`VTOP shows teachers or classes that aren't in the PDF. They're added and tagged NEW.`);
      renderCourses();
      renderOptions();
      renderPicks();
    }
    if (!changes.plan || !changes.plan.newValue) return;
    if (changes.plan.newValue.updatedAt === plan.updatedAt) return;
    plan = changes.plan.newValue;
    plan.settings = { ...F.DEFAULT_SETTINGS, ...(plan.settings || {}) };
    plan.status = plan.status || {};
    R.setPref(plan.settings.teacherPref);
    renderAll();
  });

  if (!plan.courses.length) {
    const missing = seedFromProgramme();
    await save();
    if (missing.length) toast(`Loaded ${PROG.programme}. Not in the offered list: ${missing.join(", ")} — search to add the right code.`);
  }
  ui.selected = (plan.courses.find((c) => c.enabled) || plan.courses[0] || {}).code || null;
  myReviews = (await api.storage.local.get("myReviews")).myReviews || {};
  seatHist = (await api.storage.local.get("seatHist")).seatHist || {};
  R.setMyReviews(myReviews);
  renderAll();
  if (location.hash === "#settings") $("settingsBtn").click();
  else if (location.hash === "#ready") $("readyBtn").click();
  else if (location.hash === "#reviews") openReviews();
  else if (location.hash === "#guide") $("guideBtn").click();
  else if (!(await api.storage.local.get("guideSeen")).guideSeen) {
    api.storage.local.set({ guideSeen: true });
    $("guideDlg").showModal();
  }
  // For devtools and tests: the ranking and builder the buttons use.
  globalThis.FFCS_PLANNER = { rankedOptions, buildTimetable, optionScore, occupied, plan: () => plan };
})();
