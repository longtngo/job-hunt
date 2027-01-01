// The content script's own wiring: which `state` reply counts, and what a hidden site stops and starts again. The
// parts it wires are stand-ins, and each has its own spec.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const corner = { applyState: vi.fn(), removeCorner: vi.fn(), setCanFill: vi.fn(), setDraggedHref: vi.fn(), startCorner: vi.fn() };
const plus = { handleFor: vi.fn(), matchedCount: vi.fn(), plusStarts: vi.fn(), setState: vi.fn(), startPlus: vi.fn(), stopPlus: vi.fn() };
const look = { isWatching: vi.fn(), parseLook: vi.fn(), setLook: vi.fn(), sheetCount: vi.fn(), stopLook: vi.fn() };
const stopForm = vi.fn();
const watchForm = vi.fn(() => stopForm);
vi.mock('./content/corner', () => corner);
vi.mock('./content/plus', () => plus);
vi.mock('./content/look', () => look);
vi.mock('./content/form-check', () => ({ hasForm: vi.fn(), watchForm }));
vi.mock('./content/submit-guard', () => ({ quietNow: vi.fn() }));
vi.mock('./content/capture', () => ({ installCapture: vi.fn(), installDragCapture: vi.fn() }));
vi.mock('./content/frame-answers', () => ({ installFrameAnswers: vi.fn() }));
vi.mock('./content/fill-bar', () => ({ barState: vi.fn(), fillBar: { show: vi.fn() } }));
vi.mock('./content/handshake', () => ({ startHandshake: vi.fn() }));

let asks: Array<(reply: unknown) => void>;
let tell: Array<(message: unknown) => void>;
const shown = { configured: true, rules: [], hidden: false, pos: null, look: 'page', plus: true };

beforeEach(async () => {
  vi.clearAllMocks();
  asks = [];
  tell = [];
  vi.stubGlobal('window', { top: null });
  vi.stubGlobal('location', { origin: 'https://acme.com' });
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'x',
      sendMessage: (m: { type: string }, then: (reply: unknown) => void) => m.type === 'state' && asks.push(then),
      onMessage: { addListener: (l: (message: unknown) => void) => tell.push(l) },
    },
  });
  vi.resetModules();
  await import('./content');
});
const message = (type: string) => tell.forEach((l) => l({ type }));

describe('the content script', () => {
  it('drops the reply to an ask made before the site was hidden, and takes the corner off', () => {
    message('hidden');
    asks[0](shown);
    expect([corner.applyState.mock.calls.length, plus.startPlus.mock.calls.length]).toEqual([0, 0]);
    expect(corner.removeCorner).toHaveBeenCalled();
  });

  it('a hidden reply stops the form watch, and a site shown again has exactly one', () => {
    message('plus');
    asks[1]({ ...shown, hidden: true });
    expect([stopForm.mock.calls.length, plus.stopPlus.mock.calls.length, look.stopLook.mock.calls.length]).toEqual([1, 1, 1]);
    for (let i = 2; i < 4; i += 1) {
      message('plus');
      asks[i](shown);
    }
    expect(watchForm).toHaveBeenCalledTimes(2);
  });
});
