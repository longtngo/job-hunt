// Real headless Chrome on a local server (port 0): a POST form with name=email and name=city, submitted twice, leaves no
// row in the profile's `autofill` table once autofillOff has run (catalog invariant, P12). The control arm skips
// autofillOff and must leave rows, so the 0 is a measurement and not a Chrome that never saves.
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyBrowserFor } from './apply-browser';

const FORM = '<!doctype html><form method="post" action="/"><input name="email"><input name="city"><button>go</button></form>';
let tmp: string;
let srv: Server;
let url: string;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-autofill-'));
  srv = createServer((req, res) => {
    req.resume();
    res.setHeader('content-type', 'text/html');
    res.end(FORM);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await new Promise((r) => srv?.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

/** Submits the form twice in a profile under `home`, closes Chrome, and counts the `autofill` rows. */
async function autofillRows(home: string, off: boolean): Promise<number> {
  const b = applyBrowserFor({ home, fakeReader: false }, { install: async () => undefined }, { userAgent: async () => 'Mozilla/5.0 Chrome/150' });
  if (!off) (b as unknown as { opts: { prepare?: unknown } }).opts.prepare = undefined;
  const page = await b.page();
  for (let i = 0; i < 2; i++) {
    await page.goto(url);
    await page.fill('[name=email]', 'a@example.com');
    await page.fill('[name=city]', 'Hanoi');
    await Promise.all([page.waitForLoadState('load'), page.click('button')]);
  }
  await b.close();
  const db = new Database(join(home, 'apply-profile', 'Default', 'Web Data'), { readonly: true });
  try {
    return (db.prepare('SELECT count(*) AS n FROM autofill').get() as { n: number }).n;
  } finally {
    db.close();
  }
}

describe('autofill in the apply profile', () => {
  it('control: without autofillOff Chrome saves the fields', async () => {
    expect(await autofillRows(mkdtempSync(join(tmp, 'on-')), false)).toBeGreaterThan(0);
  }, 60_000);
  it('with autofillOff: 0 rows after two submits', async () => {
    expect(await autofillRows(mkdtempSync(join(tmp, 'off-')), true)).toBe(0);
  }, 60_000);
});
