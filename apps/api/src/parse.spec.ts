import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { parse } from './parse';

const schema = z.object({ name: z.string(), people: z.array(z.object({ linkedinUrl: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }) })) });

const message = (body: unknown) => {
  try {
    parse(schema, body);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).message;
  }
  throw new Error('did not throw');
};

describe('parse', () => {
  it('returns the data of a valid body', () => {
    const ok = { name: 'a', people: [{ linkedinUrl: 'https://x.com/in/a' }] };
    expect(parse(schema, ok)).toEqual(ok);
  });

  it('a 400 reads "field: message" for the first issue, never raw JSON', () => {
    expect(message({ name: 'a', people: [{ linkedinUrl: 'linkedin.com/in/bob' }] })).toBe('people.0.linkedinUrl: must be an http(s) URL');
    expect(message({ people: [] })).toBe('name: Invalid input: expected string, received undefined');
  });

  it('an issue with no path (a non-object body) is just its message', () => {
    expect(message('nope')).not.toMatch(/^[[{]/);
    expect(message('nope')).not.toContain(': :');
  });
});
