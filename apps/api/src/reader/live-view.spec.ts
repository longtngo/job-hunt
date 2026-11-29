import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewInput } from '@jh/shared';
import type { CDPSession, Page } from 'playwright';
import { Changes, dispatchInput, KEY_CODES, startScreencast } from './live-view';

type Call = [string, unknown?];
function fake(entries: { url: string }[] = [], currentIndex = 1) {
  const calls: string[] = [];
  const sent: Call[] = [];
  const handlers: Record<string, (f: unknown) => void> = {};
  const cdp = {
    send: vi.fn(async (m: string, p?: unknown) => {
      calls.push(m);
      sent.push([m, p]);
      return m === 'Page.getNavigationHistory' ? { currentIndex, entries } : {};
    }),
    on: vi.fn((ev: string, h: (f: unknown) => void) => void (handlers[ev] = h)),
  };
  const page = {
    goBack: vi.fn(async () => void calls.push('goBack')),
    reload: vi.fn(async () => void calls.push('reload')),
  };
  return { cdp: cdp as unknown as CDPSession, page: page as unknown as Page, calls, sent, handlers };
}
/** Allows the first `n` checks, then refuses. */
const allowN = (n: number) => {
  let i = 0;
  return () => i++ < n;
};

const click: ViewInput = { type: 'click', x: 1, y: 2, clickCount: 1 };
const key: ViewInput = { type: 'key', key: 'Enter' };
const back: ViewInput = { type: 'back' };

describe('dispatchInput', () => {
  it('sends every step while allowed', async () => {
    const f = fake();
    await dispatchInput(f.cdp, f.page, click, () => true);
    expect(f.sent.map(([, p]) => (p as { type: string }).type)).toEqual(['mousePressed', 'mouseReleased']);
  });

  it('stops between sends: a click that loses permission after the first send sends only mousePressed', async () => {
    const f = fake();
    await dispatchInput(f.cdp, f.page, click, allowN(1));
    expect(f.sent.map(([, p]) => (p as { type: string }).type)).toEqual(['mousePressed']);
  });

  it('sends nothing when refused at the start, for every input type', async () => {
    const inputs: ViewInput[] = [click, key, back, { type: 'reload' }, { type: 'text', text: 'x' }, { type: 'wheel', x: 1, y: 1, dx: 0, dy: 5 }];
    for (const e of inputs) {
      const f = fake([{ url: 'https://a.test/' }, { url: 'https://b.test/' }]);
      await dispatchInput(f.cdp, f.page, e, () => false);
      expect(f.calls, e.type).toEqual([]);
    }
  });

  it('key: keyDown then keyUp, stopping between; Enter carries text and the key code', async () => {
    const f = fake();
    await dispatchInput(f.cdp, f.page, key, () => true);
    expect(f.sent[0][1]).toMatchObject({ type: 'keyDown', text: '\r', windowsVirtualKeyCode: KEY_CODES.Enter });
    expect(f.sent[1][1]).not.toHaveProperty('text');
    const g = fake();
    await dispatchInput(g.cdp, g.page, key, allowN(1));
    expect(g.sent.map(([, p]) => (p as { type: string }).type)).toEqual(['keyDown']);
  });

  it('back: goes back to a web page only, and not once refused after the history read', async () => {
    const web = fake([{ url: 'https://a.test/' }, { url: 'https://b.test/' }]);
    await dispatchInput(web.cdp, web.page, back, () => true);
    expect(web.calls).toEqual(['Page.getNavigationHistory', 'goBack']);
    const blank = fake([{ url: 'about:blank' }, { url: 'https://b.test/' }]);
    await dispatchInput(blank.cdp, blank.page, back, () => true);
    expect(blank.calls).toEqual(['Page.getNavigationHistory']);
    const late = fake([{ url: 'https://a.test/' }, { url: 'https://b.test/' }]);
    await dispatchInput(late.cdp, late.page, back, allowN(1));
    expect(late.calls).toEqual(['Page.getNavigationHistory']);
  });

  it('a failed send throws to the caller', async () => {
    const f = fake();
    (f.cdp.send as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('closed'));
    await expect(dispatchInput(f.cdp, f.page, click, () => true)).rejects.toThrow('closed');
  });
});

describe('startScreencast', () => {
  it('acks each frame, then hands its data over; starts with the fixed options', async () => {
    const f = fake();
    const got: string[] = [];
    await startScreencast(f.cdp, (d) => got.push(d));
    expect(f.sent.at(-1)).toEqual(['Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1366, maxHeight: 900 }]);
    f.handlers['Page.screencastFrame']({ sessionId: 7, data: 'JPEG' });
    expect(f.sent.at(-1)).toEqual(['Page.screencastFrameAck', { sessionId: 7 }]);
    expect(got).toEqual(['JPEG']);
  });
});

describe('startScreencast with an ack gap', () => {
  afterEach(() => vi.useRealTimers());

  it('acks are at least the gap apart however many frames arrive at once; each frame is still handed over', async () => {
    vi.useFakeTimers();
    const f = fake();
    const got: string[] = [];
    await startScreencast(f.cdp, (d) => got.push(d), 100);
    const acks = () => f.sent.filter(([m]) => m === 'Page.screencastFrameAck').length;
    for (const s of [1, 2, 3]) f.handlers['Page.screencastFrame']({ sessionId: s, data: `J${s}` });
    expect(got).toEqual(['J1', 'J2', 'J3']);
    await vi.advanceTimersByTimeAsync(0);
    expect(acks()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(acks()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(acks()).toBe(3);
  });
});

describe('Changes', () => {
  afterEach(() => vi.useRealTimers());

  it('wait resolves false after ms, true on bump, true at once when seq differs', async () => {
    vi.useFakeTimers();
    const c = new Changes();
    const timed = c.wait(c.seq, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await timed).toBe(false);
    const woken = c.wait(c.seq, 1000);
    c.bump();
    expect(await woken).toBe(true);
    expect(await c.wait(c.seq - 1, 1000)).toBe(true);
    expect(await c.wait(c.seq + 5, 1000)).toBe(true); // ahead of seq: a client from before a restart
  });

  it('one bump wakes every waiter; a timed-out waiter is not left behind', async () => {
    vi.useFakeTimers();
    const c = new Changes();
    const a = c.wait(0, 1000);
    const b = c.wait(0, 1000);
    c.bump();
    expect(await Promise.all([a, b])).toEqual([true, true]);
    const gone = c.wait(c.seq, 10);
    await vi.advanceTimersByTimeAsync(10);
    expect(await gone).toBe(false);
    expect((c as unknown as { waiters: Set<unknown> }).waiters.size).toBe(0);
  });
});
