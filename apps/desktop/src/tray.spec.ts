import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimFirstRun, ITEM, latestOnly, makeNotifier, makeStatusLogger, notifyChanges, parseHealth, SEP, STARTING, trayModel, type HealthShell } from './tray';
import { hostileDir } from './test-dir';

const apply = (o: Partial<HealthShell['apply']> = {}) => ({ queued: 0, running: false, paused: false, ...o });
const h = (o: Partial<HealthShell> = {}): HealthShell => ({ apply: apply(), ...o });

describe('trayModel', () => {
  it('running', () => {
    const m = trayModel(h(), {});
    expect(m).toEqual({ status: 'job-hunt is running', warning: false, items: [SEP, ITEM.open, ITEM.pause, SEP, ITEM.diagnostics, ITEM.dataFolder, SEP, ITEM.login, SEP, ITEM.quit] });
  });
  it('applying counts', () => {
    expect(trayModel(h({ apply: apply({ running: true, queued: 3 }) }), {}).status).toBe('Applying: 1 running, 3 queued');
    expect(trayModel(h({ apply: apply({ queued: 2 }) }), {}).status).toBe('Applying: 0 running, 2 queued');
  });
  it('signed out: warning, Sign in first, no Pause', () => {
    const m = trayModel(h({ aiPaused: { kind: 'ai_auth' } }), {});
    expect(m.status).toBe('Paused: sign in to Claude');
    expect(m.warning).toBe(true);
    expect(m.items[0]).toBe(ITEM.signIn);
    expect(m.items).not.toContain(ITEM.pause);
  });
  it('usage limit: warning, Resume', () => {
    const m = trayModel(h({ aiPaused: { kind: 'ai_quota' } }), {});
    expect(m).toMatchObject({ status: 'Paused: Claude usage limit reached', warning: true });
    expect(m.items[0]).toBe(ITEM.resumeAi);
  });
  it('an unrecognised pause kind is still a warning with Resume', () => {
    expect(trayModel(h({ aiPaused: { kind: 'ai_new_thing' } }), {})).toMatchObject({ status: 'Paused: Claude needs attention', warning: true });
  });
  it('apply paused by the user is not a warning and offers Resume Apply for me', () => {
    const m = trayModel(h({ apply: apply({ paused: true }) }), {});
    expect(m).toMatchObject({ status: 'Apply for me is paused', warning: false });
    expect(m.items[0]).toBe(ITEM.resumeApply);
  });
  describe('Apply for me off (enabled false)', () => {
    const off = (o: Partial<HealthShell['apply']> = {}) => h({ apply: apply({ enabled: false, ...o }) });
    it('no Pause/Resume item and no Applying status, even with a run and a queue', () => {
      const m = trayModel(off({ running: true, queued: 3 }), {});
      expect(m).toEqual({ status: 'job-hunt is running', warning: false, items: [SEP, ITEM.open, SEP, ITEM.diagnostics, ITEM.dataFolder, SEP, ITEM.login, SEP, ITEM.quit] });
      expect(m.items).not.toContain(ITEM.pause);
    });
    it('wins over paused: no Resume Apply for me', () => {
      const m = trayModel(off({ paused: true }), {});
      expect(m.status).toBe('job-hunt is running');
      expect(m.items).not.toContain(ITEM.resumeApply);
    });
    it('update available keeps Download, no Pause', () => {
      const m = trayModel(off({ paused: true }), { updateAvailable: '2026.12.1' });
      expect(m.items.slice(0, 4)).toEqual([ITEM.download, SEP, ITEM.open, SEP]);
    });
    it('a Claude pause still shows (not Apply)', () => {
      expect(trayModel(h({ aiPaused: { kind: 'ai_auth' }, apply: apply({ enabled: false }) }), {}).status).toBe('Paused: sign in to Claude');
    });
  });
  it('enabled true or missing reads as on', () => {
    expect(trayModel(h({ apply: apply({ enabled: true, paused: true }) }), {})).toEqual(trayModel(h({ apply: apply({ paused: true }) }), {}));
    expect(trayModel(h({ apply: apply({ enabled: true }) }), {})).toEqual(trayModel(h(), {}));
    expect(trayModel(h(), {}).items).toContain(ITEM.pause);
  });
  describe('check updates item', () => {
    const tail = [SEP, ITEM.diagnostics, ITEM.dataFolder, SEP, ITEM.login, SEP, ITEM.quit];
    it.each([['idle', ITEM.check], ['checking', ITEM.checking]] as const)('%s: label sits right above Copy diagnostics', (check, label) => {
      expect(trayModel(h(), { check }).items).toEqual([SEP, ITEM.open, ITEM.pause, SEP, label, ...tail.slice(1)]);
      expect(trayModel(null, { check }).items).toContain(label);
      expect(trayModel(h({ aiPaused: { kind: 'ai_auth' } }), { check }).items).toContain(label);
      expect(trayModel(h(), { check, updateAvailable: '2026.12.1' }).items).toContain(label);
    });
    it('the approved labels', () => {
      expect([ITEM.check, ITEM.checking]).toEqual(['Check for updates...', 'Checking for updates...']);
    });
    it('absent: not offered', () => {
      const items = trayModel(h(), {}).items;
      expect(items).not.toContain(ITEM.check);
      expect(items).not.toContain(ITEM.checking);
    });
    it('never in a fatal menu', () => {
      for (const fatal of ['crash-loop', 'update-installed', 'db-newer', 'some-future-kind'])
        for (const check of ['idle', 'checking'] as const) {
          const items = trayModel(h(), { fatal, check }).items;
          expect(items).not.toContain(ITEM.check);
          expect(items).not.toContain(ITEM.checking);
        }
    });
  });
  it('update available idle: header, Download first, no Pause (v2)', () => {
    const m = trayModel(h(), { updateAvailable: '2026.12.1' });
    expect(m.status).toBe('Update available: 2026.12.1');
    expect(m.items.slice(0, 4)).toEqual([ITEM.download, SEP, ITEM.open, SEP]);
    expect(m.items).not.toContain(ITEM.pause);
  });
  it('update available while applying: Download kept, Pause kept', () => {
    const m = trayModel(h({ apply: apply({ running: true }) }), { updateAvailable: '2026.12.1' });
    expect(m.items.slice(0, 4)).toEqual([ITEM.download, SEP, ITEM.open, ITEM.pause]);
    expect(trayModel(h(), {}).items).not.toContain(ITEM.download);
  });
  it('layout: the state action sits right under the header, one separator before Open, none between Open and Pause', () => {
    expect(trayModel(h({ aiPaused: { kind: 'ai_auth' } }), {}).items.slice(0, 4)).toEqual([ITEM.signIn, SEP, ITEM.open, SEP]);
    expect(trayModel(h({ aiPaused: { kind: 'ai_quota' } }), {}).items.slice(0, 4)).toEqual([ITEM.resumeAi, SEP, ITEM.open, SEP]);
    expect(trayModel(h(), {}).items.slice(0, 3)).toEqual([SEP, ITEM.open, ITEM.pause]);
  });
  describe('fatal kinds', () => {
    const fatalHealth = h({ aiPaused: { kind: 'ai_auth' } });
    it.each([['crash-loop', true], ['update-installed', false]])('%s offers Restart first, then Open', (fatal, warn) => {
      const m = trayModel(fatalHealth, { fatal, updateAvailable: '2026.12.1' });
      expect(m.warning).toBe(warn);
      expect(m.items.slice(0, 3)).toEqual([ITEM.restart, SEP, ITEM.open]);
      expect(m.items).not.toContain(ITEM.download);
    });
    it.each(['db-newer', 'migration-failed', 'some-future-kind'])('%s is a failure with Open job-hunt and no Restart', (fatal) => {
      const m = trayModel(fatalHealth, { fatal });
      expect(m).toMatchObject({ status: 'job-hunt stopped working', warning: true });
      expect(m.items[0]).toBe(ITEM.open);
      expect(m.items).not.toContain(ITEM.restart);
      expect(m.items).toContain(ITEM.diagnostics);
    });
    it('crash-loop says stopped working; update-installed says a newer version was installed', () => {
      expect(trayModel(null, { fatal: 'crash-loop' }).status).toBe('job-hunt stopped working');
      expect(trayModel(null, { fatal: 'update-installed' }).status).toBe('A newer version was installed');
    });
    it('update-installed never notifies; the failures do', () => {
      expect(notifyChanges(null, trayModel(null, { fatal: 'update-installed' }))).toBeNull();
      for (const f of ['crash-loop', 'db-newer', 'migration-failed']) expect(notifyChanges(null, trayModel(null, { fatal: f }))).toBe('job-hunt stopped working');
    });
  });
  it('no health yet: starting, not a warning', () => {
    expect(trayModel(null, {})).toMatchObject({ status: STARTING, warning: false });
  });
});

