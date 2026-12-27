const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

test('review route is private in teaser mode and serves the review UI after login', async () => {
  const port = 17483;
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), PRINTALE_SITE_MODE: 'teaser', PRINTALE_PREVIEW_PASSWORD: 'test-review-password' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      server.stdout.once('data', resolve);
      server.once('error', reject);
      server.once('exit', (code) => reject(new Error(`Server exited: ${code}`)));
    });
    const url = `http://127.0.0.1:${port}/review`;
    const denied = await fetch(url);
    assert.equal(denied.status, 401);
    const auth = Buffer.from('admin:test-review-password').toString('base64');
    const allowed = await fetch(url, { headers: { Authorization: `Basic ${auth}` } });
    assert.equal(allowed.status, 200);
    const page = await allowed.text();
    assert.match(page, /id="review-approved"/);
    assert.match(page, /id="open-peecho-checkout"/);
  } finally { server.kill(); }
});
