import { createServer } from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const port = Number(process.env.PORT || 4173);
const root = process.cwd();
const mimeTypes = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.xml': 'application/xml', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };
const imageProductionRules = `This is an IMAGE-ONLY illustration for an A4 portrait storybook page. Compose the scene vertically inside the center of the square image canvas, with important characters and action safely inside a portrait-shaped area and generous space around them. The book layout adds all written story text separately. Never draw, write, imitate, or crop any text: no words, letters, title, caption, logo, watermark, speech bubble, sign, label, or decorative pseudo-text. Keep every face, head, hand, key prop, and focal action fully visible; never crop the hero or the key story action.`;
const childSafeStorybookContext = `This is a fictional, family-safe children's storybook scene. All people are fictional illustrated characters, never real people. Show every character fully clothed, in a calm and positive setting. Do not depict danger, injury, fear, violence, weapons, adult themes, romance, or distress. If the story brief could imply any of those, reinterpret it as a gentle, age-appropriate make-believe moment.`;
const teaserMode = process.env.PRINTALE_SITE_MODE === 'teaser';
const previewPassword = process.env.PRINTALE_PREVIEW_PASSWORD || '';
const previewCookieName = 'printale_preview';
const previewSessionToken = previewPassword
  ? createHash('sha256').update(`printale-preview:${previewPassword}`).digest('base64url')
  : '';

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function cookies(request) {
  return Object.fromEntries(String(request.headers.cookie || '').split(';').map((part) => {
    const [key, ...value] = part.trim().split('=');
    return [key, value.join('=')];
  }).filter(([key]) => key));
}

function hasMatchingValue(received, expected) {
  const left = Buffer.from(received || '');
  const right = Buffer.from(expected || '');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function grantPreviewAccess(request, response) {
  if (!teaserMode) return true;
  if (previewSessionToken && hasMatchingValue(cookies(request)[previewCookieName], previewSessionToken)) return true;
  const authorization = String(request.headers.authorization || '');
  const encoded = authorization.startsWith('Basic ') ? authorization.slice(6) : '';
  let submittedPassword = '';
  try { submittedPassword = Buffer.from(encoded, 'base64').toString('utf8').split(':').slice(1).join(':'); } catch { /* denied below */ }
  if (previewPassword && hasMatchingValue(submittedPassword, previewPassword)) {
    response.setHeader('Set-Cookie', `${previewCookieName}=${previewSessionToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`);
    return true;
  }
  response.writeHead(401, {
    'Content-Type': 'text/plain; charset=utf-8',
    'WWW-Authenticate': 'Basic realm="PrinTale private preview", charset="UTF-8"',
    'Cache-Control': 'no-store',
  });
  response.end('Private preview only.');
  return false;
}

function peechoSetupStatus() {
  const missing = [];
  if (!process.env.PEECHO_API_KEY) missing.push('a private Peecho API key');
  if (!process.env.PEECHO_SECRET_KEY) missing.push('a private Peecho secret key for signed webhooks');
  if (!process.env.PEECHO_OFFERING_ID) missing.push('a Peecho book offering ID');
  if (!process.env.PEECHO_PUBLIC_FILE_BASE_URL) missing.push('a public HTTPS file address');
  if (process.env.PEECHO_ENV === 'production' && process.env.PEECHO_PRODUCTION_READY !== 'yes') missing.push('PEECHO_PRODUCTION_READY=yes after final print validation');
  return {
    ready: missing.length === 0,
    missing,
    environment: process.env.PEECHO_ENV === 'production' ? 'production' : 'sandbox',
    note: 'Peecho checkout will collect payment and delivery details directly. PrinTale will never receive card details.',
  };
}

function createPdf(payload, directory, options = {}) {
  const id = randomUUID();
  const token = randomBytes(24).toString('base64url');
  const fileName = options.publicFile ? `${id}-${token}.pdf` : `${id}.pdf`;
  const output = join(root, 'outputs', directory, fileName);
  const python = process.env.STORYSPARK_PYTHON || (process.platform === 'win32'
    ? 'C:\\Users\\sciampa\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\python\\python.exe'
    : 'python3');
  return new Promise((resolve, reject) => {
    // Explicit UTF-8 prevents curly apostrophes and names from turning into
    // mojibake when Windows launches the PDF renderer.
    const child = spawn(python, ['-X', 'utf8', join(root, 'print_proof.py')], { stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env, PYTHONUTF8: '1' } });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve({
      path: `/outputs/${directory}/${fileName}`,
      output,
    }) : reject(new Error(errors || 'The PDF could not be created.')));
    child.stdin.end(JSON.stringify({ ...payload, ...options, output }));
  });
}

