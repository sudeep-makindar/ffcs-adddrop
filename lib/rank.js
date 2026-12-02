/* Teacher scores, theory halves and the live catalog, shared by the planner and the VTOP content script.
 * Reads the generated data files (FFCS_CATALOG, FFCS_RATINGS, FFCS_RATINGS_VITFAC, FFCS_NOTES) when first used. */
(function (root) {
  "use strict";
  const F = () => root.FFCS;

  /**
   * What "a good teacher" means when ranking (Settings → Teachers, or the top bar):
   *   lenient  – generous marks and DAs, chill, and NOT a topper-heavy class (relative grading: a high class average costs you)
   *   balanced – teaching, marks and attendance together (how FFCS Sniper ranked before)
   *   teaching – learn the most: lectures and teaching first
   */
  const PREFS = {
    lenient: "Lenient, not a topper class",
    balanced: "Balanced",
    teaching: "Best teaching",
  };
  let pref = "lenient";
  function setPref(p) {
    if (!PREFS[p] || p === pref) return false;
    pref = p;
    scoreCache.clear();
    return true;
  }
  /** Reviews you added in the planner's Reviews tab: { erp: { name, entries: [{ lenient, avg, avoid, people, mine, text, imgs }] } } */
  let mine = {};
  function setMyReviews(r) {
    mine = r && typeof r === "object" ? r : {};
    scoreCache.clear();
  }
  // The VTOP panel ranks with the same preference and your own reviews as the planner, without being told.
  try {
    const api = root.browser || root.chrome;
    if (api && api.storage && api.storage.local) {
      Promise.resolve(api.storage.local.get(["plan", "myReviews"])).then((got) => {
        if (got && got.myReviews) setMyReviews(got.myReviews);
        if (got && got.plan && got.plan.settings) setPref(got.plan.settings.teacherPref);
      }).catch(() => {});
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes.myReviews) setMyReviews(changes.myReviews.newValue);
        const s = changes.plan && changes.plan.newValue && changes.plan.newValue.settings;
        if (s) setPref(s.teacherPref);
      });
    }
  } catch (e) {
    /* no extension storage (tests): keep the default */
  }

  /** vitfac tags → how much they say "lenient, ordinary class" (+) or "harsh / topper class" (−), per reviewer who chose it. */
  const LENIENT_TAGS = {
    "Basically free DA marks": 1,
    "Actually wants you to pass": 0.6,
    "Chill with DA deadlines": 0.5,
    "Chill / Can Slack Off": 0.5,
    "Lets you redo assignments": 0.5,
    "Goated for FAT prep": 0,
    "Goes off syllabus": -0.2,
    "Surprise quizzes": -0.3,
    "Strict 100% attendance vibe": -0.4,
    "Biased Grader": -0.7,
    "Gatekeeps internal marks": -1,
    "Mass fails assignments": -1,
    "High Class Average": -1.2,
  };
  const LENIENT = new Set(["Basically free DA marks", "Actually wants you to pass", "Chill with DA deadlines", "Chill / Can Slack Off", "Lets you redo assignments"]);
  const HARSH = new Set(["Gatekeeps internal marks", "Mass fails assignments", "Biased Grader"]);

  /** Share of reviewers who gave each tag. Older data files only list the top tags, without counts. */
  function tagShares(b) {
    const out = {};
    if (b.tags && b.n) for (const [t, k] of Object.entries(b.tags)) out[t] = Math.min(1, k / b.n);
    else for (const t of [...(b.green || []), ...(b.red || [])]) out[t] = 0.3;
    return out;
  }

  /** WhatsApp/community note for a teacher: by ERP number, else by a name only one note has. */
  function groupNoteOf(fac, erp) {
    const N = root.FFCS_NOTES && root.FFCS_NOTES.notes;
    if (!N) return null;
    if (erp && N[erp]) return N[erp];
    const want = tokenKey(fac);
    if (!want) return null;
    const hits = Object.values(N).filter((n) => tokenKey(n.name) === want);
    return hits.length === 1 ? hits[0] : null;
  }
  function myReviewOf(fac, erp) {
    if (erp && mine[erp]) return mine[erp];
    const want = tokenKey(fac);
    return (want && Object.values(mine).find((r) => r && tokenKey(r.name) === want)) || null;
  }
  /**
   * The group's note and your own reviews, merged into one note. Every review weighs as many people as said
   * it (your own experience as two); marking and class average go by the weighted vote, and "avoid" needs
   * at least two people and at least a third of everyone who spoke.
   */
  /** Tags in your reviews that say something about marks: + lenient, − harsh (per tag, added up, then capped). */
  const REVIEW_TAGS = {
    "Free DA marks": 0.35, "Partial marking": 0.25, "Relative grading friendly": 0.3, "Gives notes / PPTs": 0.1, "Approachable": 0.1, "Extends deadlines": 0.15,
    "Surprise quizzes": -0.2, "Strict deadlines": -0.15, "Handwriting matters": -0.1, "No partial marks": -0.35, "Fails many": -0.5, "Biased grading": -0.4,
  };
  /** One review's leniency, −1 (harsh) to +1 (very lenient): the marking scale, nudged by attendance, DA, exams and tags. */
  function reviewLeniency(e) {
    let v = e.marking != null && e.marking !== "" ? Number(e.marking) / 2 : Number(e.lenient) || 0;
    const step = { easy: 0.15, relaxed: 0.15, normal: 0, hard: -0.15, strict: -0.15 };
    v += (step[e.attendance] || 0) + (step[e.da] || 0) * 1.3 + (step[e.exams] || 0);
    for (const t of e.tags || []) v += REVIEW_TAGS[t] || 0;
    return Math.max(-1, Math.min(1, v));
  }

  function noteOf(fac, erp) {
    const g = groupNoteOf(fac, erp);
    const my = myReviewOf(fac, erp);
    const entries = (my && Array.isArray(my.entries) ? my.entries : []).filter(Boolean);
    if (!entries.length) return g;
    const votes = [];
    if (g) votes.push({ w: g.people == null ? 2 : g.people, len: g.lenient || 0, avg: g.avg || null, avoid: !!g.avoid, teach: null });
    for (const e of entries) votes.push({ w: e.mine ? 2 : Math.max(1, Number(e.people) || 1), len: reviewLeniency(e), avg: e.avg === "topper" ? "high" : e.avg || null, avoid: !!e.avoid, teach: Number(e.teach) || null });
    const people = votes.reduce((x, v) => x + v.w, 0);
    const len = votes.reduce((x, v) => x + v.w * v.len, 0) / people;
    const avgW = { high: 0, mid: 0, low: 0 };
    for (const v of votes) if (avgW[v.avg] != null) avgW[v.avg] += v.w;
    const low = avgW.mid + avgW.low;
    const avoidW = votes.reduce((x, v) => x + (v.avoid ? v.w : 0), 0);
    const tv = votes.filter((v) => v.teach);
    const teach = tv.length ? tv.reduce((x, v) => x + v.w * v.teach, 0) / tv.reduce((x, v) => x + v.w, 0) : null;
    const shorten = (t) => { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > 220 ? t.slice(0, 217) + "…" : t; };
    return {
      name: (g && g.name) || my.name || fac,
      lenient: len >= 0.34 ? 1 : len <= -0.34 ? -1 : 0,
      lenScore: Math.max(-1, Math.min(1, len)),
      teach,
      avg: avgW.high > low ? "high" : low > avgW.high ? (avgW.mid >= avgW.low ? "mid" : "low") : avgW.high ? "high" : null,
      avoid: avoidW >= 2 && avoidW * 3 >= people,
      people,
      mine: entries.length,
      says: [...(g ? g.says : []), ...entries.map((e) => `${e.mine ? "You had them" : `You added${(Number(e.people) || 1) > 1 ? ` (${e.people} people)` : ""}`}: ${shorten(e.text) || (e.imgs && e.imgs.length ? "screenshot" : "(no text)")}`)],
    };
  }

  const tokenKey = (name) =>
    String(name || "").toUpperCase().replace(/\s+-\s+[A-Z&.\s]{2,12}$/, "").replace(/^(DR|PROF|MR|MRS|MS)\.?\s*/, "").split(/[^A-Z]+/).filter(Boolean).sort().join(" ");

  /** name → [entries]; several faculty can share a name, so lookups may narrow by course. */
  function indexBy(rows, make) {
    const byKey = new Map();
    const byTokens = new Map();
    for (const row of rows) {
      const r = make(row);
      for (const [map, k] of [[byKey, F().nameKey(r.name)], [byTokens, tokenKey(r.name)]]) (map.get(k) || map.set(k, []).get(k)).push(r);
    }
    return { byKey, byTokens };
  }

  let idx = null;
  function indexes() {
    if (idx) return idx;
    const RATINGS = root.FFCS_RATINGS || null; // VITRATE
    const VITFAC = root.FFCS_RATINGS_VITFAC || null; // vitfac.pages.dev (also what amazecc.com shows)
    idx = {
      vitrate: indexBy(RATINGS ? RATINGS.profs : [], ([name, desig, n, marks, att, teach, research]) => ({ name, desig, n, marks, att, teach, research })),
      vitfac: indexBy(VITFAC ? VITFAC.profs : [], ([name, dept, courses, wPct, n, wins, losses, lecture, da, vibe, green, red, erp, tags]) => ({ name, dept, courses, wPct, n, wins, losses, lecture, da, vibe, green, red, erp, tags })),
    };
    // vitfac knows each teacher's employee number: an exact match, whatever the spelling of the name.
    idx.vitfacErp = new Map();
    for (const list of idx.vitfac.byKey.values()) for (const r of list) if (r.erp) idx.vitfacErp.set(String(r.erp), r);
    return idx;
  }

  function lookup(ix, name, code) {
    const list = ix.byKey.get(F().nameKey(name)) || ix.byTokens.get(tokenKey(name)) || [];
    if (list.length <= 1) return list[0] || null;
    const teaching = code ? list.filter((r) => r.courses && r.courses.includes(code)) : [];
    return teaching.length === 1 ? teaching[0] : null; // same name, can't tell who: don't guess
  }

  const avg = (vals) => {
    const v = vals.filter((x) => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const scoreCache = new Map();
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /** One source's 1-5 value for a teacher under the current preference. */
  function vitrateValue(a) {
    const w = pref === "lenient" ? [[a.marks, 0.55], [a.att, 0.3], [a.teach, 0.15]]
      : pref === "teaching" ? [[a.teach, 0.7], [a.marks, 0.2], [a.att, 0.1]]
      : [[a.teach, 0.4], [a.marks, 0.35], [a.att, 0.25]];
    const got = w.filter(([v]) => v != null);
    return got.length ? got.reduce((x, [v, k]) => x + v * k, 0) / got.reduce((x, [, k]) => x + k, 0) : null;
  }
  function vitfacValue(b) {
    const win = b.wPct == null ? null : 1 + (4 * b.wPct) / 100; // 0% → 1★, 100% → 5★
    if (pref === "balanced") {
      const m = avg([b.lecture, b.da, b.vibe]);
      return win == null ? m : m == null ? win : 0.6 * win + 0.4 * m;
    }
    const w = pref === "lenient" ? [[b.da, 0.4], [b.vibe, 0.25], [win, 0.2], [b.lecture, 0.15]] : [[b.lecture, 0.55], [win, 0.25], [b.vibe, 0.1], [b.da, 0.1]];
    const got = w.filter(([v]) => v != null);
    if (!got.length) return null;
    let v = got.reduce((x, [x1, k]) => x + x1 * k, 0) / got.reduce((x, [, k]) => x + k, 0);
    if (pref === "lenient") {
      const shares = tagShares(b);
      const t = Object.entries(shares).reduce((x, [tag, sh]) => x + (LENIENT_TAGS[tag] || 0) * sh, 0);
      v += clamp(t * 0.8, -1.2, 1);
    }
    return clamp(v, 1, 5);
  }
  /** Did enough different people say it? One person's word counts half (people troll, or hold a grudge). */
  const backed = (note) => !note || note.people == null || note.people >= 2;
  /** How much a community note moves the score (it's recent and specific, so it counts for a lot). */
  function noteShift(note) {
    if (!note) return 0;
    return backed(note) ? noteDelta(note) : noteDelta({ ...note, avoid: false }) * 0.5 - (note.avoid ? 0.3 : 0);
  }
  function noteDelta(note) {
    let d = 0;
    const len = note.lenScore != null ? note.lenScore : note.lenient || 0;
    const teach = note.teach ? note.teach - 3 : 0; // your reviews' teaching stars, around the middle
    if (pref === "lenient") {
      d += len * 0.5 + teach * 0.05;
      if (note.avg === "high") d -= 0.6;
      else if (note.avg === "mid" || note.avg === "low") d += 0.2;
    } else if (pref === "teaching") {
      d += len * 0.15 + teach * 0.3;
    } else {
      d += len * 0.2 + teach * 0.15;
    }
    if (note.avoid) d -= 1;
    return d;
  }

  /**
   * One 1-5 score from both sources, weighted by how many reviews each has, then pulled toward a
   * neutral 3 by two "ghost" reviews so a single 5-star doesn't beat twenty solid 4s, then moved by
   * what students said in the group (data/notes.js). Teachers nobody reviewed sit at 3: above badly
   * rated ones, below well rated ones. How the sources are read depends on the preference (setPref).
   */
  function scoreOf(fac, code, erp) {
    const key = `${fac}|${code || ""}|${erp || ""}`;
    if (scoreCache.has(key)) return scoreCache.get(key);
    const clean = String(fac || "").replace(/\s+-\s+[A-Z&.\s]{2,12}$/, "");
    const ix = indexes();
    const a = lookup(ix.vitrate, clean, code);
    const b = (erp && /^\d+$/.test(String(erp)) && ix.vitfacErp.get(String(erp))) || lookup(ix.vitfac, clean, code);
    const note = noteOf(clean, erp);
    const parts = [];
    if (a && a.n > 0) {
      const v = vitrateValue(a);
      if (v != null) parts.push([v, a.n]);
    }
    if (b && b.n > 0) {
      const v = vitfacValue(b);
      if (v != null) parts.push([v, b.n]);
    }
    const n = parts.reduce((x, [, k]) => x + k, 0);
    const raw = n ? parts.reduce((x, [v, k]) => x + v * k, 0) / n : null;
    const base = n ? (raw * n + 3 * 2) / (n + 2) : 3;
    let adj = clamp(base + noteShift(note), 1, 5);
    const shares = b && b.n ? tagShares(b) : {};
    const sum = (set) => Object.entries(shares).reduce((x, [t, k]) => x + (set.has(t) ? k : 0), 0);
    const flags = {
      // vitfac reviewers or the group say the class average runs high (topper-heavy)
      // (two or more people in the group saying the average is mid outweighs the vitfac tag)
      highAvg: (note && note.avg === "high") || (b && b.n >= 3 && (shares["High Class Average"] || 0) >= 0.2
        && !(note && note.avg === "mid" && backed(note))),
      lenient: (note && note.lenient > 0) || (b && b.n >= 3 && sum(LENIENT) >= 0.9 && sum(HARSH) < 0.35),
      harsh: (note && note.lenient < 0) || (b && b.n >= 3 && sum(HARSH) >= 0.6),
      // "avoid" needs two or more people; one person saying it only shows as a warning (oneSays)
      avoid: !!(note && note.avoid && backed(note)),
      oneSays: !!(note && !backed(note)),
    };
    // Lenient: a topper-heavy class costs you under relative grading, so every high-average teacher ranks
    // below every average or chill one (below unreviewed teachers too, who sit at 3), however well rated.
    // Strict markers aren't chill either, so they don't get to sit above them.
    if (pref === "lenient" && flags.highAvg) adj = clamp(Math.min(adj - 0.8, 2.9), 1, 5);
    else if (pref === "lenient" && flags.harsh) adj = Math.min(adj, 2.85);
    const tier = !n && !note ? "unknown" : adj >= 3.6 ? "good" : adj <= 2.6 ? "bad" : "ok";
    const out = { a, b, n, raw, adj, tier, note, flags, pref };
    scoreCache.set(key, out);
    return out;
  }

  /** How good an option (or plan choice) is: average of its theory and lab teachers. */
  function optionScore(o) {
    const main = o.theory || o.lab;
    const code = main.code || o.code;
    const a = scoreOf(main.faculty, code, main.erp).adj;
    if (o.theory && o.lab && F().nameKey(o.lab.faculty) !== F().nameKey(o.theory.faculty)) return (a + scoreOf(o.lab.faculty, code, o.lab.erp).adj) / 2;
    return a;
  }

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

  root.FFCS_RANK = { PREFS, LENIENT_TAGS, REVIEW_TAGS, reviewLeniency, setPref, setMyReviews, myReviews: () => mine, groupNoteOf, pref: () => pref, noteOf, tokenKey, lookup, indexes, scoreOf, optionScore, halfOf, offHalf, liveCatalog };
})(typeof globalThis !== "undefined" ? globalThis : this);
