/* Opens the planner, shows notifications, keeps the seat watcher ticking, and runs the schedule
 * (remind → arm at the start time → disarm at the stop time).
 * Browsers throttle timers in background tabs (Chrome: down to once a minute),
 * so while a VTOP tab is watching, this pings it at the watch interval instead. */
const api = globalThis.browser || globalThis.chrome;

function openPlanner(hash) {
  return api.tabs.create({ url: api.runtime.getURL("planner/planner.html") + (hash ? `#${hash}` : "") });
}

const VTOP_URLS = ["https://vtopregcc.vit.ac.in/*", "https://vtopreg.vit.ac.in/*", "https://vtopcc.vit.ac.in/*", "https://vtop.vit.ac.in/*", "https://vtop.vitap.ac.in/*", "https://vtop.vitbhopal.ac.in/*"];
const watchers = new Map(); // tabId -> { gap, seen }
let loop = 0;

function pump() {
  clearTimeout(loop);
  if (!watchers.size) return;
  const gap = Math.min(...[...watchers.values()].map((w) => w.gap));
  loop = setTimeout(() => {
    const now = Date.now();
    for (const [tabId, w] of watchers) {
      if (now - w.seen > 120000) {
        watchers.delete(tabId); // the tab stopped saying hello
        continue;
      }
      Promise.resolve(api.tabs.sendMessage(tabId, { type: "tick" })).catch(() => watchers.delete(tabId));
    }
    pump();
  }, Math.max(250, Math.round(gap / 4)));
}

/* ---------------- phone alerts (ntfy.sh) ---------------- */

/** The same alert on your phone, through ntfy.sh, when you've set a topic (Settings → Alerts). Never throws. */
async function phone(title, message, topicOverride) {
  try {
    const plan = topicOverride ? null : (await api.storage.local.get("plan")).plan;
    const topic = String(topicOverride || (plan && plan.settings && plan.settings.phoneTopic) || "").trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(topic)) return false;
    // JSON publishing: titles and messages in any language, no header encoding.
    const r = await fetch("https://ntfy.sh/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic, title: String(title || "FFCS Sniper").slice(0, 120), message: String(message || "").slice(0, 1000), tags: ["dart"], priority: 4 }),
    });
    return r.ok;
  } catch (e) {
    return false;
  }
}

api.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg) return;
  if (msg.type === "open-planner") openPlanner(msg.hash);
  else if (msg.type === "phone-test") {
    phone("FFCS Sniper test", "Phone alerts work. You'll get registrations, swaps and logouts here.", msg.topic).then((ok) => reply({ ok }));
    return true; // reply comes later
  } else if (msg.type === "notify") {
    api.notifications.create({
      type: "basic",
      iconUrl: api.runtime.getURL("icons/icon128.png"),
      title: String(msg.title || "FFCS Sniper").slice(0, 80),
      message: String(msg.message || "").slice(0, 240),
      priority: 2,
    });
    phone(msg.title, msg.message);
  } else if (msg.type === "scan") {
    // From the planner: run the scan in the VTOP tab (the one watching, else any open one).
    const send = (id) => Promise.resolve(api.tabs.sendMessage(id, { type: "scan", scope: msg.scope })).catch(() => {});
    // Prefer the tab that's watching, else the most recently used registration tab (not a stale error page).
    if (watchers.size) [...watchers.keys()].slice(0, 1).forEach(send);
    else
      api.tabs.query({ url: VTOP_URLS }).then((tabs) => {
        const live = tabs.filter((t) => !/404|not found|error/i.test(t.title || "")).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
        (live.length ? live : tabs).slice(0, 1).forEach((t) => send(t.id));
      });
  } else if (msg.type === "watch" && sender.tab) {
    if (msg.on) watchers.set(sender.tab.id, { gap: Number(msg.gap) || 2000, seen: Date.now() });
    else watchers.delete(sender.tab.id);
    pump();
  }
});

api.tabs.onRemoved.addListener((tabId) => {
  watchers.delete(tabId);
  pump();
});

api.notifications.onClicked.addListener(async () => {
  const [tab] = await api.tabs.query({ url: VTOP_URLS });
  if (tab) {
    api.tabs.update(tab.id, { active: true });
    api.windows.update(tab.windowId, { focused: true });
  }
});

/* ---------------- keep the laptop awake ---------------- */

