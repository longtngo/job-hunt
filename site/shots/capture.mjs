#!/usr/bin/env node
// Makes the product site's pictures: site/public/img/*.webp and site/public/social.png, from the real app filled with made-up data.
//
//   node site/shots/capture.mjs
//
// Needs the repo's Node, `pnpm install` done, and Google Chrome. Starts its own API (port 3471) and web (4471) on a throwaway
// home with the fake AI and reader, and stops them. Nothing in site/public changes unless every picture came out clean.
// JH_SCRATCH: where the throwaway home goes (default: the system temp folder).
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed } from './seed.mjs';

const here = dirname(fileURLToPath(import.meta.url));
function findRepo() {
  for (let d = here; d !== dirname(d); d = dirname(d)) if (existsSync(join(d, 'pnpm-workspace.yaml'))) return d;
  throw new Error(`no pnpm-workspace.yaml above ${here}: run this from a job-hunt checkout`);
}
const REPO = findRepo();
const PUBLIC = join(here, '..', 'public');
const API = 3471, WEB = 4471, TZ = 'America/Chicago';
const require = createRequire(join(REPO, 'package.json'));
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const home = mkdtempSync(join(process.env.JH_SCRATCH ?? tmpdir(), 'jh-showcase-'));
const log = openSync(join(home, 'servers.log'), 'a');
const baseEnv = { ...process.env, NX_DAEMON: 'false', PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
const servers = [];
const start = (cmd, args, env) => {
  const child = spawn(cmd, args, { cwd: REPO, env: { ...baseEnv, ...env }, stdio: ['ignore', log, log], detached: true });
  servers.push(child);
  return child;
};
const stop = () => {
  // Each server is its own process group, so this signals only what this script started.
  for (const s of servers.splice(0)) try { process.kill(-s.pid, 'SIGTERM'); } catch { /* already gone */ }
};
// Waits for each whole group, so that nothing still writes to the throwaway home when it is deleted.
const gone = (s) => { try { process.kill(-s.pid, 0); return false; } catch { return true; } };
const stopAndWait = async () => {
  const stopping = [...servers];
  stop();
  for (let i = 0; i < 100 && !stopping.every(gone); i++) await new Promise((r) => setTimeout(r, 100));
  for (const s of stopping) if (!gone(s)) try { process.kill(-s.pid, 'SIGKILL'); } catch { /* just gone */ }
};
// Every failure, the build's included, says where its logs are.
process.on('exit', (code) => {
  stop();
  if (code) console.error(`The throwaway home, with servers.log, is left in ${home}`);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
const up = (url) => fetch(url).then((r) => r.ok, () => false);
async function waitFor(url, what) {
  for (let i = 0; i < 240; i++) {
    if (await up(url)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not start`);
}

for (const port of [API, WEB]) if (await fetch(`http://localhost:${port}`).then(() => true, () => false)) throw new Error(`port ${port} is already in use`);
const out = join(home, 'out');
mkdirSync(join(out, 'img'), { recursive: true });

execFileSync(join(REPO, 'node_modules/.bin/nx'), ['build', 'api'], { cwd: REPO, env: baseEnv, stdio: ['ignore', log, log] });
start(process.execPath, [join(REPO, 'dist/apps/api/main.js')], { HOME: home, JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake', PORT: String(API), TZ });
await waitFor(`http://127.0.0.1:${API}/api/health`, 'API');
start(join(REPO, 'node_modules/.bin/nx'), ['serve', 'web', '--port', String(WEB)], { API_PORT: String(API) });
await waitFor(`http://localhost:${WEB}`, 'web');

mkdirSync(join(home, 'resume'), { recursive: true });
writeFileSync(join(home, 'resume', 'maya-torres-resume.pdf'), 'Maya Torres - fictional resume\n');
const dbFile = join(home, 'jobs.sqlite');
const db = new Database(dbFile);
db.pragma('foreign_keys = ON');
const data = db.transaction(() => seed(db))();
db.close();

const browser = await chromium.launch({ channel: 'chrome' });

// The application form the paused run shows as its live page. It is drawn here: the page does not exist.
const formShot = await (async () => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const input = (label, value, wide) => `<label class="${wide ? 'wide' : ''}">${label}<span>${value}</span></label>`;
  await page.setContent(`<!doctype html><style>
    body{margin:0;font:16px/1.45 system-ui,sans-serif;background:#f4f6f8;color:#17202a}
    header{background:#123c4a;color:#fff;padding:18px 40px;font-size:22px;font-weight:700}
    main{max-width:860px;margin:24px auto;background:#fff;border:1px solid #dde3e8;border-radius:12px;padding:28px 36px}
    h1{margin:0;font-size:24px}p{margin:4px 0 20px;color:#5b6873}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px 20px}label{display:grid;gap:5px;font-size:14px;font-weight:600}
    label span{border:1px solid #c8d1d9;border-radius:8px;padding:9px 12px;font-weight:400;font-size:15px;background:#fff}
    .wide{grid-column:1/-1}button{margin-top:22px;background:#123c4a;color:#fff;border:0;border-radius:8px;padding:12px 26px;font:600 15px system-ui}
  </style><header>Tamberlane</header><main><h1>Senior Software Engineer, API</h1><p>Remote (US) · Engineering</p><div class="grid">
    ${input('Full name', 'Maya Torres')}${input('Email', 'maya.torres@example.com')}${input('Phone', '(512) 555-0142')}${input('Location', 'Austin, TX')}
    ${input('Resume', '📄 maya-torres-resume.pdf', true)}${input('Authorized to work in the US?', 'Yes')}${input('Need visa sponsorship?', 'No')}
    ${input('Salary expectation', '$195,000', true)}${input('Why do you want to work on our API?', data.reviewFields.at(-1).value, true)}
  </div><button>Submit application</button></main>`);
  const jpeg = (await page.screenshot({ type: 'jpeg', quality: 92 })).toString('base64');
  await page.close();
  return jpeg;
})();

async function mockRun(context) {
  // A paused run lives in the agent's memory, which a seeded row does not have: the question card and the live page are supplied here.
  await context.route((u) => u.pathname === `/api/apply/runs/${data.reviewId}`, async (route) => {
    const res = await route.fetch();
    const run = await res.json();
    await route.fulfill({ response: res, json: { ...run, control: 'agent', host: 'tamberlane.example.com', page: 1,
      review: { key: 'p1', page: 1, final: true, reason: 'answered', answered: 2, guessed: 0, unread: [], fields: data.reviewFields, sentBefore: [] } } });
  });
  await context.route((u) => u.pathname === '/api/apply/live', async (route) => {
    if (new URL(route.request().url()).searchParams.get('after') === '0') return route.fulfill({ json: { seq: 1, runId: data.reviewId, jpeg: formShot, path: '/careers/apply', host: 'tamberlane.example.com' } });
    await new Promise((r) => setTimeout(r, 10_000));
    await route.fulfill({ status: 204 }).catch(() => undefined);
  });
}

const q = data.ids.calmthistle;
const scrollJob = (page, to) => page.locator('[data-job-scroll]').first().evaluate((el, sel) => {
  const target = el.querySelector(sel);
  if (target) el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
}, to);
const tab = (page, name) => page.getByRole('tablist', { name: 'About this job' }).getByRole('tab', { name }).click();

/** Scrolls the panel holding `loc` so it sits `gap` px under the panel's top edge. */
const scrollTo = (loc, gap = 14) => loc.evaluate((el, gap) => {
  let box = el.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - gap;
}, gap);

// [name, path, what to do first, crop, a text the picture must show]. The text comes from the seeded data, so a change in
// how the app reads that data fails the run instead of taking a wrong picture. A desktop crop is [left, top, right, bottom] in screenshot pixels (2 per CSS pixel).
// A phone crop is [top, bottom] in CSS pixels, full width. Every crop ends between two rows: check them after the app changes.
const desktop = [
  ['inbox', `/?job=${q}`, null, [0, 0, 2880, 1404], /5 of 6 required skills/],
  ['search', '/?tab=searches', null, [1110, 372, 2568, 1196], /Pay below your minimum/],
  ['skills', `/?job=${q}`, async (page) => { await tab(page, /^Skills/); await scrollJob(page, '[role="tablist"]'); }, [1050, 565, 2620, 1200], /Nice to have/],
  ['company', `/?job=${q}`, async (page) => { await tab(page, /^Company/); await scrollJob(page, '[role="tablist"]'); }, [1050, 515, 2620, 1512], /^Employee reports/],
  ['chat', `/?job=${q}&chat=${q}`, null, [2172, 113, 2880, 840], /Be plain about Kafka/],
  ['form', '/?tab=applying', null, [1050, 420, 2555, 1712], /^I have spent the last three years/],
  ['board', '/?tab=board', null, [30, 244, 2050, 1121], /^Interview [A-Z][a-z]{2} \d/],
];
const phone = [
  ['inbox', '/', null, [0, 631], /Calmthistle/],
  ['search', '/?tab=searches', async (page) => { await page.locator('[data-run]').first().click(); }, [204, 648], /Pay below your minimum/],
  ['skills', `/?job=${q}`, async (page) => { await tab(page, /^Skills/); await scrollTo(page.locator('[data-slot="job-subtitle"]:visible'), 8); }, [200, 782], /Nice to have/],
  ['company', `/?job=${q}`, async (page) => { await tab(page, /^Company/); await scrollTo(page.getByText(/^People describe/)); }, [56, 744], /^People describe/],
  ['chat', `/?job=${q}&chat=${q}`, null, [0, 648], /Searched the web for/],
  ['form', `/?tab=applying&run=${data.reviewId}`, async (page) => scrollTo(page.getByText(/^Check this page before/), 26), [248, 782], /What will be sent \(9 fields\)/],
  ['board', '/?tab=board', null, [0, 518], /Ask about the timeline/],
];

// Crops and encodes in the same Chrome, so no image library is needed.
const darkroom = await browser.newPage();
async function webp(png, [left, top, right, bottom], scale) {
  const url = await darkroom.evaluate(async ({ b64, left, top, w, h, scale }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    if (left + w > img.width || top + h > img.height) return `the crop reaches past the ${img.width}x${img.height} screenshot`;
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(w * scale), height: Math.round(h * scale) });
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, left, top, w, h, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.74);
  }, { b64: png.toString('base64'), left, top, w: right - left, h: bottom - top, scale });
  if (!url.startsWith('data:image/webp;base64,')) throw new Error(url.slice(0, 100));
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

/** Is some visible `text` inside the crop? The crop is in screenshot pixels, the page's boxes in CSS pixels. */
async function shows(page, text, [left, top, right, bottom], dpr) {
  const boxes = await Promise.all((await page.getByText(text).filter({ visible: true }).all()).map((l) => l.boundingBox()));
  return boxes.some((b) => {
    const x = (b.x + b.width / 2) * dpr, y = (b.y + b.height / 2) * dpr;
    return x >= left && x <= right && y >= top && y <= bottom;
  });
}

// img/ holds only these pictures, so it is replaced whole and a dropped screen leaves no stale file. The new folder is
// finished beside the old one first: a copy that fails leaves the old pictures as they were.
function publish(from, to) {
  const img = join(to, 'img'), next = `${img}.new`, old = `${img}.old`;
  for (const dir of [next, old]) rmSync(dir, { recursive: true, force: true });
  cpSync(join(from, 'img'), next, { recursive: true });
  if (existsSync(img)) renameSync(img, old);
  renameSync(next, img);
  cpSync(join(from, 'social.png'), join(to, 'social.png'));
  rmSync(old, { recursive: true, force: true });
}

const problems = [];
for (const [shots, suffix, scale, device] of [
  [desktop, '', 1, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }],
  // Phone pictures are shot at 3x and kept at 3/4 of that.
  [phone, '-phone', 0.75, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }],
]) {
  for (const [screen, path, act, crop, must] of shots) {
    const box = suffix ? [0, crop[0] * 3, 1170, crop[1] * 3] : crop;
    for (const theme of ['light', 'dark']) {
      const name = `${screen}${suffix}-${theme}`;
      const context = await browser.newContext({ ...device, colorScheme: theme, locale: 'en-US', timezoneId: TZ, reducedMotion: 'reduce' });
      await context.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await mockRun(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
      page.on('response', (r) => { if (r.status() >= 400) problems.push(`${name}: ${r.status()} ${new URL(r.url()).pathname}`); });
      await page.goto(`http://localhost:${WEB}${path}`);
      await page.getByRole('tabpanel').first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      if (act) await act(page);
      await page.waitForTimeout(1200);
      await page.evaluate(async () => { document.activeElement?.blur(); await document.fonts.ready; });
      // A company tab or an application field can name a file: nothing from this machine may be on screen.
      const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input, textarea')].map((e) => e.value)].join('\n'));
      for (const bad of [homedir(), home, '/home/', '/Users/']) if (text.includes(bad)) problems.push(`${name}: shows "${bad}"`);
      if (!(await shows(page, must, box, device.deviceScaleFactor))) problems.push(`${name}: ${must} is not in the picture`);
      const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
      await context.close();
      try {
        writeFileSync(join(out, 'img', `${name}.webp`), await webp(png, box, scale));
      } catch (e) {
        problems.push(`${name}: ${e.message}`);
      }
      console.log(name);
    }
  }
}

// social.png, the picture a shared link shows: the hero's beam, the logo, the headline and part of the inbox. No text on the beam.
const dataUrl = (type, file) => `data:${type};base64,${readFileSync(file).toString('base64')}`;
if (!problems.length) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(`<!doctype html><style>
    @font-face{font-family:G;src:url(${dataUrl('font/woff2', require.resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'))});font-weight:100 900}
    body{margin:0;width:1200px;height:630px;overflow:hidden;position:relative;background:linear-gradient(#1b2340,#2c385a);color:#fff;font-family:G}
    svg{position:absolute;right:-48px;top:0;width:936px;height:630px}
    .brand{position:absolute;left:64px;top:56px;display:flex;align-items:center;gap:18px;font-size:40px;font-weight:620}
    h1{position:absolute;left:64px;top:208px;margin:0;white-space:nowrap;font-size:62px;line-height:1.06;letter-spacing:-.04em;font-weight:680}
    .shot{position:absolute;left:620px;top:250px;width:860px;border-radius:14px;box-shadow:0 24px 60px rgb(0 0 0/.45)}
  </style>
  <svg viewBox="0 0 800 800" preserveAspectRatio="none"><defs><linearGradient id="ray" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff1a8"/><stop offset=".5" stop-color="#ffc43d"/><stop offset="1" stop-color="#ff8f2e"/></linearGradient></defs><polygon points="800,0 700,0 250,800 520,800" fill="#ffd257" opacity=".1"/><polygon points="790,0 725,0 300,800 470,800" fill="url(#ray)"/><polygon points="775,0 750,0 350,800 415,800" fill="#fffbea"/></svg>
  <div class="brand"><img width="72" height="72" alt="" src="${dataUrl('image/svg+xml', join(REPO, 'apps/web/public/icon-small.svg'))}">job-hunt</div>
  <h1>Find the jobs<br>worth applying to</h1>
  <img class="shot" alt="" src="${dataUrl('image/webp', join(out, 'img', 'inbox-light.webp'))}">`);
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode())); });
  writeFileSync(join(out, 'social.png'), await page.screenshot());
}
await browser.close();
await stopAndWait();
if (problems.length) console.log(`\nPROBLEMS (site/public is unchanged):\n${[...new Set(problems)].join('\n')}`);
else {
  publish(out, PUBLIC);
  rmSync(home, { recursive: true, force: true });
}
process.exit(problems.length ? 1 : 0);
