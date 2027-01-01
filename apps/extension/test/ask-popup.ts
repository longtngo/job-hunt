// The question's popup in real Chrome. Playwright gives an action popup no Page, so it is driven over the browser's own
// CDP session, as the consent probe did. Input.dispatch* events are trusted ones.
import { writeFileSync } from 'node:fs';
import type { CDPSession } from 'playwright';
import type { Harness } from './harness';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sessions = new WeakMap<Harness, Promise<CDPSession>>();
const browser = (h: Harness) => {
  let s = sessions.get(h);
  if (!s) sessions.set(h, (s = h.context.browser()!.newBrowserCDPSession()));
  return s;
};

type Info = { targetId: string; type: string; url: string };
/** Every ask page that is open, popup or small window. */
export async function askPages(h: Harness): Promise<Info[]> {
  const { targetInfos } = (await (await browser(h)).send('Target.getTargets')) as { targetInfos: Info[] };
  return targetInfos.filter((t) => t.url.startsWith('chrome-extension://') && t.url.includes('/ask.html'));
}

export type Popup = Awaited<ReturnType<typeof attach>>;

async function attach(h: Harness, info: Info) {
  const cdp = await browser(h);
  const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId: info.targetId, flatten: false })) as { sessionId: string };
  let id = 0;
  const waiting = new Map<number, (m: any) => void>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  cdp.on('Target.receivedMessageFromTarget', (e) => {
    if (e.sessionId !== sessionId) return;
    const m = JSON.parse(e.message);
    waiting.get(m.id)?.(m);
  });
  /** A page that closes under the call answers nothing: that is an end, not a failure. */
  const send = (method: string, params: object = {}) => new Promise<any>((resolve) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    waiting.set(++id, (m) => resolve(m.result));
    setTimeout(() => resolve(undefined), 3_000);
    void cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(() => resolve(undefined));
  });
  const run = async <T = unknown>(expression: string): Promise<T> =>
    (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))?.result?.value as T;
  const centre = (id: string) => run<{ x: number; y: number }>(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const mouse = async (at: { x: number; y: number }) => {
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  return {
    url: info.url,
    run,
    send,
    centre,
    mouse,
    click: async (id: 'yes' | 'no') => mouse(await centre(id)),
    key: async (key: string, code: number) => {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
    },
    shot: async (path: string) => {
      const got = await send('Page.captureScreenshot');
      writeFileSync(path, Buffer.from(got.data, 'base64'));
    },
  };
}

/** The open question, once it says what it asks; `armed`: once "Fill the form" takes a press. */
export async function question(h: Harness, armed = false, ms = 8_000): Promise<Popup> {
  for (const started = Date.now(); ; await wait(100)) {
    const [info] = await askPages(h);
    if (info) {
      // A question that closes as it is looked at (its tab was left) is not the one to answer: look again.
      const p = await attach(h, info).catch((err: Error) => { if (!err.message.includes('No target with given id')) throw err; });
      for (; p && Date.now() - started < ms; await wait(50)) {
        const state = await p.run<{ heading: string; off: boolean }>(`({ heading: document.getElementById('question')?.textContent ?? '', off: document.getElementById('yes')?.disabled })`);
        if (state?.heading && !(armed && state.off)) return p;
        if (state === undefined) break;
      }
    }
    if (Date.now() - started > ms) throw new Error('no question');
  }
}

/** Waits until no ask page is left. */
export async function noQuestion(h: Harness, ms = 8_000): Promise<void> {
  for (const started = Date.now(); (await askPages(h)).length; await wait(100)) {
    if (Date.now() - started > ms) throw new Error('the question stays');
  }
}