describe('parseHealth busy', () => {
  const apply = { queued: 0, running: false, paused: false };
  it('carries busy only when it is exactly true', () => {
    expect(parseHealth({ shell: { apply, busy: true } })).toEqual({ apply, busy: true });
    for (const busy of [false, 1, 'true', null, {}]) expect(parseHealth({ shell: { apply, busy } })).toEqual({ apply });
  });
});

describe('parseHealth', () => {
  const good = { ok: true, shell: { aiPaused: { kind: 'ai_auth' }, apply: { queued: 2, running: true, paused: false } } };
  it('reads a good answer', () => expect(parseHealth(good)).toEqual({ aiPaused: { kind: 'ai_auth' }, apply: { queued: 2, running: true, paused: false } }));
  it('drops the pause when it has no string kind', () => {
    expect(parseHealth({ shell: { aiPaused: {}, apply: good.shell.apply } })).toEqual({ apply: good.shell.apply });
    for (const kind of [5, true, {}, ['ai_auth'], null]) expect(parseHealth({ shell: { aiPaused: { kind }, apply: good.shell.apply } })).toEqual({ apply: good.shell.apply });
  });
  it.each([null, 'x', {}, { shell: {} }, { shell: { apply: { queued: '2', running: true, paused: false } } },
    { shell: { apply: { queued: 1.5, running: true, paused: false } } }, { shell: { apply: { queued: 0, running: 1, paused: false } } },
    { shell: { apply: { queued: 0, running: true } } }])('null for %j', (b) => expect(parseHealth(b)).toBeNull());
});

