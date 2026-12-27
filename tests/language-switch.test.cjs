const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
const section = source.slice(source.indexOf('let websiteTranslationRun = 0;'), source.indexOf("websiteLanguageSelect.addEventListener('change'"));

test('translation batches run in parallel, cache by text and ignore stale results', async () => {
  const nodes = Array.from({ length: 65 }, (_, i) => ({ isConnected: true, textContent: `Text ${i}` }));
  const pending = [];
  const storage = new Map();
  const context = {
    interfaceTextNodes: nodes, interfaceSource: nodes.map((node) => node.textContent),
    interfaceLastRendered: nodes.map((node) => node.textContent), websiteLanguageSelect: { value: 'en' },
    document: { documentElement: { lang: 'en' }, body: { classList: { add() {}, remove() {} } } },
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    updateLanguagePickerLabels() {},
    fetch: (_url, request) => new Promise((resolve) => pending.push({ resolve, body: JSON.parse(request.body) })),
  };
  vm.createContext(context);
  vm.runInContext(section, context);
  const first = context.applyWebsiteLanguage('pt-BR');
  assert.equal(pending.length, 3);
  const english = context.applyWebsiteLanguage('en');
  pending.forEach(({ resolve, body }) => resolve({ ok: true, json: async () => ({ texts: body.texts.map((text) => `PT ${text}`) }) }));
  await Promise.all([first, english]);
  assert.equal(nodes[0].textContent, 'Text 0');
  assert.equal(context.document.documentElement.lang, 'en');
  await context.applyWebsiteLanguage('pt-BR');
  assert.equal(pending.length, 3, 'cached translations should require no new requests');
  assert.equal(nodes[0].textContent, 'PT Text 0');
});
