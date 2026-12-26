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