describe('parseHealth enabled', () => {
  const base = { queued: 0, running: false, paused: false };
  it('keeps a boolean, leaves a missing one out', () => {
    expect(parseHealth({ shell: { apply: { ...base, enabled: false } } })?.apply).toEqual({ ...base, enabled: false });
    expect(parseHealth({ shell: { apply: { ...base, enabled: true } } })?.apply).toEqual({ ...base, enabled: true });
    expect(parseHealth({ shell: { apply: base } })?.apply).toEqual(base);
  });
  it.each([null, 0, 1, 'true', 'false', {}, []])('present but not a boolean (%j) reads as off', (enabled) => {
    expect(parseHealth({ shell: { apply: { ...base, enabled } } })?.apply.enabled).toBe(false);
  });
});

describe('status and warning', () => {
  it('every status the model can produce has exactly one warning flag (notifyChanges relies on it)', () => {
    const seen = new Map<string, boolean>();
    const healths = [null, h(), h({ apply: apply({ running: true }) }), h({ apply: apply({ queued: 1 }) }), h({ apply: apply({ paused: true }) }), h({ apply: apply({ enabled: false, running: true }) }),
      ...['ai_auth', 'ai_quota', 'ai_billing', 'ai_config', 'weird'].map((kind) => h({ aiPaused: { kind } }))];
    const states = [{}, { updateAvailable: '2026.1.1' }, ...['crash-loop', 'db-newer', 'migration-failed', 'update-installed', 'new-kind'].map((fatal) => ({ fatal }))];
    for (const hh of healths) for (const st of states) {
      const m = trayModel(hh, st);
      expect(seen.get(m.status) ?? m.warning, m.status).toBe(m.warning);
      seen.set(m.status, m.warning);
    }
    expect(seen.size).toBeGreaterThan(8);
    expect([...seen.values()]).toContain(true);
  });
});

