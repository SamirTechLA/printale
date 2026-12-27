const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const handler = source.slice(source.indexOf("const startNewStory = document.getElementById('start-new-story');"));

function setup({ confirm = true, blocked = false } = {}) {
  let click;
  const removed = [];
  const navigated = [];
  const alerts = [];
  const button = { disabled: false, addEventListener(_event, callback) { click = callback; } };
  const context = {
    document: { getElementById: () => button },
    websiteLanguageSelect: { value: 'en' },
    proofCache: { database: 'proof' },
    cacheKeys: { progress: 'progress', cartoon: 'cartoon', artwork: 'artwork' },
    localStorage: { removeItem: (key) => removed.push(key) },
    window: {
      confirm: () => confirm,
      alert: (message) => alerts.push(message),
      location: { replace: (url) => navigated.push(url) },
      indexedDB: { deleteDatabase() { const request = {}; queueMicrotask(() => blocked ? request.onblocked() : request.onsuccess()); return request; } },
    },
    isStartingFresh: false,
  };
  vm.createContext(context);
  vm.runInContext(handler, context);
  return { click: () => click(), removed, navigated, alerts, button };
}

test('new story clears the saved book before returning to the studio home', async () => {
  const subject = setup();
  await subject.click();
  assert.deepEqual(subject.removed, ['progress', 'cartoon', 'artwork']);
  assert.deepEqual(subject.navigated, ['/preview']);
});

test('cancelling keeps the current book', async () => {
  const subject = setup({ confirm: false });
  await subject.click();
  assert.deepEqual(subject.removed, []);
  assert.deepEqual(subject.navigated, []);
});

test('a blocked artwork deletion keeps the user on the current book', async () => {
  const subject = setup({ blocked: true });
  await subject.click();
  assert.deepEqual(subject.removed, []);
  assert.deepEqual(subject.navigated, []);
  assert.equal(subject.button.disabled, false);
  assert.equal(subject.alerts.length, 1);
});
