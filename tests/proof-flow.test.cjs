const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
const generation = source.slice(source.indexOf('async function createFullProof() {'), source.indexOf("retryBookArt.addEventListener('click', createFullProof);"));

test('a failed illustration can be retried without losing finished pages or mixing an old proof', async () => {
  let calls = 0;
  const nodes = {
    'generated-story-title': { textContent: 'New story' },
    'generated-story-text': { textContent: 'One. Two. Three. Four. Five.' },
    'review-approved': { checked: true },
    'open-peecho-checkout': { disabled: false },
  };
  const context = {
    document: { getElementById: (id) => nodes[id] },
    coverDirection: { value: 'A new adventure' },
    coverArtStatus: { textContent: '' },
    customAvatarChoice: { dataset: {}, classList: { contains: () => false } },
    customAvatarPhoto: { src: '' }, photoUpload: { files: [] },
    voiceStoryIdea: { value: 'A new adventure' }, state: { name: 'Alex' },
    bookSceneArt: ['old'], coloringSceneArt: [], pendingProofArt: null,
    proofGenerationInFlight: false, retryBookArt: { hidden: true },
    parentCoverArt: { style: {} }, storySceneArt: {}, readerSpread: 0,
    currentProofIdentity: () => JSON.stringify(['New story', nodes['generated-story-text'].textContent, 'Alex']),
    hasCompleteProof: () => false, setArtGenerationLock() {}, clearArtGenerationLock() {},
    clearReviewApproval() { nodes['review-approved'].checked = false; nodes['open-peecho-checkout'].disabled = true; },
    syncPrintPreview() {}, saveProofArt() {}, paintReader() {}, showStep() {},
    fetch: async () => {
      calls += 1;
      return calls === 3 ? { ok: false, json: async () => ({ error: 'Temporary failure' }) }
        : { ok: true, json: async () => ({ image: `data:image/png;base64,${calls}` }) };
    },
  };
  vm.createContext(context);
  vm.runInContext(generation, context);
  await context.createFullProof();
  assert.equal(context.retryBookArt.hidden, false);
  assert.equal(context.pendingProofArt.scenes.length, 2);
  assert.deepEqual(context.bookSceneArt, ['old']);
  await context.createFullProof();
  assert.equal(calls, 16); // 15 illustrations plus one failed request
  assert.equal(context.bookSceneArt.length, 6);
  assert.equal(context.coloringSceneArt.length, 9);
  assert.equal(context.bookSceneArt[0], 'data:image/png;base64,1');
  assert.equal(context.bookSceneArt[1], 'data:image/png;base64,2');
  assert.equal(context.pendingProofArt, null);
  assert.equal(context.retryBookArt.hidden, true);
  assert.equal(nodes['review-approved'].checked, false);
  assert.equal(nodes['open-peecho-checkout'].disabled, true);
});
