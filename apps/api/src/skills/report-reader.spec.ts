import { errorMessage } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { APICallError, LoadAPIKeyError } from 'ai';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fakeModels } from '../ai/models';
import { openDb, type DbHandle } from '../db/db';
import { mcpServers, reportFiles } from '../db/schema';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ReportFiles, type ReportFile } from './report-files';
import { planReports, putScan, readScan, ReportReader } from './report-reader';
import { putList } from './state';
import { fakes, HOLD, skill } from './test-helpers';

vi.mock('../context-folders/context-folders', async (original) => ({ ...(await original<object>()), readFolderFile: (await import('./test-reading')).markedRead }));
/** The fake AI finds `SKILL:<name>` in each report it is given. */
const reportsIn = (prompt: string) => [...prompt.matchAll(/^<report id="([^"]+)">\n(.*)\n<\/report>$/gm)].map(([, id, body]) => ({ id, text: JSON.parse(body) as string }));
const found = (prompt: string) => ({
  skills: reportsIn(prompt).flatMap(({ id, text }) => [...text.matchAll(/SKILL:(\w+)/g)].map(([, name]) => ({ report: id, name, kind: 'language', use: 'worked', evidence: 'e' }))),
});
const refused = (errorKind: string) => new APICallError({ message: 'limit reached', url: 'x', requestBodyValues: {}, data: { errorKind } });

let tmp: string;
let root: string;
let handle: DbHandle;
let ai: ReturnType<typeof fakes>;
let paused: boolean;
let svc: ReportReader;
let clock: number;
let log: MockInstance<Logger['log']>;
/** How each run ended, and why. */
const ends = () => log.mock.calls.map(([m]) => m as { event: string; state: string; why?: string }).filter((m) => m.event === 'report-run-ended').map((m) => (m.why ? `${m.state} ${m.why}` : m.state));
const pipe = { state: () => ({ inFlightAi: 0, ...(paused && { aiPaused: { kind: 'ai_quota' as const, message: 'used up' } }) }), authEpoch: 0 };
const make = () => {
  const r = new ReportReader(handle, pipe as unknown as PipelineService, ai.models, () => clock, { cfg: { allowCustomMcp: false }, home: tmp });
  let t = 0;
  r.files = new ReportFiles(() => (t += 10_000)); // no scan is reused: the tests change files between presses
  return r;
};
const link = (include: string[]) => {
  handle.db.delete(mcpServers).run();
  handle.db.insert(mcpServers).values({ name: 'Reports', kind: 'reports', configJson: JSON.stringify({ roots: [{ root, include }] }), createdAt: new Date() }).run();
};

