import { TEXTS } from './texts';
import { initialView, outcomeOf, render } from './options-view';

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const pairing = { port: 27481, key: KEY };
describe('options view', () => {
  it('which view opens', () => {
    expect(initialView({ address: 'http://127.0.0.1:27481', pairing })).toBe('connected');
    expect(initialView({ address: 'https://a.b', pairing })).toBe('web'); // a web user with a kept pairing
    expect(initialView({ address: 'https://a.b' })).toBe('web'); // today's web users see the web view (I19)
    expect(initialView({ address: '' })).toBe('empty');
    expect(initialView({})).toBe('empty');
  });
  it('outcomes map to the agreed states', () => {
    expect(outcomeOf({ ok: true }, pairing)).toEqual({ kind: 'connected', port: 27481, moved: false });
    expect(outcomeOf({ ok: true, found: { key: KEY, port: 21863 } }, pairing)).toEqual({ kind: 'connected', port: 21863, moved: true });
    expect(outcomeOf({ ok: false, reason: TEXTS.replacedSend }, pairing)).toEqual({ kind: 'replaced' });
    expect(outcomeOf({ ok: false, reason: TEXTS.unreachable }, pairing)).toEqual({ kind: 'unreachable' });
    expect(outcomeOf({ ok: false }, pairing)).toEqual({ kind: 'unreachable' });
    expect(outcomeOf({ ok: false, reason: TEXTS.refused(403) }, pairing)).toEqual({ kind: 'refused', reason: TEXTS.refused(403) });
  });
  it('renders every state with its words, focus target and live region', () => {
    expect(render({ kind: 'connected', port: 27481, moved: false })).toEqual({ tone: 'ok', title: 'Desktop app on this computer, port 27481', lines: ['Plus signs now work on job links.', 'Reload job tabs opened before pairing.'], focus: 'repaste', live: 'status' });
    expect(render({ kind: 'connected', port: 21863, moved: true }).lines).toEqual(['The app moved. Found it again.']);
    expect(render({ kind: 'replaced' })).toEqual({ tone: 'err', title: 'This code was replaced by a new one.', lines: ['Copy the new code: Job hunt, Settings, Browser extension.'], focus: 'field', live: 'alert' });
    expect(render({ kind: 'unreachable' })).toEqual({ tone: 'err', title: "Couldn't reach Job hunt - is it running?", lines: [], focus: 'retry', live: 'alert' });
    expect(render({ kind: 'refused', reason: TEXTS.refused(403) })).toEqual({ tone: 'err', title: 'Job hunt refused the link (HTTP 403)', lines: [], focus: 'field', live: 'alert' });
    expect(render({ kind: 'not-a-code' })).toEqual({ tone: 'err', title: 'That is not a pairing code.', lines: ['Copy it in Job hunt: Settings, Browser extension. It starts with jh1-.'], focus: 'field', live: 'alert' });
    expect(render({ kind: 'checking' })).toEqual({ tone: 'busy', title: 'Checking...', lines: [], focus: null, live: 'status' });
  });
});
