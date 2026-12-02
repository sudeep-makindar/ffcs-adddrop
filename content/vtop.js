/* FFCS Sniper — VTOP content script.
 *
 * VTOP loads every screen with AJAX into the same shell, so instead of hard-coding
 * page URLs this watches the DOM and classifies what is on screen:
 *   - course page: rows with a radio/checkbox/button plus a slot and a faculty name
 *   - course list: rows that mention a course code from your plan and have a button
 *   - closed: a "registration not open yet" style message
 */
(() => {
  "use strict";
  if (window.__ffcsSniper) return;
  window.__ffcsSniper = true;

  const F = globalThis.FFCS;
  const R = () => globalThis.FFCS_RANK || null; // ratings + theory halves (lib/rank.js)
  const api = globalThis.browser || globalThis.chrome;

  /*
   * When the extension is reloaded or updated, this copy of the script keeps running in the page but
   * is cut off from the extension ("Extension context invalidated"). Every extension call goes through
   * these wrappers, and the first sign of it shuts this copy down cleanly (see retire()).
   */
  let dead = false;
  function alive() {
    if (dead) return false;
    try {
      return !!(api.runtime && api.runtime.id);
    } catch (_) {
      return false;
    }
  }
  const invalidated = (e) => /context invalidated|Extension context/i.test(String((e && e.message) || e));
  function guard(fn) {
    if (!alive()) return retire();
    try {
      const r = fn();
      if (r && typeof r.catch === "function") r.catch((e) => (invalidated(e) ? retire() : undefined));
      return r;
    } catch (e) {
      if (invalidated(e)) return retire();
      throw e;
    }
  }
  const store = (obj) => guard(() => api.storage.local.set(obj));
  const send = (msg) => guard(() => api.runtime.sendMessage(msg));

  // "B1+TB1", "L29+L30", "A1+TA1+TAA1", PG style "N2+R3+U4", single "D1", "NIL"
  const SLOT_RE = /\b(?:NIL|[A-Z]{1,4}\d{0,2}(?:\s*\+\s*[A-Z]{1,4}\d{0,2})+|[A-G]\d|S\d{1,2})\b/g;
  const CLASS_ID_RE = /\b[A-Z]{2}\d{13}\b/g;
  const CODE_RE = /\b[A-Z]{3,5}\d{3}[A-Z]?\b/g;
  const SUBMIT_RE = /^\s*(register|submit|save|confirm|proceed|add\s+course|register\s+course)\b/i;
  const SUCCESS_RE = /(success|registered\s+successfully|has\s+been\s+registered|registration\s+(is\s+)?(done|completed?))/i;
  const FAIL_RE = /(clash|full|no\s+seats?|seats?\s+(not\s+)?(are\s+)?(not\s+)?available|exceed|not\s+allowed|already|failed|unable|invalid|not\s+valid|error|limit)/i;
  const CLASS_REQ_RE = /(?:^|[?&])(classId|erpId|classnbr)=/i;
  // Requests that change something on the server. Never learned, stored or replayed.
  const MUTATING_RE = /(registercourse|register(?!.*option)[a-z]*$|drop|delete|remove|withdraw|save|update|modify|insert|swap|confirm|submit|logout|signout|login|captcha|checkregistration)/i;
  /** A read-only request we may replay: not mutating, not tied to one class. */
  const safeRequest = (r) => {
    const path = (() => {
      try {
        return new URL(r.url, location.href).pathname.split("/").pop() || "";
      } catch (_) {
        return String(r.url || "");
      }
    })();
    return !MUTATING_RE.test(path) && !CLASS_REQ_RE.test(r.body || "") && !CLASS_REQ_RE.test(r.url || "");
  };
  /** A request that lists courses (picks a category or turns a page), the only kind used to switch category. */
  const listRequest = (r) => safeRequest(r) && /(?:^|&)(registrationOption|pageSize|pageNo|page)=/.test(r.body || "");
  const DROP_RE = /^\s*(drop|delete|remove|withdraw|de-?register)\b/i;
  const DROPPED_RE = /\b(dropped|deleted|removed|withdrawn|de-?registered)\b/i;
  const ALREADY_RE = /already\s+(been\s+)?(registered|taken|enrolled|added)/i;
  const LOGIN_RE = /(name\s*=\s*["']?(uname|username|password|passwd|captchaStr)\b|session\s+(has\s+)?(expired|timed?\s*out)|please\s+(re-?)?log\s*in|vtopLogin)/i;
  const CLOSED_RE = /(registration\s+(is\s+)?(not\s+(yet\s+)?(open|opened|started|available|enabled)|closed|yet\s+to\s+(open|start))|will\s+(be\s+)?(open|start)(ed)?\s+(on|at|from)|not\s+opened\s+yet|time\s+(has\s+)?not\s+(yet\s+)?started)/i;

  let plan = null;
  let S = { ...F.DEFAULT_SETTINGS };
  const st = {
    page: "idle",
    course: null,
    candidates: [],
    picks: [],
    chosen: null,
    note: "",
    log: [],
    lastSubmitAt: 0,
    lastAdvanceAt: 0,
    lastModalAt: 0,
    lastHomeAt: 0,
    lastCategoryAt: 0,
    catTries: {}, // code -> category switches made looking for it
    skip: new Set(), // courses not offered anywhere this session
    noneLeft: {}, // code -> when its page last showed none of your picks open (the seat watch takes over)
    deferred: {}, // code -> when it last ran into trouble: other courses go first, this one comes round again at the end
    tried: {}, // code -> Map(choice id -> when VTOP rejected it)
    awaitingResult: null, // { code, choiceId, at }
    retryAt: 0,
    collapsed: false,
    grab: null, // seat watch: { code, rank, stage: "drop" | "add", held, at }
    scanning: null, // { total, done, found, phase }
    scanHits: [],
    bootAt: Date.now(),
    halfWarned: new Set(), // courses already alerted about for being registered in the wrong half
    watch: { keys: {}, bad: {}, probes: {}, catList: null, sessionCat: "", peekAt: {}, peekNote: {}, builtFailed: {}, builtOff: false, regOptions: null, rr: 0, lastAt: 0, fails: 0, backoffUntil: 0, paused: "", inflight: false, info: {}, cool: {}, learnAt: {}, blindAt: {}, misses: {}, checks: 0, cycleStart: 0, cycleMs: 0 },
  };

  /* ------------------------------------------------------------ utils */

  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  /** Row text with cell boundaries kept (textContent would glue "BACSE203" onto the title). */
  const textOf = (el) => clean(el.tagName === "TR" ? Array.from(el.cells, (c) => c.innerText || c.textContent).join(" | ") : el.innerText || el.textContent);
  const isOurs = (el) => !!(el && el.closest && el.closest("#ffcs-sniper-host, .ffcs-badge"));

  function visible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }

  function log(msg, kind = "info") {
    const t = new Date();
    st.log.unshift({ msg, kind, t: `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}` });
    st.log.length = Math.min(st.log.length, 80);
    render();
  }

  let audio;
  function beep(kind) {
    if (!S.sound) return;
    try {
      audio = audio || new AudioContext();
      const tones = kind === "ok" ? [660, 880, 1320] : kind === "bad" ? [440, 260] : [740];
      tones.forEach((f, i) => {
        const o = audio.createOscillator();
        const g = audio.createGain();
        o.frequency.value = f;
        o.type = "sine";
        g.gain.setValueAtTime(0.0001, audio.currentTime + i * 0.12);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.3 * (Number(S.soundVolume) / 100)), audio.currentTime + i * 0.12 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + i * 0.12 + 0.11);
        o.connect(g).connect(audio.destination);
        o.start(audio.currentTime + i * 0.12);
        o.stop(audio.currentTime + i * 0.12 + 0.12);
      });
    } catch (_) {
      /* audio is a nicety */
    }
  }

  function realClick(el) {
    el.scrollIntoView({ block: "center", behavior: "instant" });
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  }

  /** Header map of a table, accounting for colspans and multi-row headers. */
  function headerOf(table) {
    const rows = Array.from(table.rows).slice(0, 4);
    for (let i = 0; i < rows.length; i++) {
      const cells = expand(rows[i]).map((c) => clean(c.textContent).toLowerCase());
      const at = (re) => cells.findIndex((t) => re.test(t));
      const slot = at(/slot/);
      const fac = at(/faculty|employee|professor|staff|teacher|instructor/);
      if (slot >= 0 && fac >= 0) {
        return {
          row: i,
          slot,
          fac,
          // "Available seats" beats a bare "Capacity"/"Total seats" column.
          seats: [at(/avail|vacan|remain|balance|free/), at(/seat/)].find((i) => i >= 0) ?? -1,
          venue: at(/venue|room/),
          type: at(/type|component|nature/),
        };
      }
    }
    return null;
  }

  function expand(tr) {
    const out = [];
    for (const c of tr.cells) for (let k = 0; k < (c.colSpan || 1); k++) out.push(c);
    return out;
  }

  function slotsIn(text) {
    return Array.from(String(text).toUpperCase().matchAll(SLOT_RE), (m) => F.normSlot(m[0]));
  }

  /* ------------------------------------------------------------ scanning */

  /** "Modify Slot/Delete - Registered Course(s)": a table of what you hold (Status / Modify / Delete columns). */
  /** View / Modify, even when you hold nothing (the table has its headers but no rows). */
  const registeredPage = () => Array.from(document.querySelectorAll("table")).some((t) => !isOurs(t) && isRegisteredTable(t));

  function isRegisteredTable(table) {
    const heads = Array.from(table.querySelectorAll("th"), (th) => clean(th.textContent).toLowerCase());
    return heads.some((h) => /^status$/.test(h)) && heads.some((h) => /^(modify|delete|drop)$/.test(h));
  }

  /** Your registrations from that table: code -> { ids, slots, fac }. */
  function readRegistered(scope = document) {
    const out = {};
    for (const table of scope.querySelectorAll("table")) {
      if (isOurs(table) || !isRegisteredTable(table)) continue;
      for (const tr of table.querySelectorAll("tr")) {
        const t = textOf(tr);
        const code = (/^\s*([A-Z]{3,5}\d{3}[A-Z]?)\b/.exec(t) || [])[1];
        if (!code || !/registered/i.test(t)) continue;
        const r = (out[code] = out[code] || { ids: [], slots: [], fac: "" });
        r.ids.push(...(t.match(CLASS_ID_RE) || []));
        r.slots.push(...slotsIn(t.replace(/\b[A-Z]{3,5}\d{3}[A-Z]?\b/g, " ")));
        const fac = Array.from(tr.cells, (c) => clean(c.innerText || c.textContent)).find((x) => /^[A-Z][A-Z .()]+\s+-\s+\w+$/.test(x));
        if (fac && !r.fac) r.fac = fac.replace(/\s+-\s+\w+$/, "");
      }
    }
    return out;
  }

  /** Bring the plan in line with what VTOP says you hold (including courses you registered yourself). */
  async function syncRegistered(reg) {
    if (!plan) return;
    st.regCodes = Object.keys(reg); // every course VTOP says you hold, planned or not (for the credit count)
    if (!st.regCodes.length) {
      st.syncedAt = Date.now(); // an empty View / Modify: you hold nothing yet
      return;
    }
    let changed = 0;
    for (const course of plan.courses) {
      const r = reg[course.code];
      const s = plan.status[course.code];
      if (r) {
        const choice =
          course.choices.find((c) => [c.theory, c.lab].filter(Boolean).every((p) => r.ids.includes(p.classId))) ||
          course.choices.find((c) => c.theory && r.ids.includes(c.theory.classId)) ||
          course.choices.find((c) => c.theory && r.slots.some((s) => F.sameSlot(s, c.theory.slot)) && F.facultyMatches(c.theory.faculty, r.fac));
        const choiceId = choice ? choice.id : "other";
        const thSlot = r.slots.find((x) => !F.isLabSlot(x));
        if (thSlot) warnHalf(course.code, thSlot, "on View / Modify");
        if (!s || s.state !== "registered" || s.choiceId !== choiceId) {
          plan.status[course.code] = { state: "registered", choiceId, at: Date.now(), msg: `on View / Modify: ${r.fac} ${r.slots.join("+")}` };
          changed++;
        }
      } else if (s && s.state === "registered" && course.enabled) {
        delete plan.status[course.code]; // not on VTOP's list any more: you don't hold it
        changed++;
      }
    }
    st.syncedAt = Date.now();
    if (changed) {
      log(`Synced ${changed} course${changed > 1 ? "s" : ""} from View / Modify`, "ok");
      Object.keys(reg).forEach((code) => delete W.bad[code]);
      await guard(() => F.savePlan(plan));
    }
  }

  /** Open View / Modify once per page load to read what you hold, then come back (see scan()). */
  function syncFromViewModify() {
    if (st.syncedAt || st.syncTried) return false;
    const view = Array.from(document.querySelectorAll("[onclick], a, button")).find(
      (b) => !isOurs(b) && visible(b) && b.children.length <= 2 && /^view\s*\/\s*modify$/i.test(clean(b.textContent))
    );
    st.syncTried = true;
    if (!view) return false;
    st.syncGoHome = true;
    log("Checking what you already hold (View / Modify)", "info");
    view.click();
    return true;
  }

  /** Every selectable class row on screen. */
  function collectCandidates(scope = document) {
    const out = [];
    const seen = new Set();
    const controls = scope.querySelectorAll(
      'input[type=radio], input[type=checkbox], button, input[type=button], input[type=submit], a.btn, a[onclick]'
    );
    for (const ctl of controls) {
      if (isOurs(ctl)) continue;
      if (ctl.closest("table") && isRegisteredTable(ctl.closest("table"))) continue;
      const isInput = ctl.matches("input[type=radio], input[type=checkbox]");
      if (!isInput && !/select|choose|register|add|pick/i.test(clean(ctl.textContent || ctl.value))) continue;
      const row = ctl.closest("tr") || ctl.closest("label, li, .card, .list-group-item, .row");
      if (!row || seen.has(row) || isOurs(row)) continue;
      const table = row.closest("table");
      const head = table ? headerOf(table) : null;
      const cells = row.tagName === "TR" ? expand(row) : [];
      const cellText = (idx) => (idx >= 0 && cells[idx] ? clean(cells[idx].innerText || cells[idx].textContent) : "");
      const text = textOf(row);
      const slotText = head ? cellText(head.slot) : text;
      const slots = slotsIn(slotText);
      if (!slots.length) continue;
      seen.add(row);
      // No "seats" column in the header (VTOP puts "Available" on a second header row): the last cell holds it.
      const seatsText = head ? (head.seats >= 0 ? cellText(head.seats) : seatCell(cells)) : "";
      let seats = null;
      // The first number is the seats left ("5", "5 / 60", "Available: 5"); gluing all digits would read "5 / 60" as 560.
      if (seatsText && /\d/.test(seatsText)) seats = Number((/-?\d+/.exec(seatsText) || [0])[0]);
      else {
        const m = /(\d+)\s*(?:seats?|available)/i.exec(text);
        if (m) seats = Number(m[1]);
      }
      const full = ctl.disabled || (seats !== null && seats <= 0) || /\b(full|closed|no\s+seats?)\b/i.test(seatsText || "");
      out.push({
        row,
        ctl,
        isInput,
        table,
        text,
        slots,
        lab: slots.some(F.isLabSlot),
        faculty: head ? cellText(head.fac) : text,
        facOk: !!head, // faculty came from a real "Faculty" column, not the whole row
        // Class ids often sit only in the radio's value / onclick, not in the visible text.
        classIds: [...new Set([...(text.match(CLASS_ID_RE) || []), ...(`${ctl.value || ""} ${ctl.getAttribute("onclick") || ""} ${ctl.id || ""}`.match(CLASS_ID_RE) || [])])],
        seats,
        full,
      });
    }
    // Rows with no radio at all: VTOP shows full classes as plain text ("Full"), with nothing to select.
    for (const table of scope.querySelectorAll("table")) {
      if (isOurs(table) || isRegisteredTable(table)) continue;
      const head = headerOf(table);
      if (!head) continue;
      for (const row of Array.from(table.rows).slice(head.row + 1)) {
        if (seen.has(row) || row.querySelector("input[type=radio], input[type=checkbox]")) continue;
        const cells = expand(row);
        const cellText = (idx) => (idx >= 0 && cells[idx] ? clean(cells[idx].innerText || cells[idx].textContent) : "");
        const slots = slotsIn(cellText(head.slot));
        const faculty = cellText(head.fac);
        if (!slots.length || !faculty || cells.length < 3) continue;
        seen.add(row);
        const text = textOf(row);
        const seatsText = head.seats >= 0 ? cellText(head.seats) : seatCell(cells);
        // Only a row VTOP itself marks "Full" (or 0) is a full class. Anything else without a radio is a
        // different kind of table (registered courses, a timetable): not evidence of anything.
        if (!/^(full|0|closed|nil)$/i.test(seatsText)) {
          seen.add(row);
          continue;
        }
        out.push({
          row, ctl: null, isInput: false, table, text, slots, lab: slots.some(F.isLabSlot), faculty, facOk: true,
          classIds: text.match(CLASS_ID_RE) || [], seats: 0, full: true,
        });
      }
    }
    return out;
  }

  /** "22" or "Full" from the row's last cell, when it is short enough to be a count. */
  function seatCell(cells) {
    const last = cells.length ? clean(cells[cells.length - 1].innerText || cells[cells.length - 1].textContent) : "";
    return /^(\d{1,4}|full|closed|nil)$/i.test(last) ? last : "";
  }

  function matchPart(part, cand) {
    if (!part) return false;
    if (!cand.slots.some((s) => F.sameSlot(s, part.slot))) return false;
    return F.facultyMatches(part.faculty, cand.faculty);
  }

  /**
   * The row for one part of a pick: the exact class id if it's on the page; otherwise the same teacher in the
   * same slot (another section, e.g. a different venue: same teacher, same timetable), preferring one with seats.
   */
  function findPart(part, rows) {
    const exact = part.classId && rows.find((c) => c.classIds.includes(part.classId));
    if (exact && !exact.full) return exact;
    const same = rows.filter((c) => matchPart(part, c));
    return same.find((c) => !c.full) || exact || same[0] || null;
  }

  /** "Evening only" / "Morning only": a theory class in the other half is never taken. */
  const halfRule = () => !!(S.theoryStrict && S.theoryTime && S.theoryTime !== "any" && R());
  const otherHalf = () => (S.theoryTime === "evening" ? "morning" : "evening");
  const slotOffHalf = (slot) => halfRule() && !!slot && !F.isLabSlot(slot) && R().offHalf({ theory: { slot } }, S.theoryTime) === 1;
  // A course you marked "any time of day" in the planner (its picks carry anyHalf) is exempt; nothing else is.
  const choiceOffHalf = (choice) => !!(choice && !choice.anyHalf && choice.theory && slotOffHalf(choice.theory.slot));

  /** Registered (by the sniper, by you, or found on View / Modify) in the wrong half: say so at once. */
  function warnHalf(code, slot, how) {
    if (!slotOffHalf(slot) || st.halfWarned.has(code) || (plan && plan.courses.some((c) => c.code === code && c.anyHalf))) return;
    st.halfWarned.add(code);
    log(`${code}: registered with ${otherHalf()} theory ${slot} (${how}) — you asked for ${S.theoryTime} only${rescueNeeded() || how === "to reach minimum credits" ? ", taken to reach your minimum credits" : ""}`, "bad");
    beep("bad");
    notify(`${code}: ${otherHalf()} theory!`, `It is registered in ${slot}, but Theory time is set to ${S.theoryTime} only. Change it on View / Modify.`, "Session");
  }

  /** For each ranked choice, which rows on screen fulfil its theory and lab parts. */
  function evaluate(course, cands) {
    const theoryRows = cands.filter((c) => !c.lab);
    const labRows = cands.filter((c) => c.lab);
    const tried = st.tried[course.code] || new Map();
    // A rejected class gets another go after a while: the rejection may have been a moment's full class, or a
    // pop-up that wasn't about this class at all. Never blacklisted for the whole session.
    const ttl = blindMs();
    const rejected = (id) => tried.has(id) && Date.now() - tried.get(id) < ttl;
    // VTOP often lists labs only after a theory is picked, and then only that teacher's labs. So the labs on
    // screen belong to the selected theory: a pick's lab is "not listed" only when its own theory is the selected one.
    const picked = theoryRows.find((c) => c.ctl && c.ctl.checked) || null;
    return course.choices.map((choice, i) => {
      const th = choice.theory ? findPart(choice.theory, theoryRows) : null;
      const lb = choice.lab ? findPart(choice.lab, labRows) : null;
      const labsShownForThis = !choice.theory || !picked || picked === th;
      let state;
      if (choiceOffHalf(choice)) state = "off-half"; // never the other half, not even for minimum credits
      else if (rejected(choice.id)) state = "rejected";
      else if ((th && th.full) || (lb && lb.full)) state = "full";
      else if (choice.theory && !th) state = "missing";
      else if (choice.lab && !lb && labRows.length > 0 && labsShownForThis && (picked || !choice.theory)) state = "missing";
      else if (choice.lab && !lb) state = "pending-lab"; // its labs show up once its theory is picked
      else state = "ok";
      return { rank: i + 1, choice, th, lb, state };
    });
  }

  function detectCourse(cands, pageText = document.body ? document.body.innerText.toUpperCase() : "") {
    if (!plan) return null;
    let best = null;
    let bestScore = 0;
    const enabled = plan.courses.filter((c) => c.enabled);
    // A page naming several planned courses is a list, so the code alone proves nothing.
    const single = enabled.filter((c) => pageText.includes(c.code)).length === 1;
    for (const course of enabled) {
      let score = 0;
      for (const ev of evaluate(course, cands)) score += (ev.th ? 2 : 0) + (ev.lb ? 2 : 0);
      if (single && pageText.includes(course.code)) score += 3;
      if (score > bestScore) {
        best = course;
        bestScore = score;
      }
    }
    return bestScore >= 3 ? best : null;
  }

  function listRows() {
    if (!plan) return [];
    const codes = new Set(plan.courses.filter((c) => c.enabled).map((c) => c.code));
    const rows = [];
    for (const tr of document.querySelectorAll("tr")) {
      if (isOurs(tr)) continue;
      const found = (textOf(tr).toUpperCase().match(CODE_RE) || []).find((c) => codes.has(c));
      if (!found) continue;
      const btns = Array.from(tr.querySelectorAll("button, input[type=button], input[type=submit], a")).filter((b) => !isOurs(b) && visible(b));
      // A registered course's row may carry a Drop button too; never open a course with it.
      const btn = btns.find((b) => !DROP_RE.test(clean(b.textContent || b.value))) || null;
      const drop = btns.find((b) => DROP_RE.test(clean(b.textContent || b.value || b.title))) || null;
      // A course you've registered shows "Registered" and no button: still part of the list.
      const done = !btn && !drop && /\bregistered\b/i.test(textOf(tr));
      if (btn || drop || done) rows.push({ code: found, row: tr, btn, drop });
      st.watch.keys[found] = rowKeys(tr);
    }
    return rows;
  }

  /** Ids a list row hands to VTOP's JS (onclick args, data-*, hidden inputs): used to reuse one course's request for another. */
  function rowKeys(tr) {
    const out = new Set();
    for (const el of tr.querySelectorAll("*")) {
      for (const a of el.attributes) {
        if (/^(onclick|href)$/i.test(a.name)) for (const m of a.value.matchAll(/'([^']{2,80})'|"([^"]{2,80})"/g)) out.add(m[1] || m[2]);
        else if (/^data-/i.test(a.name) && a.value.length >= 2 && a.value.length <= 80) out.add(a.value);
      }
      if (el.matches("input[type=hidden]") && el.value && el.value.length <= 80) out.add(el.value);
    }
    return [...out];
  }

  /* ------------------------------------------------------------ acting */

  function setAccept(on) {
    document.documentElement.dataset.ffcsAccept = on ? "1" : "0";
  }

  /** A scheduled start is set and hasn't come yet: nothing is registered, dropped or clicked before it. */
  const beforeStart = () => {
    const t = F.whenOf(S.startAt);
    return !!t && S.startDone !== S.startAt && Date.now() < t;
  };
  const autoOn = () => S.armed && S.mode === "auto" && !beforeStart();

  function findSubmit(near) {
    const btns = Array.from(document.querySelectorAll("button, input[type=submit], input[type=button], a.btn")).filter(
      (b) => !isOurs(b) && !b.disabled && visible(b) && SUBMIT_RE.test(clean(b.textContent || b.value)) &&
        !b.closest("nav, .sidebar, #sidebar, .main-sidebar, .navbar, header")
    );
    if (!btns.length) return null;
    if (!near) return btns[0];
    // prefer the button sharing the deepest common ancestor with the picked row
    const depth = (b) => {
      let n = near;
      let d = 0;
      while (n && !n.contains(b)) {
        n = n.parentElement;
        d++;
      }
      return d;
    };
    return btns.sort((a, b) => depth(a) - depth(b))[0];
  }

  function pickFallback(cands, course) {
    // Every ranked teacher is gone: keep the same timetable with any teacher who has seats.
    const wanted = course.choices.flatMap((c) => [c.theory && c.theory.slot, c.lab && c.lab.slot]).filter(Boolean);
    const th = cands.find((c) => !c.lab && !c.full && !c.slots.some(slotOffHalf) && c.slots.some((s) => wanted.some((w) => F.sameSlot(s, w))));
    const lb = cands.find((c) => c.lab && !c.full && c.slots.some((s) => wanted.some((w) => F.sameSlot(s, w))));
    return th || lb ? { rank: 0, choice: { id: "fallback" }, th, lb, state: "ok" } : null;
  }

  /** VTOP asks "Course Option: Regular / …" under the class list; pick Regular if nothing is chosen. */
  /**
   * VTOP's course page has a "course category" radio (courseCat) when one course counts in several baskets; the
   * Register request carries it, so it decides where the course is registered. Pick the one matching the category
   * this course should go under (your choice in the planner, else where VTOP listed it); VTOP's pre-checked one only
   * when nothing matches.
   */
  const CAT_MATCH = {
    PCC: [/programme\s*core|program\s*core|\bPCC?\b|discipline\s*core|\bDC\b/i, /programme|program|discipline/i],
    PEC: [/programme\s*elective|program\s*elective|\bPEC?\b|discipline\s*elective|\bDE\b/i],
    UCC: [/university\s*core|\bUCC?\b/i, /universit/i],
    UEC: [/university\s*elective|\bUEC?\b/i],
    OEC: [/open\s*elective|\bOEC?\b/i, /\bopen\b/i],
    COMP: [/compulsory|\bCOMP\b/i],
    CON: [/concentration|specialization|\bCON\b/i],
    NC: [/non\s*-?\s*credit|\bNC\b/i],
  };
  const catLabel = (doc, r) => {
    // only text that belongs to this radio: its value, its <label for>, the text right after it, and its parent's
    // text when the parent holds no other radio
    const par = r.parentElement && r.parentElement.querySelectorAll("input[type=radio]").length === 1 ? r.parentElement.textContent : "";
    const next = r.nextSibling && r.nextSibling.nodeType === 3 ? r.nextSibling.textContent : (r.nextElementSibling && !r.nextElementSibling.matches("input") ? r.nextElementSibling.textContent : "");
    return clean(`${r.getAttribute("value") || ""} ${(r.id && doc.querySelector(`label[for="${r.id}"]`) || {}).textContent || ""} ${next || ""} ${par || ""}`);
  };
  function courseCatRadio(doc, code) {
    const radios = Array.from(doc.querySelectorAll("input[type=radio][name=courseCat]"));
    const preset = radios.find((r) => r.hasAttribute("checked") || r.checked) || null;
    if (radios.length < 2) return preset || radios[0] || null;
    const want = catFor(code);
    const pats = CAT_MATCH[want] || (want ? [new RegExp(`\\b${want}\\b`, "i")] : []);
    let hit = null;
    for (const re of pats) {
      // the stricter pattern first; "programme" alone must not pick "Programme Elective" for a core course
      hit = radios.find((r) => re.test(catLabel(doc, r)) && !(want === "PCC" && /elective/i.test(catLabel(doc, r))));
      if (hit) break;
    }
    const seen = (st.catSeen = st.catSeen || {});
    const opts = radios.map((r) => catLabel(doc, r).slice(0, 40)).join(" | ");
    if (seen[code] !== opts) {
      seen[code] = opts;
      log(`${code}: VTOP offers it as ${opts} → ${hit ? `picking “${catLabel(doc, hit).slice(0, 40)}”` : `none matches “${want || "?"}”, keeping VTOP's default “${preset ? catLabel(doc, preset).slice(0, 40) : "?"}”`}`, hit ? "info" : "bad");
    }
    return hit || preset || radios[0];
  }
  function pickCourseCat(code) {
    const r = courseCatRadio(document, code);
    if (r && !r.checked && !isOurs(r)) realClick(r);
  }

  function pickCourseOption() {
    const groups = new Map();
    for (const r of document.querySelectorAll("input[type=radio]")) {
      if (isOurs(r) || !/option|cat/i.test(r.name) || /classnbr|labnbr/i.test(r.name)) continue;
      (groups.get(r.name) || groups.set(r.name, []).get(r.name)).push(r);
    }
    for (const radios of groups.values()) {
      if (radios.some((r) => r.checked)) continue;
      const label = (r) => clean((r.nextSibling && r.nextSibling.textContent) || r.parentElement.textContent);
      const pick = radios.find((r) => r.value === "RGR" || /regular/i.test(label(r))) || radios[0];
      realClick(pick);
      log(`Course option → ${label(pick) || pick.value}`, "info");
    }
  }

  function select(cand) {
    if (!cand) return false;
    if (cand.isInput) {
      if (!cand.ctl.checked) {
        realClick(cand.ctl);
        return true;
      }
      return false;
    }
    return false;
  }

  /** 1-based rank of the class you hold now; Infinity when you hold nothing or a teacher you didn't rank. */
  function heldRank(course) {
    const s = plan.status[course.code];
    if (!s || s.state !== "registered") return Infinity;
    const i = course.choices.findIndex((c) => c.id === s.choiceId);
    return i < 0 ? Infinity : i + 1;
  }
  const holds = (course) => !!(plan.status[course.code] && plan.status[course.code].state === "registered");
  /** Only ranks better than what you hold (by at least swapMinGain) are worth taking. */
  const rankLimit = (course) => (holds(course) ? heldRank(course) - (Math.max(1, Number(S.swapMinGain) || 1) - 1) : Infinity);

  /** Grid cells taken by the classes you hold in every other course. */
  function heldCells(except) {
    const out = new Set();
    for (const c of plan.courses) {
      if (c.code === except || !holds(c)) continue;
      const ch = c.choices.find((x) => x.id === plan.status[c.code].choiceId);
      if (ch) for (const cell of F.cellsOf(F.choiceSlots(ch))) out.add(String(cell));
    }
    return out;
  }
  const clashes = (course, ev) => {
    if (!S.skipClashes || !ev.choice || !ev.choice.id || ev.choice.id === "fallback") return false;
    const taken = heldCells(course.code);
    return F.cellsOf(F.choiceSlots(ev.choice)).some((cell) => taken.has(String(cell)));
  };
  /** Your registered courses whose classes overlap this pick. */
  function clashingWith(course, ev) {
    const cells = new Set(F.cellsOf(F.choiceSlots(ev.choice)).map(String));
    return plan.courses.filter((c) => {
      if (c.code === course.code || !holds(c)) return false;
      const ch = c.choices.find((x) => x.id === plan.status[c.code].choiceId);
      return ch && F.cellsOf(F.choiceSlots(ch)).some((cell) => cells.has(String(cell)));
    });
  }

  /** Best ranked pick that is open, better than what you hold, and doesn't clash. */
  const bestOpen = (course, evals, limit) =>
    evals.find((e) => e.rank < limit && (e.state === "ok" || e.state === "pending-lab") && !clashes(course, e));

  function actOnCoursePage(force) {
    const course = st.course;
    const evals = st.picks;
    const limit = force ? Infinity : rankLimit(course);
    const g = st.grab;
    let pick = bestOpen(course, evals, limit);
    if (!pick && !holds(course) && rescueNeeded() && rescueExtend(course)) return scan(); // re-read the page with the wider list
    if (!pick && S.fallbackAnySeat && !holds(course)) pick = pickFallback(st.candidates, course);
    st.chosen = pick || null;
    if (!pick) {
      if (!holds(course)) {
        st.noneLeft[course.code] = Date.now();
        defer(course.code, "none of your picks can be taken right now");
      }
      if (st.note !== "none-left") {
        st.note = "none-left";
        const blocked = evals.find((e) => e.rank < limit && (e.state === "ok" || e.state === "pending-lab") && clashes(course, e));
        if (blocked) {
          const by = clashingWith(course, blocked);
          log(`${course.code}: #${blocked.rank} is open but clashes with ${by.map((c) => c.code).join(", ") || "a class you hold"}`, "bad");
          // A ★ course losing to a lower-priority one: tell you; dropping a course is your call.
          if (course.priority && by.length && by.every((c) => !c.priority)) {
            notify(`${course.code} (priority): #${blocked.rank} is open`, `${describe(blocked)} clashes with ${by.map((c) => c.code).join(", ")}. Drop that on View / Modify to take it.`, "Open");
            beep("hit");
          }
        }
        else if (!holds(course) && evals.some((e) => e.state === "off-half") && evals.every((e) => ["off-half", "full", "missing", "rejected"].includes(e.state))) {
          log(`${course.code}: only ${otherHalf()} theory left in your picks — not taking it (${S.theoryTime} only)`, "bad");
          if (!st.halfWarned.has(`none:${course.code}`)) {
            st.halfWarned.add(`none:${course.code}`);
            notify(`${course.code}: no ${S.theoryTime} theory`, `Every pick left has ${otherHalf()} theory, and Theory time is ${S.theoryTime} only, so it's left alone. Rank an ${S.theoryTime} class or change Theory time.`, "Open");
            beep("bad");
          }
        }
        else if (holds(course)) log(`${course.code}: nothing better than your #${heldRank(course) === Infinity ? "current" : heldRank(course)} is open`, "info");
        else if (evals.some((e) => e.state === "rejected")) {
          const tried = st.tried[course.code] || new Map();
          const next = Math.min(...evals.filter((e) => e.state === "rejected").map((e) => tried.get(e.choice.id) || 0)) + blindMs();
          log(`${course.code}: VTOP refused it a moment ago — trying again in ${Math.max(1, Math.round((next - Date.now()) / 1000))}s`, "info");
          later(() => ((st.note = ""), schedule()), Math.max(0, next - Date.now()) + 50); // nothing on the page will change by itself
        } else {
          log(`${course.code}: none of your picks are available`, "bad");
          beep("bad");
        }
        if (g && g.code === course.code) {
          if (g.held) {
            notify(`${course.code}: dropped but NOT re-added`, "Every class you ranked filled up. Open VTOP and register it by hand now.", "Grab");
            beep("bad");
          }
          st.grab = null;
        }
      }
      if (watchOn() && autoOn()) goHome();
      return;
    }
    st.note = "";
    if (!((S.armed && !beforeStart()) || force)) return;
    if (!force && holds(course)) {
      if (watchOn() && autoOn()) goHome(); // the watcher swaps from the list, not from here
      return;
    }
    if (g && g.code !== course.code && watchOn() && autoOn()) return goHome();

    const picked = [];
    if (pick.th && select(pick.th)) picked.push("theory");
    if (pick.lb && select(pick.lb)) picked.push("lab");
    const changed = picked.length > 0;
    if (changed) log(`${course.code}: #${pick.rank || "fallback"} ${picked.join(" + ")} → ${describe(pick)}`, "ok");

    // Lab options usually render after the theory radio is clicked — wait for them.
    if (pick.state === "pending-lab") return;
    // Picking the theory makes VTOP reload the page with that teacher's labs: a lab picked now would be thrown away.
    if (picked.includes("theory") && pick.th && pick.th.ctl && /viewCorrespondingCourse/.test(pick.th.ctl.getAttribute("onclick") || "")) return;
    if (!(autoOn() || force)) return;

    const rowBtn = [pick.th, pick.lb].find((c) => c && c.ctl && !c.isInput);
    const target = rowBtn ? rowBtn.ctl : findSubmit((pick.th || pick.lb).row);
    if (!target) return;
    if (throttled("lastSubmitAt", 900)) return;
    st.lastSubmitAt = Date.now();
    pickCourseOption();
    pickCourseCat(course.code);
    st.awaitingResult = { code: course.code, choiceId: pick.choice.id, at: Date.now(), kind: "add", thSlot: (pick.th && pick.th.slots[0]) || (pick.choice.theory && pick.choice.theory.slot) || "" };
    log(`${course.code}: pressing “${clean(target.textContent || target.value) || "Register"}”`, "info");
    later(() => realClick(target), changed ? Math.max(0, Number(S.clickDelay) || 0) : 0);
  }

  /** True while inside the cool-down; also books a rescan for when it ends, since VTOP may not re-render. */
  function throttled(key, ms) {
    const left = st[key] + ms - Date.now();
    if (left <= 0) return false;
    clearTimeout(st[key + "Timer"]);
    st[key + "Timer"] = setTimeout(schedule, left + 50);
    st[key + "Due"] = Date.now() + left + 50; // background ticks pick this up if the tab's timers are throttled
    return true;
  }

  function describe(ev) {
    const c = ev.choice;
    if (!c || c.id === "fallback") return [ev.th && ev.th.slots[0], ev.lb && ev.lb.slots[0]].filter(Boolean).join(" / ");
    const fac = (c.theory || c.lab).faculty;
    return `${fac} · ${F.choiceSlots(c)}`;
  }

  /** Something went wrong with this course: move on to the next one and come back to it at the end. */
  function defer(code, why) {
    if (!code) return;
    if (!st.deferred[code]) log(`${code}: ${why} — moving on, back to it at the end`, "bad");
    st.deferred[code] = Date.now();
  }

  /** Every pick of this course was full a moment ago: leave it to the seat watch for now. */
  const waiting = (code) => Date.now() - (st.noneLeft[code] || 0) < 120000;

  function nextCourse() {
    if (!plan) return null;
    const open = plan.courses
      .filter((c) => c.enabled && c.choices.length && !st.skip.has(c.code) && !(plan.status[c.code] && plan.status[c.code].state === "registered"))
      // ★ priority courses first (stable: your order otherwise). A course that ran into trouble goes to the back
      // of the queue (longest-waiting first), so one stuck course never holds up the rest.
      .sort((a, b) => (st.deferred[a.code] || 0) - (st.deferred[b.code] || 0) || !!b.priority - !!a.priority);
    // Courses that still have a chance first; the all-full ones wait for the seat watch (or come round again later).
    return open.find((c) => !waiting(c.code)) || (watchOn() ? null : open[0]) || null;
  }

  function actOnList(force) {
    const g = st.grab;
    if (!force && g && autoOn()) {
      if (g.stage === "drop") return dropFor(g);

      const row = st.listRows.find((r) => r.code === g.code && r.btn);
      if (!row) {
        if (st.note !== "grab-norow") {
          st.note = "grab-norow";
          log(`${g.code}: not on this list — open the add page`, "bad");
        }
        return;
      }
      if (throttled("lastAdvanceAt", 500)) return;
      st.lastAdvanceAt = Date.now();
      log(g.why === "peek" ? `Opening ${g.code} to take the best open class` : `Opening ${g.code} for #${g.rank}`, "info");
      realClick(row.btn);
      return;
    }
    if (!force && watchOn()) return; // the watcher decides what to open
    const next = nextCourse();
    if (!next) return;
    const row = st.listRows.find((r) => r.code === next.code && r.btn);
    if (!row) return;
    if (!(force || (autoOn() && S.autoAdvance))) return;
    if (!force && throttled("lastAdvanceAt", 800)) return;
    st.lastAdvanceAt = Date.now();
    log(`Opening ${next.code} ${next.title}`, "info");
    realClick(row.btn);
  }

  /* ------------------------------------------------------------ category page */

  /** VTOP's "Course Registration Option" screen: one radio per category + Proceed. */
  function optionsPage() {
    const radios = document.querySelectorAll("input[type=radio][name=registrationOption]");
    return radios.length ? Array.from(radios) : null;
  }

  /** The course the sniper wants next: the current grab, else the first one you don't hold, else the first upgrade target. */
  function wantedCourse() {
    if (st.grab) return plan.courses.find((c) => c.code === st.grab.code) || null; // a seat just opened: go get it
    return nextCourse();
  }

  /** Auto: the course we want isn't on this category's list → back to the category page. */
  function switchCategoryIfNeeded() {
    if (!autoOn()) return false;
    const want = wantedCourse();
    if (!want || st.listRows.some((r) => r.code === want.code && r.btn)) return false;
    if (holds(want) && !st.grab) return false; // upgrades are checked in the background; no need to move
    // Direct + watch: the background rounds open and register every course themselves. Clicking Back here only
    // moves the VTOP session under a request in flight (VTOP then answers a Register with an empty page).
    if (directOn() && watchOn() && !st.grab) return false;
    const tries = (st.catTries[want.code] = (st.catTries[want.code] || 0) + 1);
    if (tries > 8) {
      if (tries === 9) log(`${want.code}: not offered in any category here, skipping it`, "bad");
      st.skip.add(want.code);
      if (st.grab && st.grab.code === want.code) st.grab = null;
      return false;
    }
    if (throttled("lastCategoryAt", 800)) return true;
    const back = Array.from(document.querySelectorAll("button, a, input[type=button]")).find(
      (b) => !isOurs(b) && visible(b) && /^(go\s+back|back|home)$/i.test(clean(b.textContent || b.value))
    );
    if (!back) return false;
    st.lastCategoryAt = Date.now();
    log(`${want.code} isn't on this list, back to categories`, "info");
    realClick(back);
    return true;
  }

  /** Auto: pick the category that course is listed under (learned from the lists), and press Proceed. */
  function pickCategory() {
    const radios = optionsPage();
    if (radios && autoOn() && st.grab && st.grab.stage === "drop") return dropFor(st.grab);
    if (!radios || !autoOn() || st.discovering || throttled("lastCategoryAt", 800)) return;
    // First, learn what you already hold (you may have registered some yourself): open View / Modify once.
    if (syncFromViewModify()) {
      st.lastCategoryAt = Date.now();
      return;
    }
    // Direct + watch: the background rounds do everything; clicking categories here would only move the session under them.
    if (directOn() && watchOn() && !st.grab) return;
    const want = wantedCourse();
    if (!want) return;
    const known = catFor(want.code);
    // Don't guess: load every category's list in the background (all at once), then go straight there.
    if (!known && W.catList && Date.now() - (st.discoveredAt || 0) > 300000) {
      discoverCategories().then(schedule);
      return;
    }
    // Known category first; otherwise walk the categories in turn until the course shows up.
    const cycle = ["PCC", "UCC", "COMP", "OEC", "CON", "NC"];
    const tries = st.catTries[want.code] || 0;
    const order = [known, cycle[tries % cycle.length], ...cycle].filter(Boolean);
    const radio = order.map((v) => radios.find((r) => r.value === v)).find(Boolean) || radios[0];
    const proceed = Array.from(document.querySelectorAll("button, input[type=button], input[type=submit]")).find(
      (b) => !isOurs(b) && visible(b) && /proceed|continue|submit/i.test(clean(b.textContent || b.value))
    );
    if (!proceed) return;
    st.lastCategoryAt = Date.now();
    if (!radio.checked) realClick(radio);
    log(`Category → ${clean(radio.parentElement.textContent) || radio.value} (for ${want.code})`, "info");
    later(() => realClick(proceed), 60);
  }

  /* ------------------------------------------------------------ results */

  async function recordResult(msg, source) {
    const a = st.awaitingResult;
    const text = clean(msg);
    if (!text) return;
    const ok = SUCCESS_RE.test(text) && !/unsuccess|not\s+success/i.test(text);
    const bad = !ok && FAIL_RE.test(text);
    if (!ok && !bad) return;
    const code = (a && a.code) || (st.course && st.course.code);
    log(`${source}: ${text.slice(0, 140)}`, ok ? "ok" : "bad");
    if (!code || !a || Date.now() - a.at > 30000) return;
    st.awaitingResult = null;
    const g = st.grab && st.grab.code === code ? st.grab : null;
    const course = plan.courses.find((c) => c.code === code);
    if (ok) delete st.deferred[code];
    else if (a.kind === "add") defer(code, `VTOP said “${text.slice(0, 60)}”`);
    if (a.kind === "drop") {
      if (ok || DROPPED_RE.test(text)) return onDropped(code, text);
      const gd = st.grab;
      st.grab = null;
      if (gd) st.watch.cool[gd.code] = Date.now() + 120000;
      log(`${code}: VTOP refused the drop — kept your class`, "bad");
      beep("bad");
      if (gd && (gd.dropped || []).length) notify(`${gd.code}: swap stopped half way`, `${gd.dropped.join(", ")} ${gd.dropped.length > 1 ? "were" : "was"} dropped; the seat watch re-registers ${gd.dropped.length > 1 ? "them" : "it"}.`, "Grab");
      return schedule();
    }
    if (ok) {
      plan.status[code] = { state: "registered", choiceId: a.choiceId, at: Date.now(), msg: text.slice(0, 200) };
      beep("ok");
      const i = course ? course.choices.findIndex((c) => c.id === a.choiceId) : -1;
      const ch = i >= 0 ? course.choices[i] : null;
      delete st.watch.cool[code]; // a better rank may free up right after this one
      notify(`Registered ${code}${i >= 0 ? ` with #${i + 1}` : ""}`, ch ? `${(ch.theory || ch.lab).faculty} · ${F.choiceSlots(ch)}` : text.slice(0, 120), "Grab");
      warnHalf(code, a.thSlot || (ch && ch.theory && ch.theory.slot) || "", ch && ch.rescue ? "to reach minimum credits" : "just now");
      if (g && g.why === "peek") log(i >= 0 && a.choiceId === g.held ? `${code}: nothing better was open — took your class back` : `${code}: upgraded to #${i + 1} after a look`, "ok");
      st.grab = null;
      if (autoOn() && (S.autoAdvance || watchOn())) {
        setTimeout(() => {
          if (st.page === "course" && st.course && st.course.code === code) openRegistration(false);
        }, 300);
      }
    } else {
      // Refused under this category (basket full, not allowed in this category…) and VTOP lists the course in
      // another one too: try that category next time instead of repeating the same refusal.
      const lc = liveCourses[code] || {};
      if (course && (lc.cats || []).length > 1 && /(categor|basket|bucket|elective|not\s+(allowed|permitted|eligible|valid)|credit|exceed|limit|maximum)/i.test(text)) {
        const was = sessionCat() || catFor(code);
        const bad = (st.catBad = st.catBad || {})[code] || (st.catBad[code] = []);
        if (was && !bad.includes(was)) bad.push(was);
        const next = catFor(code);
        if (next && next !== was) {
          log(`${code}: VTOP refused it under “${was}”, trying “${next}” next`, "info");
          if (st.tried[code]) st.tried[code].delete(a.choiceId);
          delete st.deferred[code]; // not this course's fault: go again right away, under the other category
          return schedule();
        }
      }
      // Only a rejection that's about this class (full, clash, not allowed…) sets it aside for a while.
      if (/(full|seat|clash|not\s+allowed|not\s+permitted|exceed|limit|already)/i.test(text)) (st.tried[code] = st.tried[code] || new Map()).set(a.choiceId, Date.now());
      if (ALREADY_RE.test(text) && course && !holds(course) && !(g && g.held)) {
        // You hold this course already (registered outside the sniper). Say which teacher in the planner.
        plan.status[code] = { state: "registered", choiceId: "unknown", at: Date.now(), msg: text.slice(0, 200) };
        log(`${code}: VTOP says you already have it — mark which teacher in the planner`, "bad");
        st.grab = null;
      } else if (!(g && g.held)) {
        plan.status[code] = { state: "failed", choiceId: a.choiceId, at: Date.now(), msg: text.slice(0, 200) };
      }
      beep("bad");
    }
    await guard(() => F.savePlan(plan));
    schedule();
  }

  window.addEventListener("ffcs:dialog", (e) => {
    if (!alive()) return retire();
    try {
      const { type, msg } = JSON.parse(e.detail);
      recordResult(msg, type);
    } catch (_) {
      /* malformed */
    }
  });

  /** SweetAlert / bootstrap modals and inline alert boxes VTOP uses for results. */
  function handleModals() {
    const boxes = document.querySelectorAll(".swal2-popup, .sweet-alert, .modal.show, .modal.in, .alert, .toast.show, #jsonBox, .bootbox");
    for (const box of boxes) {
      if (isOurs(box) || !visible(box)) continue;
      const text = clean(box.innerText || box.textContent);
      if (box.dataset.ffcsSeen !== text) {
        box.dataset.ffcsSeen = text;
        recordResult(text, "VTOP");
      }
      if (autoOn() && S.acceptDialogs && Date.now() - st.lastModalAt > 250) {
        const ok = Array.from(box.querySelectorAll("button, a.btn, input[type=button]")).find(
          (b) => visible(b) && /^(ok|okay|yes|confirm|proceed|continue)\b/i.test(clean(b.textContent || b.value))
        );
        if (ok) {
          st.lastModalAt = Date.now();
          realClick(ok);
        }
      }
    }
  }

  /* ------------------------------------------------------------ retry when closed */

  const NAV_KEY = "ffcs-sniper-nav";

  document.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted) return;
      const el = e.target.closest && e.target.closest("a, button, [onclick], [data-url]");
      if (!el || isOurs(el)) return;
      const label = clean(el.textContent);
      if (!/regist|ffcs/i.test(label) || label.length > 60) return;
      sessionStorage.setItem(NAV_KEY, JSON.stringify({ path: cssPath(el), label }));
    },
    true
  );

  function cssPath(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      if (n.id && !/\d{3,}/.test(n.id)) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      const idx = Array.from(n.parentElement ? n.parentElement.children : []).filter((s) => s.tagName === n.tagName).indexOf(n) + 1;
      parts.unshift(`${n.tagName.toLowerCase()}:nth-of-type(${idx})`);
    }
    return parts.join(" > ");
  }

  function retryOpen() {
    openRegistration(true);
  }

  /** Re-clicks the menu entry you used to open registration (remembered per tab). */
  function openRegistration(allowReload) {
    let nav = null;
    try {
      nav = JSON.parse(sessionStorage.getItem(NAV_KEY) || "null");
    } catch (_) {
      nav = null;
    }
    let el = nav && document.querySelector(nav.path);
    if (el && clean(el.textContent) !== nav.label) el = null;
    if (!el && nav) {
      el = Array.from(document.querySelectorAll("a, button, [onclick]")).find((a) => !isOurs(a) && clean(a.textContent) === nav.label);
    }
    if (el) {
      log(allowReload ? `Still closed — reopening “${nav.label}”` : `Back to “${nav.label}”`, "info");
      el.click();
    } else {
      // No remembered menu entry (e.g. you landed on the list directly): use the page's own Back / Home.
      // Never reload: registration pages are reached by form posts, and a reload re-sends them.
      const backs = Array.from(document.querySelectorAll("a, button, input[type=button], [onclick]")).filter(
        (b) => !isOurs(b) && visible(b) && b.children.length <= 2 && /^(back|go\s+back|back\s+to\s+.*|course\s+list|view\s+courses|home)$/i.test(clean(b.textContent || b.value))
      );
      // "Go Back" returns to the course list; "Home" goes all the way to the category page.
      const back = backs.find((b) => !/^home$/i.test(clean(b.textContent || b.value))) || backs[0];
      if (back) {
        log(`${allowReload ? "Retrying via" : "Back via"} “${clean(back.textContent || back.value)}”`, "info");
        back.click();
      } else if (allowReload && st.note !== "no-nav") {
        st.note = "no-nav";
        log("Open Course Registration once yourself, so the sniper knows where it is", "bad");
      }
    }
  }

  /* ------------------------------------------------------------ main loop */

  /** VTOP blocks the page ("loading… Just a moment") while a request runs: act on nothing until it's gone. */
  const vtopBusy = () => Array.from(document.querySelectorAll(".blockUI.blockOverlay, .blockUI.blockMsg")).some(visible);

  function scan() {
    if (!plan) return;
    if (!alive()) return retire();
    if (vtopBusy()) {
      st.busySince = st.busySince || Date.now();
      if (Date.now() - st.busySince < 15000) return void setTimeout(schedule, 120); // a stuck overlay doesn't stop us for long
    } else st.busySince = 0;
    setAccept(autoOn() && S.acceptDialogs);
    document.documentElement.dataset.ffcsDirect = directOn() ? "1" : "0";
    clearMarks();
    handleModals();

    const del = deletePage();
    if (del) {
      st.page = "delete";
      st.course = null;
      st.picks = [];
      st.listRows = [];
      onDeletePage(del);
      return render();
    }

    const reg = readRegistered();
    if (Object.keys(reg).length || registeredPage()) {
      st.page = "registered";
      st.course = null;
      st.picks = [];
      st.listRows = [];
      if (Date.now() - (st.syncedAt || 0) > 3000) syncRegistered(reg);
      const g = st.grab;
      if (g && autoOn()) {
        const a = st.awaitingResult;
        if (g.stage === "drop") {
          // After Yes, VTOP comes back here without the course (and a "deleted" pop-up we may or may not see).
          if (a && a.kind === "drop" && a.confirmed && !reg[a.code]) {
            st.awaitingResult = null;
            onDropped(a.code, "gone from View / Modify");
          } else if (!a || Date.now() - a.at > 8000) dropFor(g, reg);
        } else {
          const home = control(/^home$/i);
          if (home && !throttled("lastHomeAt", 700)) {
            st.lastHomeAt = Date.now();
            later(() => home.click(), 200);
          }
        }
        return render();
      }
      // Auto: having read it, carry on from the category page.
      if (st.syncGoHome && !(st.grab && st.grab.stage === "drop")) {
        st.syncGoHome = false;
        const home = Array.from(document.querySelectorAll("[onclick], a, button")).find((b) => !isOurs(b) && visible(b) && b.children.length <= 2 && /^home$/i.test(clean(b.textContent)));
        if (home) later(() => home.click(), 150);
      }
      if (st.page !== "closed") st.retryAt = 0;
      return render();
    }

    const cands = collectCandidates();
    const course = cands.length ? detectCourse(cands) : null;
    st.candidates = cands;
    st.listRows = [];

    if (course) {
      if (st.page !== "course" || !st.course || st.course.code !== course.code) st.courseSince = Date.now();
      st.page = "course";
      st.course = course;
      st.picks = evaluate(course, cands);
      if (Date.now() - (st.snapAt || 0) > 2000) {
        st.snapAt = Date.now();
        snapshot(course.code, cands, titleNear(document.body.innerText, course.code));
        autoAdd(course);
      }
      actOnCoursePage(false);
      if (S.pageMarks) mark(st.picks);
    } else {
      st.course = null;
      st.picks = [];
      st.listRows = listRows();
      recordCourseList();
      const bodyText = document.body ? document.body.innerText.slice(0, 20000) : "";
      if (st.listRows.length) {
        st.page = "list";
        if (S.pageMarks) markList();
        if (!switchCategoryIfNeeded()) actOnList(false);
      } else if (optionsPage()) {
        st.page = "options";
        pickCategory();
      } else if (CLOSED_RE.test(bodyText)) {
        st.page = "closed";
        if (S.armed && S.retryWhenClosed && !st.retryAt) {
          st.retryAt = Date.now() + Math.max(3, Number(S.retrySeconds) || 5) * 1000;
        }
      } else {
        st.page = cands.length ? "course-unknown" : "idle";
        // A course outside your plan: still worth keeping its teachers.
        const code = cands.length ? (bodyText.toUpperCase().match(CODE_RE) || [])[0] : null;
        if (code && Date.now() - (st.snapAt || 0) > 2000) {
          st.snapAt = Date.now();
          snapshot(code, cands, titleNear(bodyText, code));
        }
      }
    }
    if (st.page !== "closed") st.retryAt = 0;
    render();
  }

  // Hidden tabs clamp setTimeout to ≥1 s, so when the tab is in the background
  // the short delays run on MessageChannel instead, which isn't throttled.
  let timer = 0;
  let queued = false;
  const chan = new MessageChannel();
  chan.port1.onmessage = () => {
    queued = false;
    scan();
  };
  function schedule() {
    clearTimeout(timer);
    if (document.hidden) {
      if (!queued) {
        queued = true;
        chan.port2.postMessage(0);
      }
      return;
    }
    timer = setTimeout(scan, 90);
  }

  function later(fn, ms) {
    if (!document.hidden || ms <= 0) return void setTimeout(fn, ms);
    const until = performance.now() + ms;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => (performance.now() >= until ? fn() : ch.port2.postMessage(0));
    ch.port2.postMessage(0);
  }

  /** Back to the course list (the watcher's home base). */
  function goHome() {
    if (throttled("lastHomeAt", 900)) return;
    st.lastHomeAt = Date.now();
    later(() => {
      if (st.page === "course" || st.page === "course-unknown" || st.page === "idle") openRegistration(false);
    }, 600);
  }

  /** kind: "Grab" | "Open" | "Session", each with its own on/off setting. */
  function notify(title, message, kind) {
    flash(title);
    if (!S.notify || (kind && S["notify" + kind] === false)) return;
    try {
      send({ type: "notify", title, message });
    } catch (_) {
      /* extension reloaded */
    }
  }

  /** Blink the tab title so the event stands out among other tabs. */
  function flash(text) {
    if (!S.flashTitle) return;
    clearInterval(flash.t);
    const base = flash.base || (flash.base = document.title);
    let n = 0;
    flash.t = setInterval(() => {
      document.title = n++ % 2 ? base : `● ${text}`;
      if (n > 12) {
        clearInterval(flash.t);
        document.title = base;
        flash.base = "";
      }
    }, 800);
  }

  /* ------------------------------------------------------------ schedule */

  const startTime = () => F.whenOf(S.startAt);

  /** At the start time (to the second, from this tab): arm, then go for the registration page. */
  function checkSchedule() {
    const t = startTime();
    // Waiting on the category page for a start within 30 min: read View / Modify now, not at the start second.
    if (t && S.startDone !== S.startAt && t > Date.now() && t - Date.now() < 30 * 60000 && t - Date.now() > 4000 && st.page === "options") syncFromViewModify();
    if (!t || S.startDone === S.startAt || Date.now() < t || Date.now() - t > 10 * 60000) return;
    startScheduled();
  }

  async function startScheduled() {
    if (st.starting) return;
    // The background alarm can fire a little early: never start before the second you set (VTOP would still be closed).
    const early = (startTime() || 0) - Date.now();
    if (early > 0) {
      if (!startScheduled.waiting) {
        startScheduled.waiting = true;
        later(() => ((startScheduled.waiting = false), startScheduled()), early); // not throttled in a background tab
      }
      return;
    }
    st.starting = true;
    const patch = { armed: true, mode: S.startMode || "auto", startDone: S.startAt };
    if (S.startWatch) patch.watch = true;
    W.burstUntil = Date.now() + 60000;
    W.lastAt = 0;
    await updateSettings(patch);
    log(`Scheduled start: armed (${patch.mode}${S.startWatch ? " + watch" : ""})`, "ok");
    tick();
    beep("ok");
    st.starting = false;
    // Kick things off from wherever the page is: category screen, list, or a "not open yet" notice.
    if (st.page === "idle" || st.page === "closed") openRegistration(true);
    else schedule();
  }

  /** "in 2h 05m" style countdown. */
  function countdown(t) {
    const s = Math.max(0, Math.round((t - Date.now()) / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? `${h}h ${String(m).padStart(2, "0")}m` : m ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
  }

  /* ------------------------------------------------------------ captcha assist */

  /**
   * Try the bundled solver on Chennai registration pages, including refreshed challenges.
   * Submit ready login forms when enabled; keep manual assistance for unsupported images.
   */
  function captchaAssist() {
    if (!S.captchaAssist) return;
    const box = Array.from(document.querySelectorAll("input[type=text], input:not([type])")).find(
      (i) => !isOurs(i) && visible(i) && /captcha/i.test(`${i.name} ${i.id} ${i.placeholder}`)
    );
    if (!box) {
      globalThis.FFCSCaptchaLogin?.advance(S.captchaAutoLogin);
      return;
    }
    const t = startTime();
    const soon = t && t - Date.now() < 30 * 60000 && Date.now() - t < 30 * 60000;
    const form = box.form || box.closest("form") || document;
    const img = form.querySelector("img[id*=captcha i], img[name*=captcha i], img[src^='data:image']") || document.querySelector("img[id*=captcha i]");
    const solved = globalThis.FFCSCaptcha?.assist(box, img);
    const advancing = globalThis.FFCSCaptchaLogin?.advance(S.captchaAutoLogin);
    // Start Registration can also be the next control in a captcha-only transition form.
    if (advancing && advancing !== "idle" && advancing !== "off" && advancing !== "manual") return;
    const login = globalThis.FFCSCaptchaLogin?.tick(box, img, S.captchaAutoLogin);
    if (login) {
      const message = login === "paused"
        ? "Automatic login paused. Check your credentials and sign in manually (maximum 3 automatic attempts in 5 minutes)."
        : login === "submitted"
          ? "Sign-in attempt sent. If this page remains, check VTOP's response or sign in manually."
          : solved
            ? globalThis.FFCSCaptchaLogin?.reason(box) || "Captcha filled. Press Sign In when ready."
            : "";
      let status = form.querySelector("[data-ffcs-login-status]");
      if (message && !status) {
        status = document.createElement("small");
        status.dataset.ffcsLoginStatus = "1";
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        status.style.cssText = "display:block;margin:6px 0;font-size:12px;line-height:1.4;";
        box.insertAdjacentElement("afterend", status);
      }
      if (status && status.textContent !== message) status.textContent = message;
    }
    if (solved || login === "submitted" || login === "paused") return;
    if (box.dataset.ffcsCaptcha) return;
    box.dataset.ffcsCaptcha = "1";
    if (img) {
      img.style.transform = "scale(1.6)";
      img.style.transformOrigin = "left center";
      img.style.imageRendering = "pixelated";
      img.style.margin = "8px 0 8px 0";
    }
    box.style.outline = "3px solid #3fa96b";
    box.style.outlineOffset = "2px";
    box.scrollIntoView({ block: "center" });
    box.focus();
    if (S.armed || soon) {
      beep("hit");
      notify("Captcha needed", "Type the captcha in the VTOP tab. FFCS Sniper presses the button as soon as you finish.", "Session");
    }
    const need = Number(box.getAttribute("maxlength")) || 6;
    box.addEventListener("input", (event) => {
      if (!event.isTrusted || !S.captchaAssist || box.value.trim().length < need) return;
      // Chennai login is handled by the guarded controller, including manual captcha edits.
      if (globalThis.FFCSCaptchaLogin && box.form?.querySelector('input[name="password"], input[type="password"]')) return;
      // Only submit when everything else in the form is filled (login also needs username + password).
      const empty = Array.from(form.querySelectorAll("input")).filter((i) => visible(i) && /^(text|password|email|)$/i.test(i.type) && !i.value.trim());
      if (empty.length) return;
      const btn = Array.from(form.querySelectorAll("button, input[type=submit], input[type=button]")).find(
        (b) => visible(b) && !/refresh|reload|show/i.test(`${b.id} ${b.textContent} ${b.value}`) && (b.type === "submit" || /sign\s*in|login|proceed|submit|continue|verify/i.test(clean(b.textContent || b.value)))
      );
      if (btn) {
        log("Captcha typed: submitting", "info");
        later(() => realClick(btn), 120);
      }
    });
  }

  /* ------------------------------------------------------------ seat watch (add/drop) */

  const W = st.watch;
  const watchOn = () => !!(plan && S.armed && S.watch && !beforeStart());
  // Right after the start (or arming), rounds run back to back for a minute: that's when every seat goes.
  const gapMs = () => (Date.now() < (W.burstUntil || 0) ? 250 : Math.max(0.5, Number(S.watchGap) || 1) * 1000);
  const blindMs = () => Math.max(15, Number(S.blindRetry) || 45) * 1000;

  /** Inside the active-hours window (an empty window means always; it may wrap past midnight). */
  function inHours() {
    const from = S.watchFrom || "";
    const until = S.watchUntil || "";
    if (!from && !until) return true;
    const d = new Date();
    const now = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const a = from || "00:00";
    const b = until || "23:59";
    return a <= b ? now >= a && now < b : now >= a || now < b;
  }

  /** Courses where some ranked class would beat what you hold. */
  function watchTargets() {
    if (!plan) return [];
    return plan.courses.filter((c) => c.enabled && c.choices.length && heldRank(c) > 1);
  }

  /** VTOP answers some requests with JSON that wraps the HTML. */
  function htmlOf(text) {
    if (!/^\s*[[{]/.test(text)) return text;
    try {
      const found = [];
      const walk = (v) => {
        if (typeof v === "string") {
          if (/<t[rd]\b/i.test(v)) found.push(v);
        } else if (v && typeof v === "object") Object.values(v).forEach(walk);
      };
      walk(JSON.parse(text));
      return found.join("\n");
    } catch (_) {
      return "";
    }
  }

  function parseResponse(text) {
    const doc = new DOMParser().parseFromString(htmlOf(text), "text/html");
    const cands = collectCandidates(doc);
    const pageText = doc.body ? doc.body.textContent.toUpperCase() : "";
    return { doc, cands, pageText };
  }

  /* ------------------------------------------------------------ recording (Settings → Data, off by default) */

  // Copies of what VTOP serves, to build tests from. Never kept: passwords, captchas, CSRF tokens, cookies,
  // your login name; images inside pages are dropped. Last 150 entries, each cut at 250 KB.
  const rec = { list: null, keys: new Map(), t: 0 };
  const SECRET_KEY = /pass|pwd|captcha|csrf|token|otp|secret|session/i;
  const PERSON_KEY = /^(uname|username|user|login|authorizedid|regno|registerno|vtopuserid)$/i;
  function scrubBody(body) {
    if (!body || typeof body !== "string") return body || "";
    try {
      const p = new URLSearchParams(body);
      for (const k of [...p.keys()]) {
        if (SECRET_KEY.test(k)) p.set(k, "[removed]");
        else if (PERSON_KEY.test(k)) p.set(k, "[you]");
      }
      return p.toString();
    } catch (_) {
      return "[unreadable body]";
    }
  }
  function scrubHtml(html) {
    return String(html || "")
      .replace(/(<input\b[^>]*type=["']?password["']?[^>]*value=)(["'])[^"']*\2/gi, "$1$2$2")
      .replace(/(<input\b[^>]*name=["'][^"']*(?:csrf|token|captcha)[^"']*["'][^>]*value=)(["'])[^"']*\2/gi, "$1$2[removed]$2")
      .replace(/(<input\b[^>]*value=)(["'])[^"']*\2([^>]*name=["'][^"']*(?:csrf|token|captcha)[^"']*["'])/gi, "$1$2[removed]$2$3")
      .replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/gi, "data:image/removed")
      .slice(0, 250000);
  }
  async function recPush(entry) {
    if (!rec.list) rec.list = (await api.storage.local.get("vtopRec")).vtopRec || [];
    // The same answer to the same request within 10 minutes is kept once (the watch repeats itself every second).
    const sig = `${entry.method || ""} ${entry.url}|${entry.body || ""}`;
    const fp = `${entry.html.length}:${entry.html.slice(0, 200)}:${entry.html.slice(-200)}`;
    const seen = rec.keys.get(sig);
    if (seen && seen.fp === fp && entry.t - seen.t < 600000) return;
    rec.keys.set(sig, { fp, t: entry.t });
    rec.list.push(entry);
    if (rec.list.length > 150) rec.list.splice(0, rec.list.length - 150);
    clearTimeout(rec.t);
    rec.t = setTimeout(() => store({ vtopRec: rec.list }), 3000);
  }
  function recordNet(net) {
    if (!net || typeof net.text !== "string") return;
    let url = net.url || "";
    try {
      const u = new URL(url, location.href);
      url = u.pathname + (u.search ? `?${scrubBody(u.search.slice(1))}` : "");
    } catch (_) { /* keep as is */ }
    return recPush({ t: Date.now(), kind: "xhr", method: net.method || "GET", url, body: scrubBody(net.body), status: net.status || null, html: scrubHtml(net.text) });
  }
  function recordPage() {
    const doc = document.documentElement.cloneNode(true);
    for (const el of doc.querySelectorAll("#ffcs-sniper-host, .ffcs-badge, img[src^='data:']")) el.remove();
    for (const el of doc.querySelectorAll("input")) {
      if (/password/i.test(el.type) || SECRET_KEY.test(el.name || el.id || "")) el.setAttribute("value", "");
      else if (PERSON_KEY.test(el.name || el.id || "")) el.setAttribute("value", "[you]");
    }
    return recPush({ t: Date.now(), kind: "page", method: "GET", url: location.pathname, title: document.title, html: scrubHtml(doc.outerHTML) });
  }

  /** Learn which request loads each course page, from VTOP's own traffic. */
  window.addEventListener("ffcs:net", (e) => {
    if (!plan) return;
    if (!alive()) return retire();
    let net;
    try {
      net = JSON.parse(e.detail);
    } catch (_) {
      return;
    }
    if (S.recordPages) guard(() => recordNet(net));
    // Only read-only requests are ever reused: not Register/Drop (they answer with the list page too),
    // not the lab list for one class (classId=…&erpId=…).
    if (!safeRequest(net)) return;
    const { doc, cands, pageText } = parseResponse(net.text);
    const reg = readRegistered(doc);
    if (Object.keys(reg).length) return void syncRegistered(reg);
    if (!cands.length) {
      // A course list (e.g. "University Core Courses"): VTOP only opens courses of the category the
      // session is on, so remember the request that put the session there.
      if (isListDoc(doc) && listRequest(net)) {
        W.lastList = { method: net.method, url: net.url, body: net.body, contentType: net.contentType, label: listLabel(doc) };
        // The request that picks a category ("registrationOption=PCC…") is the template for scanning every category.
        if (/(^|&)registrationOption=/.test(net.body || "")) {
          W.catList = W.lastList;
          W.sessionCat = decodeURIComponent((/(?:^|&)registrationOption=([^&]+)/.exec(net.body) || [])[1] || "");
        }
        noteCategory(doc, net.body);
      }
      const opts = Array.from(doc.querySelectorAll("input[type=radio][name=registrationOption]"), (r) => r.value).filter(Boolean);
      if (opts.length) W.regOptions = opts;
      return;
    }
    const course = detectCourse(cands, pageText);
    if (!course) {
      // A course outside your plan still teaches us the request shape, for courses we can't open (ones you hold).
      const code = (pageText.match(CODE_RE) || [])[0];
      if (code) snapshot(code, cands, titleNear(pageText, code));
      if (code && cands.length >= 2 && !W.probes[code]) {
        W.probes[code] = { method: net.method, url: net.url, body: net.body, contentType: net.contentType, at: Date.now(), foreign: true };
        store({ probes: W.probes });
      }
      return;
    }
    const evals = evaluate(course, cands);
    // A follow-up request that only lists the labs must not replace the one that lists the theory.
    if (course.choices.some((c) => c.theory) && !evals.some((ev) => ev.th)) return;
    const fresh = !W.probes[course.code];
    W.probes[course.code] = { method: net.method, url: net.url, body: net.body, contentType: net.contentType, at: Date.now(), ctx: W.lastList || null };
    W.misses[course.code] = 0;
    delete W.bad[course.code];
    store({ probes: W.probes });
    recordSeats(course, cands, evals, 0);
    if (fresh) log(`Learned how to check ${course.code} in the background`, "ok");
  });

  function isListDoc(doc) {
    // An empty category ("COURSE DETAIL" header, no rows) is still a list page, not a broken answer.
    const heads = Array.from(doc.querySelectorAll("th"), (th) => clean(th.textContent).toLowerCase());
    if (heads.some((h) => /course\s+detail/.test(h)) && !heads.some((h) => /^slot$/.test(h))) return true;
    return Array.from(doc.querySelectorAll("tr")).some(
      (tr) => /\b[A-Z]{3,5}\d{3}[A-Z]?\b/.test(tr.textContent) && (tr.querySelector("button, input[type=button], a[onclick]") || /\bregistered\b/i.test(tr.textContent))
    );
  }
  function listLabel(doc) {
    const l = doc.querySelector("label, h3, h4");
    return l ? clean(l.textContent).slice(0, 40) : "";
  }

  /** The request that loads this course page: learned directly, or borrowed from another course with the id swapped. */
  function probeFor(code) {
    if (W.bad[code]) return null;
    if (W.probes[code] && !W.probes[code].foreign) return W.probes[code];
    for (const [from, pr] of Object.entries(W.probes)) {
      if (from === code || pr.derived) continue;
      const sub = swapKey(from, code, pr);
      if (sub) return sub;
    }
    return builtProbe(code);
  }

  /** Inside VTOP's registration area (not the login page): its own requests live next to this page. */
  const inRegistration = () => !!(W.catList || W.lastList || optionsPage() || ["list", "course", "options", "registered", "delete"].includes(st.page));
  const vtopRequest = (path, body) => ({ method: "POST", url: new URL(path, location.href).href, body, contentType: "application/x-www-form-urlencoded; charset=UTF-8", built: true });

  /**
   * The course-page request exactly as VTOP's callCourseRegistration() builds it from a list row's Proceed button
   * ("courseId=CH_BACSE204_00100&page=1&searchType=0&searchVal=NONE&null=null"), so no course has to be opened by
   * clicking first. Checked like a borrowed request: kept only once VTOP answers with that very course.
   */
  function builtProbe(code) {
    if (!S.directRegister || !inRegistration() || W.builtOff || W.builtFailed[code]) return null;
    const keys = W.keys[code] || [];
    const id = keys.find((k) => new RegExp(`^[A-Z]{2,4}_${code}_\\d+$`).test(k)) || (/vtopregcc|vtopcc/.test(location.host) ? `CH_${code}_00100` : null);
    if (!id) return null;
    return { ...vtopRequest("processCourseRegistration", `courseId=${id}&page=1&searchType=0&searchVal=NONE&null=null`), derived: "built" };
  }

  /** A built request didn't bring the course: learn it from the page instead (clicking once). Off for good after a 404. */
  function builtFailed(code, res) {
    W.builtFailed[code] = true;
    if (res && res.status === 404) {
      W.builtOff = true; // this VTOP doesn't have that endpoint
      if (W.catList && W.catList.label === "built") W.catList = null;
    }
    log(`${code}: ${W.builtOff ? "this VTOP loads courses differently" : "built request didn't bring the course"} — learning it from the page`, "info");
    return render();
  }

  /** The category-list request as VTOP's viewRegistrationOption() builds it, when none has been seen yet. */
  function ensureCatList() {
    if (W.catList || !S.directRegister || !inRegistration() || W.builtOff) return;
    W.catList = { ...vtopRequest("processRegistrationOption", "registrationOption=PCC&pageSize=10&page=1&subCourseOption=&flag=0&null=null"), label: "built" };
  }

  function swapKey(from, to, pr) {
    const req = `${pr.url}\n${pr.body}`;
    const shape = (k, code) => k.split(code).join("§").replace(/\d/g, "#");
    const fromKeys = [...new Set([from, ...(W.keys[from] || [])])].filter((k) => req.includes(k)).sort((a, b) => b.length - a.length);
    for (const k of fromKeys) {
      const want = shape(k, from);
      const hits = [...new Set([to, ...(W.keys[to] || [])].filter((t) => shape(t, to) === want))];
      if (hits.length !== 1) continue;
      const swap = (v) => String(v || "").split(k).join(hits[0]);
      return { ...pr, url: swap(pr.url), body: swap(pr.body), derived: from, foreign: false };
    }
    return null;
  }

  /* ------------------------------------------------------------ direct registration */
  // With "Register directly" on (Auto, armed), a seat the watch finds is registered straight from the background with
  // the same request VTOP's own Register button sends, several courses of a category at once. No page clicking.

  const directOn = () => !!(S.directRegister && autoOn());
  const sentPending = new Map();
  window.addEventListener("ffcs:sent", (e) => {
    try {
      const r = JSON.parse(e.detail);
      const done = sentPending.get(r.id);
      if (done) {
        sentPending.delete(r.id);
        done(r);
      }
    } catch (_) {
      /* malformed */
    }
  });
  /** POST one of the two direct endpoints, next to the course page request (same folder on VTOP). */
  function sendDirect(path, body, near) {
    const id = `d${Date.now()}-${++reqSeq}`;
    document.documentElement.dataset.ffcsDirect = directOn() ? "1" : "0"; // the page hook checks this on every send
    const url = new URL(path, new URL((near && near.url) || location.href, location.href)).href;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        sentPending.delete(id);
        resolve({ id, status: 0, error: "timeout", ms: 20000 });
      }, 20000);
      sentPending.set(id, (r) => {
        clearTimeout(t);
        resolve(r);
      });
      window.dispatchEvent(new CustomEvent("ffcs:send", { detail: JSON.stringify({ id, url, body }) }));
    });
  }

  /**
   * The body VTOP's registerCourse() posts for this page, built the same way: first element per id (so the first
   * clash-slot field, whatever was picked), "undefined" where VTOP's own script gets nothing, the button's CSRF
   * attributes ("null=null" when it has none). Null when the page needs something we don't handle (projects, sub-options).
   */
  function registerBody(doc, thVal, lbVal, code) {
    const val = (id) => {
      const el = doc.getElementById(id);
      return el ? el.getAttribute("value") ?? "" : undefined;
    };
    const s = (v) => String(v);
    const types = Array.from(doc.querySelectorAll("input[name=courseType]"), (x) => x.getAttribute("value") || "");
    if (types.includes("EPJ") || val("courseFlag") !== "1") return null;
    if (!doc.querySelector("input[name=CourseOption][value=RGR]")) return null;
    const needsLab = types.includes("ELA") || (val("crCourseStatus") == "1" && types.includes("LO"));
    if (needsLab && !lbVal) return null;
    if (!["crSubCourseOption", "crSubCourseType", "crSubCourseDate"].every((id) => doc.getElementById(id))) return null; // VTOP's script would throw
    const cat = courseCatRadio(doc, code || val("courseCodehid"));
    const btn = Array.from(doc.querySelectorAll("button, input[type=button]")).find((b) => /registerCourse\s*\(/.test(b.getAttribute("onclick") || ""));
    const el = "[object HTMLInputElement]"; // what those three globals stringify to on VTOP
    return (
      `ClassID=${thVal},${lbVal || ""},&courseId=${s(val("courseIdhid"))}&courseType=${s(val("courseTypehid"))}&courseCode=${s(val("courseCodehid"))}` +
      `&courseCat=${cat ? cat.getAttribute("value") ?? "on" : "undefined"}&courseOption=RGR` +
      `&clashSlot=${s(val("clashSlots1"))},${needsLab ? s(val("clashSlots2")) : ""}&pageSize=10&page=${s(val("page"))}` +
      `&subCourseOption=&subCourseType=&subCourseDate=&searchType=${s(val("searchType"))}&searchVal=${s(val("searchVal"))}&clArr=${types.join(",")}` +
      `&epjSlotFlag=${s(val("epjSlotFlag"))}&crCourseStatus=${s(val("crCourseStatus"))}&crCourseId=${s(val("crCourseId"))}` +
      `&crCourseCode=${s(val("crCourseCode"))}&crCourseType=${s(val("crCourseType"))}&crSubCourseOption=${el}&crSubCourseType=${el}&crSubCourseDate=${el}` +
      `&${btn ? btn.getAttribute("data-csrfname") : null}=${btn ? btn.getAttribute("data-csrfvalue") : null}`
    );
  }

  /** VTOP's lab list for one theory class, as its radio's onclick asks for it. */
  function labListBody(radio) {
    const p = (n) => radio.getAttribute(`data-parameter${n}`);
    return `courseId=${p(1)}&erpId=${p(2)}&genericCourseType=${p(3)}&classId=${p(4)}&page=${p(5)}&${radio.getAttribute("data-csrfname")}=${radio.getAttribute("data-csrfvalue")}`;
  }

  /**
   * Register one opening straight away. `ev` comes from a background fetch of the course page (its rows point into
   * that page). Embedded courses first load the theory's lab list, like clicking the theory radio does.
   * Returns { ok, text } or "page" when this course has to go through the page instead.
   */
  async function directRegister(course, ev, probe) {
    let radio = ev.th && ev.th.ctl;
    if (!radio || radio.name !== "classnbr1" || !radio.value) return "page";
    // VTOP registers against the course the session opened last, and a round opens many courses at once: open this
    // one again right before registering, so the Register request follows its own course page.
    const fresh = await replay(probe);
    if (!fresh.status || fresh.status >= 400) return { ok: false, transient: true, text: `VTOP ${fresh.status || fresh.error}` };
    const again = Array.from(parseResponse(fresh.text || "").doc.querySelectorAll("input[name=classnbr1]")).find((x) => x.value === radio.value);
    if (!again) return { ok: false, transient: true, text: "the course page didn't load again" };
    radio = again;
    ev = { ...ev, th: { ...ev.th, ctl: again } };
    let doc = radio.ownerDocument;
    const types = Array.from(doc.querySelectorAll("input[name=courseType]"), (x) => x.getAttribute("value") || "");
    let lab = "";
    if (types.includes("ELA")) {
      const r = await sendDirect("viewCorrespondingCourse", labListBody(radio), probe);
      if (!r.status || r.status >= 400) return { ok: false, transient: true, text: `lab list failed (${r.status || r.error})` };
      const got = parseResponse(r.text || "");
      doc = got.doc;
      const again = Array.from(doc.querySelectorAll("input[name=classnbr1]")).find((x) => x.value === radio.value);
      if (!again) return { ok: false, text: "theory class not on the lab page" };
      again.checked = true;
      // The labs now listed are that teacher's: the best ranked open one for this theory.
      const pick = evaluate(course, got.cands).find((e) => e.th && e.th.ctl === again && e.lb && e.lb.ctl && !e.lb.full && (e.state === "ok" || e.state === "pending-lab"));
      if (!pick) return { ok: false, text: "no open lab of your pick for this theory — Full" };
      lab = pick.lb.ctl.value;
      ev = { ...ev, lb: pick.lb };
    }
    const body = registerBody(doc, radio.value, lab, course.code);
    if (!body) return "page";
    const r = await sendDirect("processRegisterCourse", body, probe);
    if (!r.status || r.status >= 400) return { ok: false, transient: true, text: `VTOP ${r.status || r.error}` };
    const info = (/var\s+info\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(r.text || "") || [])[1] || "";
    const listed = Array.from(parseResponse(r.text || "").doc.querySelectorAll("tr")).some((tr) => textOf(tr).toUpperCase().includes(course.code) && /\bregistered\b/i.test(textOf(tr)));
    const ok = (SUCCESS_RE.test(info) && !/unsuccess|not\s+success/i.test(info)) || (!info && listed);
    if (!info && !ok) {
      // VTOP answered without its usual message: say what came back, and register through the page instead (its
      // own Register button), which works whatever this request was missing.
      const said = clean(parseResponse(r.text || "").doc.body ? parseResponse(r.text || "").doc.body.textContent : r.text || "").slice(0, 160);
      // Through the page only when its row is on the list on screen: VTOP's lists are paged, and hunting for a row
      // that isn't there holds up the whole watch. Otherwise the next round tries again (a few seconds).
      const onScreen = st.page === "list" && st.listRows.some((x) => x.code === course.code && x.btn);
      log(`${course.code}: direct Register got no message from VTOP (${r.status}${said ? `: “${said}”` : ", empty"}) — ${onScreen ? "registering through the page" : "trying again next round"}`, "bad");
      return onScreen ? "page" : { ok: false, transient: true, text: "VTOP gave no message" };
    }
    return { ok, text: info || (ok ? "Registered" : "VTOP gave no message"), ms: r.ms, lab };
  }

  /** Classes taken in one round must not clash with each other either. */
  function pickBatch(hits) {
    const used = heldCells(null);
    const out = [];
    for (const h of hits) {
      const cells = F.cellsOf(F.choiceSlots(h[1].choice)).map(String);
      if (cells.some((c) => used.has(c))) continue;
      cells.forEach((c) => used.add(c));
      out.push(h);
    }
    return out;
  }

  /** Book the outcome the same way a click on Register would be. */
  async function directResult(course, ev, res) {
    const thSlot = (ev.th && ev.th.slots[0]) || (ev.choice.theory && ev.choice.theory.slot) || "";
    st.awaitingResult = { code: course.code, choiceId: ev.choice.id, at: Date.now(), kind: "add", thSlot };
    log(`${course.code}: #${ev.rank} ${describe(ev)} — registered directly${res.ms != null ? ` in ${res.ms} ms` : ""}: ${res.text}`, res.ok ? "ok" : "bad");
    const text = res.ok ? (SUCCESS_RE.test(res.text) ? res.text : "Registered successfully") : FAIL_RE.test(res.text) ? res.text : `failed: ${res.text}`;
    await recordResult(text, "Direct");
    st.awaitingResult = null;
  }

  let reqSeq = 0;
  const pending = new Map();
  window.addEventListener("ffcs:fetched", (e) => {
    try {
      const r = JSON.parse(e.detail);
      const done = pending.get(r.id);
      if (done) {
        pending.delete(r.id);
        done(r);
      }
    } catch (_) {
      /* malformed */
    }
  });

  function replay(probe) {
    const id = `${Date.now()}-${++reqSeq}`;
    if (!probe || !safeRequest(probe)) return Promise.resolve({ id, status: 0, error: "refused: not a read-only request", ms: 0 });
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        pending.delete(id);
        resolve({ id, status: 0, error: "timeout", ms: 15000 });
      }, 15000);
      pending.set(id, (r) => {
        clearTimeout(t);
        resolve(r);
      });
      window.dispatchEvent(new CustomEvent("ffcs:fetch", { detail: JSON.stringify({ id, ...probe }) }));
    });
  }

  function recordSeats(course, cands, evals, ms) {
    const blind = cands.every((c) => c.seats == null && !c.full);
    W.info[course.code] = {
      at: Date.now(),
      ms,
      blind,
      picks: evals.map((ev) => {
        const parts = [ev.th, ev.lb].filter(Boolean);
        const seats = parts.length && parts.every((p) => p.seats != null) ? Math.min(...parts.map((p) => p.seats)) : null;
        return { rank: ev.rank, state: ev.state, seats };
      }),
    };
    snapshot(course.code, cands);
  }

  /* ------------------------------------------------------------ live catalog */
  // Everything VTOP shows is kept (classes per course, course titles), so the planner can
  // list teachers and courses that were added after the offered-list PDF was published.
  const seatSnapshot = {}; // code -> { at, title, rows: [{ ids, slots, fac, seats, full }] }
  const liveCourses = {}; // code -> { title, at }

  function snapshot(code, cands, title) {
    if (!code || !cands.length) return;
    const prev = seatSnapshot[code];
    seatSnapshot[code] = {
      at: Date.now(),
      title: title || (prev && prev.title) || "",
      rows: cands.map((c) => ({ ids: c.classIds, slots: c.slots, fac: c.facOk ? clean(c.faculty).slice(0, 80) : "", seats: c.seats, full: c.full })),
    };
    guard(() => noteSeatHistory(code, seatSnapshot[code]));
    saveLive();
  }

  /**
   * Seat history for the planner's charts: per class, [time, free seats] whenever the count changes (and at most
   * once a minute when it doesn't), the last 400 points. { "CODE|classId+classId": [[t, seats], …] }
   */
  const seatHist = {};
  function noteSeatHistory(code, snap) {
    const now = snap.at;
    for (const r of snap.rows) {
      if (r.seats == null || !Number.isFinite(Number(r.seats)) || !r.ids || !r.ids.length) continue;
      const key = `${code}|${r.ids.join("+")}`;
      const h = (seatHist[key] = seatHist[key] || []);
      const last = h[h.length - 1];
      const n = Number(r.seats);
      if (last && last[1] === n && now - last[0] < 60000) continue;
      h.push([now, n]);
      if (h.length > 400) h.splice(0, h.length - 400);
    }
    seatHist._dirty = true;
  }

  function saveLive() {
    clearTimeout(saveLive.t);
    saveLive.t = setTimeout(() => {
      const obj = { seats: seatSnapshot, liveCourses };
      if (seatHist._dirty) {
        seatHist._dirty = false;
        obj.seatHist = Object.fromEntries(Object.entries(seatHist).filter(([k]) => k !== "_dirty"));
      }
      store(obj);
    }, 400);
  }

  /** "BACSE203 - Computer Networks" → "Computer Networks". */
  function titleNear(text, code) {
    const m = new RegExp(`${code}\\s*[-–:|]\\s*([A-Za-z][^\\n|]{2,90})`).exec(text || "");
    return m ? clean(m[1]).replace(/\s+(theory|lab|embedded|ETH|ELA|TH|LO)\b.*$/i, "") : "";
  }

  /** Course codes + titles from any list on screen (every course VTOP offers you, not just planned ones). */
  function recordCourseList() {
    if (Date.now() - (recordCourseList.at || 0) < 5000) return;
    recordCourseList.at = Date.now();
    let added = false;
    for (const tr of document.querySelectorAll("tr")) {
      if (isOurs(tr) || !tr.cells || tr.cells.length < 2) continue;
      const cells = Array.from(tr.cells, (c) => clean(c.innerText || c.textContent));
      let code = "";
      let title = "";
      for (let i = 0; i < cells.length && !code; i++) {
        const one = /^([A-Z]{3,5}\d{3}[A-Z]?)$/.exec(cells[i]);
        const combined = /^([A-Z]{3,5}\d{3}[A-Z]?)\s*[-–]\s*(.+?)(?:\s*-\s*[A-Z]{2,4})?$/.exec(cells[i]); // "BACSE205 - Title - TH"
        if (one) {
          code = one[1];
          title = cells.slice(i + 1).find((t) => /[a-z]{3}/.test(t) && t.length <= 120) || "";
        } else if (combined) {
          code = combined[1];
          title = combined[2].trim();
        }
      }
      if (!code) continue;
      if (!liveCourses[code] || (title && liveCourses[code].title !== title)) {
        liveCourses[code] = { ...(liveCourses[code] || {}), title, at: Date.now() };
        added = true;
      }
    }
    if (added) saveLive();
  }

  async function tick() {
    if (!plan || !alive()) return;
    if (st.lastSubmitAtDue && Date.now() >= st.lastSubmitAtDue) (st.lastSubmitAtDue = 0), schedule();
    if (st.lastAdvanceAtDue && Date.now() >= st.lastAdvanceAtDue) (st.lastAdvanceAtDue = 0), schedule();
    if (st.lastHomeAtDue && Date.now() >= st.lastHomeAtDue) (st.lastHomeAtDue = 0), schedule();
    // The last minute before a scheduled start: learn which category each course is in (read-only), so the
    // first round at the start second goes straight to registering.
    if (beforeStart() && (S.startMode || "auto") === "auto" && F.whenOf(S.startAt) - Date.now() < 60000 && S.directRegister && !st.discovering && !st.preDiscovered && inRegistration()) {
      st.preDiscovered = true;
      ensureCatList();
      if (W.catList) discoverCategories();
    }
    if (!watchOn()) return;
    const now = Date.now();
    const g = st.grab;
    const limitMs = Math.max(10, Number(S.grabTimeout) || 25) * 1000;
    const dropped = g && (g.dropped || []).length > 0;
    const allowed = !g ? 0 : g.stage === "drop" ? (g.otp ? 300000 : 60000) : dropped ? Math.max(60000, 2 * limitMs) : limitMs;
    if (g && now - g.at > allowed) {
      st.grab = null;
      log(`${g.code}: grab timed out${g.stage === "drop" && !dropped ? " — nothing was dropped" : ""}`, "bad");
      if (dropped) {
        notify(`${g.code}: dropped ${g.dropped.join(", ")} but not finished`, "The seat watch keeps trying to register it; check VTOP when you can.", "Grab");
        beep("bad");
      }
      defer(g.code, "the grab timed out");
      if (st.page !== "list") goHome();
    }
    // Stuck on one course page (button never appeared, lab list never loaded…): skip it, come back later.
    if (autoOn() && st.page === "course" && st.course && !st.awaitingResult && st.courseSince && now - st.courseSince > 20000) {
      st.courseSince = now;
      defer(st.course.code, "stuck on its page for 20 s");
      if (st.grab && st.grab.code === st.course.code && !dropped) st.grab = null;
      goHome();
    }
    if (W.inflight || st.scanning || st.discovering || st.grab || st.awaitingResult || W.paused || !inHours()) return;
    if (st.page === "course" || st.page === "closed") return; // the visible page is busy
    // Always searching: every few minutes re-scan every course VTOP offers (new teachers, seats, better openings).
    const every = Number(S.rescanMins) || 0;
    if (every > 0 && W.catList && Date.now() - (st.lastFullScan || st.bootAt || 0) > every * 60000) {
      scanAll("all");
      return;
    }
    if (now < W.backoffUntil || now - W.lastAt < gapMs()) return;
    // Your real timetable may have left room for a teacher ranked last for clashing: move them up.
    if (now - (W.promoteAt || 0) > 5000) {
      W.promoteAt = now;
      rescueCourses();
      if (plan.courses.map(promoteFreed).some(Boolean)) guard(() => F.savePlan(plan));
    }
    // A course you hold hides its seats: now and then, drop it for a look and take the best open class at once.
    const peek = peekTarget();
    if (peek) return startPeek(peek);
    // Courses you hold answer with a list, so only the ones you don't hold are checked.
    const targets = watchTargets().filter((c) => !holds(c) && (!W.bad[c.code] || W.bad[c.code] === "held")); // "held" is stale once it's dropped
    if (!targets.length) return;

    // Courses we have no background request for yet: open each once from the list so VTOP shows us.
    if (st.page === "list" && autoOn()) {
      const unknown = targets.find((c) => !probeFor(c.code) && (W.learnAt[c.code] || 0) < now - 30000 && st.listRows.some((r) => r.code === c.code && r.btn));
      if (unknown) {
        W.learnAt[unknown.code] = now;
        W.lastAt = now;
        log(`Opening ${unknown.code} once to learn it`, "info");
        realClick(st.listRows.find((r) => r.code === unknown.code && r.btn).btn);
        return;
      }
    }

    ensureCatList();
    if (W.catList && targets.some((c) => !(liveCourses[c.code] || {}).cat) && !st.discovering && now - (st.discoveredAt || 0) > 120000) {
      W.lastAt = now;
      return void discoverCategories().then(() => ((W.lastAt = 0), tick())); // straight on to the round
    }
    const probed = targets.filter((c) => probeFor(c.code));
    if (!probed.length) return;
    if (W.cycleStart) W.cycleMs = now - W.cycleStart;
    W.cycleStart = now;
    W.lastAt = now;
    W.inflight = true;
    try {
      await watchRound(probed);
    } finally {
      W.inflight = false;
      W.lastAt = Date.now(); // the gap counts from the end of a round, so VTOP never sees a pile-up
    }
  }

  /** The category the session is on (the last list you or the sniper opened). */
  const sessionCat = () => W.sessionCat || ((/(?:^|&)registrationOption=([^&]+)/.exec((W.lastList && W.lastList.body) || "") || [])[1] || "");

  /** Put the session back on the category the page on screen belongs to, so a click there still works. */
  async function restoreSession(cat) {
    if (cat && W.catList) await replay(categoryRequest(cat));
    else if (W.lastList) await replay(W.lastList);
  }

  /**
   * One round: every course you still want, all at once. VTOP only opens courses of the session's category,
   * so courses are grouped by category: the session's own first, then switch, fetch, and switch back.
   */
  async function watchRound(courses) {
    const here = sessionCat();
    const groups = new Map();
    for (const c of courses) {
      const cat = catFor(c.code);
      (groups.get(cat) || groups.set(cat, []).get(cat)).push(c);
    }
    const order = [...groups.keys()].sort((a, b) => (b === here || !b) - (a === here || !a));
    ensureCatList();
    const par = Math.max(1, Math.min(16, Number(S.scanParallel) || 6));
    const hits = [];
    let moved = false;
    let lost = false;
    let at = here; // the category the session is on now
    for (const cat of order) {
      if (cat && cat !== at && W.catList) {
        await replay(categoryRequest(cat));
        moved = true;
        at = cat;
      }
      const found = [];
      await pool(groups.get(cat), par, async (c) => {
        const probe = probeFor(c.code);
        const hit = onProbe(c, await replay(probe), { ...probe, retried: true }, true);
        if (hit) found.push([...hit, probe]);
        if (W.info[c.code] && W.info[c.code].wrongCategory && !cat) lost = true;
      });
      // Direct: everything this category has open for courses you hold nothing in, at once, while the session is here.
      const now = Date.now();
      const direct = directOn() && !st.grab ? pickBatch(found.filter(([c]) => !holds(c) && (W.cool[c.code] || 0) <= now).sort(([a], [b]) => !!b.priority - !!a.priority)) : [];
      const results = [];
      await pool(direct, 1, async ([c, ev, probe]) => { // one at a time: each Register right after its own course page
        W.cool[c.code] = Date.now() + 5000;
        results.push([c, ev, await directRegister(c, ev, probe)]);
      });
      for (const [c, ev, res] of results) {
        if (res === "page") hits.push([c, ev]); // this one goes through the page
        else if (res.transient) {
          W.cool[c.code] = 0; // not VTOP's answer (network, refused, server error): simply again next round
          if (!W.info[c.code] || W.info[c.code].transientAt !== res.text) log(`${c.code}: ${res.text} — trying again`, "bad");
          if (W.info[c.code]) W.info[c.code].transientAt = res.text;
        } else await directResult(c, ev, res);
      }
      for (const [c, ev] of found) if (!direct.some(([d]) => d === c)) hits.push([c, ev]);
      if (W.paused || W.fails) break;
    }
    // Switch back only when the page on screen is a list or course page that needs the session where it was.
    // Otherwise stay: the next round then starts on the right category, one request instead of three.
    if (moved && (st.page === "list" || st.page === "course" || st.grab)) await restoreSession(here);
    else if (moved) W.sessionCat = at;
    W.rounds = (W.rounds || 0) + 1;
    // Courses whose category we don't know yet: look them up in every list (in the background).
    if (lost && W.catList && Date.now() - (st.discoveredAt || 0) > 120000) discoverCategories();
    // One grab at a time: ★ first, then a course you hold nothing in, then the better rank.
    hits.sort(([a, x], [b, y]) => !!b.priority - !!a.priority || holds(a) - holds(b) || x.rank - y.rank);
    if (hits.length && !st.grab) opportunity(...hits[0]);
    render();
  }

  function onProbe(course, res, probe, collect) {
    W.checks++;
    const code = course.code;
    if (!res.status || res.status >= 500 || res.status === 429) {
      W.fails++;
      const cap = Math.max(10, Number(S.backoffMax) || 60) * 1000;
      const wait = res.status === 429 ? cap : Math.min(cap, 1000 * 2 ** Math.min(W.fails, 10));
      W.backoffUntil = Date.now() + wait;
      if (W.fails === 1 || W.fails % 5 === 0) log(`VTOP ${res.status || res.error || "error"} — backing off ${Math.round(wait / 1000)}s`, "bad");
      return render();
    }
    W.fails = 0;
    const { doc, cands, pageText } = parseResponse(res.text || "");
    if (!cands.length && isListDoc(doc) && !holds(course)) {
      // Session is on another category: VTOP answered with that category's list, not this course.
      // Switch to the course's own category when the lists told us which one it is.
      const own = catFor(code);
      const ctx = own && W.catList ? { ...categoryRequest(own), label: own } : probe.ctx || (W.probes[probe.derived] || {}).ctx;
      W.info[code] = { ...(W.info[code] || { picks: [] }), at: Date.now(), wrongCategory: listLabel(doc) || "another category" };
      if (ctx && autoOn() && !probe.retried) {
        log(`${code}: VTOP is on “${W.info[code].wrongCategory}”, switching back to “${ctx.label || "its category"}”`, "info");
        W.inflight = true;
        const here = sessionCat(); // the category on screen
        replay(ctx)
          .then(() => replay(probe))
          .then(async (again) => {
            // Put the session back where the page is, so a Proceed click on screen still works.
            if (here !== own || !own) await restoreSession(here);
            W.inflight = false;
            onProbe(course, again, { ...probe, retried: true });
          });
        return render();
      }
      if (!W.info[code].warned) {
        W.info[code].warned = true;
        log(`${code}: VTOP is on “${W.info[code].wrongCategory}”; open the category this course is in`, "bad");
      }
      return render();
    }
    if (!cands.length) {
      // Logged out = the answer is a login / session-expired page, or VTOP redirected us to one.
      // (A URL that merely contains "/login/" isn't enough: post-login pages can live under it.)
      const redirected = res.url && probe.url && res.url.split("#")[0] !== new URL(probe.url, location.href).href.split("#")[0];
      if (LOGIN_RE.test(res.text || "") || (redirected && /\/(login|logout|sessiontimedout)\b|SessionTimedOut/i.test(res.url))) {
        W.paused = "session";
        log("VTOP session ended — log in again to resume watching", "bad");
        beep("bad");
        notify("FFCS watch paused", "Your VTOP session ended. Log in again and reopen course registration.", "Session");
        return render();
      }
      if (holds(course)) {
        // VTOP doesn't reopen a registered course's page; it sends back a course list instead.
        W.bad[code] = "held";
        log(`${code}: registered, so VTOP won't show its seats here. Use View / Modify to change teacher`, "info");
        return render();
      }
      if (probe.derived === "built") return builtFailed(code, res);
      if (probe.derived) {
        W.bad[code] = true;
        log(`${code}: can't check it in the background yet`, "bad");
        return render();
      }
      W.misses[code] = (W.misses[code] || 0) + 1;
      if (W.misses[code] >= 3) {
        delete W.probes[code];
        store({ probes: W.probes });
        log(`${code}: background check stopped working — will relearn it`, "bad");
      }
      return render();
    }
    if (probe.derived) {
      // Borrowed request: only trust it once VTOP answers with this very course.
      const seen = detectCourse(cands, pageText);
      if (!seen || seen.code !== code) {
        if (probe.derived === "built") return builtFailed(code, res);
        W.bad[code] = true;
        log(`${code}: borrowed check returned another course — skipping it`, "bad");
        return render();
      }
      W.probes[code] = { ...probe, derived: undefined, at: Date.now() };
      store({ probes: W.probes });
      log(`Checking ${code} in the background too`, "ok");
    }
    W.misses[code] = 0;
    const evals = evaluate(course, cands);
    recordSeats(course, cands, evals, res.ms);
    W.info[code].wrongCategory = "";
    let ev = bestOpen(course, evals, rankLimit(course));
    if (!ev && !holds(course) && rescueNeeded() && rescueExtend(course)) ev = bestOpen(course, evaluate(course, cands), Infinity);
    W.info[code].canTake = !!ev;
    autoAdd(course);
    if (!collect) render();
    if (!ev) {
      clashSwap(course, evals);
      return;
    }
    // Without seat counts on the page every class looks open, so try at most every 45 s.
    if (W.info[code].blind) {
      if ((W.blindAt[code] || 0) > Date.now() - blindMs()) return;
      W.blindAt[code] = Date.now();
    }
    if (collect) return [course, ev];
    opportunity(course, ev);
  }

  function opportunity(course, ev) {
    const now = Date.now();
    const code = course.code;
    if ((W.cool[code] || 0) > now) return;
    const seats = W.info[code] && W.info[code].picks[ev.rank - 1] && W.info[code].picks[ev.rank - 1].seats;
    const label = `#${ev.rank} ${describe(ev)}${seats != null ? ` · ${seats} seat${seats === 1 ? "" : "s"}` : ""}`;
    const upgrade = holds(course);
    if (S.mode !== "auto" || (upgrade && !S.allowSwap)) {
      W.cool[code] = now + 60000;
      log(`${code}: ${label} is open${upgrade ? " — better than yours" : ""}`, "ok");
      beep("ok");
      notify(`${code}: seat open`, `${label}. ${S.mode !== "auto" ? "Switch to Auto to grab seats automatically." : "Turn on swaps in Settings to take it automatically."}`, "Open");
      return;
    }
    W.cool[code] = now + 15000;
    st.grab = { code, rank: ev.rank, stage: upgrade ? "drop" : "add", drops: upgrade ? [code] : [], dropped: [], held: upgrade ? plan.status[code].choiceId : null, at: now };
    st.note = "";
    log(`${code}: ${label} open — grabbing`, "ok");
    beep("hit");
    if (upgrade) dropFor(st.grab);
    else if (st.page === "list") actOnList(false);
    else openRegistration(false);
    schedule(); // the course may sit in another category: the next scan switches there
  }

  /* ------------------------------------------------------------ drops (View / Modify → Delete → Yes) */

  /** A page control by its exact label ("View / Modify", "Home"). */
  function control(re) {
    return Array.from(document.querySelectorAll("[onclick], a, button, input[type=button]")).find(
      (b) => !isOurs(b) && visible(b) && b.children.length <= 2 && re.test(clean(b.textContent || b.value))
    );
  }

  function goViewModify() {
    if (throttled("lastAdvanceAt", 700)) return;
    const view = control(/^view\s*\/\s*modify$/i);
    if (!view) {
      const g = st.grab;
      st.grab = null;
      if (g) W.cool[g.code] = Date.now() + 120000;
      log("No View / Modify button on this page — can't drop from here", "bad");
      return;
    }
    st.lastAdvanceAt = Date.now();
    log("Opening View / Modify to drop", "info");
    realClick(view);
  }

  /** Swap step 1: delete the course(s) in the way, one by one, from View / Modify. */
  function dropFor(g, reg) {
    const code = (g.drops || [])[0];
    if (!code) {
      g.stage = "add";
      return schedule();
    }
    if (!registeredPage()) return goViewModify(); // the page on screen, not what we last thought it was
    reg = reg || readRegistered();
    if (!reg[code]) return void onDropped(code, "not on View / Modify any more");
    if (throttled("lastAdvanceAt", 600)) return;
    const btn = Array.from(document.querySelectorAll("button, input[type=button], a")).find(
      (b) => !isOurs(b) && visible(b) && DROP_RE.test(clean(b.textContent || b.value || b.title)) &&
        (String(b.getAttribute("data-parameter1") || "").includes(`_${code}_`) || textOf(b.closest("tr") || b).toUpperCase().includes(code))
    );
    if (!btn) {
      // The page may be mid-change: reload View / Modify a couple of times before giving up.
      if ((g.noBtn = (g.noBtn || 0) + 1) <= 2) return goViewModify();
      st.grab = null;
      W.cool[g.code] = Date.now() + 120000;
      log(`${code}: no Delete button for it on View / Modify — left as it is`, "bad");
      return;
    }
    st.lastAdvanceAt = Date.now();
    st.awaitingResult = { code, choiceId: (plan.status[code] || {}).choiceId, at: Date.now(), kind: "drop" };
    log(`${code}: pressing Delete${g.code !== code ? ` (to make room for ${g.code})` : ""}`, "info");
    realClick(btn);
  }

  /** VTOP's "Delete Registered Course(s) — Do you want to delete…? Yes / No" page. */
  function deletePage() {
    const form = document.querySelector("form#DeleteConfirmation, form[name=DeleteConfirmation]");
    const text = document.body ? document.body.innerText : "";
    if (!form && !/do\s+you\s+want\s+to\s+delete/i.test(text)) return null;
    const scope = form || document;
    const yes = Array.from(scope.querySelectorAll("button, input[type=button], input[type=submit]")).find((b) => !isOurs(b) && visible(b) && /^yes$/i.test(clean(b.textContent || b.value)));
    if (!yes) return null;
    const id = (scope.querySelector("input[name=courseId], #courseId") || {}).value || yes.getAttribute("data-parameter1") || "";
    const code = (/_([A-Z]{3,5}\d{3}[A-Z]?)_/.exec(id) || /\b([A-Z]{3,5}\d{3}[A-Z]?)\b/.exec(text.replace(/Delete Registered Course/i, "")) || [])[1] || "";
    return { code, yes, otp: scope.querySelector("input[name=mailOTP], #mailOTP") };
  }

  /** Answer the delete page, only for a drop the sniper started. An e-mail OTP is yours to type. */
  function onDeletePage(d) {
    const g = st.grab;
    if (!g || g.stage !== "drop" || !autoOn() || !d.code || d.code !== g.drops[0]) return;
    const otp = d.otp;
    if (otp && !otp.dataset.ffcsOtp) {
      otp.dataset.ffcsOtp = "1";
      otp.addEventListener("input", schedule); // typing doesn't change the page, so listen for it
    }
    if (otp && otp.type !== "hidden" && clean(otp.value).length < 5) {
      if (!g.otp) {
        g.otp = Date.now();
        g.at = Date.now();
        // Every drop needs you there, so blind looks inside held courses stop (a known better seat still asks).
        if (!W.otpNeeded) log("VTOP wants an e-mail OTP for each drop: looking inside courses you hold is paused (known better seats still ask you)", "info");
        W.otpNeeded = true;
        const ask = Array.from(document.querySelectorAll("button, input[type=button], a")).find((b) => !isOurs(b) && visible(b) && /(send|get|generate|resend).*otp/i.test(clean(b.textContent || b.value)));
        if (ask) realClick(ask);
        try {
          otp.focus();
        } catch (_) {
          /* not focusable */
        }
        log(`${d.code}: VTOP wants the e-mail OTP to drop it — type it and it continues`, "bad");
        beep("hit");
        notify(`${d.code}: type the e-mail OTP`, `Dropping ${d.code} for ${g.code} needs the OTP VIT just e-mailed you. Type it on VTOP; the sniper presses Yes and carries on.`, "Session");
      }
      return;
    }
    if (st.awaitingResult && st.awaitingResult.kind === "drop" && st.awaitingResult.confirmed) return;
    if (throttled("lastSubmitAt", 800)) return;
    st.lastSubmitAt = Date.now();
    st.awaitingResult = { code: d.code, choiceId: (plan.status[d.code] || {}).choiceId, at: Date.now(), kind: "drop", confirmed: true };
    log(`${d.code}: confirming the drop`, "info");
    later(() => realClick(d.yes), Math.max(0, Number(S.clickDelay) || 0));
  }

  /** A drop went through: on to the next one, or to registering the course it was for. */
  async function onDropped(code, why) {
    const prev = plan.status[code] || {};
    delete W.bad[code]; // its page opens again now
    if (st.regCodes) st.regCodes = st.regCodes.filter((x) => x !== code);
    plan.status[code] = { state: "dropped", choiceId: prev.choiceId, at: Date.now(), msg: String(why || "").slice(0, 200) };
    const g = st.grab;
    if (g) {
      g.drops = (g.drops || []).filter((x) => x !== code);
      g.dropped = [...(g.dropped || []), code];
      g.at = Date.now();
      g.otp = 0;
      if (!g.drops.length) g.stage = "add";
    }
    st.lastAdvanceAt = 0; // nothing to wait for: go and register at once
    log(`${code}: dropped${g && g.code !== code ? ` to make room for ${g.code} — it is re-registered around it next` : g ? ` — taking the best open class now` : ""}`, "ok");
    await guard(() => F.savePlan(plan));
    schedule();
  }

  /** ★ course: a better class is open but a lower-priority course you hold sits in its slot → drop that, take this. */
  function clashSwap(course, evals) {
    if (!course.priority || holds(course) || !autoOn() || !S.allowSwap || st.grab || (W.cool[course.code] || 0) > Date.now()) return;
    const blocked = evals.find((e) => (e.state === "ok" || e.state === "pending-lab") && clashes(course, e));
    if (!blocked) return;
    const by = clashingWith(course, blocked);
    if (!by.length || by.some((c) => c.priority)) return;
    W.cool[course.code] = Date.now() + 60000;
    // Each course dropped must have somewhere else to go: a ranked class (not seen full, right half) clear of the
    // new class and of everything else you keep. Otherwise it's not dropped; you're told instead.
    const keep = new Set(F.cellsOf(F.choiceSlots(blocked.choice)).map(String));
    for (const c of plan.courses) {
      if (c.code === course.code || !holds(c) || by.includes(c)) continue;
      const ch = c.choices.find((x) => x.id === plan.status[c.code].choiceId);
      if (ch) F.cellsOf(F.choiceSlots(ch)).forEach((cell) => keep.add(String(cell)));
    }
    const stuck = by.filter((c) => !c.choices.some((ch) => ch.id !== plan.status[c.code].choiceId && !choiceOffHalf(ch) && !seenFull(c.code, ch) && !F.cellsOf(F.choiceSlots(ch)).some((cell) => keep.has(String(cell)))));
    if (stuck.length) {
      log(`${course.code} ★: #${blocked.rank} is open, but ${stuck.map((c) => c.code).join(", ")} would have no other class to go to — not dropped`, "bad");
      notify(`${course.code} ★: #${blocked.rank} is open`, `${describe(blocked)} clashes with ${by.map((c) => c.code).join(", ")}, and ${stuck.map((c) => c.code).join(", ")} has no other ranked class that fits, so nothing was dropped. Drop it yourself on View / Modify if ${course.code} matters more.`, "Open");
      beep("hit");
      return;
    }
    st.grab = { code: course.code, rank: blocked.rank, stage: "drop", drops: by.map((c) => c.code), dropped: [], held: null, why: "clash", at: Date.now() };
    log(`${course.code} ★: #${blocked.rank} ${describe(blocked)} is open — dropping ${by.map((c) => c.code).join(", ")} to make room`, "ok");
    beep("hit");
    notify(`${course.code} ★: taking #${blocked.rank}`, `${describe(blocked)}. Dropping ${by.map((c) => c.code).join(", ")} (lower priority, same slot); ${by.length > 1 ? "they are" : "it is"} re-registered around it.`, "Grab");
    dropFor(st.grab);
  }

  /** Free seats your own class had when last seen (the theory row; labs are often not listed). */
  function heldSeats(course) {
    const ch = course.choices.find((x) => x.id === plan.status[course.code].choiceId);
    const snap = seatSnapshot[course.code];
    if (!ch || !snap) return null;
    const row = (p) => snap.rows.find((r) => r.ids.includes(p.classId)) || snap.rows.find((r) => r.slots.some((x) => F.sameSlot(x, p.slot)) && F.facultyMatches(p.faculty, r.fac));
    const n = [ch.theory, ch.lab].filter(Boolean).map(row).filter((r) => r && r.seats != null).map((r) => r.seats);
    return n.length ? { n: Math.min(...n), at: snap.at } : null;
  }

  /** A course you hold where a better teacher might be open, and your own class can surely be taken back. */
  function peekTarget() {
    if (!S.peekDrop || !S.allowSwap || !autoOn() || st.grab || st.awaitingResult || W.otpNeeded) return null;
    const every = Math.max(0.2, Number(S.peekMins) || 5) * 60000;
    const margin = Math.max(1, Number(S.peekMargin) || 5);
    const now = Date.now();
    const list = plan.courses.filter((c) => {
      if (!c.enabled || !holds(c) || (W.cool[c.code] || 0) > now) return false;
      const rank = heldRank(c);
      if (rank === Infinity || rank <= 1) return false; // nothing better ranked, or a teacher not in your list (can't take it back)
      if (now - Math.max(W.peekAt[c.code] || 0, plan.status[c.code].at || 0) < every) return false;
      // Worth a look only if a better pick could be taken at all: right half, no clash with your other courses.
      if (!c.choices.slice(0, rank - 1).some((ch) => !choiceOffHalf(ch) && !clashes(c, { choice: ch }))) return false;
      // Aggressive (margin 1): VTOP hides a held course's seats, so look anyway — drop, read the real seats,
      // take the best open class, else re-take your own freed seat. Only the ~1-2 s drop window is exposed.
      if (margin <= 1) return true;
      const seats = heldSeats(c);
      if (!seats) {
        if (!W.peekNote[c.code]) {
          W.peekNote[c.code] = true;
          log(`${c.code}: never saw its seats before you registered, so it won't be dropped for a look (Scan all before registering helps)`, "info");
        }
        return false;
      }
      const stale = now - seats.at > 30 * 60000; // not seen for a while: ask for twice the cushion
      return seats.n >= margin * (stale ? 2 : 1);
    });
    list.sort((a, b) => !!b.priority - !!a.priority || heldRank(b) - heldRank(a));
    return list[0] || null;
  }

  function startPeek(course) {
    const code = course.code;
    W.peekAt[code] = Date.now();
    const seats = heldSeats(course);
    st.grab = { code, rank: heldRank(course) - 1, stage: "drop", drops: [code], dropped: [], held: plan.status[code].choiceId, why: "peek", at: Date.now() };
    log(`${code}: VTOP hides seats of courses you hold — dropping your #${heldRank(course)}${seats ? ` (${seats.n} free seats)` : ""} for a look, then taking the best open class`, "info");
    dropFor(st.grab);
  }

  /* ------------------------------------------------------------ minimum credits, by hook or by crook */

  const creditOf = (code, classId) => {
    const r = rawByCode(code).find((x) => x[1] === classId);
    return r ? Number(r[3]) || 0 : 0;
  };
  /** A course's credits whatever the teacher: one theory + one lab from the offered list. */
  function courseCredits(code) {
    const rows = rawByCode(code);
    const th = rows.find((r) => !F.isLabSlot(r[2]));
    const lb = rows.find((r) => F.isLabSlot(r[2]));
    return (th ? Number(th[3]) || 0 : 0) + (lb ? Number(lb[3]) || 0 : 0);
  }
  /** Credits you hold: every course on View / Modify (planned or not) plus what the sniper registered since. */
  function heldCredits() {
    const codes = new Set([...(st.regCodes || []), ...plan.courses.filter(holds).map((c) => c.code)]);
    let n = 0;
    for (const code of codes) {
      const c = plan.courses.find((x) => x.code === code);
      const ch = c && holds(c) && c.choices.find((x) => x.id === plan.status[code].choiceId);
      n += (ch && [ch.theory, ch.lab].filter(Boolean).reduce((k, p) => k + creditOf(code, p.classId), 0)) || courseCredits(code);
    }
    return n;
  }
  /** Below your minimum (and View / Modify has been read, so the count is real): any seat beats none. */
  const rescueNeeded = () => Number(S.minCredits) > 0 && !!st.syncedAt && heldCredits() < Number(S.minCredits);

  /** Every option of a course from the offered list + VTOP in your theory half, best first. */
  function allOptions(course) {
    const RK = R();
    const RAW = globalThis.FFCS_CATALOG;
    if (!RK || !RAW) return [];
    const code = course.code;
    const c = RK.liveCatalog({ titles: RAW.titles, classes: rawByCode(code) }, seatSnapshot[code] ? { [code]: seatSnapshot[code] } : {}, {}).catalog.get(code);
    if (!c) return [];
    const needLab = c.theory.length > 0 && c.lab.length > 0;
    const score = (o) => RK.optionScore({ theory: o.theory && { ...o.theory, code }, lab: o.lab && { ...o.lab, code } });
    const part = (p) => p && { classId: p.classId, slot: p.slot, faculty: p.faculty, erp: p.erp };
    return F.optionsFor(c)
      .filter((o) => !needLab || (o.theory && o.lab))
      .map((o) => ({ o, off: halfRule() && o.theory && RK.offHalf(o, S.theoryTime) ? 1 : 0, s: score(o) }))
      .filter((x) => !x.off)
      .sort((a, b) => b.s - a.s)
      .map(({ o }) => ({ id: o.id, theory: part(o.theory), lab: part(o.lab) }));
  }

  /** Below the minimum and nothing ranked is open: rank in every other teacher in your theory half (removed ones too). */
  function rescueExtend(course) {
    if (course.choices.some((x) => x.rescue)) return false; // done already
    const have = new Set(course.choices.map((x) => x.id));
    const more = allOptions(course).filter((x) => !have.has(x.id)).map((x) => ({ ...x, rescue: true }));
    if (!more.length) return false;
    course.choices.push(...more);
    log(`${course.code}: below ${S.minCredits} credits (${heldCredits()} now) — any teacher will do (still ${S.theoryTime !== "any" && halfRule() ? `${S.theoryTime} theory only` : "no clashes"}), +${more.length} classes`, "bad");
    guard(() => F.savePlan(plan));
    return true;
  }

  /**
   * Last resort: every course you want is registered, hopeless or out of seats, and you're still short. Switch on the
   * next course from your list that's turned off (one at a time; ★ first, then your order) with every teacher ranked.
   */
  function rescueCourses() {
    if (!rescueNeeded() || !autoOn() || st.grab || Date.now() - (st.rescueAt || 0) < 90000) return;
    const hopeless = (c) => {
      const info = W.info[c.code];
      return c.choices.some((x) => x.rescue) && info && Date.now() - info.at < 60000 && !info.canTake;
    };
    if (plan.courses.some((c) => c.enabled && !holds(c) && !st.skip.has(c.code) && !hopeless(c))) return; // something can still work
    // At most one humanities / management course: never switch on a second one.
    const elective = (c) => /^[A-Z]{2}(HUM|MGT)\d/.test(c.code);
    const haveElective = plan.courses.some((c) => elective(c) && (c.enabled || holds(c)));
    const next = plan.courses
      .filter((c) => !c.enabled && !c.rescueTried && !holds(c) && !(haveElective && elective(c)) && (liveCourses[c.code] || rawByCode(c.code).length))
      .sort((a, b) => !!b.priority - !!a.priority)[0];
    if (!next) return;
    st.rescueAt = Date.now();
    next.enabled = true;
    next.rescueTried = true;
    next.choices = allOptions(next).map((x) => ({ ...x, rescue: true }));
    log(`Still ${heldCredits()}/${S.minCredits} credits and nothing else is open — switching on ${next.code} ${next.title || ""}`, "bad");
    beep("hit");
    notify(`Minimum credits: trying ${next.code}`, `You hold ${heldCredits()} of ${S.minCredits} credits and none of your courses has a seat, so ${next.code} (switched off in your plan) is being tried too.`, "Grab");
    guard(() => F.savePlan(plan));
  }

  /* ------------------------------------------------------------ better teachers join your ranks */

  /** Last seen full (or no seats) on VTOP. */
  function seenFull(code, choice) {
    const snap = seatSnapshot[code];
    if (!snap) return false;
    return [choice.theory, choice.lab].filter(Boolean).some((p) => {
      const r = snap.rows.find((x) => x.ids.includes(p.classId));
      return r && (r.full || r.seats === 0);
    });
  }
  /** The class a course you don't hold yet is expected to get: its first pick not seen full (and not a clash fallback). */
  const expectedOf = (course) => course.choices.find((ch) => !ch.alt && !seenFull(course.code, ch)) || course.choices[0] || null;

  /** Cells of what your other courses hold, or the class they're planned to get. For a ★ course, only ★ plans count. */
  function takenCells(course) {
    const taken = new Set();
    for (const o of plan.courses) {
      if (o.code === course.code || !o.enabled) continue;
      const ch = holds(o) ? o.choices.find((x) => x.id === plan.status[o.code].choiceId) : course.priority && !o.priority ? null : expectedOf(o);
      if (ch) for (const cell of F.cellsOf(F.choiceSlots(ch))) taken.add(String(cell));
    }
    return taken;
  }

  /**
   * Teachers ranked last because they clashed with another course's plan ("if room"): once your real timetable
   * (what you hold + what the rest will get) leaves their slot free, move them up to where their rating belongs.
   * For a course you hold, that makes them an upgrade target.
   */
  function promoteFreed(course) {
    const RK = R();
    if (!RK || !course.enabled || !course.choices.some((x) => x.alt)) return false;
    const code = course.code;
    const score = (o) => RK.optionScore({ theory: o.theory && { ...o.theory, code }, lab: o.lab && { ...o.lab, code } });
    const taken = takenCells(course);
    let moved = false;
    for (const ch of course.choices.filter((x) => x.alt)) {
      if (choiceOffHalf(ch) || F.cellsOf(F.choiceSlots(ch)).some((cell) => taken.has(String(cell)))) continue;
      const s = score(ch);
      const from = course.choices.indexOf(ch);
      const to = course.choices.findIndex((x) => !x.alt && score(x) < s);
      delete ch.alt;
      moved = true;
      if (to >= 0 && to < from) {
        course.choices.splice(from, 1);
        course.choices.splice(to, 0, ch);
        log(`${code}: ${(ch.theory || ch.lab).faculty} ${F.choiceSlots(ch)} fits your timetable now — moved up to #${to + 1} (${s.toFixed(2)}★)`, "ok");
      }
    }
    return moved;
  }

  const rawByCode = (code) => {
    if (!rawByCode.m) {
      rawByCode.m = new Map();
      for (const c of (globalThis.FFCS_CATALOG || { classes: [] }).classes) (rawByCode.m.get(c[0]) || rawByCode.m.set(c[0], []).get(c[0])).push(c);
    }
    return rawByCode.m.get(code) || [];
  };

  /**
   * VTOP shows a teacher (often one missing from the PDF) who rates better than some of your picks: rank them
   * in by score, above the picks they beat. Never one you removed, one in the other theory half, or one that
   * clashes with what you hold (for a ★ course, only other ★ courses count).
   */
  function autoAdd(course) {
    const RK = R();
    const RAW = globalThis.FFCS_CATALOG;
    if (!S.autoAddBetter || !RK || !RAW || !course.enabled || !course.choices.length || course.choices.length >= 80) return;
    const code = course.code;
    const snap = seatSnapshot[code];
    if (!snap || !snap.rows.length) return;
    autoAdd.seen = autoAdd.seen || {};
    if (autoAdd.seen[code] === snap.at) return;
    autoAdd.seen[code] = snap.at;
    const c = RK.liveCatalog({ titles: RAW.titles, classes: rawByCode(code) }, { [code]: snap }, {}).catalog.get(code);
    if (!c) return;
    const shown = (p) => snap.rows.some((r) => r.ids.includes(p.classId) || (r.slots.some((x) => F.sameSlot(x, p.slot)) && F.facultyMatches(p.faculty, r.fac)));
    const score = (o) => RK.optionScore({ theory: o.theory && { ...o.theory, code }, lab: o.lab && { ...o.lab, code } });
    const taken = takenCells(course);
    const have = new Set(course.choices.map((x) => x.id));
    const haveTheory = new Set(course.choices.map((x) => x.theory && x.theory.classId).filter(Boolean));
    const gone = new Set(course.removed || []);
    const needLab = c.theory.length > 0 && c.lab.length > 0; // embedded course: a theory without its lab can't be registered
    const floor = Math.min(...course.choices.map(score));
    const seenTheory = new Set();
    const add = F.optionsFor(c)
      .filter((o) => !have.has(o.id) && !gone.has(o.id) && (!o.theory || !haveTheory.has(o.theory.classId)))
      .filter((o) => (needLab ? o.theory && o.lab : true) && shown(o.theory || o.lab))
      .filter((o) => !choiceOffHalf(o) && !F.cellsOf(F.choiceSlots(o)).some((cell) => taken.has(String(cell))))
      .filter((o) => !o.theory || (!seenTheory.has(o.theory.classId) && seenTheory.add(o.theory.classId))) // one lab per theory: its usual pairing
      .map((o) => ({ o, s: score(o) }))
      .filter((x) => x.s > floor + 0.05)
      .sort((a, b) => b.s - a.s)
      .slice(0, Math.min(6, 80 - course.choices.length));
    if (!add.length) return;
    const part = (p) => p && { classId: p.classId, slot: p.slot, faculty: p.faculty, erp: p.erp };
    for (const { o, s } of add) {
      let at = course.choices.findIndex((x) => score(x) < s);
      if (at < 0) at = course.choices.length;
      course.choices.splice(at, 0, { id: o.id, theory: part(o.theory), lab: part(o.lab), auto: true });
      log(`${code}: ${(o.theory || o.lab).faculty} (${s.toFixed(2)}★) is on VTOP and rates better — ranked #${at + 1}`, "ok");
    }
    guard(() => F.savePlan(plan));
  }

  /* ------------------------------------------------------------ scan everything */

  /**
   * The category to register a course under. VTOP can list one course in several (University Core, Open Elective…)
   * and the category decides which credit basket it counts in: the one you chose in the planner wins, then the one it
   * was found in, then any other it's listed in. A category VTOP refused it under is skipped for that course.
   */
  function catFor(code) {
    const c = plan && plan.courses.find((x) => x.code === code);
    const lc = liveCourses[code] || {};
    const bad = (st.catBad && st.catBad[code]) || [];
    if (c && c.cat && !bad.includes(c.cat)) return c.cat;
    if (lc.cat && !bad.includes(lc.cat)) return lc.cat;
    return (lc.cats || []).find((x) => !bad.includes(x)) || (c && c.cat) || lc.cat || "";
  }
  function noteCat(code, cat) {
    if (!cat || !liveCourses[code]) return;
    const cats = liveCourses[code].cats || (liveCourses[code].cat ? [liveCourses[code].cat] : []);
    if (!cats.includes(cat)) cats.push(cat);
    liveCourses[code].cats = cats;
  }

  /** Which category list a course appeared in, so a scan can switch the session there first. */
  function noteCategory(doc, body) {
    const m = /(?:^|&)registrationOption=([^&]+)/.exec(body || "");
    const cat = m ? decodeURIComponent(m[1]) : null;
    let added = false;
    for (const tr of doc.querySelectorAll("tr")) {
      const t = textOf(tr);
      const code = (/^\s*([A-Z]{3,5}\d{3}[A-Z]?)\b/.exec(t) || [])[1];
      const hasBtn = !!tr.querySelector("button, input[type=button], a[onclick]");
      // Rows without a button count too ("BAHUM202 - Title - TH" with no Proceed): you can see the course, the scan can try it.
      if (!code || (!hasBtn && !/^\s*[A-Z]{3,5}\d{3}[A-Z]?\s*-\s*\S/.test(t))) continue;
      if (hasBtn) W.keys[code] = rowKeys(tr);
      const title = (/^[A-Z]{3,5}\d{3}[A-Z]?\s*-\s*(.+?)(?:\s*-\s*[A-Z]{2,4})?\s*(\||$)/.exec(t) || [])[1] || "";
      const prev = liveCourses[code] || {};
      liveCourses[code] = { title: title.trim() || prev.title || "", cat: cat || prev.cat || "", cats: prev.cats || (prev.cat ? [prev.cat] : []), at: Date.now() };
      noteCat(code, cat);
      added = true;
    }
    if (added) saveLive();
  }

  /** Every category's list, fetched together: which category each course is in. Puts the session back afterwards. */
  async function discoverCategories() {
    if (st.discovering || !W.catList) return;
    st.discovering = true;
    st.discoveredAt = Date.now();
    const here = sessionCat();
    const cats = W.regOptions || ["COMP", "NC", "UCC", "OEC", "PCC", "CON", "RR"];
    try {
      await pool(cats, Math.max(1, Math.min(16, Number(S.scanParallel) || 6)), async (cat) => {
        const res = await replay(categoryRequest(cat));
        noteCategory(parseResponse(res.text || "").doc, `registrationOption=${cat}`);
      });
      log(`Found the category of ${Object.values(liveCourses).filter((c) => c.cat).length} courses`, "info");
    } finally {
      await restoreSession(here);
      st.discovering = false;
    }
  }

  /** A category's list request with its page size widened so one request returns every course. */
  function categoryRequest(cat, page = 1) {
    const base = W.catList;
    const p = new URLSearchParams(base.body || "");
    p.set("registrationOption", cat);
    if (p.has("pageSize")) p.set("pageSize", "500");
    if (p.has("page")) p.set("page", String(page));
    return { ...base, body: p.toString() };
  }

  /** Run jobs with at most `n` requests in flight. */
  async function pool(items, n, fn) {
    let i = 0;
    const worker = async () => {
      while (i < items.length) await fn(items[i++]);
    };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  }

  /**
   * Fetch every course page in parallel. scope "plan": your planned courses; "all": every course VTOP lists.
   * VTOP only opens courses of the category the session is on, so it walks category by category
   * (discover each list, switch to it, fetch its courses together) and switches back at the end.
   */
  async function scanAll(scope = "all") {
    if (st.scanning || !plan) return;
    if (!Object.values(W.probes).some((p) => !p.derived)) {
      log("Open one course page first, so the scan knows how VTOP loads courses", "bad");
      return;
    }
    const par = Math.max(1, Math.min(16, Number(S.scanParallel) || 6));
    const started = Date.now();
    const here = sessionCat();
    st.scanning = { total: 0, done: 0, found: 0, phase: "Finding courses" };
    st.scanHits = [];
    st.lastFullScan = Date.now();
    saveScan();
    render();
    try {
      // 1. Discover: every category's full list (one request each, all at once).
      const cats = W.catList ? W.regOptions || ["COMP", "NC", "UCC", "OEC", "PCC", "CON", "RR"] : [];
      if (cats.length) {
        await pool(cats, par, async (cat) => {
          const res = await replay(categoryRequest(cat));
          const { doc } = parseResponse(res.text || "");
          noteCategory(doc, `registrationOption=${cat}`);
          // VTOP may cap the page size; fetch the remaining pages too.
          const total = Number((doc.querySelector("#totalPage") || {}).value || 1);
          if (total > 1) {
            await pool(Array.from({ length: total - 1 }, (_, k) => k + 2), par, async (page) => {
              const more = await replay(categoryRequest(cat, page));
              noteCategory(parseResponse(more.text || "").doc, `registrationOption=${cat}`);
            });
          }
        });
      }
      // 2. Which courses to open.
      const want = new Set(plan.courses.map((c) => c.code));
      if (scope === "all") Object.keys(liveCourses).forEach((c) => want.add(c));
      const jobs = [...want].map((code) => ({ code, cat: catFor(code), probe: probeFor(code) })).filter((j) => j.probe);
      st.scanning.total = jobs.length;
      st.scanning.phase = "Opening courses";
      const byCat = new Map();
      for (const j of jobs) (byCat.get(j.cat) || byCat.set(j.cat, []).get(j.cat)).push(j);
      // 3. Category by category: switch the session there, then open its courses together.
      const retry = [];
      for (const [cat, list] of byCat) {
        if (cat && W.catList) await replay(categoryRequest(cat));
        await pool(list, par, async (j) => {
          const res = await replay(j.probe);
          if (scanResult(j, res)) st.scanning.found++;
          else retry.push(j);
          st.scanning.done++;
          saveScan();
          render();
        });
      }
      // Unknown category and the session's one didn't fit: try them under each known category.
      if (retry.length && W.catList) {
        for (const cat of cats) {
          if (!retry.length) break;
          await replay(categoryRequest(cat));
          const left = retry.splice(0);
          await pool(left, par, async (j) => {
            if (scanResult(j, await replay(j.probe))) {
              st.scanning.found++;
              if (liveCourses[j.code]) {
                liveCourses[j.code].cat = cat;
                noteCat(j.code, cat);
              }
            } else retry.push(j);
          });
        }
      }
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      log(`Scanned ${st.scanning.found}/${jobs.length} courses in ${secs}s${retry.length ? ` (${retry.length} wouldn't open)` : ""}`, "ok");
      notify("FFCS scan finished", `${st.scanning.found} courses checked in ${secs}s. Open the planner to see seats, new teachers and your timetable.`, "Grab");
    } catch (e) {
      log(`Scan stopped: ${e && e.message}`, "bad");
    } finally {
      await restoreSession(here); // put the session back on the category you were on
      st.scanning = null;
      saveScan(true);
      saveLive();
      render();
      // Act on the best opening the scan saw (one grab at a time; the rest come round on the next check).
      const hit = (st.scanHits || [])[0];
      st.scanHits = [];
      if (hit && !st.grab) opportunity(hit[0], hit[1]);
    }
  }

  /** Keep a scanned course page if VTOP really returned that course. */
  function scanResult(job, res) {
    const { cands, pageText } = parseResponse((res && res.text) || "");
    if (!cands.length || !pageText.includes(job.code)) return false;
    const course = plan.courses.find((c) => c.code === job.code && c.enabled);
    if (course) {
      const evals = evaluate(course, cands);
      recordSeats(course, cands, evals, res.ms);
      // A planned course with a better open class than yours: the scan is as good as a watch check.
      const ev = watchOn() && bestOpen(course, evals, rankLimit(course));
      if (ev) st.scanHits.push([course, ev]);
      autoAdd(course);
    } else snapshot(job.code, cands, titleNear(pageText, job.code));
    if (job.probe.derived && !W.probes[job.code]) W.probes[job.code] = { ...job.probe, derived: undefined, at: Date.now() };
    return true;
  }

  function saveScan(done) {
    const s = st.scanning;
    store({ scan: done || !s ? { running: false, at: Date.now() } : { running: true, ...s, at: Date.now() } });
  }

  // Background tabs get their timers throttled, so the background script also pings us.
  let lastHello = 0;
  function hello() {
    const on = watchOn();
    if (Date.now() - lastHello < 10000 && hello.on === on) return;
    lastHello = Date.now();
    hello.on = on;
    try {
      send({ type: "watch", on, gap: gapMs() });
    } catch (_) {
      /* extension reloaded */
    }
  }

  /** This copy is orphaned: stop everything, take the panel and page marks away, hand dialogs back. */
  function retire() {
    document.documentElement.dataset.ffcsDirect = "0";
    if (dead) return;
    dead = true;
    clearInterval(mainLoop);
    clearTimeout(timer);
    try {
      observer.disconnect();
    } catch (_) {
      /* not observing yet */
    }
    setAccept(false); // never leave VTOP's confirm() auto-accepted by a copy that can't watch it any more
    clearMarks();
    const host = document.getElementById("ffcs-sniper-host");
    if (host) host.remove();
    window.__ffcsSniper = false;
    for (const done of pending.values()) done({ status: 0, error: "extension reloaded", ms: 0 });
    pending.clear();
  }

  const mainLoop = setInterval(() => {
    if (!alive()) return retire();
    hello();
    checkSchedule();
    captchaAssist();
    tick();
    if (st.retryAt && Date.now() >= st.retryAt) {
      st.retryAt = 0;
      retryOpen();
    }
    const counting = startTime() && S.startDone !== S.startAt && startTime() > Date.now();
    if (st.page === "closed" || ((watchOn() || counting) && Date.now() - (render.at || 0) > 1000)) render();
  }, 250);

  const observer = new MutationObserver((records) => {
    if (dead) return;
    for (const r of records) {
      const nodes = [...r.addedNodes, ...r.removedNodes];
      if (nodes.some((n) => n.nodeType === 1 ? !isOurs(n) && !n.classList.contains("ffcs-badge") : n.nodeType === 3 && !isOurs(n.parentElement))) {
        schedule();
        return;
      }
    }
  });

  /* ------------------------------------------------------------ page marks */

  function injectPageStyle() {
    if (document.getElementById("ffcs-sniper-page-style")) return;
    const s = document.createElement("style");
    s.id = "ffcs-sniper-page-style";
    s.textContent = `
      .ffcs-mark { box-shadow: inset 4px 0 0 #3fa96b !important; background-color: rgba(63,169,107,.10) !important; }
      .ffcs-mark.ffcs-top { box-shadow: inset 4px 0 0 #3fa96b, 0 0 0 2px #3fa96b !important; background-color: rgba(63,169,107,.20) !important; }
      .ffcs-mark.ffcs-full { box-shadow: inset 4px 0 0 #d8663a !important; background-color: rgba(216,102,58,.10) !important; }
      .ffcs-list { box-shadow: inset 4px 0 0 #3a464e !important; }
      .ffcs-list.ffcs-next { box-shadow: inset 4px 0 0 #3fa96b, 0 0 0 2px #3fa96b !important; background-color: rgba(63,169,107,.12) !important; }
      .ffcs-list.ffcs-done { box-shadow: inset 4px 0 0 #3fa96b !important; opacity: .7; }
      .ffcs-badge { display: inline-flex !important; align-items: center; gap: 4px; margin: 0 6px 0 0 !important; padding: 1px 7px !important;
        border-radius: 999px !important; font: 700 11px/16px "IBM Plex Sans", system-ui, sans-serif !important; letter-spacing: .02em;
        background: #3fa96b !important; color: #0b0e11 !important; vertical-align: middle; white-space: nowrap; }
      .ffcs-badge.ffcs-b-full { background: #d8663a !important; color: #fff !important; }
      .ffcs-badge.ffcs-b-muted { background: #3a464e !important; color: #e6edea !important; }
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  function clearMarks() {
    document.querySelectorAll(".ffcs-badge").forEach((b) => b.remove());
    document.querySelectorAll(".ffcs-mark, .ffcs-list").forEach((el) => el.classList.remove("ffcs-mark", "ffcs-top", "ffcs-full", "ffcs-list", "ffcs-next", "ffcs-done"));
  }

  function badge(row, text, cls) {
    const b = document.createElement("span");
    b.className = `ffcs-badge ${cls || ""}`;
    b.textContent = text;
    const host = row.tagName === "TR" ? row.cells[0] || row : row;
    host.prepend(b);
  }

  function mark(evals) {
    injectPageStyle();
    const done = new Set();
    for (const ev of evals) {
      for (const c of [ev.th, ev.lb]) {
        if (!c || done.has(c.row)) continue;
        done.add(c.row);
        c.row.classList.add("ffcs-mark");
        if (c.full) c.row.classList.add("ffcs-full");
        if (st.chosen === ev || (st.chosen && (st.chosen.th === c || st.chosen.lb === c))) c.row.classList.add("ffcs-top");
        badge(c.row, `#${ev.rank}${c.full ? " FULL" : ""}`, c.full ? "ffcs-b-full" : "");
      }
    }
  }

  function markList() {
    injectPageStyle();
    const next = nextCourse();
    const order = plan.courses.filter((c) => c.enabled);
    for (const r of st.listRows) {
      const idx = order.findIndex((c) => c.code === r.code);
      const status = plan.status[r.code];
      r.row.classList.add("ffcs-list");
      if (status && status.state === "registered") {
        r.row.classList.add("ffcs-done");
        badge(r.row, "✓ DONE");
      } else if (next && next.code === r.code) {
        r.row.classList.add("ffcs-next");
        badge(r.row, `NEXT · ${idx + 1}/${order.length}`);
      } else {
        badge(r.row, `${idx + 1}/${order.length}`, "ffcs-b-muted");
      }
    }
  }

  /* ------------------------------------------------------------ panel */

  let shadow;
  function mountPanel() {
    if (document.getElementById("ffcs-sniper-host")) return;
    const host = document.createElement("div");
    host.id = "ffcs-sniper-host";
    host.style.cssText = "all:initial;position:fixed;z-index:2147483646;";
    placePanel(host);
    shadow = host.attachShadow({ mode: "open" });
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = api.runtime.getURL("content/panel.css");
    shadow.appendChild(link);
    const root = document.createElement("div");
    root.className = "root enter";
    setTimeout(() => root.classList.remove("enter"), 400);
    shadow.appendChild(root);
    shadow.addEventListener("click", onPanelClick);
    shadow.addEventListener("change", onPanelChange);
    document.documentElement.appendChild(host);
  }

  function placePanel(host = document.getElementById("ffcs-sniper-host")) {
    if (!host) return;
    const pos = S.panelPos || "br";
    host.style.top = pos[0] === "t" ? "16px" : "auto";
    host.style.bottom = pos[0] === "b" ? "16px" : "auto";
    host.style.left = pos[1] === "l" ? "16px" : "auto";
    host.style.right = pos[1] === "r" ? "16px" : "auto";
  }

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const PAGE_LABEL = {
    idle: "Waiting for a registration page",
    list: "Course list",
    course: "Course page",
    "course-unknown": "Course page · not in your plan",
    closed: "Registration not open yet",
    options: "Choosing a category",
    registered: "Your registered courses",
    delete: "Dropping a course",
  };

  const STATE_LABEL = { ok: "available", "pending-lab": "theory ready", full: "full", missing: "not listed", rejected: "rejected", "off-half": "wrong half" };

  function render() {
    if (!shadow) return;
    render.at = Date.now();
    const root = shadow.querySelector(".root");
    const enabled = plan ? plan.courses.filter((c) => c.enabled && c.choices.length) : [];
    const doneCount = enabled.filter((c) => plan.status[c.code] && plan.status[c.code].state === "registered").length;
    const pct = enabled.length ? Math.round((doneCount / enabled.length) * 100) : 0;

    if (st.collapsed) {
      root.innerHTML = `
        <button class="pill ${S.armed ? "armed" : ""}" data-act="expand" title="FFCS Sniper">
          <span class="dot"></span><b>FFCS</b><span>${doneCount}/${enabled.length}</span>
        </button>`;
      return;
    }

    let body = "";
    if (!plan || !plan.courses.length) {
      body = `<div class="empty">No plan yet. Rank your teachers in the planner first.<button class="btn primary" data-act="planner">Open planner</button></div>`;
    } else if (st.page === "course" && st.course) {
      const held = heldRank(st.course);
      // Long (fully ranked) lists: the top few, your target and your class; the rest folded, so the log stays in view.
      const show = Math.max(5, (st.chosen && st.chosen.rank) || 0, held === Infinity ? 0 : held);
      const rows = st.picks
        .filter((ev) => ev.rank <= show)
        .map((ev) => {
          const chosen = st.chosen && st.chosen.choice.id === ev.choice.id;
          const c = ev.choice;
          const fac = (c.theory || c.lab).faculty;
          const clash = (ev.state === "ok" || ev.state === "pending-lab") && clashes(st.course, ev);
          return `<li class="pick ${clash ? "full" : ev.state} ${chosen ? "chosen" : ""}">
            <span class="rank">${ev.rank}</span>
            <span class="who"><b>${esc(fac)}</b><small>${esc(F.choiceSlots(c))}${seatsOf(ev) != null ? ` · ${seatsOf(ev)} seats` : ""}</small></span>
            <span class="tag">${chosen ? "target" : held === ev.rank ? "yours" : clash ? "clash" : STATE_LABEL[ev.state]}</span></li>`;
        })
        .join("");
      body = `
        <div class="ctx"><span class="code">${esc(st.course.code)}</span><span class="title">${esc(st.course.title)}</span></div>
        <ol class="picks">${rows || '<li class="muted">No teachers ranked for this course.</li>'}${st.picks.length > show ? `<li class="more muted">+ ${st.picks.length - show} more ranked below (${st.picks.slice(show).filter((ev) => ev.state === "ok").length} open)</li>` : ""}</ol>
        ${st.chosen && st.chosen.rank === 0 ? '<p class="warn">All ranked teachers gone — holding your slot with another teacher.</p>' : ""}
        ${!st.chosen ? '<p class="bad">None of your picks are available here.</p>' : ""}
        <div class="actions">
          <button class="btn primary" data-act="grab" ${st.chosen ? "" : "disabled"}>Grab now <kbd>Alt⇧G</kbd></button>
        </div>`;
    } else if (st.page === "list") {
      const next = nextCourse();
      body = `
        <div class="ctx"><span class="title">${next ? `Next: <b>${esc(next.code)}</b> ${esc(next.title)}` : "Every planned course is done 🎉"}</span></div>
        <div class="actions"><button class="btn primary" data-act="next" ${next ? "" : "disabled"}>Open next course <kbd>Alt⇧N</kbd></button></div>`;
    } else if (st.page === "closed") {
      const secs = st.retryAt ? Math.max(0, Math.ceil((st.retryAt - Date.now()) / 1000)) : null;
      body = `<div class="ctx"><span class="title">${S.armed && S.retryWhenClosed ? `Retrying in <b>${secs ?? "…"}s</b>` : "Arm the sniper to keep retrying until it opens."}</span></div>`;
    } else if (enabled.length && doneCount === enabled.length) {
      body = `<div class="ctx"><span class="title">All ${enabled.length} planned courses registered. 🎉</span></div>`;
    } else {
      body = `<div class="ctx muted"><span class="title">Open <b>Course Registration</b> in VTOP. Sniper takes over from there.</span></div>`;
    }

    const watchHtml = renderSchedule() + renderWatch();
    const logHtml = st.log
      .slice(0, S.logBig ? 80 : Math.max(0, Number(S.logLines) || 0))
      .map((l) => `<li class="${l.kind}"><time>${l.t}</time>${esc(l.msg)}</li>`)
      .join("");

    root.innerHTML = `
      <section class="panel ${S.armed ? "armed" : ""} ${S.logBig ? "biglog" : ""}">
        <header>
          <div class="brand"><span class="dot"></span>FFCS Sniper</div>
          <label class="switch" title="Arm / disarm (Alt⇧A)">
            <input type="checkbox" data-set="armed" ${S.armed ? "checked" : ""}><span class="track"><span class="thumb"></span></span>
            <span class="state">${S.armed ? "ARMED" : "OFF"}</span>
          </label>
          <button class="icon" data-act="collapse" title="Minimise">–</button>
        </header>
        <div class="seg" role="radiogroup">
          <button data-mode="assist" class="${S.mode === "assist" ? "on" : ""}" title="Pre-select your teacher; you press Register">Assist</button>
          <button data-mode="auto" class="${S.mode === "auto" ? "on" : ""}" title="Select, press Register, confirm, move to next course">Auto</button>
        </div>
        ${watchHtml}
        <div class="status"><span class="page">${PAGE_LABEL[st.page] || ""}</span>
          <span class="progress"><span style="width:${pct}%"></span></span><span class="count">${doneCount}/${enabled.length}</span>${Number(S.minCredits) > 0 && st.syncedAt ? `<span class="count ${heldCredits() < Number(S.minCredits) ? "short" : ""}" title="Credits you hold / your minimum">${heldCredits()}/${S.minCredits} cr</span>` : ""}</div>
        ${body}
        ${logHtml ? `<div class="logbox"><div class="loghead">Log<button class="link" data-act="biglog" title="Bigger text, wider panel, more lines">${S.logBig ? "Smaller" : "Bigger"}</button></div><ul class="log">${logHtml}</ul></div>` : ""}
        <footer>
          <button class="link" data-act="planner">Planner</button>
          <button class="link" data-act="settings">Settings</button>
          <button class="link" data-act="scanall" title="Fetch every course VTOP offers you, all at once (seats, teachers). Shift-click: only your planned courses.">${st.scanning ? `Scanning ${st.scanning.done}/${st.scanning.total || "…"}` : "Scan all"}</button>
          <button class="link" data-act="rescan">Rescan</button>
          <button class="link" data-act="debug" title="Copy a structural snapshot of this page for troubleshooting">Copy debug</button>
        </footer>
      </section>`;
  }

  function seatsOf(ev) {
    const parts = [ev.th, ev.lb].filter(Boolean);
    return parts.length && parts.every((p) => p.seats != null) ? Math.min(...parts.map((p) => p.seats)) : null;
  }

  const ago = (t) => {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
  };

  function renderSchedule() {
    const t = startTime();
    if (!t || S.startDone === S.startAt || Date.now() > t) return "";
    const at = new Date(t).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
    return `<div class="sched"><b>Starts in ${countdown(t)}</b><small>${esc(at)} · ${S.startMode === "assist" ? "Assist" : "Auto"}${S.startWatch ? " + watch" : ""}. Log in before then.</small></div>`;
  }

  function renderWatch() {
    const on = !!S.watch;
    let sub;
    const targets = watchTargets();
    const probed = targets.filter((c) => probeFor(c.code)).length;
    if (!on) sub = "Off. Checks for free seats all day (add/drop)";
    else if (!S.armed) sub = "Arm the sniper to start";
    else if (W.paused === "session") sub = "Paused: VTOP logged you out";
    else if (!targets.length) sub = "Every course already has your #1 🎉";
    else if (!inHours()) sub = `Sleeping: active ${S.watchFrom || "00:00"}–${S.watchUntil || "23:59"}`;
    else if (!probed) sub = "Open Course Registration to start";
    else sub = `${probed}/${targets.length} courses · every ${gapMs() / 1000}s${W.cycleMs ? ` · full sweep ${Math.round(W.cycleMs / 1000)}s` : ""}`;

    let list = "";
    if (on && S.armed && targets.length && st.page !== "course") {
      list = targets
        .slice(0, 10)
        .map((c) => {
          const info = W.info[c.code];
          const hr = heldRank(c);
          const have = holds(c) ? (hr === Infinity ? "have ?" : `have #${hr}`) : "none";
          let best = "not checked";
          let cls = "";
          if (!probeFor(c.code)) best = W.bad[c.code] === "held" ? "registered" : W.bad[c.code] ? "can't check" : "learning…";
          else if (info && info.wrongCategory) best = "other category";
          else if (info) {
            const open = info.picks.find((p) => p.rank < rankLimit(c) && (p.state === "ok" || p.state === "pending-lab"));
            const top = info.picks[0];
            if (open) {
              best = `#${open.rank} open${open.seats != null ? ` · ${open.seats}` : ""}`;
              cls = "hot";
            } else best = top ? `#1 ${top.seats != null ? `${top.seats} seats` : top.state === "missing" ? "not listed" : "full"}` : "—";
          }
          const g = st.grab && st.grab.code === c.code;
          return `<li class="${cls} ${g ? "grab" : ""}"><b>${esc(c.code)}</b><span class="have">${have}</span><span class="best">${g ? (st.grab.stage === "drop" ? "dropping…" : "grabbing…") : best}</span><time>${info ? ago(info.at) : ""}</time></li>`;
        })
        .join("");
      list = `<ul class="wlist">${list}</ul>`;
    }
    return `
      <div class="watch ${on && S.armed && !W.paused ? "live" : ""}">
        <label class="switch" title="Seat watch (Alt⇧W)">
          <input type="checkbox" data-set="watch" ${on ? "checked" : ""}><span class="track"><span class="thumb"></span></span>
        </label>
        <div class="wtext"><b>Seat watch</b><small>${esc(sub)}</small></div>
        ${W.paused ? '<button class="btn tiny" data-act="resume">Resume</button>' : ""}
      </div>${list}`;
  }

  async function updateSettings(patch) {
    if (!alive()) return retire();
    plan = await F.getPlan();
    plan.settings = { ...plan.settings, ...patch };
    S = plan.settings;
    await guard(() => F.savePlan(plan));
    render();
    schedule();
  }

  function onPanelClick(e) {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.mode) return updateSettings({ mode: btn.dataset.mode });
    switch (btn.dataset.act) {
      case "collapse":
        st.collapsed = true;
        render();
        break;
      case "expand":
        st.collapsed = false;
        render();
        break;
      case "grab":
        if (st.page === "course") actOnCoursePage(true);
        break;
      case "next":
        actOnList(true);
        break;
      case "planner":
        send({ type: "open-planner" });
        break;
      case "settings":
        send({ type: "open-planner", hash: "settings" });
        break;
      case "biglog":
        updateSettings({ logBig: !S.logBig });
        break;
      case "rescan":
        st.tried = {};
        scan();
        log("Rescanned page", "info");
        break;
      case "debug":
        copyDebug();
        break;
      case "scanall":
        scanAll(e.shiftKey ? "plan" : "all");
        break;
      case "resume":
        W.paused = "";
        W.fails = 0;
        W.backoffUntil = 0;
        log("Watching again", "ok");
        break;
    }
  }

  function onPanelChange(e) {
    const t = e.target;
    if (t.dataset.set === "armed") {
      updateSettings({ armed: t.checked });
      if (t.checked && beforeStart()) log(`Armed — it waits for your start time (${new Date(F.whenOf(S.startAt)).toLocaleTimeString()}). Clear Start automatically at in Settings to go now.`, "info");
      else log(t.checked ? `Armed (${S.mode})` : "Disarmed", t.checked ? "ok" : "info");
    } else if (t.dataset.set === "watch") {
      updateSettings({ watch: t.checked });
      log(t.checked ? "Seat watch on" : "Seat watch off", t.checked ? "ok" : "info");
    }
  }

  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.altKey || !e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === "g" && st.page === "course") actOnCoursePage(true);
      else if (k === "n") actOnList(true);
      else if (k === "a") updateSettings({ armed: !S.armed });
      else if (k === "w") updateSettings({ watch: !S.watch });
      else return;
      e.preventDefault();
    },
    true
  );

  function copyDebug() {
    const tables = Array.from(document.querySelectorAll("table")).filter((t) => !isOurs(t)).slice(0, 12).map((t) => ({
      header: headerOf(t),
      rows: Array.from(t.rows).slice(0, 4).map((r) => expand(r).map((c) => clean(c.textContent).slice(0, 60))),
      inputs: Array.from(t.querySelectorAll("input, button, select")).slice(0, 8).map((i) => `${i.tagName.toLowerCase()}[type=${i.type}][name=${i.name}] ${clean(i.textContent || i.value).slice(0, 30)}`),
    }));
    const snapshot = {
      url: location.pathname,
      page: st.page,
      candidates: st.candidates.slice(0, 20).map((c) => ({ slots: c.slots, faculty: c.faculty.slice(0, 50), seats: c.seats, full: c.full, input: c.isInput })),
      tables,
      buttons: Array.from(document.querySelectorAll("button, input[type=button], input[type=submit]")).filter((b) => !isOurs(b) && visible(b)).slice(0, 30).map((b) => clean(b.textContent || b.value).slice(0, 40)),
    };
    navigator.clipboard.writeText(JSON.stringify(snapshot, null, 1)).then(
      () => log("Debug snapshot copied to clipboard", "ok"),
      () => log("Clipboard blocked by the browser", "bad")
    );
  }

  /* ------------------------------------------------------------ boot */

  async function boot() {
    plan = await F.getPlan();
    S = plan.settings;
    st.collapsed = !!S.startCollapsed;
    if (!/404|not found|error/i.test(document.title)) store({ lastVtopUrl: location.origin + location.pathname.replace(/[^/]*$/, "") });
    const saved = await api.storage.local.get(["probes", "seats", "liveCourses"]);
    Object.assign(liveCourses, saved.liveCourses || {});
    for (const [code, pr] of Object.entries(saved.probes || {})) {
      if (!safeRequest(pr)) continue;
      if (pr.ctx && !listRequest(pr.ctx)) pr.ctx = null;
      W.probes[code] = pr;
    }
    Object.assign(seatSnapshot, saved.seats || {});
    guard(async () => Object.assign(seatHist, (await api.storage.local.get("seatHist")).seatHist || {}));
    if (S.recordPages) guard(() => recordPage());
    api.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "start") {
        startScheduled();
        return;
      }
      if (msg && msg.type === "scan") {
        scanAll(msg.scope);
        return;
      }
      if (msg && msg.type === "tick") {
        hello();
        tick();
        if (st.retryAt && Date.now() >= st.retryAt) {
          st.retryAt = 0;
          retryOpen();
        }
      }
    });
    // Coming back from the login page means a fresh session.
    if (W.paused) W.paused = "";
    mountPanel();
    render();
    scan();
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: false });
    api.storage.onChanged.addListener(async (changes, area) => {
      if (area !== "local" || !changes.plan) return;
      plan = changes.plan.newValue || F.emptyPlan();
      plan.settings = { ...F.DEFAULT_SETTINGS, ...(plan.settings || {}) };
      plan.status = plan.status || {};
      S = plan.settings;
      placePanel();
      schedule();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