beforeEach(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jh-reader-')));
  root = join(tmp, 'reports');
  mkdirSync(root);
  handle = await openDb(tmp);
  link(['a', 'b']);
  ai = fakes();
  ai.plan = (_task, prompt) => found(prompt);
  paused = false;
  clock = 1_000_000;
  pipe.authEpoch = 0;
  svc = make();
  log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  svc.onModuleDestroy();
  vi.restoreAllMocks();
  handle.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** `n` is the day of January: a higher one is newer, so it is read first. */
const at = (n: number, name: string, folder = 'a') => {
  const day = `2026-01-${String(n).padStart(2, '0')}`;
  return `${folder}/2026-01/${day}/${day}-${name}.md`;
};
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const rows = () => handle.db.select().from(reportFiles).all();
/** Every entry of the report tree: its name, bytes and mtime. */
const tree = () => (readdirSync(root, { recursive: true }) as string[]).sort().map((name) => {
  const st = statSync(join(root, name));
  return [name, st.mtimeMs, st.isFile() ? readFileSync(join(root, name), 'utf8') : null];
});
/** `name:how:skills` of every row. */
const stored = () => rows().map((r) => `${r.path.slice(r.path.lastIndexOf('/') + 12, -3)}:${r.how}:${(JSON.parse(r.skillsJson) as { name: string }[]).map((s) => s.name).join('+')}`).sort();
const until = (state: string) => vi.waitFor(() => expect(readScan(handle).state).toBe(state), { timeout: 10_000, interval: 20 });
const calls = (k: number) => vi.waitFor(() => expect(ai.of('reportSkills')).toHaveLength(k), { timeout: 10_000, interval: 20 });
const sent = () => ai.of('reportSkills').map((c) => reportsIn(c.prompt).map((r) => /id-(\w+)/.exec(r.text)?.[1]));
const report = (name: string) => `id-${name} SKILL:${name}`;
const press = async (state = 'done') => {
  await svc.start();
  await until(state);
};
/** Reports `r01`..`r<n>`, newest last; batches go r<n> down. */
const many = (n: number) => {
  for (let i = 1; i <= n; i++) {
    const name = `r${String(i).padStart(2, '0')}`;
    put(at(i, name), report(name));
  }
};

describe('a run', () => {
  it('sends only the context folders\' text of ticked folders, stores what was worked with, and logs no name', async () => {
    put(at(1, 'plain'), 'id-plain SKILL:Rust');
    put(at(2, 'lined'), 'id-lined\nSkills used: LineOnly, Go');
    put(at(1, 'other', 'b'), 'id-other SKILL:Secretive');
    putScan(handle, { leftOutJson: JSON.stringify(['reports/b']) });
    putList(handle, { listJson: JSON.stringify([skill('Mine')]) });
    ai.plan = (_t, p) => ({
      skills: [
        ...found(p).skills, { report: 'r1', name: 'Docker (containers)', kind: 'tool', use: 'worked', evidence: '' },
        { report: 'r1', name: 'Planned', kind: 'tool', use: 'named', evidence: '' }, { report: 'r9', name: 'Stray', kind: 'tool', use: 'worked', evidence: '' },
      ],
    });
    const before = tree();
    await press();
    expect(tree()).toEqual(before); // no report is ever written
    const [prompt] = ai.of('reportSkills').map((c) => c.prompt);
    expect(reportsIn(prompt)).toEqual([{ id: 'r1', text: 'MARKED id-plain SKILL:Rust' }]);
    expect(prompt).not.toContain('LineOnly');
    expect(prompt).toContain('["Mine"]');
    expect(stored()).toEqual(['lined:line:LineOnly+Go', 'plain:ai:Rust+Docker']);
    expect(JSON.parse(rows().find((r) => r.how === 'ai')!.skillsJson)).toEqual([{ name: 'Rust', kind: 'language' }, { name: 'Docker', kind: 'tool' }]);
    expect(readScan(handle)).toMatchObject({ error: null, readAt: new Date(clock) });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/plain|lined|Rust|LineOnly/);
    expect(ends()).toEqual(['done']);
    // The next call is told the names found before, after My skills.
    put(at(3, 'next'), report('next'));
    await press();
    expect(ai.of('reportSkills')[1].prompt).toContain('["Mine","Rust","Docker"]');
  });

  it('makes no AI call for a line, and none again for a text it has read, wherever that now is', async () => {
    put(at(1, 'one'), report('one'));
    await press();
    put(at(2, 'lined'), 'Skills used: Go');
    mkdirSync(dirname(join(root, at(1, 'moved', 'b'))), { recursive: true });
    renameSync(join(root, at(1, 'one')), join(root, at(1, 'moved', 'b')));
    put(at(3, 'copy'), report('one'));
    await press();
    expect(ai.of('reportSkills')).toHaveLength(1);
    expect(stored()).toEqual(['copy:ai:one', 'lined:line:Go', 'moved:ai:one']); // the old path's row is gone
    utimesSync(join(root, at(3, 'copy')), new Date(), new Date(Date.now() + 5000)); // touched only
    await expect(svc.start()).rejects.toThrow('There are no new files to read');
  });

  it('reads a changed report again, only that one, and drops what it said before', async () => {
    put(at(1, 'one'), report('one'));
    put(at(2, 'two'), report('two'));
    await press();
    put(at(1, 'one'), 'id-one SKILL:Newer');
    await press();
    expect(sent()).toEqual([['two', 'one'], ['one']]);
    expect(stored()).toEqual(['one:ai:Newer', 'two:ai:two']);
  });

  it('keeps the rows of a folder it could not read whole, and of one left out', async () => {
    put(at(1, 'one'), report('one'));
    put(at(1, 'two', 'b'), report('two'));
    await press();
    rmSync(join(root, 'b'), { recursive: true });
    putScan(handle, { leftOutJson: JSON.stringify(['reports/a']) });
    put(at(1, 'three', 'b'), report('three'));
    chmodSync(join(root, at(1, 'three', 'b')), 0);
    put(at(2, 'four', 'b'), report('four')); // something to read, so that there is a run
    await press();
    expect(stored()).toEqual(['four:ai:four', 'one:ai:one', 'two:ai:two']);
  });

  it('counts a report once when its folder was renamed, and keeps the rows of one only unlinked or left out', async () => {
    link(['a', 'b', 'c']);
    put(at(1, 'one'), report('one'));
    put(at(1, 'copy', 'b'), report('one'));
    put(at(2, 'gone', 'c'), report('gone'));
    await press();
    renameSync(join(root, 'a'), join(root, 'd'));
    link(['d', 'b']);
    putScan(handle, { leftOutJson: JSON.stringify(['reports/b']) });
    put(at(3, 'new', 'd'), report('new'));
    await press();
    expect(rows().map((r) => r.folder + '/' + r.path.slice(r.path.lastIndexOf('/') + 12, -3)).sort())
      .toEqual(['reports/b/copy', 'reports/c/gone', 'reports/d/new', 'reports/d/one']);
  });

  it('does not store a reply for a report that changed while it was read', async () => {
    put(at(1, 'one'), report('one'));
    put(at(2, 'two'), report('two'));
    ai.plan = () => HOLD;
    await svc.start();
    await calls(1);
    put(at(1, 'one'), 'changed');
    ai.of('reportSkills')[0].reply(found(ai.of('reportSkills')[0].prompt));
    await until('done');
    expect(stored()).toEqual(['two:ai:two']);
  });
});

