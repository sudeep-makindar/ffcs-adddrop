// Run with node tools/test_captcha.cjs. No browser or network required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('content/captcha-solver.js', 'utf8');
const pixels = new Uint8ClampedArray(200 * 40 * 4);
for (let i = 0; i < pixels.length; i += 4) {
  pixels[i] = 180;
  pixels[i + 1] = (i / 4) % 7 ? 180 : 20;
  pixels[i + 2] = 180;
  pixels[i + 3] = 255;
}
let draws = 0;
let fail = false;
const context = {
  location: { hostname: 'vtopregcc.vit.ac.in' },
  Event: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
  console: { debug() {} },
  document: { createElement(tag) {
    assert.equal(tag, 'canvas');
    return { getContext() { return {
      drawImage() { draws++; if (fail) throw new Error('Canvas unavailable'); },
      getImageData() { return { data: pixels }; },
    }; } };
  } },
};
vm.runInNewContext(source, context);
const solver = context.FFCSCaptcha;
const img = { complete: true, naturalWidth: 200, naturalHeight: 40, src: 'data:image/jpeg;base64,one' };
const events = [];
const box = { value: '', dispatchEvent(e) { events.push(e.type); } };
assert.equal(solver.assist(box, img), true);
assert.match(box.value, /^[A-HJ-NP-Z2-9]{6}$/);
assert.deepEqual(events, ['input', 'change']);
assert.equal(solver.assist(box, img), true);
assert.equal(draws, 1, 'Unchanged images are solved only once');
img.src = 'data:image/jpeg;base64,two';
assert.equal(solver.assist(box, img), true);
assert.equal(draws, 2, 'Refreshing an existing image triggers a new solve');
box.value = 'HUMAN1';
img.src = 'data:image/jpeg;base64,three';
assert.equal(solver.assist(box, img), false);
assert.equal(box.value, 'HUMAN1', 'Human corrections survive refreshes');
box.value = '';
assert.equal(solver.assist(box, img), true);
assert.equal(draws, 3);
const replacement = { ...img };
assert.equal(solver.assist(box, replacement), true);
assert.equal(draws, 4, 'Replacing the image element triggers recognition');
assert.equal(solver.assist({ value: 'TYPED1' }, img), false);
for (const image of [null, { ...img, complete: false }, { ...img, naturalWidth: 0 }, { ...img, naturalWidth: 300 }, { ...img, naturalHeight: 50 }]) {
  assert.equal(solver.assist({ value: '' }, image), false);
}
assert.equal(solver.assist({ value: '', disabled: true }, img), false);
assert.equal(solver.assist({ value: '', readOnly: true }, img), false);
fail = true;
assert.equal(solver.assist({ value: '' }, img), false, 'Canvas errors fall back to manual entry');
// Refreshing the same image URL must invalidate the previous prediction.
fail = false;
let imageLoad;
const sameUrlImage = { ...img, addEventListener(type, callback) { assert.equal(type, 'load'); imageLoad = callback; } };
const refreshedBox = { value: '', dispatchEvent() {} };
solver.assist(refreshedBox, sameUrlImage);
const beforeRefresh = draws;
imageLoad();
assert.equal(solver.generation(sameUrlImage), 1);
solver.assist(refreshedBox, sameUrlImage);
assert.equal(draws, beforeRefresh + 1, 'New image bytes at the same URL trigger recognition');
const readonlyValue = refreshedBox.value;
refreshedBox.readOnly = true;
imageLoad();
assert.equal(solver.assist(refreshedBox, sameUrlImage), false);
assert.equal(refreshedBox.value, readonlyValue, 'Refreshing cannot clear a read-only input');
const elsewhere = { location: { hostname: 'example.org' } };
vm.runInNewContext(source, elsewhere);
assert.equal(elsewhere.FFCSCaptcha, undefined);
for (const filename of ['manifest.json', 'manifest.firefox.json']) {
  const manifest = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const scripts = manifest.content_scripts.find(entry => entry.js.includes('content/vtop.js'));
  assert.ok(scripts.js.indexOf('content/captcha-solver.js') < scripts.js.indexOf('content/vtop.js'));
  assert.ok(scripts.matches.includes('https://vtopregcc.vit.ac.in/*'));
}
console.log('Captcha model, refresh, manual fallback, host scope, and manifest checks passed.');
