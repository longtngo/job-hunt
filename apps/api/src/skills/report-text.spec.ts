import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageError } from '../context-folders/engine/args';
import { readTexts, ReportsNotStarted } from './report-text';

const read = vi.hoisted(() => vi.fn());
vi.mock('../context-folders/context-folders', () => ({ readFolderFile: read }));

const FOLDERS = [{ root: '/h/r', include: ['a'] }];
const signal = () => new AbortController().signal;
const page = (text: string, next: number | null = null) => Promise.resolve({ text, next });
const never = () => new Promise(() => undefined);
beforeEach(() => { read.mockReset(); });

describe('readTexts', () => {
  it('reads every page of each path, 400 lines at a time, and gives null for what is not found', async () => {
    read.mockImplementation((_f, path: string, offset: number, limit: number) => (path === 'r/secret' ? Promise.reject(new Error('not found')) : page(`${path} at ${offset} of ${limit}`, offset === 1 ? 401 : null)));
    const got = await readTexts(FOLDERS, ['r/a', 'r/secret', 'r/b'], signal());
    expect([...got]).toEqual([['r/a', 'r/a at 1 of 400\nr/a at 401 of 400'], ['r/secret', null], ['r/b', 'r/b at 1 of 400\nr/b at 401 of 400']]);
    expect(read.mock.calls.every(([f]) => f === FOLDERS)).toBe(true);
  });

  it('cuts a report at 40 pages, at 400,000 letters, and where the next page does not advance', async () => {
    read.mockImplementation((_f, _p, offset: number) => page('e', offset + 1));
    expect((await readTexts(FOLDERS, ['p'], signal())).get('p')!.split('\n')).toHaveLength(40);
    read.mockImplementation((_f, _p, offset: number) => page('b'.repeat(150_000), offset + 1));
    expect((await readTexts(FOLDERS, ['p'], signal())).get('p')).toHaveLength(400_000);
    read.mockImplementation(() => page('s', 1));
    expect((await readTexts(FOLDERS, ['p'], signal())).get('p')).toBe('s');
  });

  it('throws on any other error, without its words: they may hold a path', async () => {
    read.mockRejectedValue(new Error('EIO /home/me/x'));
    await expect(readTexts(FOLDERS, ['p'], signal())).rejects.toThrow(/^context folders: read failed$/);
  });

  it.each([['a folder rule', new UsageError('/home/me/x'), 'Error'], ['no ripgrep', Object.assign(new Error('x'), { code: 'ENOENT' }), 'ENOENT']])('says when the folders could not be opened: %s', async (_n, e, kind) => {
    read.mockRejectedValue(e);
    const err = await readTexts(FOLDERS, ['p'], signal()).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ReportsNotStarted);
    expect(err).toMatchObject({ kind });
  });

  it('is bounded in time', async () => {
    read.mockImplementation(never);
    await expect(readTexts(FOLDERS, ['p'], signal(), 50)).rejects.toThrow('context folders: timed out');
  });

  it('stops at an abort, with the signal\'s reason, and reads nothing once aborted', async () => {
    read.mockImplementation(never);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped')), 50);
    await expect(readTexts(FOLDERS, ['p'], stop.signal)).rejects.toThrow('stopped');
    await expect(readTexts(FOLDERS, ['p'], stop.signal)).rejects.toThrow('stopped');
    expect(read).toHaveBeenCalledTimes(1);
  });
});