describe('what starts and what is shown', () => {
  it('lets one of two presses made at once start', async () => {
    put(at(1, 'one'), report('one'));
    const both = await Promise.allSettled([svc.start(), svc.start()]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await until('done');
  });

  it('gives the running run\'s own scan, and a new one when none runs', async () => {
    put(at(1, 'one'), report('one'));
    ai.plan = () => HOLD;
    await svc.start();
    await calls(1);
    put(at(2, 'two'), report('two'));
    expect((await svc.scan())!.files).toHaveLength(1);
    svc.stop();
    expect((await svc.scan())!.files).toHaveLength(2);
    ai.of('reportSkills')[0].fail(new Error('aborted'));
  });

  it('gives nothing of the run before while the next one looks', async () => {
    put(at(1, 'one'), report('one'));
    await press();
    put(at(2, 'two'), report('two'));
    await svc.start();
    expect((await svc.scan())!.files).toHaveLength(2);
    await until('done');
  });

  it('gives the AI at most 300 names: My skills, then the newest found ones', async () => {
    putList(handle, { listJson: JSON.stringify(Array.from({ length: 299 }, (_, i) => skill(`Name${i}.`))) });
    for (const [name, day] of [['Oldest', 1], ['Newest', 2]] as const) {
      handle.db.insert(reportFiles).values({ path: name, folder: 'gone', day: 'd', title: name, hash: name, how: 'ai', skillsJson: JSON.stringify([{ name }]), readAt: new Date(day) }).run();
    }
    put(at(1, 'one'), report('one'));
    await press();
    expect(ai.of('reportSkills')[0].prompt).toContain('"Name298.","Newest"]');
  });

  it('does not wait for a call past its time, also one that ignores the abort', async () => {
    put(at(1, 'one'), report('one'));
    ai.plan = () => HOLD;
    svc.timeoutMs = 100;
    await press('failed');
    expect(ai.of('reportSkills')).toHaveLength(2); // the batch, then the report alone
  });
});

describe('while the folders are read', () => {
  /** Presses, and holds the first read until `change` is done. */
  const during = async (change: () => void) => {
    writeFileSync(join(tmp, 'hold'), '');
    await svc.start();
    await vi.waitFor(() => expect(existsSync(join(tmp, 'started'))).toBe(true), { timeout: 10_000, interval: 20 });
    change();
    rmSync(join(tmp, 'hold'));
  };

  it('leaves a path edited meanwhile for the next run: no copy gets its new text\'s skills, and no hidden row', async () => {
    put(at(3, 'hide'), report('hide'));
    put(at(2, 'first'), 'id-copy SKILL:Old');
    put(at(1, 'copy'), 'id-copy SKILL:Old');
    await during(() => {
      put(at(3, 'hide'), 'edited');
      put(at(2, 'first'), 'id-first SKILL:New');
    });
    await until('done');
    expect(sent()).toEqual([['copy']]); // the unchanged twin of the edited copy is read now
    expect(stored()).toEqual(['copy:ai:Old']);
    await press();
    expect(stored()).toEqual(['copy:ai:Old', 'first:ai:New', 'hide:hidden:']);
  });

  it('asks the AI nothing when the context folders are taken away meanwhile', async () => {
    put(at(1, 'one'), report('one'));
    await during(() => handle.db.delete(mcpServers).run());
    await until('stopped');
    expect(ai.of('reportSkills')).toHaveLength(0);
  });

  it('asks the AI nothing when Claude is paused meanwhile', async () => {
    put(at(1, 'one'), report('one'));
    await during(() => (paused = true));
    await until('failed');
    expect(ai.of('reportSkills')).toHaveLength(0);
  });

  it('is not even started while Claude is paused', async () => {
    put(at(1, 'one'), report('one'));
    paused = true;
    await press('failed');
    expect(readScan(handle).error).toBe(errorMessage('ai_quota', { message: 'used up' }));
    expect(existsSync(join(tmp, 'started'))).toBe(false);
  });
});

describe('stopping and going on', () => {
  const HOLD_SECOND = (_t: unknown, p: string) => (ai.of('reportSkills').length === 2 ? HOLD : found(p));
  const restRead = async () => {
    ai.plan = (_t, p) => found(p);
    const before = ai.of('reportSkills').length;
    await until('done');
    expect(sent().slice(before).map((b) => b.length)).toEqual([10, 5]);
    expect(rows()).toHaveLength(25);
  };

  beforeEach(async () => {
    many(25);
    ai.plan = HOLD_SECOND;
    await svc.start();
    await calls(2);
    expect(rows()).toHaveLength(10);
    expect(svc.running()).toBe(true);
    await expect(svc.start()).rejects.toThrow('Your context folders are already being read');
  });

  it('after Stop: the call is aborted, its late reply is not written, and Go on waits for it to return', async () => {
    const [, old] = ai.of('reportSkills');
    svc.stop();
    expect(old.signal.aborted).toBe(true);
    expect(svc.running()).toBe(false);
    expect(() => svc.stop()).toThrow('There is no reading to stop');
    await svc.start();
    await new Promise((r) => setTimeout(r, 500));
    expect(ai.of('reportSkills')).toHaveLength(2); // never two calls at once
    ai.plan = (_t, p) => (ai.of('reportSkills').length === 3 ? HOLD : found(p));
    old.reply({ skills: [{ report: 'r1', name: 'Late', kind: 'tool', use: 'worked', evidence: '' }] });
    await calls(3);
    expect(svc.running()).toBe(true); // the old run's end leaves the new one stoppable
    const next = ai.of('reportSkills')[2];
    next.reply(found(next.prompt));
    await until('done');
    expect(sent().slice(2).map((b) => b.length)).toEqual([10, 5]);
    expect(rows()).toHaveLength(25);
    expect(JSON.stringify(rows())).not.toContain('Late');
    expect(ends()).toEqual(['stopped', 'done']);
  });

  it('after Stop, the old call ending in an error marks nothing', async () => {
    svc.stop();
    ai.of('reportSkills')[1].fail(new Error('aborted'));
    await new Promise((r) => setTimeout(r, 500));
    expect(readScan(handle)).toMatchObject({ state: 'stopped', error: null });
    expect(ai.of('reportSkills')).toHaveLength(2);
    expect(rows().map((r) => r.how)).toEqual(Array(10).fill('ai'));
  });

  it('after an account error: failed with its reason, no report blamed', async () => {
    ai.of('reportSkills')[1].fail(refused('rate_limit'));
    await until('failed');
    expect(readScan(handle).error).toBe(errorMessage('ai_quota', { message: 'limit reached' }));
    expect(ends()).toEqual(['failed ai_quota']);
    expect(ai.of('reportSkills')).toHaveLength(2);
    expect(rows().map((r) => r.how)).toEqual(Array(10).fill('ai'));
    ai.plan = (_t, p) => found(p);
    await svc.start();
    expect(readScan(handle).error).toBeNull();
    await restRead();
  });

  it('after a restart: goes on by itself', async () => {
    svc.onModuleDestroy();
    ai.of('reportSkills')[1].fail(new Error('aborted'));
    await new Promise((r) => setTimeout(r, 200));
    expect(readScan(handle).state).toBe('running');
    ai.plan = (_t, p) => found(p);
    svc = make();
    svc.onModuleInit();
    await restRead();
  });

  it('stops when the tool is unlinked, and keeps what was read', async () => {
    handle.db.delete(mcpServers).run();
    const [, call] = ai.of('reportSkills');
    call.reply(found(call.prompt));
    await until('stopped');
    expect(rows()).toHaveLength(10);
    await expect(svc.start()).rejects.toThrow('No context folder is linked');
  });

  it('stops when the linked folders change under it, and sends nothing more', async () => {
    link(['a']);
    const [, call] = ai.of('reportSkills');
    call.reply(found(call.prompt));
    await until('stopped');
    expect(ai.of('reportSkills')).toHaveLength(2);
  });

  it('fails with the pause\'s text once Claude is paused, and starts no further call', async () => {
    paused = true;
    const [, call] = ai.of('reportSkills');
    call.reply(found(call.prompt));
    await until('failed');
    expect(readScan(handle).error).toBe(errorMessage('ai_quota', { message: 'used up' }));
    expect(rows()).toHaveLength(20);
    expect(ai.of('reportSkills')).toHaveLength(2);
    expect(ends()).toEqual(['failed ai_quota']);
  });
});

describe('a stopped run of one report', () => {
  it('stores no rows of a call that was out while another folder was linked', async () => {
    put(at(1, 'one'), report('one'));
    ai.plan = () => HOLD;
    await svc.start();
    await calls(1);
    link(['a']);
    const [call] = ai.of('reportSkills');
    call.reply(found(call.prompt));
    await vi.waitFor(() => expect(svc.running()).toBe(false));
    expect(readScan(handle).state).toBe('stopped');
    expect(rows()).toEqual([]);
  });

  it('stores nothing when it was stopped before its scan was in', async () => {
    put(at(1, 'lined'), 'Skills used: Go');
    await svc.start();
    svc.stop();
    await new Promise((r) => setTimeout(r, 300));
    expect(rows()).toEqual([]);
    expect(readScan(handle).state).toBe('stopped');
  });

  it('neither calls again nor blames the report when its call then fails on a login since replaced', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    put(at(1, 'one'), report('one'));
    ai.plan = () => HOLD;
    await svc.start();
    await calls(1);
    svc.stop();
    pipe.authEpoch++;
    ai.of('reportSkills')[0].fail(new LoadAPIKeyError({ message: 'login expired' }));
    await new Promise((r) => setTimeout(r, 500));
    expect(ai.of('reportSkills')).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
    expect(readScan(handle).state).toBe('stopped');
  });
});

