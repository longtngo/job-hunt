import type { Run } from '@jh/shared';
import { readPdf } from './pdf';

/** Which words of the uploaded PDF are bold or italic, from the names of its fonts (backlog 246). */

type PdfLine = { text: string; runs: Run[] };

/** A line breaks where a word sits lower or higher than the one before it. Neighbours of one style are one run. */
async function pdfLines(pdf: Buffer): Promise<PdfLine[]> {
  const lines: PdfLine[] = [];
  for (const items of await readPdf(pdf)) {
    let line: PdfLine | undefined;
    let style = '';
    let y = 0;
    for (const item of items) {
      const at = Math.round(item.y);
      if (!line || (item.str.trim() && Math.abs(at - y) > 2)) {
        lines.push((line = { text: '', runs: [] }));
        style = '';
        y = at;
      }
      line.text += item.str;
      // A space between two words of one style belongs to their run.
      const now = item.str.trim() ? `${/bold/i.test(item.font) ? 'b' : ''}${/italic|oblique/i.test(item.font) ? 'i' : ''}` : style;
      const last = line.runs.at(-1);
      if (now && now === style && last) last.s += item.str;
      else if (now) line.runs.push({ s: item.str, ...(now.includes('b') && { b: true as const }), ...(now.includes('i') && { i: true as const }) });
      style = now;
    }
  }
  return lines;
}

const squeezed = (s: string) => s.replace(/\s+/g, '').normalize('NFC');

/** One entry per line of `own` (the uploaded text's lines). A line not found in the PDF has no runs. */
export async function readEmphasis(pdf: Buffer, own: string[]): Promise<Run[][]> {
  const lines = await pdfLines(pdf);
  let next = 0;
  return own.map((line) => {
    const want = squeezed(line);
    // From where the last line ended, then round: a header or a bullet sign of the PDF's own must not lose every later line.
    for (let skip = 0; skip < lines.length; skip++) {
      let end = (next + skip) % lines.length;
      let got = '';
      const runs: Run[] = [];
      while (end < lines.length && got !== want && want.startsWith(got + squeezed(lines[end].text))) {
        got += squeezed(lines[end].text);
        runs.push(...lines[end++].runs);
      }
      if (got !== want) continue;
      next = end;
      return runs.map((r) => ({ ...r, s: r.s.trim() }));
    }
    return [];
  });
}
