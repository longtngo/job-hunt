import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putCareer } from '../career/state';
import { openDb, type DbHandle } from '../db/db';
import { jobs, profile, resumes } from '../db/schema';
import { effectiveText, generalName, resumeFor, resumeName } from './current';

describe('the accessor', () => {
  let home: string;
  let h: DbHandle;
  const setProfile = (set: Partial<typeof profile.$inferInsert>) => h.db.update(profile).set(set).where(eq(profile.id, 1)).run();
  const approve = () => h.db.insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-current-'));
    h = await openDb(home);
    mkdirSync(join(home, 'resume'));
    writeFileSync(join(home, 'resume/cv.pdf'), '%PDF-up');
    setProfile({ resumeText: 'UPLOADED', resumeFile: 'cv.pdf', applyJson: JSON.stringify({ fullName: 'Alex Doe' }) });
  });
  afterEach(() => {
    h.close();
    rmSync(home, { recursive: true, force: true });
  });

  it.each([
    [false, false, 'uploaded'], [false, true, 'uploaded'],
    [true, false, 'uploaded'],
    [true, true, 'general'],
  ] as const)('switch %s, copy %s: text and file both from %s', (on, copy, source) => {
    putCareer(h, { enabled: on });
    if (copy) approve();
    const r = resumeFor(h, home, null);
    expect(r.source).toBe(source);
    expect([r.name, resumeName(h)]).toEqual([r.file?.name, r.file?.name]);
    expect(effectiveText(h)).toEqual({ text: r.text, source });
    expect([r.text, r.file?.name, r.file?.mimeType, r.file?.buffer.toString(), r.approvedAt]).toEqual(source === 'general'
      ? ['GENERAL', 'AD-Resume.pdf', 'application/pdf', '%PDF-g', new Date(5).toISOString()]
      : ['UPLOADED', 'cv.pdf', 'application/pdf', '%PDF-up', null]);
  });

  it('a job\'s approved copy changes nothing of what applications get (J7)', () => {
    putCareer(h, { enabled: true });
    const at = new Date(1);
    h.db.insert(jobs).values({ id: 1, url: 'https://jobs.example/1', urlKey: 'k1', status: 'new', statusChangedAt: at, createdAt: at }).run();
    const uploaded = resumeFor(h, home, null);
    h.db.insert(resumes).values({ jobId: 1, approvedJson: '{}', approvedText: 'JOB', approvedPdf: Buffer.from('%PDF-j'), approvedHash: 'j', approvedAt: at, updatedAt: at }).run();
    expect(resumeFor(h, home, null)).toEqual(uploaded);
    approve();
    expect(resumeFor(h, home, null).text).toBe('GENERAL');
  });

  it('the text alone does not load the approved PDF; the file does', () => {
    putCareer(h, { enabled: true });
    approve();
    const prepare = vi.spyOn(h.sqlite, 'prepare');
    const sql = () => prepare.mock.calls.map(([q]) => q).join();
    expect(effectiveText(h)).toEqual({ text: 'GENERAL', source: 'general' });
    expect(resumeName(h)).toBe('AD-Resume.pdf');
    expect(sql()).toContain('approved_text');
    expect(sql()).not.toContain('approved_pdf');
    resumeFor(h, home, null);
    expect(sql()).toContain('approved_pdf');
    prepare.mockRestore();
  });

  it('keeps the uploaded name and type, whatever the name holds', () => {
    const name = '-My CV\n$1 |[*].docx';
    writeFileSync(join(home, 'resume', name), 'DOCX');
    setProfile({ resumeFile: name });
    expect(resumeFor(h, home, null).file).toEqual({ name, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('DOCX') });
  });

  it.each([
    ['a pasted resume', null, null],
    ['a file that is gone', 'gone.pdf', 'gone.pdf'],
    ['a name that points out of the resume folder', '../outside.pdf', 'outside.pdf'],
    ['a name that is a folder', '..', '..'],
  ])('%s has text and no file', (_, resumeFile, name) => {
    writeFileSync(join(home, 'outside.pdf'), 'not a resume');
    setProfile({ resumeFile });
    expect(resumeFor(h, home, null)).toEqual({ text: 'UPLOADED', file: null, name, source: 'uploaded', approvedAt: null });
    expect(resumeName(h)).toBe(name); // the label stays, whatever the file is
  });

  it('a stored name that is not text gives the plain file name', () => {
    putCareer(h, { enabled: true });
    approve();
    setProfile({ applyJson: JSON.stringify({ fullName: 7 }) });
    expect(resumeFor(h, home, null).file?.name).toBe('Resume.pdf');
  });
});

it.each([['Alex Doe', 'AD-Resume.pdf'], ['Đặng văn An', 'DVA-Resume.pdf'], ['  ', 'Resume.pdf'], [null, 'Resume.pdf'], ['Zoë 42 Ng', 'ZN-Resume.pdf'], ['Émile Đỗ', 'ED-Resume.pdf'], ['Øyvind Łu Ægir', 'OLA-Resume.pdf'], ['øyvind łu ægir', 'OLA-Resume.pdf']])('generalName(%j) = %s', (n, f) => expect(generalName(n)).toBe(f));

it('imports only the allowed modules and reaches no service (import graph)', () => {
  const src = resolve(__dirname, '..');
  // Value imports, re-exports and bare `import 'x'`; `import type` loads nothing.
  const specifiers = (file: string) => [...readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  const local = (file: string) => specifiers(file).filter((s) => s.startsWith('.')).map((s) => {
    const to = resolve(dirname(file), s);
    return existsSync(`${to}.ts`) ? `${to}.ts` : join(to, 'index.ts');
  });
  const current = join(__dirname, 'current.ts');
  const reached = new Set([current]);
  for (const f of reached) for (const to of local(f)) reached.add(to);
  expect(new Set(local(current).map((f) => relative(src, f)))).toEqual(new Set(['career/state.ts', 'db/schema.ts', 'stored-json.ts']));
  expect(specifiers(current).filter((s) => !s.startsWith('.') && !['@jh/shared', 'drizzle-orm'].includes(s) && !s.startsWith('node:'))).toEqual([]);
  expect([...reached].map((f) => relative(src, f)).filter((f) => f.endsWith('.service.ts') || f === 'skills/state.ts')).toEqual([]);
});
