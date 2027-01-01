import { HttpException } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { SavedAnswers, savedKey } from './saved-answers';

let home: string;
let handle: DbHandle;
let sa: SavedAnswers;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-sa $|[*-'));
  handle = await openDb(home);
  sa = new SavedAnswers(handle);
});
afterEach(() => {
  handle.close();
  rmSync(home, { recursive: true, force: true });
});
const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof HttpException) return e.getStatus();
    throw e;
  }
  throw new Error('expected a throw');
};

describe('savedKey', () => {
  it('lowercases and drops *, (required), punctuation and extra spaces', () => {
    expect(savedKey('  Are you   authorized to work in the US?* (Required) ')).toBe('are you authorized to work in the us');
    expect(savedKey('Salary (USD) expectations:')).toBe('salary usd expectations');
  });
  it('keeps + # and . inside a word so C++, C# and C stay apart; a trailing dot goes', () => {
    expect(['C++', 'C#', 'C', 'Node.js', 'Years of C++?'].map(savedKey)).toEqual(['c++', 'c#', 'c', 'node.js', 'years of c++']);
    expect(savedKey('Full name.')).toBe('full name');
  });
});

describe('SavedAnswers', () => {
  it('remember with essay: true writes nothing (I6)', () => {
    sa.remember('Why us?', 'long text', { essay: true });
    expect(sa.list()).toEqual([]);
  });
  it('remember twice with the same label upserts one row', () => {
    sa.remember('Pronouns', 'she/her', { essay: false });
    sa.remember('Pronouns*', 'they/them', { essay: false });
    const l = sa.list();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ key: 'pronouns', answer: 'they/them', uses: 0, lastUsedOn: null });
  });
  it('remember with a label that normalises to nothing writes nothing', () => {
    sa.remember('***', 'x', { essay: false });
    expect(sa.list()).toEqual([]);
  });
  it('find matches across punctuation and case', () => {
    sa.add({ question: 'are you authorized to work in the us', answer: 'Yes' });
    expect(sa.find('Are you authorized to work in the US?*')?.answer).toBe('Yes');
    expect(sa.find('Something else')).toBeUndefined();
  });
  it('add: duplicate key is 409, an empty key is 400; edit: unknown id 404, duplicate of another row 409, own key fine', () => {
    const a = sa.add({ question: 'Pronouns', answer: 'x' });
    const b = sa.add({ question: 'Hobby', answer: 'y' });
    expect(code(() => sa.add({ question: 'pronouns?', answer: 'z' }))).toBe(409);
    expect(code(() => sa.add({ question: '***', answer: 'z' }))).toBe(400);
    expect(code(() => sa.edit(999, { question: 'q', answer: 'a' }))).toBe(404);
    expect(code(() => sa.edit(b.id, { question: 'Pronouns', answer: 'z' }))).toBe(409);
    expect(sa.edit(a.id, { question: 'Pronouns!', answer: 'new' })).toMatchObject({ id: a.id, key: 'pronouns', question: 'Pronouns!', answer: 'new' });
    expect(sa.list().find((r) => r.id === b.id)?.answer).toBe('y'); // the other row is untouched
  });
  it('remove: unknown id 404; removes only that row', () => {
    const a = sa.add({ question: 'A', answer: '1' });
    sa.add({ question: 'B', answer: '2' });
    expect(code(() => sa.remove(999))).toBe(404);
    sa.remove(a.id);
    expect(sa.list().map((r) => r.key)).toEqual(['b']);
  });
  it('a question that looks secret is listed as secret (from add and edit too); a plain one is not', () => {
    const a = sa.add({ question: 'Social Security Number', answer: 'x' });
    expect(a.secret).toBe(true);
    const b = sa.add({ question: 'Favourite colour', answer: 'Teal' });
    expect(b.secret).toBe(false);
    expect(sa.edit(b.id, { question: 'Your password', answer: 'Teal' }).secret).toBe(true);
    expect(sa.list().map((r) => [r.question, r.secret])).toEqual([['Social Security Number', true], ['Your password', true]]);
    expect(sa.edit(b.id, { question: 'Favourite colour', answer: 'Teal' }).secret).toBe(false);
  });
  it('used counts the use and names the company', () => {
    const a = sa.add({ question: 'A', answer: '1' });
    sa.used(a.id, 'Acme');
    sa.used(a.id, 'Initech');
    expect(sa.list()[0]).toMatchObject({ uses: 2, lastUsedOn: 'Initech' });
  });
});

describe('remember: an answer with a long number (X1)', () => {
  it('7+ digits (spaces, dashes and dots aside) are never kept, unless the field is the phone', () => {
    sa.remember('Account reference', '1234 567-890', { essay: false });
    sa.remember('Years at company', '12', { essay: false });
    sa.remember('Phone number', '+1 555 123 4567', { essay: false });
    sa.remember('Emergency contact phone', '555.123.4567', { essay: false });
    expect(sa.list().map((r) => r.key)).toEqual(['years at company', 'phone number']);
  });
});
