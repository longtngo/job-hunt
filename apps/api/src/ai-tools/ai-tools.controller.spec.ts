import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { openDb, type DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { AiToolsController } from './ai-tools.controller';
import { AI_TOOLS_OPTS, AiToolsService, type AiToolsOpts } from './ai-tools.service';

const stub = join(__dirname, 'test/stub-server.mjs');
let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
let opts: AiToolsOpts;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-aitoolsc-'));
  for (const d of ['atlas', 'job-hunt']) {
    mkdirSync(join(home, 'reports', d), { recursive: true });
    writeFileSync(join(home, 'reports', d, 'a.md'), 'x');
  }
  handle = await openDb(home);
  opts = { cfg: { allowCustomMcp: false }, home };
  const mod = await Test.createTestingModule({
    controllers: [AiToolsController],
    providers: [AiToolsService, { provide: DB, useValue: handle }, { provide: AI_TOOLS_OPTS, useValue: opts }],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api/ai-tools`;
});
afterEach(async () => {
  await app.close();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const reports = { kind: 'reports', name: 'Reports', root: '', include: ['atlas'] };

describe('ai-tools routes', () => {
  it('walks add, list, patch, test, delete with the right statuses', async () => {
    const add = await call('POST', '/servers', { ...reports, root: join(home, 'reports') });
    expect(add.status).toBe(201);
    expect((await call('GET', '')).body).toMatchObject({ servers: [{ id: add.body.id }], customAllowed: false });
    expect((await call('PATCH', `/servers/${add.body.id}`, { enabled: false })).body.enabled).toBe(false);
    expect((await call('POST', `/servers/${add.body.id}/test`)).status).toBe(200);
    expect((await call('POST', '/servers', { ...reports, root: join(home, 'reports') })).status).toBe(409);
    expect((await call('DELETE', `/servers/${add.body.id}`)).status).toBe(204);
    expect((await call('DELETE', `/servers/${add.body.id}`)).status).toBe(404);
    expect((await call('GET', '')).body.servers).toEqual([]);
  });
  it('a custom tool never gets the switches of the context folders: not stored, not shown', async () => {
    const { id } = (await call('POST', '/servers', { ...reports, root: join(home, 'reports') })).body;
    expect((await call('PATCH', `/servers/${id}`, { features: ['resume'] })).body.features).toEqual(['resume']);
    opts.cfg.allowCustomMcp = true;
    handle.sqlite.prepare("update mcp_servers set kind = 'custom', config_json = ?").run(JSON.stringify({ argv: ['x'] }));
    const stored = (f?: string[]) => {
      if (f) handle.sqlite.prepare('update mcp_servers set features_json = ?').run(JSON.stringify(f));
      return JSON.parse((handle.sqlite.prepare('select features_json f from mcp_servers').get() as { f: string }).f) as string[];
    };
    for (const [saved, shown] of [[['essay', 'chat'], ['chat']], [['essay'], []]]) {
      stored(saved);
      expect((await call('GET', '')).body.servers[0].features).toEqual(shown);
      expect(await call('PATCH', `/servers/${id}`, { name: 'Renamed' })).toMatchObject({ status: 200, body: { name: 'Renamed', features: shown } });
      expect(await call('PATCH', `/servers/${id}`, { features: ['essay', 'chat'] })).toMatchObject({ status: 200, body: { features: ['chat'] } });
      expect(stored()).toEqual(['chat']);
    }
    expect((await call('PATCH', `/servers/${id}`, { features: ['essay'] })).body.features).toEqual([]);
    expect(await call('PATCH', `/servers/${id}`, { features: ['nope'] })).toMatchObject({ status: 400, body: { message: expect.stringMatching(/^features/) } });
  });
  it('DELETE with a base: stale is 409 and the row stays, a bad body is 400, the rendered base deletes', async () => {
    const add = await call('POST', '/servers', { ...reports, root: join(home, 'reports') });
    const url = `/servers/${add.body.id}`;
    const r = { root: join(home, 'reports'), include: ['atlas'] };
    expect((await call('DELETE', url, { base: [r, { root: join(home, 'x'), include: [] }] })).status).toBe(409);
    expect((await call('DELETE', url, { base: [{ ...r, name: 'x' }] })).status).toBe(400);
    expect((await call('DELETE', url, { nope: 1 })).status).toBe(400);
    expect((await call('GET', '')).body.servers).toHaveLength(1);
    expect((await call('DELETE', url, { base: [r] })).status).toBe(204);
    expect((await call('GET', '')).body.servers).toEqual([]);
  });
  it('PATCH roots: an empty list and eleven entries are 400', async () => {
    const add = await call('POST', '/servers', { ...reports, root: join(home, 'reports') });
    const r = { root: join(home, 'reports'), include: [] };
    expect((await call('PATCH', `/servers/${add.body.id}`, { roots: [], base: [r] })).status).toBe(400);
    expect((await call('PATCH', `/servers/${add.body.id}`, { roots: Array(11).fill(r), base: [r] })).status).toBe(400);
    expect((await call('PATCH', `/servers/${add.body.id}`, { roots: [r], base: [r], include: ['atlas'] })).status).toBe(400); // the legacy include no longer rides along
  });
  it('PATCH roots: base is required (400), a stale base is 409 and changes nothing, the rendered one is 200', async () => {
    const add = await call('POST', '/servers', { ...reports, root: join(home, 'reports') });
    const root = join(home, 'reports');
    const rendered = [{ root, include: ['atlas'] }];
    expect((await call('PATCH', `/servers/${add.body.id}`, { roots: [{ root, include: [] }] })).status).toBe(400);
    const stale = await call('PATCH', `/servers/${add.body.id}`, { roots: [{ root, include: [] }], base: [{ root, include: ['job-hunt'] }] });
    expect(stale).toMatchObject({ status: 409, body: { message: 'This server changed elsewhere. Reload and try again.' } });
    expect((await call('GET', '')).body.servers[0].roots[0].include).toEqual(['atlas']);
    const ok = await call('PATCH', `/servers/${add.body.id}`, { roots: [{ root, include: [] }], base: rendered });
    expect(ok.status).toBe(200);
    expect(ok.body.roots[0].include).toEqual([]);
  });
  it('probe is a 200 dry run that stores nothing', async () => {
    const r = await call('POST', '/probe', { kind: 'reports', root: join(home, 'reports') });
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call('GET', '')).body.servers).toEqual([]);
  });
  it('rejects a Reports body that carries argv, command or bin, and an unknown field, on add and probe', async () => {
    for (const extra of [{ argv: ['x'] }, { command: 'x' }, { bin: '/bin/sh' }, { other: 1 }]) {
      expect((await call('POST', '/servers', { ...reports, root: join(home, 'reports'), ...extra })).status).toBe(400);
      expect((await call('POST', '/probe', { kind: 'reports', root: join(home, 'reports'), ...extra })).status).toBe(400);
    }
    expect((await call('PATCH', '/servers/1', { argv: ['x'] })).status).toBe(400);
    expect((await call('GET', '')).body.servers).toEqual([]);
  });
  it('refuses root /tmp and an unknown include entry (a 400 and a 409) while custom is off', async () => {
    expect((await call('POST', '/servers', { ...reports, root: '/tmp' })).status).toBe(400);
    expect((await call('POST', '/servers', { ...reports, root: join(home, 'reports'), include: ['nope'] })).status).toBe(409);
  });
  it('refuses a Reports PATCH with a command, and a bad id', async () => {
    const add = await call('POST', '/servers', { ...reports, root: join(home, 'reports') });
    expect((await call('PATCH', `/servers/${add.body.id}`, { command: 'x' })).status).toBe(400);
    expect((await call('PATCH', '/servers/abc', {})).status).toBe(400);
    expect((await call('PATCH', '/servers/999', {})).status).toBe(404);
  });
  it('custom: off is a 403 with the reason on every write route, on is allowed', async () => {
    const c = { kind: 'custom', name: 'C', command: `${process.execPath} ${stub} ok` };
    const off = await call('POST', '/servers', c);
    expect(off).toMatchObject({ status: 403, body: { message: 'Custom MCP servers are turned off on this server.' } });
    opts.cfg.allowCustomMcp = true;
    const on = await call('POST', '/servers', c);
    expect(on.status).toBe(201);
    opts.cfg.allowCustomMcp = false;
    expect((await call('PATCH', `/servers/${on.body.id}`, { name: 'x' })).status).toBe(403);
    expect((await call('POST', `/servers/${on.body.id}/test`)).status).toBe(403);
  });
});
