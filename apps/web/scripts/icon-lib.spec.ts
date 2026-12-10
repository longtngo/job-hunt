// @ts-expect-error plain .mjs helper, no type declarations
import { packIco, stripTileClip } from './icon-lib.mjs';
import { readFileSync } from 'node:fs';

const CLIP = 'clip-path="url(#tile)"';

describe('stripTileClip', () => {
  it('removes the one tile clip', () => {
    const out = stripTileClip(`<svg><g ${CLIP}><rect/></g></svg>`);
    expect(out).toBe('<svg><g><rect/></g></svg>');
  });
  it('throws on zero or two matches', () => {
    expect(() => stripTileClip('<svg><rect/></svg>')).toThrow('tile clip');
    expect(() => stripTileClip(`<svg><g ${CLIP}/><g ${CLIP}/></svg>`)).toThrow('tile clip');
  });
  it('accepts the real icon.svg', () => {
    const svg = readFileSync(`${import.meta.dirname}/../public/icon.svg`, 'utf8');
    expect(() => stripTileClip(svg)).not.toThrow();
  });
});

const fakePng = (n: number) => Buffer.concat([Buffer.from('89504E470D0A1A0A', 'hex'), Buffer.alloc(n, 7)]);

describe('packIco', () => {
  it('writes a valid directory', () => {
    const imgs = [16, 32, 48].map((size, i) => ({ size, png: fakePng(10 + i * 5) }));
    const ico: Buffer = packIco(imgs);
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 3]);
    let offset = 6 + 16 * 3;
    imgs.forEach(({ size, png }, i) => {
      const e = 6 + 16 * i;
      expect([ico[e], ico[e + 1], ico.readUInt16LE(e + 4), ico.readUInt16LE(e + 6)]).toEqual([size, size, 1, 32]);
      expect(ico.readUInt32LE(e + 8)).toBe(png.length);
      expect(ico.readUInt32LE(e + 12)).toBe(offset);
      expect(ico.subarray(offset, offset + png.length).equals(png)).toBe(true);
      offset += png.length;
    });
    expect(ico.length).toBe(offset);
  });
  it('writes width byte 0 for 256', () => {
    const ico: Buffer = packIco([{ size: 256, png: fakePng(4) }]);
    expect([ico[6], ico[7]]).toEqual([0, 0]);
  });
});
