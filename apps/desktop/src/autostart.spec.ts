import {
  existsSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardedSet, makeLoginItem } from './autostart';
import { hostileDir } from './test-dir';

const made: string[] = [];
afterEach(() =>
  made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })),
);

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'jh-auto-'));
  made.push(d);
  return d;
};
const stub = () => {
  const calls: string[] = [];
  return {
    calls,
    get: () => (calls.push('get'), true),
    set: (on: boolean) => void calls.push(`set ${on}`),
  };
};
const mk = (execPath = '/opt/job-hunt/job-hunt', appData = tmp()) => {
  const electron = stub();
  return {
    appData,
    electron,
    item: makeLoginItem({ platform: 'linux', appData, execPath, electron }),
    file: join(appData, 'autostart', 'job-hunt.desktop'),
  };
};

describe('makeLoginItem on linux', () => {
  it('set(true) writes the entry and get() is true', () => {
    const { item, file, electron } = mk();
    item.set(true);
    expect(readFileSync(file, 'utf8').split('\n')).toEqual([
      '[Desktop Entry]',
      'Type=Application',
      'Name=job-hunt',
      'Exec="/opt/job-hunt/job-hunt"',
      'X-GNOME-Autostart-enabled=true',
      '',
    ]);
    expect(item.get()).toBe(true);
    expect(electron.calls).toEqual([]);
  });
  it('set(false) deletes it, twice without throwing', () => {
    const { item, file } = mk();
    item.set(true);
    item.set(false);
    expect(existsSync(file)).toBe(false);
    expect(item.get()).toBe(false);
    expect(() => item.set(false)).not.toThrow();
  });
  it('get() is false for Hidden=true and for X-GNOME-Autostart-enabled=false', () => {
    for (const line of ['Hidden=true', 'X-GNOME-Autostart-enabled=false']) {
      const { item, file } = mk();
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(
        file,
        `[Desktop Entry]\nType=Application\nExec=x\n${line}\n`,
      );
      expect(item.get()).toBe(false);
    }
  });
  it('get() is true for a hand-made entry with neither flag', () => {
    const { item, file } = mk();
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, '[Desktop Entry]\nType=Application\nExec=x\n');
    expect(item.get()).toBe(true);
  });
  it('quotes a path with a space', () => {
    const { item, file } = mk('/tmp/my apps/job-hunt');
    item.set(true);
    expect(readFileSync(file, 'utf8')).toContain(
      '\nExec="/tmp/my apps/job-hunt"\n',
    );
  });
  it('a hostile path round-trips through the string rule then the quoting rule', () => {
    const hd = hostileDir();
    made.push(join(hd, '..'));
    const path = `${hd}/a"b\`c\\d%%e`;
    const { item, file } = mk(path);
    item.set(true);
    const raw = readFileSync(file, 'utf8');
    const exec = raw.split('\n').filter((l) => l.startsWith('Exec='));
    expect(exec).toHaveLength(1); // the newline in the path did not split the line
    const str = exec[0]!
      .slice(5)
      .replace(/\\(.)/g, (_, c) => ({ n: '\n', '\\': '\\' })[c as string] ?? c); // string rule
    const m = /^"((?:[^"\\`$]|\\["`$\\])*)"$/.exec(str)!; // a valid quoted argument
    expect(m).not.toBeNull();
    const arg = m[1]!.replace(/\\(["`$\\])/g, '$1').replace(/%%/g, '%'); // quoting rule, then field-code rule
    expect(arg).toBe(path);
  });
});

describe('makeLoginItem off linux', () => {
  it('delegates to electron and touches no file', () => {
    const appData = tmp();
    const electron = stub();
    const item = makeLoginItem({
      platform: 'darwin',
      appData,
      execPath: '/x',
      electron,
    });
    expect(item.get()).toBe(true);
    item.set(false);
    expect(electron.calls).toEqual(['get', 'set false']);
    expect(existsSync(join(appData, 'autostart'))).toBe(false);
  });
});

describe('guardedSet', () => {
  it('logs a throwing set and returns false without throwing', () => {
    const logs: string[] = [];
    const item = {
      get: () => false,
      set: () => {
        throw new Error('disk full');
      },
    };
    expect(guardedSet(item, true, (l) => logs.push(l))).toBe(false);
    expect(logs).toEqual(['login item failed: disk full']);
  });
  it('returns true and logs nothing on success', () => {
    const logs: string[] = [];
    const calls: boolean[] = [];
    expect(
      guardedSet(
        { get: () => false, set: (on) => void calls.push(on) },
        true,
        (l) => logs.push(l),
      ),
    ).toBe(true);
    expect([calls, logs]).toEqual([[true], []]);
  });
});
