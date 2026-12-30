import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTexts, ReportsNotStarted } from './report-text';

const stub = join(__dirname, '../ai-tools/test/stub-reports.mjs');
let dir: string;
let log: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-text-'));
  log = join(dir, 'pids');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const argv = (mode: string) => [process.execPath, stub, mode, log];
const pids = () => readFileSync(log, 'utf8').trim().split('\n').map(Number);
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
const signal = () => new AbortController().signal;

describe('readTexts', () => {
  it('reads every page of each path in one process, with a bare env, and gives null for what is not found', async () => {
    process.env.JH_TEST_SECRET = 'x';
    const got = await readTexts(argv('ok'), ['r/a', 'r/secret', 'env'], signal());
    delete process.env.JH_TEST_SECRET;
    expect([...got.keys()]).toEqual(['r/a', 'r/secret', 'env']);
    expect(got.get('r/a')).toBe('r/a at 1 of 400\nr/a at 401 of 400');
    expect(got.get('r/secret')).toBeNull();
    expect(got.get('env')).toContain('PATH');
    expect(got.get('env')).not.toContain('JH_TEST_SECRET');
    expect(pids()).toHaveLength(1);
    expect(alive(pids()[0])).toBe(false);
  });

  it('cuts a report at 40 pages, at 400,000 letters, and where the next page does not advance', async () => {
    expect((await readTexts(argv('endless'), ['p'], signal())).get('p')!.split('\n')).toHaveLength(40);
    expect((await readTexts(argv('big'), ['p'], signal())).get('p')).toHaveLength(400_000);
    expect((await readTexts(argv('stuck'), ['p'], signal())).get('p')).toBe('s');
  });

  it('throws on any other error and closes the process', async () => {
    await expect(readTexts(argv('broken'), ['p'], signal())).rejects.toThrow('reports-mcp: read failed');
    expect(alive(pids()[0])).toBe(false);
  });

  it('says when reports-mcp did not start', async () => {
    await expect(readTexts([join(dir, 'missing')], ['p'], signal())).rejects.toBeInstanceOf(ReportsNotStarted);
  });

  it('closes a process that never finished starting before it returns, out of time or stopped', async () => {
    await expect(readTexts(argv('mute'), ['p'], signal(), 1500)).rejects.toBeInstanceOf(ReportsNotStarted);
    expect(alive(pids()[0])).toBe(false);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped')), 1000);
    await expect(readTexts(argv('mute'), ['p'], stop.signal)).rejects.toThrow('stopped');
    expect(alive(pids()[1])).toBe(false);
  }, 15_000);

  it('is bounded in time', async () => {
    await expect(readTexts(argv('hang'), ['p'], signal(), 1500)).rejects.toThrow('reports-mcp: timed out');
    expect(alive(pids()[0])).toBe(false);
  });

  it('stops at an abort, with the signal\'s reason, and starts nothing once aborted', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped')), 1000);
    await expect(readTexts(argv('hang'), ['p'], stop.signal)).rejects.toThrow('stopped');
    expect(alive(pids()[0])).toBe(false);
    await expect(readTexts(argv('ok'), ['p'], stop.signal)).rejects.toThrow('stopped');
    await new Promise((r) => setTimeout(r, 1000)); // a process started anyway would have logged itself by now
    expect(pids()).toHaveLength(1);
  });
});
