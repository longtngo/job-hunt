import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readConfig } from '../config';
import type { PersistentLauncher } from '../reader/linkedin-browser';
import { APPLY_GATE, applyBrowserFor, appPortsOf, autofillOff } from './apply-browser';
import { ApplyModule } from './apply.module';
import type { Gate } from './gate';

let tmp: string;
beforeEach(() => void (tmp = mkdtempSync(join(tmpdir(), 'jh-applyb-'))));
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const prefs = (dir: string) => JSON.parse(readFileSync(join(dir, 'Default', 'Preferences'), 'utf8')) as Record<string, unknown>;

/** A launcher that records (dir, opts) and a context that notes when onContext's work was done. */
function fake() {
  const s = { launches: [] as { dir: string; o: Record<string, unknown> }[], closed: 0 };
  const launch: PersistentLauncher = async (dir, o) => {
    s.launches.push({ dir, o: o as Record<string, unknown> });
    return { on: () => undefined, cookies: async () => [], newPage: async () => ({}), close: async () => void s.closed++ } as never;
  };
  return Object.assign(s, { launch });
}
const UA = async () => 'Mozilla/5.0 Chrome/150';

describe('applyBrowserFor', () => {
  it('launch args under VITEST: apply-profile, loopback stays resolvable, service workers blocked', async () => {
    const f = fake();
    await applyBrowserFor({ home: tmp, fakeReader: false }, { install: async () => undefined }, { launch: f.launch, userAgent: UA }).page();
    expect(f.launches[0].dir).toBe(join(tmp, 'apply-profile'));
    expect(f.launches[0].o.args).toContain('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
    expect(f.launches[0].o.serviceWorkers).toBe('block');
  });

  it('reaps an orphan Chrome on its own profile (only the apply browser does)', () => {
    const b = applyBrowserFor({ home: tmp, fakeReader: true }, { install: async () => undefined });
    expect((b as unknown as { opts: { reapOrphan?: boolean } }).opts.reapOrphan).toBe(true);
  });

  it('onContext runs before context() resolves; autofill prefs are written before each launch', async () => {
    const f = fake();
    const order: string[] = [];
    const b = applyBrowserFor({ home: tmp, fakeReader: true }, { install: async () => void order.push('install') }, { launch: async (d, o) => (order.push('launch'), f.launch(d, o)), userAgent: UA });
    await b.context().then(() => order.push('resolved'));
    expect(order).toEqual(['launch', 'install', 'resolved']);
    expect(prefs(join(tmp, 'apply-profile')).autofill).toEqual({ profile_enabled: false, credit_card_enabled: false });
  });

  it('a throwing onContext closes the context and fails the launch; the next call relaunches', async () => {
    const f = fake();
    let fail = true;
    const b = applyBrowserFor({ home: tmp, fakeReader: true }, { install: async () => void (fail && (() => { throw new Error('gate broke'); })()) }, { launch: f.launch, userAgent: UA });
    await expect(b.context()).rejects.toThrow('gate broke');
    expect(f.closed).toBe(1);
    fail = false;
    await b.context();
    expect(f.launches).toHaveLength(2);
  });

  it('read() and check() throw "no lane" without a lane', async () => {
    const b = applyBrowserFor({ home: tmp, fakeReader: true }, { install: async () => undefined }, { launch: fake().launch, userAgent: UA });
    await expect(b.read('http://127.0.0.1/', new AbortController().signal)).rejects.toThrow('no lane');
    await expect(b.check(new AbortController().signal)).rejects.toThrow('no lane');
  });
});

describe('autofillOff', () => {
  it('keeps other keys, including the rest of an autofill object', () => {
    mkdirSync(join(tmp, 'Default'));
    writeFileSync(join(tmp, 'Default', 'Preferences'), '{"x":1,"autofill":{"keep":true,"profile_enabled":true}}');
    autofillOff(tmp);
    expect(prefs(tmp)).toEqual({ x: 1, autofill: { keep: true, profile_enabled: false, credit_card_enabled: false } });
  });

  it('creates the directories and file when missing', () => {
    autofillOff(join(tmp, 'new', 'profile'));
    expect(prefs(join(tmp, 'new', 'profile'))).toEqual({ autofill: { profile_enabled: false, credit_card_enabled: false } });
  });

  it.each(['not json', '', 'null', '[1]', '"s"', '7'])('replaces a Preferences file that is %j', (text) => {
    mkdirSync(join(tmp, 'Default'));
    writeFileSync(join(tmp, 'Default', 'Preferences'), text);
    autofillOff(tmp);
    expect(prefs(tmp)).toEqual({ autofill: { profile_enabled: false, credit_card_enabled: false } });
  });

  it('a non-object autofill value is replaced', () => {
    mkdirSync(join(tmp, 'Default'));
    writeFileSync(join(tmp, 'Default', 'Preferences'), '{"autofill":5,"y":2}');
    autofillOff(tmp);
    expect(prefs(tmp)).toEqual({ y: 2, autofill: { profile_enabled: false, credit_card_enabled: false } });
  });
});

describe('appPortsOf', () => {
  it("the API's port, API_PORT and the web's dev and preview ports; junk API_PORT ignored", () => {
    expect(appPortsOf({ port: 3430 }, {})).toEqual([3430, 4200, 4300]);
    expect(appPortsOf({ port: 3430 }, { API_PORT: '3390' })).toEqual([3430, 3390, 4200, 4300]);
    expect(appPortsOf({ port: 3430 }, { API_PORT: 'x' })).toEqual([3430, 4200, 4300]);
  });
  it("the module's gate blocks the API's own port", () => {
    const providers = Reflect.getMetadata('providers', ApplyModule) as { provide?: unknown; useFactory?: () => Gate }[];
    const gate = providers.find((p) => p.provide === APPLY_GATE)?.useFactory?.();
    expect(gate?.blocks(`http://127.0.0.1:${readConfig().port}/`)).toBe(true);
  });
});