function createParentProof(payload) { return createPdf(payload, 'print-proofs'); }

function peechoConfig() {
  const setup = peechoSetupStatus();
  if (!setup.ready) throw new Error(`Peecho is not ready: ${setup.missing.join(', ')}.`);
  const environment = setup.environment;
  const publicBaseUrl = String(process.env.PEECHO_PUBLIC_FILE_BASE_URL || '').replace(/\/$/, '');
  if (!publicBaseUrl.startsWith('https://')) throw new Error('PEECHO_PUBLIC_FILE_BASE_URL must use HTTPS.');
  return {
    environment,
    apiBase: environment === 'production' ? 'https://www.peecho.com/rest/v3' : 'https://test.www.peecho.com/rest/v3',
    checkoutBase: environment === 'production' ? 'https://www.peecho.com' : 'https://test.www.peecho.com',
    key: process.env.PEECHO_API_KEY,
    publicBaseUrl,
    offeringId: String(process.env.PEECHO_OFFERING_ID),
    currency: String(process.env.PEECHO_CURRENCY || 'EUR').toUpperCase(),
    locale: String(process.env.PEECHO_CHECKOUT_LOCALE || 'en').toLowerCase(),
    width: Number(process.env.PEECHO_BOOK_WIDTH_MM || 210),
    height: Number(process.env.PEECHO_BOOK_HEIGHT_MM || 297),
    pages: Number(process.env.PEECHO_BOOK_PAGE_COUNT || 20),
  };
}

async function peechoRequest(config, path, body) {
  const response = await fetch(`${config.apiBase}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = String(data?.message || data?.error?.message || data?.error || data?.custom_code || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
    console.error(`Peecho ${path} failed (${response.status})${detail ? `: ${detail}` : ''}`);
    throw new Error(`Peecho ${path} failed (${response.status})${detail ? `: ${detail}` : '. Check the offering ID, selected page count, trim size, and public PDF URL.'}`);
  }
  return data;
}

async function peechoOfferingCheck() {
  const config = peechoConfig();
  const query = new URLSearchParams({ merchantApiKey: config.key, currency: config.currency });
  const response = await fetch(`${config.apiBase}/offering/list?${query}`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Peecho offering lookup failed (${response.status}). Check that this is a valid ${config.environment} API key.`);
  const offerings = [];
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (value.id !== undefined && value.name) offerings.push(value);
    Object.values(value).forEach(visit);
  };
  visit(data);
  const offering = offerings.find((item) => String(item.id) === config.offeringId);
  if (!offering) throw new Error(`Offering ID ${config.offeringId} is not active for this Peecho ${config.environment} account.`);
  const minPages = Number(offering.minNumberOfPages || 0);
  const maxPages = Number(offering.maxNumberOfPages || Infinity);
  if (config.pages < minPages || config.pages > maxPages) throw new Error(`${offering.name} supports ${minPages}–${maxPages} pages, but PrinTale is configured for ${config.pages}.`);
  const width = Number(offering.dimensionWidth || 0);
  const height = Number(offering.dimensionHeight || 0);
  const dynamic = Boolean(offering.dynamicSize);
  if (!dynamic && width && height && (Math.round(width) !== Math.round(config.width) || Math.round(height) !== Math.round(config.height))) {
    throw new Error(`${offering.name} requires ${width} × ${height} mm, but PrinTale is configured for ${config.width} × ${config.height} mm.`);
  }
  return { ready: true, offering: { id: offering.id, name: offering.name, minPages, maxPages, width, height, dynamic } };
}

