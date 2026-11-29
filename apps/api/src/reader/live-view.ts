import type { ViewInput, ViewKey } from '@jh/shared';
import type { CDPSession, Page } from 'playwright';

export const KEY_CODES: Record<ViewKey, number> = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Home: 36, End: 35 };

/**
 * One validated input to a page over CDP. `stillAllowed` is checked before EACH send or page call and the first false
 * returns, so an input never half-lands after its view ended. A failed send throws: the caller decides what to log.
 */
export async function dispatchInput(cdp: CDPSession, page: Page, e: ViewInput, stillAllowed: () => boolean): Promise<void> {
  if (e.type === 'click') {
    for (const type of ['mousePressed', 'mouseReleased'] as const) {
      if (!stillAllowed()) return;
      await cdp.send('Input.dispatchMouseEvent', { type, x: e.x, y: e.y, button: 'left', clickCount: e.clickCount, modifiers: 0 });
    }
  } else if (e.type === 'wheel') {
    if (!stillAllowed()) return;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: e.x, y: e.y, deltaX: e.dx, deltaY: e.dy, modifiers: 0 });
  } else if (e.type === 'key') {
    const key = { key: e.key, code: e.key, windowsVirtualKeyCode: KEY_CODES[e.key], modifiers: 0 };
    if (!stillAllowed()) return;
    // Enter submits a form only with text '\r' (P2).
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, ...(e.key === 'Enter' && { text: '\r' }) });
    if (!stillAllowed()) return;
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  } else if (e.type === 'text') {
    if (!stillAllowed()) return;
    await cdp.send('Input.insertText', { text: e.text });
  } else if (e.type === 'back') {
    if (!stillAllowed()) return;
    // Only back to a web page: the first page's previous entry is the tab's initial about:blank, which a navigation
    // guard would take for a page sent off its hosts and close. A foreign http entry is blocked by the guard as usual.
    const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
    if (!stillAllowed()) return;
    if (/^https?:/.test(entries[currentIndex - 1]?.url ?? '')) await page.goBack({ waitUntil: 'commit' });
  } else if (e.type === 'reload') {
    if (!stillAllowed()) return;
    await page.reload({ waitUntil: 'commit' });
  }
}

/**
 * Every frame, acked on receipt, or with `ackGapMs` at least that long after the previous ack: Chrome keeps a few frames in
 * flight and sends the next only as one is acked, so spaced acks cap the rate, and the last change still arrives (Chrome sends
 * a frame whenever the page painted since). A throttle (everyNthFrame) could drop the last change before the page goes still,
 * and a still page might never show.
 */
export async function startScreencast(cdp: CDPSession, onFrame: (data: string) => void, ackGapMs = 0): Promise<void> {
  let nextAck = 0;
  cdp.on('Page.screencastFrame', (f) => {
    const ack = () => void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
    const at = Math.max(Date.now(), nextAck);
    nextAck = at + ackGapMs;
    if (ackGapMs) setTimeout(ack, at - Date.now());
    else ack();
    onFrame(f.data);
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1366, maxHeight: 900 });
}

/**
 * A change counter pollers wait on: bumped on every frame and state change. `wait(after)` answers true at once when
 * seq !== after (also `after` ahead of seq: a client's value from before an API restart), else true on the next bump,
 * else false after `ms`. Never reset, so a client's `after` from an earlier view never hides a newer one.
 */
export class Changes {
  private n = 0;
  private waiters = new Set<() => void>();

  get seq(): number {
    return this.n;
  }

  bump(): void {
    this.n++;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  wait(after: number, ms: number): Promise<boolean> {
    if (this.n !== after) return Promise.resolve(true);
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(t);
        resolve(true);
      };
      const t = setTimeout(() => {
        this.waiters.delete(wake);
        resolve(false);
      }, ms);
      this.waiters.add(wake);
    });
  }
}
