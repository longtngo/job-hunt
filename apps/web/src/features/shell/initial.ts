/// <reference lib="es2022.intl" /> // Intl.Segmenter; every browser this runs in has it, the project lib is es2020
const grapheme = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const count = (s: string) => [...grapheme.segment(s)].length;

/** The avatar's letter: the first letter, digit or emoji of a name, uppercased (kept as is when uppercasing makes more than one character), or null. */
export const initialOf = (name: string | null | undefined): string | null => {
  for (const { segment: s } of grapheme.segment(name ?? '')) {
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(s)) continue;
    const up = s.toLocaleUpperCase();
    return count(up) === 1 ? up : s;
  }
  return null;
};
