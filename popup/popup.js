(async () => {
  const F = globalThis.FFCS;
  const api = globalThis.browser || globalThis.chrome;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const VTOP = ["https://vtopregcc.vit.ac.in/*", "https://vtopreg.vit.ac.in/*", "https://vtopcc.vit.ac.in/*", "https://vtop.vit.ac.in/*", "https://vtop.vitap.ac.in/*", "https://vtop.vitbhopal.ac.in/*"];
  const REG_URL = "https://vtopregcc.vit.ac.in/LiveRegistration/";

  let plan = await F.getPlan();
  // credits of every class, to count planned / registered credits
  const credits = new Map();
  if (globalThis.FFCS_CATALOG) for (const c of globalThis.FFCS_CATALOG.classes) credits.set(c[1], Number(c[3]) || 0);
  const creditOf = (ch) => (ch ? [ch.theory, ch.lab].filter(Boolean).reduce((n, p) => n + (credits.get(p.classId) || 0), 0) : 0);

  const two = (n) => String(n).padStart(2, "0");
  function span(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (d) return `${d}d ${h}h ${two(m)}m`;
    return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
  }
  const at = (t, withDay) => new Date(t).toLocaleString([], { ...(withDay ? { weekday: "short" } : {}), hour: "2-digit", minute: "2-digit", second: "2-digit" });

  function renderHero() {
    const s = plan.settings;
    const now = Date.now();
    const start = F.whenOf(s.startAt);
    const stop = F.whenOf(s.stopAt);
    const remind = start ? start - Math.max(0, Number(s.remindMins) || 0) * 60000 : null;
    const started = start && s.startDone === s.startAt;
    const hero = $("hero");
    let cls = "idle", label = "No start time set", clock = s.armed ? "ARMED" : "OFF", when = "", next = "Set the second your slot opens in Settings → Schedule, or arm it by hand.";
    if (start && !started && start > now) {
      cls = remind && now >= remind ? "soon" : "";
      label = "Registration starts in";
      clock = span(start - now);
      when = at(start, true);
      next = remind && now >= remind
        ? `<b>Log in to VTOP now</b> (captcha, password). The sniper takes over at ${at(start)} by itself.`
        : `${remind && remind > now ? `At ${new Date(remind).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} a reminder opens VTOP: log in then. ` : ""}Keep the laptop plugged in, lid open.`;
    } else if (start && !started && start <= now) {
      cls = "soon";
      label = "Start time passed";
      clock = "—";
      next = "It didn't start (browser closed then?). Open VTOP and arm it, or set a new start time.";
    } else if (s.armed) {
      cls = "running";
      label = stop && stop > now ? "Running · stops in" : "Running";
      clock = stop && stop > now ? span(stop - now) : "ON";
      when = stop ? `until ${at(stop, true)}` : "";
      next = `${s.mode === "auto" ? "<b>Auto</b>: registering by itself" : "<b>Assist</b>: you press Register"}${s.watch ? ", seat watch looking for upgrades" : ""}. Keep the VTOP tab open; don't reload the extension.`;
    } else if (started) {
      label = "Started, now disarmed";
      clock = "OFF";
      next = "Switch on (top right) to let it register and watch again.";
    }
    hero.className = `hero ${cls}`;
    $("heroLabel").textContent = label;
    $("heroWhen").textContent = when;
    $("heroClock").textContent = clock;
    $("heroNext").innerHTML = next;
    const chips = [
      [s.mode === "auto" ? "Auto" : "Assist", s.mode === "auto" ? "ok" : "warn"],
      s.watch || s.startWatch ? ["Seat watch", "ok"] : ["No seat watch", "warn"],
      s.theoryTime !== "any" && [`${s.theoryTime} theory${s.theoryStrict ? " only" : ""}`, ""],
      s.keepAwake !== false && start && (now >= (remind || start) || s.armed) && (!stop || now < stop) && ["Keeping laptop awake", "ok"],
      s.phoneTopic && ["Phone alerts", "ok"],
      s.minCredits && [`Min ${s.minCredits} cr`, ""],
    ].filter(Boolean);
    $("chips").innerHTML = chips.map(([t, c]) => `<span class="chip ${c}">${esc(t)}</span>`).join("");
  }

  function render() {
    const s = plan.settings;
    $("armed").checked = s.armed;
    $("dot").classList.toggle("on", s.armed);
    const start = F.whenOf(s.startAt);
    const waiting = !s.armed && start && start > Date.now() && s.startDone !== s.startAt;
    $("statePill").textContent = s.armed ? "ARMED" : waiting ? "SCHEDULED" : "OFF";
    $("statePill").className = `pill ${s.armed ? "armed" : waiting ? "waiting" : ""}`;
    for (const b of document.querySelectorAll("#mode button")) b.classList.toggle("on", b.dataset.mode === s.mode);
    $("watch").checked = !!s.watch;
    renderHero();

    const on = plan.courses.filter((c) => c.enabled);
    let planned = 0, held = 0, n = 0;
    $("clist").innerHTML = on.length
      ? on.map((c) => {
          const st = plan.status[c.code];
          const reg = st && st.state === "registered";
          const ch = (reg && c.choices.find((x) => x.id === st.choiceId)) || c.choices[0];
          if (!c.choices.length) return `<li><span class="n">–</span><span class="what"><b>${esc(c.code)}</b><span>${esc(c.title || "")}</span></span><span class="st out" title="Nothing fits around your other courses">LEFT OUT</span></li>`;
          n++;
          planned += creditOf(c.choices[0]);
          if (reg) held += creditOf(ch);
          const fac = ch && (ch.theory || ch.lab).faculty;
          const started = start && s.startDone === s.startAt;
          const tag = reg ? `<span class="st reg" title="Registered">✓ HAVE</span>` : started && s.armed ? `<span class="st wait" title="Trying your ranked teachers">TRYING</span>` : `<span class="st" title="${c.choices.length} ranked teachers">${c.choices.length} PICKS</span>`;
          return `<li title="${esc(c.title || "")}${fac ? ` · #1 ${esc(fac)}` : ""}"><span class="n">${n}</span><span class="what"><b>${esc(c.code)}</b><span>${esc(reg ? fac : `#1 ${fac || "–"}`)}</span></span>${tag}</li>`;
        }).join("")
      : `<li><span class="empty">No courses yet. Open the planner to add them.</span></li>`;
    $("credits").textContent = held ? `${held} / ${planned} cr registered` : `${planned} cr planned`;
  }

  async function renderTab() {
    let tabs = [];
    try {
      tabs = await api.tabs.query({ url: VTOP });
    } catch (_) {
      /* no access */
    }
    const live = tabs.filter((t) => !/404|not found|error/i.test(t.title || "")).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const t = live[0];
    if (!t) {
      $("tabDot").className = "tdot warn";
      $("tabText").textContent = "No VTOP tab open";
      $("tabGo").textContent = "Open FFCS";
      $("tabGo").onclick = () => api.tabs.create({ url: REG_URL });
      return;
    }
    const right = /LiveRegistration/i.test(t.url || "");
    $("tabDot").className = `tdot ${right ? "ok" : "warn"}`;
    $("tabText").textContent = right ? `VTOP open: ${t.title || "registration"}${live.length > 1 ? ` (+${live.length - 1} more tabs: keep one)` : ""}` : `VTOP open, but not the live registration page`;
    $("tabText").title = t.url || "";
    $("tabGo").textContent = right ? "Show" : "Go to FFCS";
    $("tabGo").onclick = async () => {
      if (right) {
        await api.tabs.update(t.id, { active: true });
        await api.windows.update(t.windowId, { focused: true });
      } else await api.tabs.update(t.id, { url: REG_URL, active: true });
      window.close();
    };
  }

  async function patch(p) {
    plan = await F.getPlan();
    Object.assign(plan.settings, p);
    plan.updatedAt = Date.now();
    await F.savePlan(plan);
    render();
  }

  $("armed").addEventListener("change", (e) => patch({ armed: e.target.checked }));
  $("watch").addEventListener("change", (e) => patch({ watch: e.target.checked }));
  $("mode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) patch({ mode: b.dataset.mode });
  });
  const open = (hash) => () => {
    api.tabs.create({ url: api.runtime.getURL(`planner/planner.html${hash ? `#${hash}` : ""}`) });
    window.close();
  };
  $("openPlanner").addEventListener("click", open(""));
  $("openReady").addEventListener("click", open("ready"));
  $("openReviews").addEventListener("click", open("reviews"));
  $("openSettings").addEventListener("click", open("settings"));
  $("openGuide").addEventListener("click", open("guide"));

  api.storage.onChanged.addListener(async (changes, area) => {
    if (area === "local" && changes.plan && changes.plan.newValue) {
      plan = await F.getPlan();
      render();
    }
  });

  // Firefox treats MV3 host permissions as opt-in.
  if (api.permissions && api.permissions.contains) {
    const ok = await api.permissions.contains({ origins: VTOP });
    $("perm").hidden = ok;
    $("grant").addEventListener("click", async () => {
      const granted = await api.permissions.request({ origins: VTOP });
      $("perm").hidden = granted;
    });
  }

  render();
  renderTab();
  setInterval(renderHero, 1000);
  setInterval(renderTab, 5000);
})();
