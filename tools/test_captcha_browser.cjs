// Real Chromium extension test against intercepted, local-only login fixtures.
// Set FFCS_PLAYWRIGHT_PATH if playwright-core is outside this project's node_modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.FFCS_PLAYWRIGHT_PATH || 'playwright-core');
const extension = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ffcs-extension-test-'));
const image = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><rect width="200" height="40" fill="white"/><text x="28" y="30" fill="blue">ABC234</text></svg>')}`;
const instructions = `<section id="instructions"><h3>DO NOT SKIP READING THESE IMPORTANT INSTRUCTIONS</h3><button type="button" id="startButton" onclick="document.documentElement.dataset.startPressed='yes'">Start Registration</button><button type="button" onclick="document.documentElement.dataset.signedOut='yes'">Sign out</button></section>`;
const login = `<form id="studLogin" action="/MockRegistration/" method="post" onsubmit="event.preventDefault();document.documentElement.dataset.loginPressed='yes';this.hidden=true;document.getElementById('instructions').hidden=false">
<div id="info"></div><input type="text" name="username" id="username" placeholder="VTOP Username"><input type="password" name="password" id="password" placeholder="VTOP Password">
<img id="captcha_id" name="imgCaptcha" src="${image}"><input type="text" name="captchaString" id="captchaString" maxlength="6" placeholder="Enter Captcha">
<button type="button" id="refreshCaptchaProcess">Refresh</button><button type="submit" id="loginButton">Sign\n In</button></form>${instructions.replace('<section id="instructions">','<section id="instructions" hidden>')}`;
(async () => {
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.FFCS_CHROMIUM || '/usr/bin/chromium-browser', headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    await context.route('**/*', route => {
      const request = route.request();
      if (request.isNavigationRequest() && new URL(request.url()).hostname === 'vtopregcc.vit.ac.in') {
        const body = new URL(request.url()).pathname.endsWith('checkRegistration') ? instructions : login;
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>VTOP registration test fixture</title>${body}` });
      }
      return route.abort(); // No external site or account is contacted.
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('https://vtopregcc.vit.ac.in/MockRegistration/');
    await page.locator('#captchaString').waitFor();
    await page.waitForFunction(() => document.querySelector('#captchaString').value.length === 6);
    await page.locator('#username').fill('fixture-student');
    await page.locator('#password').fill('fixture-password');
    await page.waitForFunction(() => document.documentElement.dataset.loginPressed === 'yes');
    await page.waitForFunction(() => document.documentElement.dataset.startPressed === 'yes');
    assert.equal(await page.locator('html').getAttribute('data-signed-out'), null);
    console.log('PASS: actual extension fills captcha, submits Sign In, and presses Start Registration after login.');
    await page.goto('https://vtopregcc.vit.ac.in/MockRegistration/checkRegistration');
    await page.waitForFunction(() => document.documentElement.dataset.startPressed === 'yes');
    assert.equal(await page.locator('html').getAttribute('data-signed-out'), null);
    assert.deepEqual(errors, []);
    console.log('PASS: direct instructions page presses Start Registration with no captcha or credential fields.');
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