describe('notifyChanges', () => {
  const ok = trayModel(h(), {});
  const auth = trayModel(h({ aiPaused: { kind: 'ai_auth' } }), {});
  const quota = trayModel(h({ aiPaused: { kind: 'ai_quota' } }), {});
  const failed = trayModel(null, { fatal: 'crash-loop' });
  it('one message when it turns into a pause or failure', () => {
    expect(notifyChanges(ok, auth)).toBe('Paused: sign in to Claude');
    expect(notifyChanges(null, failed)).toBe('job-hunt stopped working');
    expect(notifyChanges(auth, quota)).toBe('Paused: Claude usage limit reached');
  });
  it('none on an equal state, none when it recovers or is fine', () => {
    expect(notifyChanges(auth, auth)).toBeNull();
    expect(notifyChanges(auth, ok)).toBeNull();
    expect(notifyChanges(null, ok)).toBeNull();
  });
  it('a pause starting at launch (no earlier state) is announced once', () => {
    const n = makeNotifier();
    expect(n(auth)).toBe('Paused: sign in to Claude');
    expect(n(auth)).toBeNull();
  });
});

describe('makeNotifier', () => {
  const auth = trayModel(h({ aiPaused: { kind: 'ai_auth' } }), {});
  it('the API restarting (starting, then the same pause) does not repeat', () => {
    const n = makeNotifier();
    expect(n(auth)).not.toBeNull();
    expect(n(trayModel(null, {}))).toBeNull();
    expect(n(auth)).toBeNull();
  });
  it('a recovery in between makes the next pause new', () => {
    const n = makeNotifier();
    n(auth);
    n(trayModel(h(), {}));
    expect(n(auth)).not.toBeNull();
  });
  it('failed, restarted, failed again: second failure after a recovery is announced, a repeat is not', () => {
    const n = makeNotifier();
    const failed = trayModel(null, { fatal: 'crash-loop' });
    expect(n(failed)).not.toBeNull();
    expect(n(failed)).toBeNull();
    n(trayModel(h(), {}));
    expect(n(failed)).not.toBeNull();
  });
});

describe('makeStatusLogger', () => {
  it('logs the first status and each change, not a repeat; a status that comes back is logged again', () => {
    const lines: string[] = [];
    const log = makeStatusLogger((l) => lines.push(l));
    for (const s of ['A', 'A', 'A', 'B', 'B', 'A']) log(s);
    expect(lines).toEqual(['tray A', 'tray B', 'tray A']);
  });
});

describe('latestOnly', () => {
  it('only the newest start is current; an older one that finishes later is stale', () => {
    const begin = latestOnly();
    const first = begin();
    expect(first()).toBe(true);
    const second = begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
});

describe('claimFirstRun', () => {
  it('true once per marker, in a hostile folder; a second marker is independent', () => {
    const dir = hostileDir();
    const m = join(dir, 'login-item');
    expect(claimFirstRun(m)).toBe(true);
    expect(existsSync(m)).toBe(true);
    expect(claimFirstRun(m)).toBe(false);
    expect(claimFirstRun(join(dir, 'close-notice'))).toBe(true);
  });
  it('false (never throws) when the marker cannot be written', () => {
    expect(claimFirstRun(join(hostileDir(), 'no-such-dir', 'm'))).toBe(false);
  });
  it('leaves an existing marker untouched', () => {
    const m = join(hostileDir(), 'm');
    expect(claimFirstRun(m)).toBe(true);
    expect(readFileSync(m, 'utf8')).toBe('');
  });
});