async function createPeechoCheckout(payload) {
  const config = peechoConfig();
  if (config.environment !== 'sandbox') throw new Error('Live Peecho checkout is not available yet. Use sandbox for testing.');
  if (!Number.isFinite(config.width) || !Number.isFinite(config.height) || !Number.isInteger(config.pages) || config.pages < 20) throw new Error('Set a valid Peecho book size and page count (at least 20 pages) in .env.');
  if (config.width !== 210 || config.height !== 297) throw new Error('The storybook uses A4 portrait. Configure the Peecho offering for 210 × 297 mm before opening checkout.');
  if (config.pages !== 20) throw new Error('The storybook contains 20 pages. Set PEECHO_BOOK_PAGE_COUNT=20 for this offering.');
  const pdf = await createPdf(payload, 'peecho', { publicFile: true, pageWidthMm: config.width, pageHeightMm: config.height, pageCount: config.pages, productionFile: true });
  const sourceUrl = `${config.publicBaseUrl}${pdf.path}`;
  const reference = `printale-${randomUUID()}`;
  const publication = await peechoRequest(config, '/publication/create', {
    apiKey: config.key,
    currency: config.currency,
    locale: config.locale,
    fixedOfferingId: config.offeringId,
    enableSecureCheckout: true,
    order: { reference, product: { title: payload.title, source: { file: { src: sourceUrl, pages: config.pages, dimensions: { width: config.width, height: config.height } } } } },
  });
  const secureId = publication.secure_publication_id || publication.securePublicationId;
  const checkoutToken = publication.token;
  if (!secureId || !checkoutToken) throw new Error('Peecho did not return a secure checkout link. Confirm secure checkout is enabled for this account.');
  return { checkoutUrl: `${config.checkoutBase}/checkout/print/${config.locale}/${encodeURIComponent(secureId)}?token=${encodeURIComponent(checkoutToken)}`, reference, environment: config.environment };
}

function extractText(apiResponse) {
  if (apiResponse.output_text) return apiResponse.output_text.trim();
  return (apiResponse.output || []).flatMap((item) => item.content || []).filter((content) => content.type === 'output_text').map((content) => content.text).join('\n').trim();
}

async function translateInterface(texts, language) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Website translation is not configured on this computer.');
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: 'gpt-6-astra', store: false, instructions: `Translate each item in the JSON input array from English to ${({ de: 'German', 'pt-BR': 'Brazilian Portuguese', es: 'Spanish', it: 'Italian' })[language] || 'English'}. Keep names, numbers, arrows, symbols, and brand name PrinTale unchanged. Return only a JSON array of translated strings in exactly the same order.`, input: JSON.stringify(texts) }),
  });
  if (!response.ok) throw new Error('The website translation service is unavailable right now.');
  const output = extractText(await response.json()).replace(/^```json\s*|\s*```$/g, '');
  const result = JSON.parse(output);
  if (!Array.isArray(result) || result.length !== texts.length) throw new Error('The website translation could not be verified.');
  return result;
}

function decodeImageDataUrl(imageDataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(imageDataUrl);
  if (!match) throw new Error('Please choose a PNG, JPEG, or WebP image.');
  const image = Buffer.from(match[2], 'base64');
  if (image.length > 7 * 1024 * 1024) throw new Error('Please choose an image smaller than 7 MB.');
  return { type: match[1], image };
}

