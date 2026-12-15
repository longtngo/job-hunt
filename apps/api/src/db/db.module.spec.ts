import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ shell: null as unknown, open: vi.fn(), write: vi.fn(), order: [] as string[] }));
vi.mock('node:fs', () => ({ writeSync: mocks.write }));
vi.mock('../shell/shell-mode', () => ({ get SHELL() { return mocks.shell; } }));
vi.mock('./db', async (orig) => ({ ...(await orig<typeof import('./db')>()), openDb: mocks.open }));
vi.mock('../config', () => ({ readConfig: () => ({ home: '/nowhere' }) }));

import { DbNewerThanApp, MigrationFailed } from './db';
import { openDbOrExit } from './db.module';

let exit: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  mocks.open.mockReset();
  mocks.write.mockReset();
  mocks.order.length = 0;
  mocks.write.mockImplementation(() => void mocks.order.push('write'));
  exit.mockImplementation((() => void mocks.order.push('exit')) as never);
});
afterEach(() => exit.mockRestore());

describe('openDbOrExit', () => {
  it.each([
    [new DbNewerThanApp(), 78],
    [new MigrationFailed('x'), 79],
  ])('in shell mode %o exits with its code', async (err, code) => {
    mocks.shell = { restart: false };
    mocks.open.mockRejectedValue(err);
    await openDbOrExit();
    expect(exit).toHaveBeenCalledWith(code);
    expect(mocks.write).toHaveBeenCalledWith(2, `db: ${(err as Error).name}: ${(err as Error).message}\n`);
    expect(mocks.order).toEqual(['write', 'exit']); // line is flushed synchronously before the exit
  });

  it('in shell mode an unrecognised error is rethrown, not exited', async () => {
    mocks.shell = { restart: false };
    mocks.open.mockRejectedValue(new Error('boom'));
    await expect(openDbOrExit()).rejects.toThrow('boom');
    expect(exit).not.toHaveBeenCalled();
  });

  it('off the shell the error is rethrown unchanged', async () => {
    mocks.shell = null;
    mocks.open.mockRejectedValue(new DbNewerThanApp());
    await expect(openDbOrExit()).rejects.toBeInstanceOf(DbNewerThanApp);
    expect(exit).not.toHaveBeenCalled();
    expect(mocks.open).toHaveBeenCalledWith('/nowhere', { refuseNewer: false, skipBootBackup: false });
  });

  it('shell flags: refuseNewer on, skipBootBackup follows restart', async () => {
    mocks.open.mockResolvedValue({});
    mocks.shell = { restart: true };
    await openDbOrExit();
    expect(mocks.open).toHaveBeenLastCalledWith('/nowhere', { refuseNewer: true, skipBootBackup: true });
    mocks.shell = { restart: false };
    await openDbOrExit();
    expect(mocks.open).toHaveBeenLastCalledWith('/nowhere', { refuseNewer: true, skipBootBackup: false });
  });
});
