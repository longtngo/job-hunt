import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p));
const html = read('index.html').toString('utf8');

// Attribute-order-free: find a tag of `kind` carrying every wanted attribute.
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasTag = (kind: 'link' | 'meta', want: Record<string, string>) =>
  (html.match(new RegExp(`<${kind}\\b[^>]*>`, 'gi')) ?? []).some((tag) =>
    Object.entries(want).every(([k, v]) => new RegExp(`\\s${esc(k)}="${esc(v)}"`, 'i').test(tag)),
  );

const readManifest = () => JSON.parse(read('public/manifest.webmanifest').toString('utf8'));

const png = (p: string) => {
  const b = read(p);
  if (b.subarray(1, 4).toString() !== 'PNG') throw new Error(`${p} is not a PNG`);
  const idat: Buffer[] = [];
  let ihdr: Buffer | undefined;
  for (let o = 8; o < b.length; ) {
    const len = b.readUInt32BE(o);
    const type = b.subarray(o + 4, o + 8).toString();
    const data = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') ihdr = data;
    if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  if (!ihdr) throw new Error(`${p} has no IHDR`);
  const [width, height, depth, colorType] = [ihdr.readUInt32BE(0), ihdr.readUInt32BE(4), ihdr[8], ihdr[9]];
  return { width, height, depth, colorType, idat: Buffer.concat(idat) };
};

// Alpha of pixel (0,0). Every PNG filter predicts from left/up/up-left neighbours, all
// absent for pixel (0,0), so its bytes are the raw bytes after the filter byte.
const alphaAt00 = (colorType: number, scan: Buffer) => {
  if (scan[0] > 4) throw new Error(`bad filter type ${scan[0]}`);
  if (colorType === 6) return scan[1 + 3];
  if (colorType === 2) return 255; // no alpha channel = opaque
  throw new Error(`unsupported color type ${colorType}`);
};
const cornerAlpha = (p: string) => {
  const { depth, colorType, idat } = png(p);
  if (depth !== 8) throw new Error(`${p}: unsupported bit depth ${depth}`);
  return alphaAt00(colorType, inflateSync(idat));
};

describe('app icons', () => {
  it('decoder reads alpha from the 4th byte, treats RGB as opaque, refuses the unknown', () => {
    expect(alphaAt00(6, Buffer.from([0, 10, 20, 30, 40]))).toBe(40);
    expect(alphaAt00(2, Buffer.from([0, 10, 20, 30]))).toBe(255);
    expect(() => alphaAt00(0, Buffer.from([0, 9]))).toThrow();
    expect(() => alphaAt00(6, Buffer.from([5, 1, 2, 3, 4]))).toThrow();
  });

  it('index.html links every icon', () => {
    expect(hasTag('link', { rel: 'icon', href: '/favicon.ico' })).toBe(true);
    const icoLinks = (html.match(/<link\b[^>]*>/gi) ?? []).filter((tag) =>
      new RegExp(`\\shref="${esc('/favicon.ico')}"`, 'i').test(tag),
    );
    expect(icoLinks.length).toBeGreaterThan(0);
    for (const tag of icoLinks) expect(tag).not.toMatch(/\ssizes=/i);
    expect(hasTag('link', { rel: 'icon', href: '/icon-small.svg', type: 'image/svg+xml' })).toBe(true);
    expect(hasTag('link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' })).toBe(true);
    expect(hasTag('link', { rel: 'manifest', href: '/manifest.webmanifest' })).toBe(true);
    expect(hasTag('meta', { name: 'theme-color', content: '#1b2340' })).toBe(true);
  });

  it('manifest is valid', () => {
    const manifest = readManifest();
    expect(manifest).toMatchObject({
      name: 'Job hunt',
      short_name: 'Job hunt',
      start_url: '/',
      display: 'standalone',
      theme_color: '#1b2340',
      background_color: '#1b2340',
    });
    expect(manifest.icons).toEqual([
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
  });

  it('every icon file has its declared size', () => {
    const manifest = readManifest();
    const files: [string, number][] = [
      ...manifest.icons.map((i: { src: string; sizes: string }): [string, number] => [i.src, parseInt(i.sizes, 10)]),
      ['/apple-touch-icon.png', 180],
    ];
    expect(files).toHaveLength(4);
    for (const [src, size] of files) {
      const { width, height } = png(`public${src}`);
      expect([src, width, height]).toEqual([src, size, size]);
    }
  });

  it('full-bleed icons are opaque and tile icons transparent at the corner', () => {
    expect(cornerAlpha('public/apple-touch-icon.png')).toBe(255);
    expect(cornerAlpha('public/icon-maskable-512.png')).toBe(255);
    expect(cornerAlpha('public/icon-192.png')).toBe(0);
    expect(cornerAlpha('public/icon-512.png')).toBe(0);
  });

  it('favicon.ico packs 16/32/48 PNG entries that tile the file', () => {
    const b = read('public/favicon.ico');
    expect([b.readUInt16LE(0), b.readUInt16LE(2), b.readUInt16LE(4)]).toEqual([0, 1, 3]);
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let end = 6 + 3 * 16;
    const got: number[][] = [];
    for (const i of [0, 1, 2]) {
      const e = 6 + i * 16;
      const [w, h, bytes, offset] = [b[e], b[e + 1], b.readUInt32LE(e + 8), b.readUInt32LE(e + 12)];
      expect(b.subarray(offset, offset + 8).equals(sig)).toBe(true);
      got.push([w, h, b.readUInt32BE(offset + 16), b.readUInt32BE(offset + 20)]);
      expect(offset).toBe(end);
      end = offset + bytes;
    }
    expect(got).toEqual([[16, 16, 16, 16], [32, 32, 32, 32], [48, 48, 48, 48]]);
    expect(end).toBe(b.length);
  });
});
