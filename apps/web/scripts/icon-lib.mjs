// Pure helpers for render-icons.mjs (kept apart so they can be unit-tested without a browser).

const TILE_CLIP = ' clip-path="url(#tile)"';

/** Remove the tile clip so the art runs to the square's edges (opaque full bleed). Throws unless exactly one. */
export function stripTileClip(svg) {
  const n = svg.split(TILE_CLIP).length - 1;
  if (n !== 1) throw new Error(`expected exactly one tile clip in icon.svg, found ${n}`);
  return svg.replace(TILE_CLIP, '');
}

/** Pack PNGs into an ICO container (PNG-in-ICO). Width/height byte 0 means 256. */
export function packIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size === 256 ? 0 : size, 0);
    e.writeUInt8(size === 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}
