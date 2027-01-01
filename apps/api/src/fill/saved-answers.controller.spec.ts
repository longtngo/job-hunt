import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApp } from '../app/configure';
import { openDb, type DbHandle } from '../db/db';
import { savedAnswers } from '../db/schema';
import { DB } from '../db/tokens';
import { SavedAnswers } from './saved-answers';
import { SavedAnswersController } from './saved-answers.controller';

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-ctl-'));
  handle = await openDb(home);
  const mod = await Test.createTestingModule({ controllers: [SavedAnswersController], providers: [SavedAnswers, { provide: DB, useValue: handle }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});
const json = async (method: string, path: string, body?: unknown, header = true) => {
  const headers: Record<string, string> = header ? { 'x-job-hunt': '1' } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
};

describe('a deleted saved answer can be brought back', () => {
  it('the same row returns with its id, count, last use and place; once, and not over a newer answer', async () => {
    const a = (await json('POST', '/apply/answers', { question: 'Restore one', answer: 'yes' })).body;
    const b = (await json('POST', '/apply/answers', { question: 'Restore two', answer: 'no' })).body;
    handle.db.update(savedAnswers).set({ uses: 3, lastUsedOn: 'Acme' }).where(eq(savedAnswers.id, a.id)).run();
    const before = (await json('GET', '/apply/answers')).body;
    expect((await json('DELETE', `/apply/answers/${a.id}`)).status).toBe(204);
    expect((await json('POST', `/apply/answers/${a.id}/restore`)).body).toMatchObject({ id: a.id, uses: 3, lastUsedOn: 'Acme' });
    expect((await json('GET', '/apply/answers')).body).toEqual(before);
    expect((await json('POST', `/apply/answers/${a.id}/restore`)).status).toBe(404);
    expect((await json('POST', `/apply/answers/${b.id}/restore`)).status).toBe(404); // never deleted
    await json('DELETE', `/apply/answers/${b.id}`);
    await json('POST', '/apply/answers', { question: 'restore TWO?', answer: 'newer' });
    expect((await json('POST', `/apply/answers/${b.id}/restore`)).status).toBe(409);
  });

  it('not after the Undo window', async () => {
    const a = (await json('POST', '/apply/answers', { question: 'Restore late', answer: 'yes' })).body;
    await json('DELETE', `/apply/answers/${a.id}`);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    expect((await json('POST', `/apply/answers/${a.id}/restore`)).status).toBe(404);
    later.mockRestore();
  });
});

describe('/apply/answers', () => {
  it('add, list, edit, delete; 404 on an unknown or non-numeric id, 409 on a duplicate, 400 on a bad body', async () => {
    const a = (await json('POST', '/apply/answers', { question: 'Pronouns', answer: 'she/her' })).body;
    expect(a).toMatchObject({ key: 'pronouns', uses: 0 });
    const b = (await json('POST', '/apply/answers', { question: 'Hobby', answer: 'chess' })).body;
    expect((await json('POST', '/apply/answers', { question: 'pronouns?', answer: 'x' })).status).toBe(409);
    expect((await json('POST', '/apply/answers', { question: '', answer: 'x' })).status).toBe(400);
    expect((await json('POST', '/apply/answers', { question: 'Q', answer: 'x', extra: 1 })).status).toBe(400);
    expect((await json('PATCH', `/apply/answers/${b.id}`, { question: 'Pronouns', answer: 'x' })).status).toBe(409);
    expect((await json('PATCH', `/apply/answers/${b.id}`, { question: 'Hobby', answer: 'go' })).body.answer).toBe('go');
    expect((await json('PATCH', '/apply/answers/999', { question: 'Z', answer: 'x' })).status).toBe(404);
    expect((await json('PATCH', '/apply/answers/abc', { question: 'Z', answer: 'x' })).status).toBe(400);
    expect((await json('DELETE', '/apply/answers/999')).status).toBe(404);
    expect((await json('DELETE', `/apply/answers/${a.id}`)).status).toBe(204);
    expect((await json('GET', '/apply/answers')).body.map((r: { key: string }) => r.key)).toEqual(['hobby']);
  });

  it('a write without x-job-hunt is 403', async () => {
    for (const [m, p] of [['POST', ''], ['PATCH', '/1'], ['DELETE', '/1'], ['POST', '/1/restore']]) expect([m, p, (await json(m, `/apply/answers${p}`, { question: 'Q', answer: 'x' }, false)).status]).toEqual([m, p, 403]);
  });
});
