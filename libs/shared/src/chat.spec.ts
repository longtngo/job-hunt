import { ChatInput } from './chat';

describe('ChatInput', () => {
  it('trims the text', () => expect(ChatInput.parse({ text: ' hi ' })).toEqual({ text: 'hi' }));
  it('accepts retry', () => expect(ChatInput.parse({ retry: true })).toEqual({ retry: true }));
  it.each([
    ['empty', { text: '' }],
    ['blank', { text: '   ' }],
    ['over the limit', { text: 'a'.repeat(8001) }],
    // The cap counts UTF-16 units, the unit the API cuts history in: 4001 emoji are 8002 units.
    ['over the limit in UTF-16 units', { text: '😀'.repeat(4001) }],
    ['text and retry', { text: 'a', retry: true }],
    ['retry false', { retry: false }],
    ['extra key', { text: 'a', x: 1 }],
    ['nothing', {}],
  ])('rejects %s', (_n, v) => expect(ChatInput.safeParse(v).success).toBe(false));
  it('accepts exactly 8000 characters', () => expect(ChatInput.safeParse({ text: 'a'.repeat(8000) }).success).toBe(true));
  it('accepts 4000 emoji (8000 UTF-16 units)', () => expect(ChatInput.safeParse({ text: '😀'.repeat(4000) }).success).toBe(true));
});