function cleanColoringImage(encodedImage) {
  const python = process.env.STORYSPARK_PYTHON || (process.platform === 'win32'
    ? 'C:\\Users\\sciampa\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\python\\python.exe'
    : 'python3');
  return new Promise((resolve, reject) => {
    const child = spawn(python, [join(root, 'coloring_lineart.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let errors = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.on('error', () => reject(new Error('Coloring-page cleanup could not start.')));
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      if (code !== 0 || !chunks.length) {
        console.error('Coloring-page cleanup failed:', errors.slice(0, 500));
        return reject(new Error('Coloring-page cleanup failed. Please try again.'));
      }
      resolve(Buffer.concat(chunks).toString('base64'));
    });
    child.stdin.end(Buffer.from(encodedImage, 'base64'));
  });
}

async function imageServiceError(response, action) {
  let detail = '';
  try {
    const body = JSON.parse(await response.text());
    detail = String(body?.error?.message || body?.message || '');
  } catch { /* The upstream response may not be JSON. */ }
  if (response.status === 401) return `The ${action} service could not verify its private connection.`;
  if (response.status === 403) return `This API account is not allowed to use the ${action} service yet.`;
  if (response.status === 429) return `The ${action} service is temporarily unavailable or the API account needs billing or limit attention.`;
  if (response.status === 400 && detail) return `The ${action} request was rejected: ${detail.slice(0, 180)}`;
  return `The ${action} service could not complete the request right now (status ${response.status}).`;
}

async function generateStory(idea, heroName, language = 'en') {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Story generation is not configured on this computer.');
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'gpt-6-astra',
      store: false,
      instructions: `Write a gentle, child-safe PrinTale story for ages 6–10. Write entirely in ${({ en: 'English', de: 'German', 'pt-BR': 'Brazilian Portuguese', es: 'Spanish', it: 'Italian' })[language] || 'English'}. The hero's exact name is "${heroName || 'the child'}". Whenever the hero is named, use that exact name; never replace it with a different name. Use the child idea as inspiration, but do not include scary, violent, sexual, personal, or identifying details. Write 260-320 words with five connected story beats: an inviting beginning, a discovery, a small challenge, a clever solution, and a warm ending. Each beat must continue the same requested topic, setting, hero, and supporting characters. Format: first line is a short title with no quotation marks; then a blank line; then five short paragraphs, one for each beat.`,
      input: idea,
    }),
  });
  if (!response.ok) {
    const message = response.status === 401
      ? 'The story service could not verify its private connection.'
      : response.status === 429
        ? 'The story service is temporarily unavailable or needs account attention.'
        : 'The story service could not create a draft right now.';
    throw new Error(message);
  }
  const text = extractText(await response.json());
  if (!text) throw new Error('The story service returned an empty draft.');
  const [firstLine, ...rest] = text.split(/\r?\n/);
  return { title: firstLine.trim().slice(0, 90), story: rest.join(' ').trim().slice(0, 2600) || firstLine.trim() };
}

