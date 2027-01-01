// @vitest-environment jsdom
// What of the person's presses is a send, and what the page's own signs are (backlog 287). Real presses and a real submit: test/fill-sent.chrome.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AWAKE_MS, pressKind, watchSends } from './send-watch';

type Sent = { type: string; kind?: string; form?: number; what?: string };
const g = globalThis as { jhOnPress?: (e: Event, el: Element) => void; jhOnSubmit?: (e: Event) => void };
let sent: Sent[];
let filled: boolean;
let reads = 0;
let noted: unknown;
let watch: ReturnType<typeof watchSends>;
const answers = { answers: [], selfId: 0 };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('chrome', { runtime: { id: 'x' } });
  history.replaceState(null, '', '/');
  [sent, filled, noted] = [[], false, answers];
  document.body.innerHTML = '<form id="f"><input id="a"><button id="go">Submit application</button><button id="next" type="button">Next</button><button id="q">Go</button></form>';
  watch = watchSends({ note: () => (reads++, noted as never), filled: () => filled, send: (m) => sent.push(m), after: (b) => b.id === 'loose' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const $ = (id: string) => document.getElementById(id)!;
const click = (id: string) => g.jhOnPress!({ type: 'click' } as Event, $(id));
const enter = () => g.jhOnPress!({ type: 'keydown' } as Event, $('a'));
const submit = (by?: string) => g.jhOnSubmit!({ target: $('f'), submitter: by ? $(by) : null } as never);
const kinds = () => sent.map((s) => s.kind ?? s.what);
const wait = (ms: number) => vi.advanceTimersByTime(ms);

describe('what a button says', () => {
  const kind = (html: string) => {
    document.body.innerHTML = `<form>${html}</form>`;
    return pressKind(document.querySelector('button, input, [role]')!);
  };
  it.each(['Submit application', 'Submit', 'Apply', 'Apply now', 'Send application', 'Finish', 'SUBMIT MY APPLICATION'])('send: %s', (t) => expect(kind(`<button>${t}</button>`)).toBe('send'));
  it.each(['Next', 'Continue', 'Save and continue', 'Review', 'Save & next'])('a step: %s', (t) => expect(kind(`<button>${t}</button>`)).toBe('step'));
  it.each(['Back', 'Save draft', 'Apply with LinkedIn', 'Apply later', 'Send code', 'Apply coupon', 'Upload', 'Sign in to apply', 'Apply filters'])('nothing: %s', (t) => expect(kind(`<button>${t}</button>`)).toBeNull());
  it('another word tells by the submit it raises, and only where it can raise one', () => {
    expect(kind('<button>Weiter</button>')).toBe('maybe');
    expect(kind('<button type="button">Weiter</button>')).toBeNull();
    expect(kind('<input type="submit" value="Submit">')).toBe('send');
    expect(kind('<button aria-label="Submit application"><svg></svg></button>')).toBe('send');
  });
});

describe('a press', () => {
  it('on Submit is noted at once; its submit event does not tell it again', () => {
    click('go');
    submit('go');
    expect(kinds()).toEqual(['send']);
  });
  it('heard by both bundles is one', () => {
    const e = { type: 'click' } as Event;
    g.jhOnPress!(e, $('next'));
    g.jhOnPress!(e, $('next'));
    expect(kinds()).toEqual(['step']);
  });
  it('twice within 2 s is one send, unless the first was refused', () => {
    click('go');
    wait(1_000);
    click('go');
    expect(kinds()).toEqual(['send']);
    $('a').setAttribute('aria-invalid', 'true');
    watch.check();
    click('go');
    expect(kinds()).toEqual(['send', 'refused', 'send']);
  });
  it('on a button that says nothing, or Enter, counts with its submit only', () => {
    reads = 0;
    click('q');
    enter();
    expect([sent, reads]).toEqual([[], 0]);
    submit('go');
    expect(kinds()).toEqual(['send']);
  });
  it('Enter whose submit is the Next button is a step', () => {
    $('next').setAttribute('type', 'submit');
    enter();
    submit('next');
    expect(kinds()).toEqual(['step']);
  });
  it("another form's submit is not what the press was for", () => {
    click('q');
    g.jhOnSubmit!({ target: document.createElement('form'), submitter: null } as never);
    expect(sent).toEqual([]);
  });
  it('a submit with no press of theirs is nothing', () => {
    submit('go');
    expect(sent).toEqual([]);
  });
  it('in a form that holds nothing of ours is nothing', () => {
    noted = null;
    click('go');
    expect(sent).toEqual([]);
  });
  it('outside any form counts only after our fields', () => {
    document.body.innerHTML = '<button id="head">Apply</button><button id="loose">Submit</button>';
    click('head');
    click('loose');
    expect(sent).toMatchObject([{ kind: 'send', form: 0 }]);
  });
});

describe('what the page shows after', () => {
  const box = (name: string, html = 'x') => document.body.insertAdjacentHTML('beforeend', `<div class="${name}">${html}</div>`);
  it("Ashby's box that came after the press is a yes; one that stood before is not", () => {
    box('_x ashby-application-form-success-container');
    click('go');
    wait(6_000);
    expect(kinds()).toEqual(['send']);
    box('ashby-application-form-success-container');
    watch.check();
    watch.check();
    expect(kinds()).toEqual(['send', 'accepted']);
  });
  it('a box with no press before it is nothing', () => {
    box('ashby-application-form-success-container');
    watch.check();
    expect(sent).toEqual([]);
  });
  it('another address is told once, for the worker to look at', () => {
    click('go');
    history.pushState(null, '', '/thanks');
    wait(0);
    watch.check();
    expect(kinds()).toEqual(['send', 'moved']);
  });
  it('a field it marks is a refusal; a mark left from before is one only when it stays', () => {
    $('a').setAttribute('aria-invalid', 'true');
    click('go');
    wait(2_000);
    expect(kinds()).toEqual(['send']);
    wait(1_000);
    expect(kinds()).toEqual(['send', 'refused']);
  });
  it('a mark that goes as the page sends is no refusal', () => {
    $('a').setAttribute('aria-invalid', 'true');
    click('go');
    $('a').removeAttribute('aria-invalid');
    wait(6_000);
    expect(kinds()).toEqual(['send']);
  });
  it("Ashby's failure and blocked boxes are a refusal", () => {
    click('go');
    box('ashby-application-form-failure-container');
    wait(3_000);
    expect(kinds()).toEqual(['send', 'refused']);
  });
});

it('the worker is kept awake while something of ours stands in the form, and only then', () => {
  wait(AWAKE_MS * 3);
  expect(sent).toEqual([]);
  filled = true;
  wait(AWAKE_MS * 3);
  expect(sent.map((s) => s.type)).toEqual(Array(3).fill('fill-sent-awake'));
});
