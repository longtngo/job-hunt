// What the Options page shows for the connection: which view opens, and the words, focus target and live region of
// every checking outcome. Pure, so every state is tested without a browser.
import { isDesktop, type Found, type Pairing } from './send';
import { TEXTS } from './texts';

export type View = 'connected' | 'empty' | 'web';

export function initialView(s: { address?: unknown; pairing?: unknown }): View {
  if (isDesktop(s)) return 'connected';
  return typeof s.address === 'string' && s.address !== '' ? 'web' : 'empty';
}

export type Outcome =
  | { kind: 'checking' }
  | { kind: 'connected'; port: number; moved: boolean }
  | { kind: 'replaced' }
  | { kind: 'unreachable' }
  | { kind: 'refused'; reason: string }
  | { kind: 'not-a-code' };

export function outcomeOf(r: { ok: boolean; reason?: string; found?: Found }, pairing: Pairing): Outcome {
  if (r.ok) return { kind: 'connected', port: r.found?.port ?? pairing.port, moved: !!r.found };
  if (r.reason === TEXTS.replacedSend) return { kind: 'replaced' };
  // A failure that names no reason says nothing about the app, so it reads as unreached.
  if (r.reason === undefined || r.reason === TEXTS.unreachable) return { kind: 'unreachable' };
  return { kind: 'refused', reason: r.reason };
}

export type Rendered = {
  tone: 'ok' | 'err' | 'busy';
  title: string;
  lines: string[];
  focus: 'repaste' | 'retry' | 'field' | null;
  live: 'status' | 'alert';
};

const failed = (title: string, lines: string[], focus: 'retry' | 'field'): Rendered => ({ tone: 'err', title, lines, focus, live: 'alert' });

export function render(o: Outcome): Rendered {
  switch (o.kind) {
    case 'checking':
      return { tone: 'busy', title: TEXTS.checking, lines: [], focus: null, live: 'status' };
    case 'connected':
      return { tone: 'ok', title: TEXTS.connectedTitle(o.port), lines: o.moved ? [TEXTS.moved] : [...TEXTS.connectedLines], focus: 'repaste', live: 'status' };
    case 'replaced':
      return failed(TEXTS.replaced, [TEXTS.replacedHow], 'field');
    case 'unreachable':
      return failed(TEXTS.unreachable, [], 'retry');
    case 'refused':
      return failed(o.reason, [], 'field');
    case 'not-a-code':
      return failed(TEXTS.notACode, [TEXTS.notACodeHint], 'field');
  }
}
