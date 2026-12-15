import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { announce, ShellLogger, startupLine } from './main';

const info = { version: '1.2.3', commit: 'abc1234', platform: 'linux', arch: 'x64', applied: 27, bundled: 28, signedIn: false };

describe('startupLine', () => {
  it('reports version, migrations and sign-in', () => {
    const line = startupLine(info);
    expect(line).toContain('1.2.3');
    expect(line).toContain('migrations 27/28');
    expect(line).toContain('signed in: no');
    expect(startupLine({ ...info, signedIn: true })).toContain('signed in: yes');
    expect(startupLine({ ...info, signedIn: null })).toContain('signed in: unknown');
  });
});

describe('announce', () => {
  const run = (signedIn: () => Promise<boolean>, waitMs = 50) => {
    const events: string[] = [];
    const done = announce({ listening: () => events.push('listening'), signedIn, log: (v) => events.push(`log ${v}`), waitMs });
    return { events, done };
  };
  it('listening goes out before the sign-in check has answered, then the line follows', async () => {
    let answer!: (v: boolean) => void;
    const { events, done } = run(() => new Promise<boolean>((r) => { answer = r; }), 5000);
    expect(events).toEqual(['listening']); // sign-in check still pending
    answer(true);
    await done;
    expect(events).toEqual(['listening', 'log true']);
  });
  it('a check that never answers logs unknown after the wait, and one that throws logs unknown', async () => {
    const slow = run(() => new Promise<boolean>(() => undefined));
    await slow.done;
    expect(slow.events).toEqual(['listening', 'log null']);
    const bad = run(() => Promise.reject(new Error('no CLI')));
    await bad.done;
    expect(bad.events).toEqual(['listening', 'log null']);
  });
});

describe('installShellProcessHandlers', () => {
  it('exits 1 and logs an unhandled rejection', () => {
    const r = spawnSync(process.execPath, [join(__dirname, 'shell/process-handlers.fixture.ts')], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/LOGGED unhandledRejection: .*boom/);
  });
});

describe('ShellLogger', () => {
  it('drops route-mapping lines, keeps the rest', () => {
    const out: string[] = [];
    const orig = process.stdout.write;
    process.stdout.write = ((c: string) => (out.push(String(c)), true)) as typeof process.stdout.write;
    try {
      const l = new ShellLogger({ json: true });
      l.log('Mapped {/x, GET} route', 'RouterExplorer');
      l.log('Mapped {/x, GET} route', 'RoutesResolver');
      l.log('kept', 'Other');
      l.log('kept-no-context');
    } finally {
      process.stdout.write = orig;
    }
    expect(out.join('')).not.toContain('Mapped');
    expect(out.join('')).toContain('kept-no-context');
    expect(out.join('')).toContain('"context":"Other"');
  });
});