async function generateArt(direction, title, heroImage, heroName) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Illustration generation is not configured on this computer.');
  const coloringPage = direction.startsWith('[COLORING]');
  const cleanDirection = direction.replace(/^\[COLORING\]\s*/, '');
  const artworkRules = imageProductionRules;
  if (coloringPage) {
    const coloringRules = `Create printable children's coloring-book line art: crisp, uniform black contour lines on a completely white background, with white, unfilled interiors. All skin, hair, clothing, flowers, objects, and ground must remain white inside their outlines regardless of the reference image. Represent dark or curly hair with a few open outline shapes, never solid black. Use no gray, shadow, gradient, pencil, hatching, crosshatching, stippling, halftone, texture, filled silhouettes, or colored areas. Use large, clearly separated shapes that can be colored with crayons.`;
    const prompt = heroImage
      ? `The supplied image is a fictional cartoon character reference for a professionally composed PrinTale coloring-book scene. This hero is named ${heroName || 'the child'}; preserve only the fictional character's face, hair, clothing style, and proportions. ${childSafeStorybookContext} Required story context: ${cleanDirection}. ${artworkRules} ${coloringRules} Draw the specified story moment with the relevant supporting character or prop from the required topic. Never make a doodle sheet, collage, generic symbols, or unrelated scene.`
      : `Create one professionally composed PrinTale coloring-book scene. The hero is named ${heroName || 'the child'}. ${childSafeStorybookContext} Required story context: ${cleanDirection}. ${artworkRules} ${coloringRules} Draw the specified story moment with the relevant supporting character or prop from the required topic. Never make a doodle sheet, collage, generic symbols, or unrelated scene.`;
    const request = heroImage
      ? (() => {
          const hero = decodeImageDataUrl(heroImage);
          const form = new FormData();
          form.set('model', 'gpt-image-2.5-flare');
          form.set('image', new Blob([hero.image], { type: hero.type }), 'cartoon-hero.png');
          form.set('prompt', prompt);
          form.set('size', '1024x1024');
          form.set('quality', 'low');
          form.set('output_format', 'png');
          form.set('moderation', 'auto');
          return { url: 'https://api.openai.com/v1/images/edits', headers: { Authorization: `Bearer ${key}` }, body: form };
        })()
      : { url: 'https://api.openai.com/v1/images/generations', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'gpt-image-2.5-flare', prompt, size: '1024x1024', quality: 'low', output_format: 'png', moderation: 'auto' }) };
    const response = await fetch(request.url, { method: 'POST', headers: request.headers, body: request.body });
    if (!response.ok) throw new Error(await imageServiceError(response, 'coloring-page'));
    const image = (await response.json()).data?.[0];
    if (!image?.b64_json) throw new Error('The illustration service returned no coloring page.');
    const lineart = await cleanColoringImage(image.b64_json);
    return { image: `data:image/png;base64,${lineart}` };
  }
  const prompt = heroImage
    ? `The supplied image is a fictional cartoon character reference. Use it as the main character in one warm, polished children's storybook illustration. This hero is named ${heroName || 'the child'}; preserve only the fictional character's face, hair, clothing style, colors, and proportions consistently. ${childSafeStorybookContext} Required scene brief: ${direction}. ${artworkRules} Use a flat hand-drawn cartoon style with bold clean outlines, simple child-friendly shapes, and gentle color. Never make it photorealistic or painterly. If the brief is FRONT COVER, reserve the upper 30% as a calm open background for the separately typeset title; keep the characters and action below it.`
    : `Create one warm, polished children's storybook illustration for a parent preview. The hero is named ${heroName || 'the child'}. ${childSafeStorybookContext} Required scene brief: ${direction}. ${artworkRules} Use a flat hand-drawn cartoon style with bold clean outlines, simple child-friendly shapes, and gentle color. Never make it photorealistic or painterly. If the brief is FRONT COVER, reserve the upper 30% as a calm open background for the separately typeset title; keep the characters and action below it.`;
  const request = heroImage
    ? (() => {
        const hero = decodeImageDataUrl(heroImage);
        const form = new FormData();
        form.set('model', 'gpt-image-2.5-flare');
        form.set('image', new Blob([hero.image], { type: hero.type }), 'cartoon-hero.png');
        form.set('prompt', prompt);
          form.set('size', '1024x1024');
        form.set('quality', 'low');
        form.set('output_format', 'png');
        form.set('moderation', 'auto');
        return { url: 'https://api.openai.com/v1/images/edits', headers: { Authorization: `Bearer ${key}` }, body: form };
      })()
    : { url: 'https://api.openai.com/v1/images/generations', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'gpt-image-2.5-flare', prompt, size: '1024x1024', quality: 'low', output_format: 'png', moderation: 'auto' }) };
  const response = await fetch(request.url, { method: 'POST', headers: request.headers, body: request.body });
  if (!response.ok) throw new Error(await imageServiceError(response, 'illustration'));
  const image = (await response.json()).data?.[0];
  if (!image?.b64_json) throw new Error('The illustration service returned no preview image.');
  return { image: `data:image/png;base64,${image.b64_json}` };
}