/** From the reminder until the stop time (or while armed), stop the laptop sleeping: a sleeping laptop registers nothing. */
async function keepAwake() {
  if (!api.power) return; // Firefox has no power API
  const plan = await getPlan();
  const s = (plan && plan.settings) || {};
  const now = Date.now();
  const start = whenOf(s.startAt);
  const stop = whenOf(s.stopAt);
  const remind = start ? start - Math.max(15, Number(s.remindMins) || 0) * 60000 : null;
  const inWindow = (remind && now >= remind && (!stop || now < stop)) || (s.armed && (!stop || now < stop));
  // "display": on Linux Brave/Chrome send it as a screensaver inhibit, which idle daemons (hypridle, GNOME, KDE) honour;
  // it also keeps the system awake. "system" alone isn't seen by some of them.
  if (inWindow && s.keepAwake !== false) api.power.requestKeepAwake("display");
  else api.power.releaseKeepAwake();
}
api.alarms.create("ffcs-awake", { periodInMinutes: 1 });

/* ---------------- schedule ---------------- */

const whenOf = (local) => {
  const t = local ? new Date(local).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};

async function getPlan() {
  return (await api.storage.local.get("plan")).plan || null;
}

/** (Re)create the alarms from the plan's schedule. */
async function schedule() {
  const plan = await getPlan();
  const s = (plan && plan.settings) || {};
  await api.alarms.clear("ffcs-remind");
  await api.alarms.clear("ffcs-start");
  await api.alarms.clear("ffcs-stop");
  const now = Date.now();
  const start = whenOf(s.startAt);
  if (start && start > now && s.startDone !== s.startAt) {
    const remind = start - Math.max(0, Number(s.remindMins) || 0) * 60000;
    if (remind < start && remind > now + 1000) api.alarms.create("ffcs-remind", { when: remind });
    api.alarms.create("ffcs-start", { when: start });
  }
  const stop = whenOf(s.stopAt);
  if (stop && stop > now) api.alarms.create("ffcs-stop", { when: stop });
}

function notify(title, message) {
  api.notifications.create({ type: "basic", iconUrl: api.runtime.getURL("icons/icon128.png"), title, message, priority: 2 });
  phone(title, message);
}

/** The registration tab to use: the one you used last that isn't an error page; else open one. */
async function registrationTab(open) {
  const tabs = await api.tabs.query({ url: VTOP_URLS });
  const live = tabs.filter((t) => !/404|not found|error/i.test(t.title || "")).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (live[0] || !open) return live[0] || null;
  const { lastVtopUrl } = await api.storage.local.get("lastVtopUrl");
  return api.tabs.create({ url: lastVtopUrl || "https://vtopregcc.vit.ac.in/", active: true });
}

async function startNow() {
  const plan = await getPlan();
  if (!plan) return;
  const s = plan.settings;
  if (s.startDone === s.startAt) return; // the tab beat us to it
  // Alarms can fire early (seconds, in a visible window): never arm before the second you set.
  const left = (whenOf(s.startAt) || 0) - Date.now();
  if (left > 0) return void setTimeout(startNow, left);
  s.armed = true;
  s.mode = s.startMode || "auto";
  if (s.startWatch) s.watch = true;
  s.startDone = s.startAt;
  plan.updatedAt = Date.now();
  await api.storage.local.set({ plan });
  const tab = await registrationTab(true);
  if (tab) {
    api.tabs.update(tab.id, { active: true });
    api.windows.update(tab.windowId, { focused: true });
    Promise.resolve(api.tabs.sendMessage(tab.id, { type: "start" })).catch(() => {});
  }
  notify("FFCS Sniper started", `Armed in ${s.mode === "auto" ? "Auto" : "Assist"} mode${s.startWatch ? " with seat watch" : ""}.`);
}

api.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "ffcs-awake") return void keepAwake();
  const plan = await getPlan();
  const s = (plan && plan.settings) || {};
  if (alarm.name === "ffcs-remind") {
    const tab = await registrationTab(true);
    if (tab) api.tabs.update(tab.id, { active: true });
    notify("FFCS starts soon", `Registration starts at ${new Date(whenOf(s.startAt)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Log in now and enter the captcha. The sniper takes over at the start time.`);
  } else if (alarm.name === "ffcs-start") {
    startNow();
  } else if (alarm.name === "ffcs-stop" && plan) {
    s.armed = false;
    plan.updatedAt = Date.now();
    await api.storage.local.set({ plan });
    notify("FFCS Sniper stopped", "The scheduled stop time was reached, so it's disarmed.");
  }
});

api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.plan) return;
  const a = ((changes.plan.oldValue || {}).settings) || {};
  const b = ((changes.plan.newValue || {}).settings) || {};
  if (a.startAt !== b.startAt || a.stopAt !== b.stopAt || a.remindMins !== b.remindMins || a.startDone !== b.startDone) schedule();
  if (a.armed !== b.armed || a.startAt !== b.startAt || a.stopAt !== b.stopAt || a.keepAwake !== b.keepAwake) keepAwake();
});
api.runtime.onStartup.addListener(schedule);
schedule();
keepAwake();

api.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") openPlanner();
});
