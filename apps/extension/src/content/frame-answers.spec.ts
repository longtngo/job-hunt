import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFrameAnswers } from './frame-answers';

afterEach(() => vi.unstubAllGlobals());

function install() {
  let listener!: (e: unknown) => void;
  const add = vi.fn((_type: string, l: (e: unknown) => void) => { listener = l; });
  vi.stubGlobal('addEventListener', add);
  installFrameAnswers();
  expect(add).toHaveBeenCalledWith('message', expect.any(Function), true);
  const seen = (globalThis as unknown as { jhFrames: Map<string, unknown> }).jhFrames;
  const post = (data: unknown, source: unknown, isTrusted = true) => {
    const stopImmediatePropagation = vi.fn();
    listener({ data, source, isTrusted, stopImmediatePropagation });
    return stopImmediatePropagation;
  };
  return { seen, post };
}

describe('frame answers', () => {
  it('keeps the first sender of a value and keeps the value from the page', () => {
    const { seen, post } = install();
    expect(post({ jhFrame: 'a' }, 'frame')).toHaveBeenCalled();
    expect(post({ jhFrame: 'a' }, 'decoy')).toHaveBeenCalled();
    expect(seen.get('a')).toBe('frame');
  });

  it('a made-up event is not believed', () => {
    const { seen, post } = install();
    post({ jhFrame: 'a' }, 'decoy', false);
    expect(seen.size).toBe(0);
  });

  it.each([null, 'jhFrame', { jhFrame: 1 }, { other: 'a' }])('leaves %j to the page', (data) => {
    const { seen, post } = install();
    expect(post(data, 'x')).not.toHaveBeenCalled();
    expect(seen.size).toBe(0);
  });

  it('holds no more than 50 values', () => {
    const { seen, post } = install();
    for (let i = 0; i < 60; i++) post({ jhFrame: String(i) }, 'x');
    expect(seen.size).toBe(50);
    expect(seen.has('59')).toBe(true);
    expect(seen.has('9')).toBe(false);
  });
});
