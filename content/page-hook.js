/* Runs in the page's own JS world so VTOP's alert()/confirm() calls can be read
 * (and, only when Auto mode is armed, answered without blocking).
 *
 * It also lets the seat watcher see which same-origin requests load a course page
 * (ffcs:net), and replay one of them in the background (ffcs:fetch → ffcs:fetched)
 * with the session's own cookies and a fresh CSRF token, so seats can be re-checked
 * without touching what is on screen. */
(() => {
  "use strict";
  if (window.__ffcsHook) return;
  window.__ffcsHook = true;
  const root = document.documentElement;
  const autoAccept = () => root.dataset.ffcsAccept === "1";
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(detail) }));
  const report = (type, msg) => emit("ffcs:dialog", { type, msg: String(msg ?? "") });

  const nativeAlert = window.alert;
  const nativeConfirm = window.confirm;

  window.alert = function (msg) {
    report("alert", msg);
    if (autoAccept()) return undefined;
    return nativeAlert.call(window, msg);
  };
  window.confirm = function (msg) {
    report("confirm", msg);
    if (autoAccept()) return true;
    return nativeConfirm.call(window, msg);
  };

  /* ---------------- network capture ---------------- */

  const nativeFetch = window.fetch;
  let replaying = 0; // our own replays are not reported back as "learned" traffic

  function bodyString(body) {
    if (body == null) return "";
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof FormData) {
      const p = new URLSearchParams();
      for (const [k, v] of body) if (typeof v === "string") p.append(k, v);
      return p.toString();
    }
    return null; // blobs / buffers: not replayable
  }

  function sameOrigin(url) {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (_) {
      return false;
    }
  }

  function capture(method, url, body, contentType, status, text) {
    if (replaying || body === null || !sameOrigin(url) || typeof text !== "string" || text.length < 200) return;
    if (!/<(table|tr|input)\b/i.test(text) && !/^\s*[[{]/.test(text)) return;
    emit("ffcs:net", { method: String(method || "GET").toUpperCase(), url: new URL(url, location.href).href, body, contentType: contentType || "", status, text });
  }

  const XHR = XMLHttpRequest.prototype;
  const xOpen = XHR.open;
  const xSend = XHR.send;
  const xSetHeader = XHR.setRequestHeader;
  XHR.open = function (method, url) {
    this.__ffcs = { method, url: String(url), ct: "" };
    return xOpen.apply(this, arguments);
  };
  XHR.setRequestHeader = function (k, v) {
    if (this.__ffcs && /^content-type$/i.test(k)) this.__ffcs.ct = String(v);
    return xSetHeader.apply(this, arguments);
  };
  XHR.send = function (body) {
    const meta = this.__ffcs;
    if (meta) {
      const b = bodyString(body);
      this.addEventListener("load", () => {
        try {
          const t = this.responseType === "" || this.responseType === "text" ? this.responseText : null;
          capture(meta.method, meta.url, b, meta.ct || (body instanceof FormData ? "" : "application/x-www-form-urlencoded; charset=UTF-8"), this.status, t);
        } catch (_) {
          /* never break VTOP */
        }
      });
    }
    return xSend.apply(this, arguments);
  };

  window.fetch = function (input, init) {
    const p = nativeFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input && input.url;
      const method = (init && init.method) || (input && input.method) || "GET";
      const b = bodyString(init && init.body);
      const headers = new Headers((init && init.headers) || {});
      if (!replaying && url && b !== null) {
        p.then((r) => r.clone().text().then((t) => capture(method, url, b, headers.get("content-type"), r.status, t))).catch(() => {});
      }
    } catch (_) {
      /* never break VTOP */
    }
    return p;
  };

  /* ---------------- replay ---------------- */

  /** Swap stale per-request tokens for the ones on the page right now. */
  function refresh(body) {
    if (!body || /^\s*[[{]/.test(body)) return body;
    const p = new URLSearchParams(body);
    const csrf = document.querySelector('input[name="_csrf"], meta[name="_csrf"]');
    const token = csrf && (csrf.value || csrf.content);
    if (token && p.has("_csrf")) p.set("_csrf", token);
    const auth = document.querySelector('input[name="authorizedID"], input#authorizedIDX, input[name="authorizedid"]');
    if (auth && auth.value && p.has("authorizedID")) p.set("authorizedID", auth.value);
    if (p.has("x")) p.set("x", new Date().toUTCString()); // VTOP's cache-buster
    return p.toString();
  }

  // Same rule as the content script: only read-only requests are ever replayed.
  const MUTATING = /(registercourse|register(?!.*option)[a-z]*$|drop|delete|remove|withdraw|save|update|modify|insert|swap|confirm|submit|logout|signout|login|captcha|checkregistration)/i;
  const PER_CLASS = /(?:^|[?&])(classId|erpId|classnbr)=/i;

  /*
   * Direct registration (only while the extension sets data-ffcs-direct="1": armed, Auto, "Register directly" on).
   * Exactly two endpoints: the lab list for one theory class, and Register itself. The body is built by the
   * content script the same way VTOP's own registerCourse() builds it, and is sent as-is.
   */
  const DIRECT = new Set(["processRegisterCourse", "viewCorrespondingCourse"]);
  window.addEventListener("ffcs:send", async (e) => {
    let req;
    try {
      req = JSON.parse(e.detail);
    } catch (_) {
      return;
    }
    const started = performance.now();
    let url;
    try {
      url = new URL(req.url, location.href);
    } catch (_) {
      url = null;
    }
    if (root.dataset.ffcsDirect !== "1" || !url || url.origin !== location.origin || !DIRECT.has(url.pathname.split("/").pop())) {
      emit("ffcs:sent", { id: req.id, status: 0, error: "refused", ms: 0 });
      return;
    }
    replaying++;
    try {
      const r = await nativeFetch.call(window, url.href, {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: String(req.body || ""),
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
      });
      emit("ffcs:sent", { id: req.id, status: r.status, url: r.url, text: await r.text(), ms: Math.round(performance.now() - started) });
    } catch (err) {
      emit("ffcs:sent", { id: req.id, status: 0, error: String((err && err.message) || err), ms: Math.round(performance.now() - started) });
    } finally {
      replaying--;
    }
  });

  window.addEventListener("ffcs:fetch", async (e) => {
    let req;
    try {
      req = JSON.parse(e.detail);
    } catch (_) {
      return;
    }
    let path = "";
    try {
      path = new URL(req.url, location.href).pathname.split("/").pop() || "";
    } catch (_) {
      path = String(req.url || "");
    }
    if (MUTATING.test(path) || PER_CLASS.test(req.body || "") || PER_CLASS.test(req.url || "") || new URL(req.url, location.href).origin !== location.origin) {
      emit("ffcs:fetched", { id: req.id, status: 0, error: "refused", ms: 0 });
      return;
    }
    const started = performance.now();
    replaying++;
    try {
      const headers = { "X-Requested-With": "XMLHttpRequest" };
      if (req.contentType) headers["Content-Type"] = req.contentType;
      const r = await nativeFetch.call(window, req.url, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : refresh(req.body),
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
      });
      const text = await r.text();
      emit("ffcs:fetched", { id: req.id, status: r.status, url: r.url, text, ms: Math.round(performance.now() - started) });
    } catch (err) {
      emit("ffcs:fetched", { id: req.id, status: 0, error: String(err && err.message || err), ms: Math.round(performance.now() - started) });
    } finally {
      replaying--;
    }
  });
})();
