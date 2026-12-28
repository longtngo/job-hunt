import { describe, expect, it } from 'vitest';
import { DEFAULT_ADDRESS, normalizeOrigin } from './origin';

describe('normalizeOrigin', () => {
  it('starts the address field empty (not set up)', () => {
    expect(DEFAULT_ADDRESS).toBe('');
  });

  it('accepts https origins and drops the path, query and hash', () => {
    expect(normalizeOrigin('https://a.b:4200/x?y#z')).toEqual({ ok: true, origin: 'https://a.b:4200' });
  });

  it('accepts http only on localhost or 127.0.0.1', () => {
    expect(normalizeOrigin('http://127.0.0.1:5000')).toEqual({ ok: true, origin: 'http://127.0.0.1:5000' });
    expect(normalizeOrigin('http://localhost:4200')).toEqual({ ok: true, origin: 'http://localhost:4200' });
  });

  it('normalises an IPv4 shorthand to dotted quad', () => {
    expect(normalizeOrigin('http://0x7f.1')).toEqual({ ok: true, origin: 'http://127.0.0.1' });
  });

  it('treats the empty address as not set up, not as invalid', () => {
    expect(normalizeOrigin('')).toEqual({ ok: true, origin: '' });
  });

  it('refuses everything else', () => {
    for (const bad of [
      'http://example.com',
      'javascript:alert(1)',
      'file:///etc/hostname',
      'data:text/html,x',
      'http://127.0.0.1.evil.com',
      'http://localhost@evil.com',
      'ftp://a.b',
    ]) {
      expect(normalizeOrigin(bad), bad).toEqual({ ok: false });
    }
  });
});