describe('reports that fail', { timeout: 20_000 }, () => {
  const bad = (_t: unknown, p: string) => (p.includes('id-bad') ? new Error('bad reply') : found(p));

  it('three bad ones end the run, are tried last at the next press, and do not block the rest', async () => {
    for (let i = 1; i <= 2; i++) put(at(i, `good${i}`), report(`good${i}`));
    for (let i = 11; i <= 13; i++) put(at(i, `bad${i}`), report(`bad${i}`));
    ai.plan = bad;
    await press('failed');
    expect(readScan(handle).error).toBe('Some files could not be read.');
    expect(stored()).toEqual(['bad11:failed:', 'bad12:failed:', 'bad13:failed:']);
    await press('failed'); // the three fail again, after the good ones
    expect(stored()).toEqual(['bad11:failed:', 'bad12:failed:', 'bad13:failed:', 'good1:ai:good1', 'good2:ai:good2']);
    expect(sent()[4]).toEqual(['good2', 'good1', 'bad13', 'bad12', 'bad11']);
    expect(ends()).toEqual(['failed three-in-a-row', 'failed three-in-a-row']);
  });

  it('one bad report does not stop the others, and a count of three starts over after a good one', async () => {
    for (const [i, name] of ['bad1', 'bad2', 'good1', 'bad3', 'bad4', 'good2'].entries()) put(at(20 - i, name), report(name));
    ai.plan = bad;
    await press();
    expect(stored()).toEqual(['bad1:failed:', 'bad2:failed:', 'bad3:failed:', 'bad4:failed:', 'good1:ai:good1', 'good2:ai:good2']);
    expect(ai.of('reportSkills')).toHaveLength(7);
  });

  it('is failed when no call worked, with a row for every copy', async () => {
    put(at(1, 'bad1'), report('bad'));
    put(at(2, 'bad2'), report('bad'));
    ai.plan = bad;
    await press('failed');
    expect(stored()).toEqual(['bad1:failed:', 'bad2:failed:']);
    expect(ai.of('reportSkills')).toHaveLength(2);
    ai.plan = (_t, p) => found(p);
    await press(); // only failed rows left: still a press
    expect(stored()).toEqual(['bad1:ai:bad', 'bad2:ai:bad']);
    expect(ends()).toEqual(['failed nothing-worked', 'done']);
  });

  it('does not send a report that changed since the run looked, nor count it as read', async () => {
    put(at(1, 'one'), report('one'));
    put(at(2, 'bad'), report('bad'));
    ai.plan = (_t, p) => (ai.of('reportSkills').length === 1 ? HOLD : bad(_t, p));
    await svc.start();
    await calls(1);
    put(at(1, 'one'), 'changed');
    ai.of('reportSkills')[0].fail(new Error('bad reply'));
    await until('failed'); // no call worked
    expect(sent()).toEqual([['bad', 'one'], ['bad']]);
    expect(stored()).toEqual(['bad:failed:']);
  });

  it('blames no report when an account error ends the run, not even one that had failed alone', async () => {
    put(at(2, 'bad'), report('bad'));
    put(at(1, 'one'), report('one'));
    ai.plan = (_t, p) => (ai.of('reportSkills').length === 3 ? refused('rate_limit') : bad(_t, p));
    await press('failed');
    expect(sent()).toEqual([['bad', 'one'], ['bad'], ['one']]);
    expect(rows()).toEqual([]);
  });

  it('ends the run, blaming no report, when what was read cannot be stored', async () => {
    put(at(2, 'one'), report('one'));
    put(at(1, 'two'), report('two'));
    handle.sqlite.exec(`CREATE TRIGGER full BEFORE INSERT ON report_files WHEN NEW.how = 'ai' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    await press('failed');
    expect(readScan(handle).error).toBe('Your context folders could not be read.');
    expect(ai.of('reportSkills')).toHaveLength(1);
    expect(rows()).toEqual([]);
    // Also outside a batch: the rows a skills line gives.
    put(at(3, 'lined'), 'Skills used: Go');
    handle.sqlite.exec(`CREATE TRIGGER lines BEFORE INSERT ON report_files WHEN NEW.how = 'line' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await press('failed');
    expect(ends()).toEqual(['failed broken', 'failed broken']);
  });

  it('takes a reply that names none of the sent reports as a failed call, not as no skills', async () => {
    put(at(1, 'one'), report('one'));
    ai.plan = () => ({ skills: [{ report: '1', name: 'Lost', kind: 'tool', use: 'worked', evidence: '' }] });
    await press('failed');
    expect(stored()).toEqual(['one:failed:']);
  });

  it('says when the folders do not open, and asks the AI nothing', async () => {
    put(at(1, 'one'), report('one'));
    writeFileSync(join(tmp, 'no-start'), '');
    await press('failed');
    expect(readScan(handle).error).toBe('Your context folders could not be opened.');
    expect(rows()).toEqual([]);
    expect(ai.of('reportSkills')).toHaveLength(0);
    // Also in the middle of a run: the report that had already failed alone keeps its row.
    rmSync(join(tmp, 'no-start'));
    put(at(2, 'bad'), report('bad'));
    ai.plan = () => {
      if (ai.of('reportSkills').length === 2) writeFileSync(join(tmp, 'no-start'), '');
      return new Error('bad reply');
    };
    await press('failed');
    expect(stored()).toEqual(['bad:failed:']);
    expect(ends()).toEqual(['failed not-started', 'failed not-started']);
    // The log names the error, never its message: it may hold a path.
    const warn = vi.spyOn(Logger.prototype, 'warn');
    rmSync(join(tmp, 'no-start'), { force: true });
    writeFileSync(join(tmp, 'no-rg'), '');
    await press('failed');
    expect(warn.mock.calls.map(([m]) => m)).toEqual([{ event: 'report-folders-not-opened', run: 3, kind: 'ENOENT' }]);
  });

  it('hidden ones are marked, never block, and a shown copy takes a hidden one\'s place', async () => {
    for (let i = 11; i <= 13; i++) put(at(i, `hide${i}`), report(`hide${i}`));
    put(at(9, 'hide0-twin'), report('twin'));
    put(at(2, 'shown'), report('twin'));
    put(at(1, 'good'), report('good'));
    await press();
    expect(sent()).toEqual([['good', 'twin']]); // the shown copy is read after the rest
    expect(stored()).toEqual(['good:ai:good', 'hide0-twin:hidden:', 'hide11:hidden:', 'hide12:hidden:', 'hide13:hidden:', 'shown:ai:twin']);
    await expect(svc.start()).rejects.toThrow('There are no new files to read'); // hidden alone is nothing new
    // What is now shown is read at the next press, after the new ones.
    writeFileSync(join(tmp, 'unhide'), '');
    put(at(3, 'new'), report('new'));
    await press();
    expect(sent().at(-1)).toEqual(['new', 'hide13', 'hide12', 'hide11']);
  });

  it('makes the call again when a sign-in has replaced the login it failed with', async () => {
    put(at(1, 'one'), report('one'));
    ai.plan = (_t, p) => {
      if (ai.of('reportSkills').length > 1) return found(p);
      pipe.authEpoch++;
      return new LoadAPIKeyError({ message: 'login expired' });
    };
    await press();
    expect(stored()).toEqual(['one:ai:one']);
  });
});

describe('planReports', () => {
  const file = (name: string, size: number, hash = name): ReportFile => ({ path: name, folder: 'f', day: 'd', title: name, size, hash, line: null });
  const shape = (files: ReportFile[]) => planReports(files, [], []).batches.map((b) => b.map((g) => g[0].path));

  it('puts at most 10 files and 160,000 bytes in a batch, one too big alone, and counts a text once', () => {
    const ten = Array.from({ length: 11 }, (_, i) => file(`n${i}`, 1));
    expect(shape(ten).map((b) => b.length)).toEqual([10, 1]);
    expect(shape([file('a', 100_000), file('b', 60_000), file('c', 1), file('d', 200_000), file('e', 1)])).toEqual([['a', 'b'], ['c'], ['d'], ['e']]);
    expect(shape([file('a', 100_000), file('b', 100_000), file('c', 50_000)])).toEqual([['a'], ['b', 'c']]);
    expect(shape([file('a', 100_000, 'h'), file('b', 100_000, 'h'), file('c', 60_000)])).toEqual([['a', 'c']]);
  });
});

describe('the fake AI', () => {
  it('finds the names of a report\'s `Fake-skill:` lines', async () => {
    put(at(1, 'one'), 'text\nFake-skill: Terraform\nFake-skill: <b>\n');
    ai.models = fakeModels();
    svc = make();
    await press();
    expect(stored()).toEqual(['one:ai:Terraform']);
  });
});
