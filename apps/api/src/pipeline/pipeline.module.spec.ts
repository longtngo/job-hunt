import { chromium } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PersistentLauncher } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { linkedinBrowserFor } from './pipeline.module';

const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND';

/** The args the LinkedIn browser would start Chrome with, for one reader mode (fake launcher: no Chrome). */
async function launchArgs(fakeReader: boolean): Promise<string[]> {
  let args: string[] = [];
  const launch: PersistentLauncher = async (_dir, o) => {
    args = (o?.args ?? []) as string[];
    return { on: () => undefined, newPage: async () => ({}), cookies: async () => [], close: async () => undefined } as never;
  };
  const b = linkedinBrowserFor({ home: '/nonexistent-never-used', fakeReader }, new LinkedinLane(), { launch, userAgent: async () => 'Mozilla/5.0 Chrome/150' });
  await b.page();
  return args;
}

/** The args the UA lookup's throwaway Chrome would start with (chromium.launch stubbed: no Chrome). */
async function uaLookupArgs(fakeReader: boolean): Promise<string[]> {
  let args: string[] | undefined;
  vi.spyOn(chromium, 'launch').mockImplementation(async (o) => {
    args = (o?.args ?? []) as string[];
    return { newPage: async () => ({ evaluate: async () => 'Mozilla/5.0 HeadlessChrome/150' }), close: async () => undefined } as never;
  });
  const launch: PersistentLauncher = async () => ({ on: () => undefined, newPage: async () => ({}), cookies: async () => [], close: async () => undefined }) as never;
  await linkedinBrowserFor({ home: '/nonexistent-never-used', fakeReader }, new LinkedinLane(), { launch }).page();
  if (!args) throw new Error('the UA lookup never launched');
  return args;
}

describe('the UA lookup per reader mode', () => {
  afterEach(() => vi.restoreAllMocks());
  it('fake reader: its throwaway Chrome resolves no host either', async () => {
    expect(await uaLookupArgs(true)).toContain(OFFLINE);
  });
  it('real reader: no resolver rule', async () => {
    expect((await uaLookupArgs(false)).some((a) => a.startsWith('--host-resolver-rules'))).toBe(false);
  });
});

describe('the LinkedIn browser per reader mode', () => {
  it('fake reader: Chrome resolves no host, so nothing reaches LinkedIn', async () => {
    expect(await launchArgs(true)).toContain(OFFLINE);
  });

  it('real reader: no resolver rule', async () => {
    const args = await launchArgs(false);
    expect(args.some((a) => a.startsWith('--host-resolver-rules'))).toBe(false);
    expect(args).toContain('--disable-blink-features=AutomationControlled');
  });
});
