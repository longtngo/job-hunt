import { describe, expect, it } from 'vitest';
import { parseMessage } from './messages';

describe('parseMessage', () => {
  it("keeps a plus send's mark, and only a true one", () => {
    const url = 'https://boards.greenhouse.io/acme/jobs/1';
    expect(parseMessage({ type: 'send', url, mark: true })).toStrictEqual({ type: 'send', url, mark: true });
    expect(parseMessage({ type: 'send', url, mark: 'yes' })).toStrictEqual({ type: 'send', url });
  });

  it('accepts each allowed type', () => {
    expect(parseMessage({ type: 'send', url: 'https://boards.greenhouse.io/acme/jobs/1' })).toEqual({
      type: 'send',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    });
    expect(parseMessage({ type: 'state' })).toEqual({ type: 'state' });
    expect(parseMessage({ type: 'hide' })).toEqual({ type: 'hide' });
    expect(parseMessage({ type: 'pos', x: 12, y: 34 })).toEqual({ type: 'pos', x: 12, y: 34 });
    expect(parseMessage({ type: 'open' })).toEqual({ type: 'open' });
    expect(parseMessage({ type: 'open', page: 'options' })).toEqual({ type: 'open', page: 'options' });
  });

  it('known: 1 to 200 http(s) links, or nothing', () => {
    const url = 'https://boards.greenhouse.io/acme/jobs/1';
    expect(parseMessage({ type: 'known', urls: Array(200).fill(url) })).toEqual({ type: 'known', urls: Array(200).fill(url) });
    expect(parseMessage({ type: 'known', urls: Array(201).fill(url) })).toBeNull();
    expect(parseMessage({ type: 'known', urls: [] })).toBeNull();
    expect(parseMessage({ type: 'known', urls: [url, 'javascript:x'] })).toBeNull();
    expect(parseMessage({ type: 'known', urls: url })).toBeNull();
  });

  it('parses hello', () => {
    expect(parseMessage({ type: 'hello' })).toEqual({ type: 'hello' });
    expect(parseMessage({ type: 'hello', address: 'https://evil.example' })).toEqual({ type: 'hello' });
  });

  it('rejects a send whose url is not http(s)', () => {
    expect(parseMessage({ type: 'send', url: 'javascript:x' })).toBeNull();
    expect(parseMessage({ type: 'send', url: 'file:///etc/hostname' })).toBeNull();
  });

  it('rejects a send with no url, and an unknown type', () => {
    expect(parseMessage({ type: 'send' })).toBeNull();
    expect(parseMessage({ type: 'fetch', url: 'https://a.b' })).toBeNull();
    expect(parseMessage({ type: 'rules' })).toBeNull();
  });

  it('rejects non-objects and non-finite coordinates', () => {
    expect(parseMessage('send')).toBeNull();
    expect(parseMessage(null)).toBeNull();
    expect(parseMessage(undefined)).toBeNull();
    expect(parseMessage(42)).toBeNull();
    expect(parseMessage({ type: 'pos', x: Number.NaN, y: 1 })).toBeNull();
    expect(parseMessage({ type: 'pos', x: 1, y: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseMessage({ type: 'pos', x: '1', y: 1 })).toBeNull();
  });

  it('rejects an open with an unknown page', () => {
    expect(parseMessage({ type: 'open', page: 'x' })).toBeNull();
    expect(parseMessage({ type: 'open', page: 42 })).toBeNull();
  });
});
describe('parseMessage: fill', () => {
  const fields = [{ id: 'f1', label: 'Name' }];
  it.each([
    [{ type: 'fill-form', n: 0 }],
    [{ type: 'fill-form', n: 12 }],
    [{ type: 'fill-start' }],
    [{ type: 'fill-do', what: 'job', id: '4' }],
    [{ type: 'fill-ask', fields }],
    [{ type: 'fill-ask', fields: [] }],
    [{ type: 'fill-poll' }],
    [{ type: 'fill-stop' }],
    [{ type: 'fill-quiet' }],
    [{ type: 'fill-state', state: { name: 'done' } }],
    [{ type: 'fill-do', what: 'undo' }],
    [{ type: 'fill-do', what: 'clear-changed' }],
    [{ type: 'fill-do', what: 'put-back', id: 'f1' }],
    [{ type: 'fill-do', what: 'go' }],
    [{ type: 'fill-do', what: 'retry' }],
    [{ type: 'fill-do', what: 'more' }],
    [{ type: 'fill-do', what: 'add-job' }],
    [{ type: 'fill-do', what: 'general' }],
    [{ type: 'fill-do', what: 'own' }],
    [{ type: 'fill-do', what: 'update-resume' }],
    [{ type: 'fill-do', what: 'check' }],
    [{ type: 'show-fill', on: false }],
    [{ type: 'fill-rects', field: null, submits: [] }],
    [{ type: 'fill-rects', field: [1, 2, 3, 4, 5], submits: [[1, 2, 3, 4]] }],
  ])('%j is accepted, extra keys dropped', (m) => {
    expect(parseMessage(m)).toStrictEqual(m);
    expect(parseMessage({ ...m, evil: 'https://evil.test', url: 'https://evil.test' })).toStrictEqual(m);
  });

  it.each([
    [{ type: 'fill' }],
    [{ type: 'show-fill' }],
    [{ type: 'show-fill', on: 'false' }],
    // Only our own ask page answers the question, on its own port.
    [{ type: 'fill-consent', yes: true, token: 't' }],
    [{ type: 'fill-ui', state: {} }],
    [{ type: 'fill-form' }],
    [{ type: 'fill-form', n: -1 }],
    [{ type: 'fill-form', n: 1.5 }],
    [{ type: 'fill-form', n: '3' }],
    [{ type: 'fill-ask' }],
    [{ type: 'fill-ask', fields: {} }],
    [{ type: 'fill-ask', fields: [null] }],
    [{ type: 'fill-ask', fields: [['f1']] }],
    [{ type: 'fill-ask', fields: [{ id: 'a' }, 'b'] }],
    [{ type: 'fill-state' }],
    [{ type: 'fill-state', state: 'done' }],
    [{ type: 'fill-state', state: null }],
    [{ type: 'fill-state', state: [] }],
    [{ type: 'fill-do' }],
    [{ type: 'fill-do', what: 'submit' }],
    // The bar and the tags find the next one themselves.
    [{ type: 'fill-do', what: 'next' }],
    [{ type: 'fill-do', what: 'undo', id: 4 }],
    [{ type: 'fill-rects', field: [1, 2, 3, 4], submits: [] }],
    [{ type: 'fill-rects', field: ['a', 2, 3, 4, 5], submits: [] }],
    [{ type: 'fill-rects', field: null, submits: [[1, 2, 3, 'x']] }],
    [{ type: 'fill-rects', field: null, submits: Array(9).fill([1, 2, 3, 4]) }],
  ])('%j is null', (m) => expect(parseMessage(m)).toBeNull());

  it('a link names a job or a change by a positive number, and an ask says of the last file only what is known', () => {
    for (const ok of [{ type: 'fill-jobs' }, { type: 'fill-unlink' }, { type: 'fill-link', id: 3 }, { type: 'fill-link-undo', change: 3 }, { type: 'fill-ask', fields: [], resume: 'out' }]) expect(parseMessage(ok)).toEqual(ok);
    for (const bad of [{ type: 'fill-link' }, { type: 'fill-link', id: '3' }, { type: 'fill-link', id: 0 }, { type: 'fill-link-undo', change: 1.5 }]) expect(parseMessage(bad)).toBeNull();
    expect(parseMessage({ type: 'fill-ask', fields: [], resume: 'x' })).toEqual({ type: 'fill-ask', fields: [] });
  });
});
