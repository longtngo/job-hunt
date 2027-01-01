// A real cross-origin upload on gated headless Chrome: Chrome itself sends the CORS preflight (OPTIONS) before the
// multipart POST. Page on 127.0.0.1, "bucket" on 127.0.0.2 (another origin).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { eventsOf, type Forms, type Gated, launchGated, withGated } from '../fill/test/forms';

const T = 30_000;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' };
/** The bucket route: answers the preflight and the POST with CORS headers. */
const bucket = () => ({ status: 200, html: 'ok', headers: CORS });
/** A cross-origin multipart POST with a custom header (so Chrome sends a preflight first); 'ok' or 'fail'. */
const crossUpload = (page: Pick<Page, 'evaluate'>, url: string, json = false) =>
  page.evaluate(
    ([u, j]) => {
      const fd = new FormData();
      fd.append('file', new Blob(['resume']), 'cv.txt');
      return fetch(u, { method: 'POST', headers: { 'x-amz-meta-cv': '1', ...(j ? { 'content-type': 'application/json' } : {}) }, body: j ? '{}' : fd }).then(() => 'ok', () => 'fail');
    },
    [url, json] as const,
  );
const targetId = async ({ ctx }: Gated, page: Page) => (await (await ctx.newCDPSession(page)).send('Target.getTargetInfo')).targetInfo.targetId;
const run = (body: (f: Forms, g: Gated, id: string) => Promise<void>) =>
  withGated({ '/': { html: '<p>page</p>' }, '/up': bucket }, { b2: true }, async (f, g) => {
    await g.page.goto(f.url('/'));
    await body(f, g, await targetId(g, g.page));
  });
const opts = (f: Forms) => f.log.filter((l) => l.method === 'OPTIONS' && l.url === '/up');
const posts = (f: Forms) => f.log.filter((l) => l.method === 'POST' && l.url === '/up');

describe('gate: CORS preflight', () => {
  it('user attach: the cross-origin multipart upload passes, preflight included', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      expect(await crossUpload(g.page, f.b2url('/up'))).toBe('ok');
      expect(opts(f)).toHaveLength(1);
      expect(posts(f)).toHaveLength(1);
      expect(g.gate.passes().filter((p) => p.draft)).toHaveLength(1);
    }), T);

  it('no allowance: the preflight is blocked and the POST never leaves', () =>
    run(async (f, g) => {
      expect(await crossUpload(g.page, f.b2url('/up'))).toBe('fail');
      expect(opts(f)).toHaveLength(0);
      expect(posts(f)).toHaveLength(0);
    }), T);

  it('attach allowance: an iframe\'s cross-origin upload and its preflight are blocked', () =>
    withGated({ '/': { html: '<p>page</p>' }, '/frame': { html: '<p>frame</p>' }, '/up': bucket }, { b2: true }, async (f, g) => {
      await g.page.goto(f.url('/'));
      g.gate.allowAttach(await targetId(g, g.page));
      await g.page.evaluate((u) => new Promise((r) => { const i = document.createElement('iframe'); i.src = u; i.onload = () => r(0); document.body.append(i); }), f.b2url('/frame'));
      const frame = g.page.frames().find((x) => x !== g.page.mainFrame())!;
      expect(await crossUpload(frame, f.url('/up'))).toBe('fail');
      expect(opts(f)).toHaveLength(0);
      expect(posts(f)).toHaveLength(0);
    }), T);

  it('attach allowance: a cross-origin JSON POST is still stopped (its preflight passing does not let it through)', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      expect(await crossUpload(g.page, f.b2url('/up'), true)).toBe('fail');
      expect(posts(f)).toHaveLength(0);
      expect(eventsOf(g.gate).filter((e) => e.method === 'POST' && e.verdict === 'fail')).toHaveLength(1);
    }), T);
});

// The real hosts, served by one local https server: Chrome is told to resolve each to it and to accept its certificate.
const GH = 'job-boards.greenhouse.io';
const BUCKET = 'grnhse-prod-jben-us-east-1.s3.amazonaws.com';
const OTHER = 'uploads.example.test';
type Hit = { method: string; host: string };

async function onHttps(body: (g: Gated, hits: Hit[]) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'jh-pf-'));
  const hits: Hit[] = [];
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=x'], { stdio: 'ignore' });
    const server = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
      hits.push({ method: req.method ?? '', host: req.headers.host ?? '' });
      res.writeHead(200, { 'content-type': 'text/html', ...CORS }).end('<p>ok</p>');
      req.resume();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as AddressInfo).port;
    const rules = [GH, BUCKET, OTHER].map((h) => `MAP ${h} 127.0.0.1:${port}`).join(', ');
    const g = await launchGated({ rules, args: ['--ignore-certificate-errors'] });
    try {
      await body(g, hits);
    } finally {
      await g.close();
      await new Promise((ok) => server.close(ok));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const from = async (g: Gated, pageHost: string, url: string, json = false) => {
  await g.page.goto(`https://${pageHost}/`);
  return crossUpload(g.page, url, json);
};
const seenBy = (hits: Hit[], method: string, host: string) => hits.filter((h) => h.method === method && h.host === host);

describe('gate: CORS preflight, the real upload buckets', () => {
  it('agent fill: the Greenhouse page uploads to its bucket, preflight and POST', () =>
    onHttps(async (g, hits) => {
      expect(await from(g, GH, `https://${BUCKET}/`)).toBe('ok');
      expect(seenBy(hits, 'OPTIONS', BUCKET)).toHaveLength(1);
      expect(seenBy(hits, 'POST', BUCKET)).toHaveLength(1);
      expect(g.gate.passes().filter((p) => p.draft)).toHaveLength(1);
    }), T);

  it('a JSON POST from the Greenhouse page to its bucket: the preflight may pass, the POST is stopped', () =>
    onHttps(async (g, hits) => {
      expect(await from(g, GH, `https://${BUCKET}/`, true)).toBe('fail');
      expect(seenBy(hits, 'POST', BUCKET)).toHaveLength(0);
    }), T);

  it('a preflight to a host that is not an upload bucket is blocked, and the POST never leaves', () =>
    onHttps(async (g, hits) => {
      expect(await from(g, GH, `https://${OTHER}/`)).toBe('fail');
      expect(seenBy(hits, 'OPTIONS', OTHER)).toHaveLength(0);
      expect(seenBy(hits, 'POST', OTHER)).toHaveLength(0);
    }), T);

  it('a preflight to the bucket from another page origin is blocked', () =>
    onHttps(async (g, hits) => {
      expect(await from(g, OTHER, `https://${BUCKET}/`)).toBe('fail');
      expect(seenBy(hits, 'OPTIONS', BUCKET)).toHaveLength(0);
    }), T);
});
