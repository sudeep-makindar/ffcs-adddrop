/* FFCS Sniper — submit a ready Chennai login once, through VTOP's own button. */
(() => {
  "use strict";
  if (location.hostname !== "vtopregcc.vit.ac.in") return;
  const states = new WeakMap();
  const KEY = "ffcs-login-attempts";
  const WINDOW_MS = 5 * 60 * 1000;
  const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0 &&
    !/^(hidden|collapse)$/.test(getComputedStyle(el).visibility);
  const hash = (text) => {
    let n = 2166136261;
    for (let i = 0; i < text.length; i++) n = Math.imul(n ^ text.charCodeAt(i), 16777619);
    return (n >>> 0).toString(36);
  };
  let memory = { attempts: [], blocked: false };
  // "Remember my VTOP login on this computer" (Settings → Schedule, off unless you set it): kept only in this
  // browser's extension storage, used only to fill empty login fields on vtopregcc.vit.ac.in.
  let saved = null;
  try {
    const api = globalThis.browser || globalThis.chrome;
    Promise.resolve(api.storage.local.get("savedLogin")).then((g) => { saved = g && g.savedLogin && g.savedLogin.u && g.savedLogin.p ? g.savedLogin : null; }).catch(() => {});
    api.storage.onChanged.addListener((c, area) => {
      if (area === "local" && c.savedLogin) saved = c.savedLogin.newValue && c.savedLogin.newValue.u ? c.savedLogin.newValue : null;
    });
  } catch (_) { /* no extension storage (tests) */ }
  function fill(el, value) {
    if (!el || el.value || !value) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  function ledger(now) {
    let data = memory;
    try {
      const raw = sessionStorage.getItem(KEY);
      if (raw) data = JSON.parse(raw) || memory;
    } catch (_) { /* Keep retry guards working when browser storage is unavailable. */ }
    return { attempts: (Array.isArray(data.attempts) ? data.attempts : []).filter(a =>
      a && Number.isFinite(a.at) && now - a.at < WINDOW_MS && a.at <= now), blocked: data.blocked === true };
  }
  function save(data) {
    memory = data;
    try { sessionStorage.setItem(KEY, JSON.stringify(data)); } catch (_) { /* guarded in memory */ }
  }
  const reasons = new WeakMap();
  const startStates = new WeakMap();
  let startHistory = [];
  function finish(box, status, message) {
    reasons.set(box, message);
    return status;
  }
  globalThis.FFCSCaptchaLogin = {
    reason(box) { return reasons.get(box) || ""; },
    // The instructions page has no username/password or captcha input. It is a separate stage.
    advance(enabled, now = Date.now(), root = document) {
      if (!enabled) return "off";
      const button = Array.from(root.querySelectorAll('button, a, input[type="button"], input[type="submit"]')).find(el =>
        visible(el) && !el.closest?.("#ffcs-sniper-host") &&
        /^start\s+registration$/i.test(String(el.textContent || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()));
      if (!button) return "idle";
      if (button.disabled || button.matches?.(":disabled") || button.getAttribute("aria-disabled") === "true") return "waiting";
      const form = button.form;
      const target = button.getAttribute("formaction") || button.getAttribute("href") || form?.action;
      try {
        if (target && new URL(target, location.href).origin !== location.origin) return "manual";
      } catch (_) { return "manual"; }
      if (form?.checkValidity && !form.checkValidity()) return "waiting";
      const captcha = Array.from((form || root).querySelectorAll('input[type="text"], input:not([type])')).find(el =>
        visible(el) && /captcha/i.test(`${el.name} ${el.id} ${el.placeholder}`));
      if (captcha && !/^[A-HJ-NP-Z2-9]{6}$/i.test(captcha.value.trim())) return "waiting";
      let state = startStates.get(button);
      if (!state) {
        state = { seenAt: now, clicked: false };
        startStates.set(button, state);
        button.addEventListener("click", () => { state.clicked = true; });
      }
      if (state.clicked) return "submitted";
      if (now - state.seenAt < 500) return "waiting";
      // Preserve a short navigation budget across redirects, independently of login attempts.
      try {
        const saved = JSON.parse(sessionStorage.getItem("ffcs-start-attempts") || "null");
        if (Array.isArray(saved)) startHistory = saved;
      } catch (_) { /* retain memory budget */ }
      startHistory = startHistory.filter(at => Number.isFinite(at) && now - at < 60000 && at <= now);
      if (startHistory.length >= 3) return "paused";
      if (startHistory.length && now - startHistory[startHistory.length - 1] < 3000) return "waiting";
      state.clicked = true;
      startHistory.push(now);
      try { sessionStorage.setItem("ffcs-start-attempts", JSON.stringify(startHistory)); } catch (_) { /* memory budget */ }
      // Use the existing control so its navigation and CSRF handling remain intact.
      button.click();
      return "submitted";
    },
    tick(box, img, enabled, now = Date.now()) {
      const form = box.form;
      if (!form || !img || (img.complete && (img.naturalWidth !== 200 || img.naturalHeight !== 40))) return "manual";
      let state = states.get(form);
      if (!state) {
        state = { signature: "", readyAt: now, submitted: false };
        states.set(form, state);
        // Manual login also counts as an in-flight submission.
        form.addEventListener("submit", () => { state.submitted = true; state.submittedChallenge = state.activeChallenge; });
        form.addEventListener("input", (event) => {
          if (!event.isTrusted) return;
          state.readyAt = Date.now();
          const target = event.target;
          if (target.matches('input[name="username"], input[name="uname"], input[autocomplete="username"], #username, #uname, input[name="password"], input[autocomplete="current-password"], input[type="password"], #password')) {
            // After correcting credentials, permit a new attempt at the same challenge.
            state.submitted = false;
            state.corrected = true;
            const data = ledger(Date.now());
            data.blocked = false;
            save(data);
          }
        });
      }
      if (!enabled) { state.signature = ""; return finish(box, "off", "Automatic login is off. Press Sign In when ready."); }
      const username = form.querySelector('input[name="username"], input[name="uname"], input[autocomplete="username"], #username, #uname');
      const password = form.querySelector('input[name="password"], input[autocomplete="current-password"], input[type="password"], #password');
      // Saved login: fill only empty fields (what you type or your browser fills always wins), never after a refusal.
      if (saved && username && password && visible(username) && visible(password) && !ledger(now).blocked) {
        fill(username, saved.u);
        fill(password, saved.p);
      }
      const recaptcha = form.querySelector('[name="g-recaptcha-response"]');
      const waiting = !username || !password ? "Could not find the username or password field. Press Sign In manually."
        : !visible(box) || !visible(username) || !visible(password) ? "Waiting for the login fields to become visible."
        : box.disabled || box.readOnly || username.disabled || password.disabled ? "Waiting for VTOP to enable the login fields."
        : !username.value.trim() ? "Enter your VTOP username to sign in automatically."
        : !password.value ? "Enter or autofill your VTOP password to sign in automatically."
        : recaptcha && !recaptcha.value.trim() ? "Complete reCAPTCHA to continue."
        : !/^[A-HJ-NP-Z2-9]{6}$/i.test(box.value.trim()) ? "Waiting for a complete six-character captcha."
        : !img.complete ? "Waiting for the captcha image to load." : "";
      if (waiting) {
        state.signature = "";
        return finish(box, "waiting", waiting);
      }
      try {
        if (new URL(form.action || location.href, location.href).origin !== location.origin) return "manual";
      } catch (_) { return "manual"; }
      const errors = Array.from(form.ownerDocument.querySelectorAll('#info, .alert-danger, .error, [role="alert"]'))
        .filter(visible).map(el => el.textContent.trim()).join(" ");
      const data = ledger(now);
      if (!state.corrected && errors && /invalid|incorrect|wrong|failed|error|locked|blocked|exceeded|unsuccessful/i.test(errors) &&
          (!/captcha/i.test(errors) || /username|password|credentials|account|locked|blocked|exceeded/i.test(errors))) {
        data.blocked = true;
        save(data);
      }
      if (data.blocked || data.attempts.length >= 3) return "paused";
      const generation = globalThis.FFCSCaptcha?.generation(img) || 0;
      const challenge = hash(`${location.pathname}|${img.currentSrc || img.src}|${generation}`);
      state.activeChallenge = challenge;
      if (state.submitted && state.submittedChallenge !== challenge && /captcha/i.test(errors)) {
        state.submitted = false;
        state.signature = "";
      }
      if (state.submitted || (!state.corrected && data.attempts.some(a => a.challenge === challenge))) return "submitted";
      const button = Array.from(form.querySelectorAll('button, input[type="submit"], input[type="button"]')).find(el =>
        visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
        !/refresh|reload|reset|forgot/i.test(`${el.id} ${el.textContent} ${el.value}`) &&
        /sign\s*in|log\s*in|submit/i.test(`${el.id} ${el.textContent} ${el.value}`));
      if (!button || (form.checkValidity && !form.checkValidity())) {
        state.signature = "";
        return finish(box, "waiting", !button ? "Waiting for VTOP's Sign In button to become available." : "VTOP's form validation needs attention. Check the login fields.");
      }
      // Polling catches browser/password-manager autofill even when no input event fires.
      // An ephemeral fingerprint catches same-length autofill changes too. It is never persisted.
      const signature = `${challenge}|${box.value}|${hash(`${username.value}\0${password.value}`)}`;
      if (state.signature !== signature) {
        state.signature = signature;
        state.readyAt = now;
        return finish(box, "waiting", "Signing in automatically when typing has settled…");
      }
      if (now - state.readyAt < 800) return finish(box, "waiting", "Signing in automatically when typing has settled…");
      state.submitted = true;
      state.submittedChallenge = challenge;
      state.corrected = false;
      data.attempts.push({ at: now, challenge });
      save(data);
      // click() preserves VTOP's onclick validation, CSRF fields and submit handlers.
      button.click();
      return "submitted";
    },
  };
})();
