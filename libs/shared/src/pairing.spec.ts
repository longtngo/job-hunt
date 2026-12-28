import {
  PAIRING_CHALLENGE_HEADER,
  PAIRING_CODE_RE,
  PAIRING_HEADER,
  PAIRING_KEY_RE,
  PAIRING_NONCE_RE,
  PAIRING_PORTS,
  pairingCode,
  proofMessage,
} from './pairing';

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

describe('pairing constants', () => {
  it('pins the ten fixed ports, distinct, inside 20000-29999', () => {
    expect(PAIRING_PORTS).toEqual([
      27481, 21863, 24719, 29137, 22591, 26347, 23029, 28603, 20771, 25913,
    ]);
    expect(new Set(PAIRING_PORTS).size).toBe(10);
    for (const p of PAIRING_PORTS) expect(p >= 20000 && p <= 29999).toBe(true);
  });
  it('code, key and nonce shapes', () => {
    expect(pairingCode(27481, KEY)).toBe(`jh1-27481-${KEY}`);
    expect(PAIRING_CODE_RE.exec(pairingCode(27481, KEY))?.slice(1)).toEqual([
      '27481',
      KEY,
    ]);
    expect(PAIRING_KEY_RE.test(KEY)).toBe(true);
    expect(PAIRING_KEY_RE.test(KEY + 'A')).toBe(false);
    expect(PAIRING_NONCE_RE.test('8PHy8_T19vf4-fr7_P3-_w')).toBe(true);
    expect(PAIRING_NONCE_RE.test('ZbQurdxh38cxNFVhOCVWXw==')).toBe(false); // padded base64 is refused
  });
  it('the proof message is label, port and nonce on three lines', () => {
    expect(proofMessage(27481, 'n')).toBe('jh1-proof\n27481\nn');
  });
  it('pins the header names', () => {
    expect(PAIRING_HEADER).toBe('x-job-hunt-pairing');
    expect(PAIRING_CHALLENGE_HEADER).toBe('x-job-hunt-pairing-challenge');
  });
  it('the shapes are anchored at both ends and bounded', () => {
    for (const bad of [
      '',
      KEY.slice(1),
      `A${KEY}`,
      ` ${KEY}`,
      `-${KEY}`,
      `${KEY}\n`,
      `x\n${KEY}`,
    ])
      expect(PAIRING_KEY_RE.test(bad), JSON.stringify(bad)).toBe(false);
    for (const n of [22, 64])
      expect(PAIRING_NONCE_RE.test('a'.repeat(n)), String(n)).toBe(true);
    for (const bad of [
      'a'.repeat(21),
      'a'.repeat(65),
      ` ${'a'.repeat(64)}`,
      `$\n${'a'.repeat(22)}`,
      `${'a'.repeat(22)}\n`,
    ])
      expect(PAIRING_NONCE_RE.test(bad), JSON.stringify(bad)).toBe(false);
    for (const c of [' ', '\n', '$', '|', '[', '*', '+', '/', '='])
      expect(PAIRING_KEY_RE.test(c + KEY.slice(1)), JSON.stringify(c)).toBe(
        false,
      );
    const code = `jh1-27481-${KEY}`;
    for (const bad of [
      ` ${code}`,
      `x${code}`,
      `-${code}`,
      `${code}\n`,
      `${code}A`,
      `jh1--${KEY}`,
      `jh1-123456-${KEY}`,
      `jh2-1-${KEY}`,
      `jh1-1-${KEY.slice(1)}`,
    ])
      expect(PAIRING_CODE_RE.test(bad), JSON.stringify(bad)).toBe(false);
  });
});
