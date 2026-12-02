// Run with node tools/test_captcha_login.cjs. Simulates forms without network requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('content/captcha-login.js', 'utf8');
function setup(storage = new Map(), opts = {}) {
  let clicks = 0;
  let now = 10000;
  const listeners = {};
  const element = (extra = {}) => ({ isConnected: true, value: '', disabled: false,
    getClientRects: () => [1], getAttribute: () => null, matches: () => true, ...extra });
  const user = element();
  const password = element();
  const error = element({ textContent: '' });
  const recaptcha = opts.recaptcha ? element() : null;
  const button = element({ id: 'loginButton', textContent: 'Sign In', click() { clicks++; listeners.submit?.({}); } });
  const form = { action: 'https://vtopregcc.vit.ac.in/MockRegistration/',
    addEventListener(type, fn) { listeners[type] = fn; },
    querySelector(selector) { return selector.includes('g-recaptcha') ? recaptcha : selector.includes('username') ? user : password; },
    querySelectorAll() { return [button]; },
    ownerDocument: { querySelectorAll() { return [error]; } },
    checkValidity: () => true,
  };
  const box = element({ form, value: 'ABC234' });
  const img = { complete: true, naturalWidth: 200, naturalHeight: 40, src: 'one' };
  const context = { location: { hostname: 'vtopregcc.vit.ac.in', pathname: opts.pathname || '/MockRegistration/',
      href: form.action, origin: 'https://vtopregcc.vit.ac.in' },
    FFCSCaptcha: { generation: img => img.generation || 0 },
    URL, Date: { now: () => now }, getComputedStyle: () => ({ visibility: 'visible' }),
    sessionStorage: { getItem: key => { if (opts.storageThrows) throw Error('Storage blocked'); return storage.get(key); },
      setItem: (key, value) => { if (opts.storageThrows) throw Error('Storage blocked'); storage.set(key, value); } },
  };
  vm.runInNewContext(source, context);
  const tick = (time, enabled = true) => { now = time; return context.FFCSCaptchaLogin.tick(box, img, enabled, time); };
  const fill = () => { user.value = 'student'; password.value = 'test-password'; };
  return { tick, flow: context.FFCSCaptchaLogin, fill, user, password, error, recaptcha, button, form, box, img, storage, listeners, clicks: () => clicks };
}
let f = setup();
assert.equal(f.tick(10000), 'waiting');
f.fill();
assert.equal(f.tick(10500), 'waiting');
assert.equal(f.tick(11000), 'waiting');
assert.equal(f.tick(11500), 'submitted');
assert.equal(f.clicks(), 1, 'Delayed autofill submits through the native button');
f.tick(12000); f.tick(20000);
assert.equal(f.clicks(), 1, 'Repeated polling cannot submit twice');
assert.ok(!JSON.stringify([...f.storage]).includes('test-password'), 'No credential values are persisted');
let reload = setup(f.storage); reload.fill();
assert.equal(reload.tick(21000), 'submitted');
assert.equal(reload.clicks(), 0, 'Reloading the same challenge cannot submit twice');
f.error.textContent = 'Invalid captcha'; f.img.src = 'two';
assert.equal(f.tick(22000), 'waiting');
f.tick(23000);
assert.equal(f.clicks(), 2, 'A captcha rejection plus a fresh challenge permits one retry');
f.img.src = 'three'; f.tick(24000); f.tick(25000);
assert.equal(f.clicks(), 3);
f.img.src = 'four';
assert.equal(f.tick(26000), 'paused');
assert.equal(f.clicks(), 3, 'Retries stop after three automatic attempts');
f = setup(); f.fill();
f.error.textContent = 'Invalid username or password';
assert.equal(f.tick(10000), 'paused');
assert.equal(f.tick(12000), 'paused');
assert.equal(f.clicks(), 0, 'Credential errors pause instead of retrying');
f.error.textContent = '';
assert.equal(f.tick(13000), 'paused', 'Error pause survives disappearing error text');
f.listeners.input({ isTrusted: true, target: f.password });
f.tick(14000); f.tick(15000);
assert.equal(f.clicks(), 1, 'Correcting credentials resumes login');
f = setup(); f.fill();
assert.equal(f.tick(10000, false), 'off');
assert.equal(f.tick(20000, false), 'off');
assert.equal(f.clicks(), 0);
f = setup(); f.fill(); f.button.disabled = true;
f.tick(10000); f.tick(11000); assert.equal(f.clicks(), 0);
f.button.disabled = false; f.tick(12000); f.tick(13000); assert.equal(f.clicks(), 1);
for (const change of [f => f.password.value = '', f => f.user.value = '', f => f.box.value = 'ABC',
  f => f.img.complete = false, f => f.img.naturalWidth = 300,
  f => f.box.isConnected = false, f => f.form.checkValidity = () => false,
  f => f.form.action = 'https://example.org/login']) {
  f = setup(); f.fill(); change(f); f.tick(10000); f.tick(12000);
  assert.equal(f.clicks(), 0, 'Incomplete, invalid or cross-origin forms cannot submit');
}
f = setup(); f.fill(); f.tick(10000);
f.listeners.submit({}); f.tick(12000); assert.equal(f.clicks(), 0, 'Manual submission prevents automatic duplication');
f = setup(); f.fill(); f.tick(10000);
f.password.value += 'x';
assert.equal(f.tick(11000), 'waiting');
assert.equal(f.tick(11500), 'waiting');
f.tick(12000); assert.equal(f.clicks(), 1, 'Changed autofill restarts the readiness delay');
// The controller and solver share image load generations for unchanged src URLs.
f = setup(); f.fill(); f.tick(10000); f.tick(11000);
f.error.textContent = 'Invalid captcha'; f.img.generation = 1;
f.tick(12000); f.tick(13000);
assert.equal(f.clicks(), 2, 'Same-URL captcha refreshes allow one fresh attempt');
// Same-length changes from password managers must also restart the delay.
f = setup(); f.fill(); f.tick(10000);
f.password.value = 'other-passwor'; // length is deliberately the same as test-password
assert.equal(f.password.value.length, 'test-password'.length);
assert.equal(f.tick(11000), 'waiting');
assert.equal(f.tick(11500), 'waiting');
f.tick(12000); assert.equal(f.clicks(), 1);
for (const change of [f => f.user.disabled = true, f => f.password.disabled = true, f => f.box.readOnly = true]) {
  f = setup(); f.fill(); change(f); f.tick(10000); f.tick(12000);
  assert.equal(f.clicks(), 0, 'Disabled or read-only fields cannot trigger login');
}
f = setup(new Map(), { recaptcha: true }); f.fill();
f.tick(10000); f.tick(12000); assert.equal(f.clicks(), 0, 'An incomplete reCAPTCHA must not submit');
f.recaptcha.value = 'completed-token'; f.tick(13000); f.tick(14000); assert.equal(f.clicks(), 1);
f = setup(); f.fill(); f.error.textContent = 'Invalid password or captcha';
assert.equal(f.tick(10000), 'paused', 'Credential errors remain blocking when captcha is also mentioned');
f = setup(new Map(), { storageThrows: true }); f.fill();
f.tick(10000); f.tick(11000); f.tick(12000); assert.equal(f.clicks(), 1);
f.error.textContent = 'Invalid captcha';
for (const [src, time] of [['two', 13000], ['three', 15000], ['four', 17000]]) {
  f.img.src = src; f.tick(time); f.tick(time + 1000);
}
assert.equal(f.clicks(), 3, 'Retry limits survive unavailable browser storage');
f = setup(new Map([['ffcs-login-attempts', '{broken']])); f.fill();
f.tick(10000); f.tick(11000); assert.equal(f.clicks(), 1, 'Malformed storage recovers safely');
for (const pathname of ['/MockRegistration/checkRegistration', '/MockRegistration/', '/MockRegistration/login/']) {
  f = setup(new Map(), { pathname }); f.fill();
  f.tick(10000); f.tick(11000);
  assert.equal(f.clicks(), 1, `Login works independently of the entry route: ${pathname}`);
  for (const filename of ['manifest.json', 'manifest.firefox.json']) {
    const manifest = JSON.parse(fs.readFileSync(filename, 'utf8'));
    const entry = manifest.content_scripts.find(script => script.js.includes('content/captcha-login.js'));
    assert.ok(entry.matches.includes('https://vtopregcc.vit.ac.in/*'), `${filename} covers ${pathname}`);
  }
}
// Instructions gate: no login or captcha fields are needed to press Start Registration.
function startPage(extra = {}) {
  let presses = 0;
  const handlers = {};
  const button = { isConnected: true, disabled: false, textContent: 'Start Registration', value: '',
    getClientRects: () => [1], getAttribute: () => null, closest: () => null, matches: () => false,
    addEventListener(type, fn) { handlers[type] = fn; },
    click() { presses++; handlers.click?.(); }, ...extra };
  const root = { querySelectorAll(selector) { return selector.startsWith('button') ? [button] : []; } };
  return { button, root, presses: () => presses };
}
f = setup(); let gate = startPage();
assert.equal(f.flow.advance(false, 10000, gate.root), 'off');
assert.equal(f.flow.advance(true, 10000, gate.root), 'waiting');
assert.equal(f.flow.advance(true, 10500, gate.root), 'submitted');
f.flow.advance(true, 11000, gate.root);
assert.equal(gate.presses(), 1, 'Start is pressed once independently of captcha and credentials');
for (const extra of [{ disabled: true }, { textContent: 'Sign out' }, { textContent: 'Register Course' },
  { getClientRects: () => [] }, { getAttribute: name => name === 'href' ? 'https://example.org/' : null }]) {
  f = setup(); gate = startPage(extra);
  f.flow.advance(true, 10000, gate.root); f.flow.advance(true, 11000, gate.root);
  assert.equal(gate.presses(), 0, 'Only a visible, enabled, same-site Start Registration control can advance');
}
f = setup(); f.tick(10000);
assert.match(f.flow.reason(f.box), /username/i, 'Waiting messages identify the missing field');
f.user.value = 'student'; f.tick(11000);
assert.match(f.flow.reason(f.box), /password/i);
console.log('Automatic login: autofill, debounce, native submit, duplicates, refresh, error pause, retry limit, settings, credential privacy and checkRegistration routes passed.');