async function createCartoonHero(imageDataUrl) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Cartoon creation is not configured on this computer.');
  const { type, image: original } = decodeImageDataUrl(imageDataUrl);
  const form = new FormData();
  form.set('model', 'gpt-image-2.5-flare');
  form.set('image', new Blob([original], { type }), 'parent-approved-photo');
  form.set('prompt', `Transform this parent-approved child photo into one polished, friendly storybook cartoon hero portrait. Preserve the child’s general appearance and expression without adding identifying details. Head-and-shoulders only, warm illustrated style, simple soft background, no other people, safe for ages 6–10. ${imageProductionRules}`);
  form.set('size', '1024x1024');
  form.set('quality', 'low');
  form.set('output_format', 'png');
  form.set('moderation', 'auto');
  const response = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
  if (!response.ok) throw new Error(await imageServiceError(response, 'cartoon'));
  const image = (await response.json()).data?.[0];
  if (!image?.b64_json) throw new Error('The cartoon service returned no hero image.');
  return { image: `data:image/png;base64,${image.b64_json}` };
}

createServer(async (request, response) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || '127.0.0.1'}`);
  const privateStudioRequest = url.pathname === '/preview' || url.pathname === '/review' || url.pathname === '/index.html';
  const peechoWebhookRequest = url.pathname === '/api/peecho/webhook';
  const publicPeechoFileRequest = url.pathname.startsWith('/outputs/peecho/');
  const protectedApiRequest = (url.pathname.startsWith('/api/') && !peechoWebhookRequest) || (url.pathname.startsWith('/outputs/') && !publicPeechoFileRequest);
  if (teaserMode && (privateStudioRequest || protectedApiRequest) && !grantPreviewAccess(request, response)) return;
  if (request.method === 'POST' && url.pathname === '/api/admin/book-pdf') {
    const adminPassword = process.env.PRINTALE_ADMIN_PASSWORD || '';
    if (!adminPassword) return sendJson(response, 503, { error: 'Admin export is not configured.' });
    if (!hasMatchingValue(String(request.headers['x-printale-admin-password'] || ''), adminPassword)) return sendJson(response, 401, { error: 'Incorrect administrator password.' });
    let body = '';
    let tooLarge = false;
    request.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > 45 * 1024 * 1024) { tooLarge = true; body = ''; }
    });
    request.on('end', async () => {
      let output = '';
      try {
        if (tooLarge) return sendJson(response, 413, { error: 'The book artwork is too large to export.' });
        const payload = JSON.parse(body);
        const title = String(payload.title || '').trim().slice(0, 90);
        const hero = String(payload.hero || '').trim().slice(0, 60);
        const story = String(payload.story || '').trim().slice(0, 2600);
        const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
        const coloring = Array.isArray(payload.coloring) ? payload.coloring : [];
        if (!title || !story || scenes.length !== 6 || coloring.length !== 9) return sendJson(response, 400, { error: 'Complete all book illustrations and nine coloring pages before exporting.' });
        for (const scene of [...scenes, ...coloring]) decodeImageDataUrl(String(scene));
        const pdf = await createPdf({ title, hero, story, scenes, coloring }, 'admin-proofs', { adminExport: true });
        output = pdf.output;
        const bytes = await readFile(output);
        response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="printale-admin-a4-review.pdf"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        response.end(bytes);
      } catch (error) {
        console.error('Admin PDF export failed:', error.message);
        if (!response.headersSent) sendJson(response, 500, { error: 'Could not generate the admin review PDF.' });
      } finally {
        if (output) await unlink(output).catch(() => {});
      }
    });
    return;
  }
  if (request.method === 'POST' && peechoWebhookRequest) {
    let body = '';
    request.on('data', (chunk) => { body += chunk; if (body.length > 64 * 1024) request.destroy(); });
    request.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const orderId = String(payload.order_id || '');
        const signature = String(payload.signature || '');
        const secret = String(process.env.PEECHO_SECRET_KEY || '');
        const expected = secret && orderId ? createHash('sha256').update(`${secret}${orderId}`).digest('hex') : '';
        if (!hasMatchingValue(signature, expected)) return sendJson(response, 401, { error: 'Invalid webhook signature.' });
        console.log(`Peecho order ${orderId}: ${payload.old_status || 'unknown'} -> ${payload.new_status || 'unknown'}`);
        return sendJson(response, 200, { received: true });
      } catch { return sendJson(response, 400, { error: 'Invalid webhook payload.' }); }
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/peecho/status') {
    return sendJson(response, 200, peechoSetupStatus());
  }
  if (request.method === 'GET' && url.pathname === '/api/peecho/validate') {
    try { return sendJson(response, 200, await peechoOfferingCheck()); }
    catch (error) { return sendJson(response, 400, { error: error instanceof Error ? error.message : 'Peecho offering validation failed.' }); }
  }
  if (request.method === 'POST' && url.pathname === '/api/peecho/checkout') {
    let body = '';
    let tooLarge = false;
    request.on('data', (chunk) => { body += chunk; if (body.length > 45 * 1024 * 1024) tooLarge = true; });
    request.on('end', async () => {
      try {
        if (tooLarge) return sendJson(response, 413, { error: 'This book has too much artwork for a print handoff.' });
        const payload = JSON.parse(body);
        const title = String(payload.title || '').trim().slice(0, 90);
        const hero = String(payload.hero || '').trim().slice(0, 60);
        const story = String(payload.story || '').trim().slice(0, 2600);
        const scenes = Array.isArray(payload.scenes) ? payload.scenes.slice(0, 6).map((value) => String(value || '')) : [];
        const coloring = Array.isArray(payload.coloring) ? payload.coloring : [];
        if (!title || !story || scenes.length !== 6 || coloring.length !== 9 || [...scenes, ...coloring].some((image) => typeof image !== 'string' || !image.startsWith('data:image/'))) return sendJson(response, 400, { error: 'Finish and approve all book illustrations and nine coloring pages before creating checkout.' });
        sendJson(response, 200, await createPeechoCheckout({ title, hero, story, scenes, coloring }));
      } catch (error) { sendJson(response, 502, { error: error instanceof Error ? error.message : 'Peecho checkout could not be created.' }); }
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/generate-story') {
    let body = '';
    request.on('data', (chunk) => { body += chunk; if (body.length > 8192) request.destroy(); });
    request.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        const idea = String(payload.idea || '').trim();
        const heroName = String(payload.heroName || '').trim().slice(0, 60);
        const language = ['en', 'de', 'pt-BR', 'es', 'it'].includes(payload.language) ? payload.language : 'en';
        if (!idea || idea.length > 280) return sendJson(response, 400, { error: 'Please share a short adventure idea first.' });
        sendJson(response, 200, await generateStory(idea, heroName, language));
      } catch (error) {
        sendJson(response, 502, { error: error instanceof Error ? error.message : 'Story generation could not start.' });
      }
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/translate-interface') {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        const language = ['de', 'pt-BR', 'es', 'it'].includes(payload.language) ? payload.language : 'en';
        const texts = Array.isArray(payload.texts) ? payload.texts.slice(0, 180).map((text) => String(text).slice(0, 360)) : [];
        if (!texts.length || language === 'en') return sendJson(response, 200, { texts });
        sendJson(response, 200, { texts: await translateInterface(texts, language) });
      } catch (error) { sendJson(response, 502, { error: error instanceof Error ? error.message : 'Website translation could not start.' }); }
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/generate-art') {
    let body = '';
    let tooLarge = false;
    request.on('data', (chunk) => { body += chunk; if (body.length > 20 * 1024 * 1024) tooLarge = true; });
    request.on('end', async () => {
      try {
        if (tooLarge) return sendJson(response, 413, { error: 'The cartoon reference is too large for an illustration request. Please make a new cartoon hero from a smaller photo.' });
        const payload = JSON.parse(body);
        const direction = String(payload.direction || '').trim();
        const title = String(payload.title || '').trim().slice(0, 90);
        if (!direction || direction.length > 320) return sendJson(response, 400, { error: 'Please add a short illustration direction first.' });
        const heroImage = String(payload.heroImage || '');
        const heroName = String(payload.heroName || '').trim().slice(0, 60);
        sendJson(response, 200, await generateArt(direction, title, heroImage, heroName));
      } catch (error) {
        sendJson(response, 502, { error: error instanceof Error ? error.message : 'Illustration generation could not start.' });
      }
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/create-cartoon-hero') {
    let body = '';
    let tooLarge = false;
    // Do not destroy an oversized request: that makes the browser report only
    // a generic "Failed to fetch" message. Finish receiving it and return a
    // helpful, local validation error instead.
    request.on('data', (chunk) => { body += chunk; if (body.length > 20 * 1024 * 1024) tooLarge = true; });
    request.on('end', async () => {
      try {
        if (tooLarge) return sendJson(response, 413, { error: 'That photo is too large for a cartoon request. Please choose a photo smaller than 7 MB.' });
        const image = String(JSON.parse(body).image || '');
        sendJson(response, 200, await createCartoonHero(image));
      } catch (error) {
        sendJson(response, 502, { error: error instanceof Error ? error.message : 'Cartoon creation could not start.' });
      }
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/create-parent-proof') {
    let body = '';
    let tooLarge = false;
    request.on('data', (chunk) => { body += chunk; if (body.length > 45 * 1024 * 1024) tooLarge = true; });
    request.on('end', async () => {
      try {
        if (tooLarge) return sendJson(response, 413, { error: 'This proof has too much artwork for a low-resolution PDF. Please use the current approved pages only.' });
        const payload = JSON.parse(body);
        const title = String(payload.title || '').slice(0, 90);
        const hero = String(payload.hero || '').slice(0, 60);
        const story = String(payload.story || '').slice(0, 2600);
        if (!title || !story) return sendJson(response, 400, { error: 'Finish the story draft before creating a parent proof.' });
        const scenes = Array.isArray(payload.scenes) ? payload.scenes.slice(0, 6).map((value) => String(value || '')) : [];
        const coloring = Array.isArray(payload.coloring) ? payload.coloring : [];
        if (scenes.length !== 6 || coloring.length !== 9 || [...scenes, ...coloring].some((image) => typeof image !== 'string' || !image.startsWith('data:image/'))) return sendJson(response, 400, { error: 'Complete the illustrated book and nine coloring pages before creating a proof.' });
        const proof = await createParentProof({ title, hero, story, scenes, coloring });
        sendJson(response, 200, { url: proof.path });
      } catch (error) { sendJson(response, 502, { error: error instanceof Error ? error.message : 'The parent PDF proof could not be created.' }); }
    });
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return sendJson(response, 405, { error: 'Method not allowed.' });
  const requested = privateStudioRequest ? '/index.html' : url.pathname === '/' ? (teaserMode ? '/teaser.html' : '/index.html') : url.pathname;
  const filePath = normalize(join(root, requested));
  if (!filePath.startsWith(root) || requested.includes('/.')) return sendJson(response, 404, { error: 'Not found.' });
  try {
    const file = await readFile(filePath);
    const headers = { 'Content-Type': `${mimeTypes[extname(filePath)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-store' };
    if (extname(filePath) === '.pdf' && url.searchParams.get('download') === '1') {
      headers['Content-Disposition'] = 'attachment; filename="printale-parent-proof.pdf"';
    }
    response.writeHead(200, headers);
    response.end(request.method === 'HEAD' ? undefined : file);
  } catch { sendJson(response, 404, { error: 'Not found.' }); }
}).listen(port, '0.0.0.0', () => console.log(`PrinTale server listening on ${port}`));
