import type { Block, ResumeDoc, Run } from '@jh/shared';
import { BorderStyle, Document, ExternalHyperlink, Header, LevelFormat, LineRuleType, Packer, Paragraph, TabStopType, TextRun, type IParagraphOptions, type IRunOptions, type ParagraphChild } from 'docx';
import { cells, isPair, MAIL, sub, type Rendered } from './print';

/** The resume as a Word file (backlog 251): the words of the PDF, in its order and its look. Paragraphs and tabs only: a table in Word
 * is read out of order by some of the software that takes resumes in. */
export const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const wordName = (pdfName: string) => pdfName.replace(/\.pdf$/, '.docx');

/** The PDF's Carlito has Calibri's widths, and Word has Calibri. */
const FONT = 'Calibri';
const pt = (n: number) => Math.round(n * 20);
/** The measures of `print.ts`. */
const SIDE = 56.7;
const WIDTH = 612 - 2 * SIDE;
const LABEL = 97.5;

/** What XML cannot hold would make a file that Word does not open. */
// eslint-disable-next-line no-control-regex
const xml = (s: string) => sub(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|\p{Cs}/gu, '');

/** `text` in pieces, each run's first place after the one before marked, as `print.ts` marks it. */
function rich(text: string, runs: Run[], more: IRunOptions = {}): TextRun[] {
  const t = sub(text);
  const out: TextRun[] = [];
  const put = (s: string, marks: IRunOptions = {}) => void (s && out.push(new TextRun({ ...more, ...marks, text: xml(s) })));
  let done = 0;
  for (const run of runs) {
    const s = sub(run.s);
    const from = t.indexOf(s, done);
    if (from < 0) continue;
    put(t.slice(done, from));
    put(s, { ...(run.b && { bold: true }), ...(run.i && { italics: true }) });
    done = from + s.length;
  }
  put(t.slice(done));
  return out;
}
const tab = () => new TextRun({ children: ['\t'] });
/** "phone • email", the address a link where it means the same as one. */
const reachOf = (reach: string): ParagraphChild[] => {
  const parts = reach.split(' • ');
  return parts.flatMap((part, n): ParagraphChild[] => [
    ...(n ? [new TextRun(' • ')] : []),
    MAIL.test(part) ? new ExternalHyperlink({ link: `mailto:${part}`, children: [new TextRun({ text: part, color: '000080', underline: {} })] }) : new TextRun(xml(part)),
  ]);
};

/** A paragraph with the space the page puts above and under it, in pt. Under `pad` nothing collapses. */
type Put = IParagraphOptions & { above?: number; under?: number; pad?: number };

export async function toWord(doc: ResumeDoc, { name, city, reach }: Rendered['contact']): Promise<Buffer> {
  const out: Paragraph[] = [];
  // The larger of two neighbours' spaces holds on the page; Word adds them up. So every space is put above, once.
  let under = 0;
  let pad = 0;
  const put = ({ above = 0, under: next = 0, pad: nextPad = 0, spacing, ...p }: Put) => {
    out.push(new Paragraph({ ...p, spacing: { ...spacing, before: pt(pad + Math.max(under, above)), after: 0 } }));
    under = next;
    pad = nextPad;
  };
  const right = { tabStops: [{ type: TabStopType.RIGHT, position: pt(WIDTH) }] };

  if (name) put({ above: 2, children: [new TextRun({ text: xml(name), size: 76 })] });
  // With one of the two alone, it stands at the left, as on the page.
  if (city || reach) put({ ...right, children: [...(city ? [new TextRun(xml(city))] : []), ...(city && reach ? [tab()] : []), ...(reach ? reachOf(reach) : [])] });

  // A label too long for its column widens it, for all of them. ponytail: 20 characters fit, and 5.6 pt each is a guess on the wide side.
  const longest = Math.max(0, ...doc.sections.flatMap((s) => s.blocks.flatMap((b) => ('text' in b && isPair(b) ? [cells(b.text)[0].length] : []))));
  const column = longest > 20 ? Math.min(WIDTH / 2, 6 + 5.6 * longest) : LABEL;
  const block = (b: Block, next: Block | undefined, prev: Block | undefined) => {
    switch (b.kind) {
      case 'job':
        put({ above: 21, under: 2.8, keepNext: true, keepLines: true, children: rich(b.lines[0], [], { bold: true, size: 24 }) });
        put({ under: 1.4, keepNext: true, indent: { left: pt(18) }, children: rich(b.lines[1], []) });
        return;
      case 'education':
        b.lines.forEach((l, n) => put({
          above: n ? 0 : 4, under: n === b.lines.length - 1 ? 4 : 0, keepNext: n < b.lines.length - 1,
          indent: { left: pt(66), ...(!n && { hanging: pt(63) }) }, tabStops: [{ type: TabStopType.LEFT, position: pt(66) }],
          spacing: { line: pt(15.8), lineRule: LineRuleType.EXACT },
          children: [...(n ? [] : [new TextRun(xml(b.head.dates)), tab()]), ...rich(l, [], n ? {} : { bold: true })],
        }));
        return;
      // A certification: Education's one line, the name bold and the issuer after it. The year is only there when it has
      // one, and the tab still puts the name at the column. Never split over two pages (backlog 298).
      case 'certification':
        b.lines.forEach((l, n) => put({
          above: n ? 0 : 4, under: n === b.lines.length - 1 ? 4 : 0, keepNext: n < b.lines.length - 1, keepLines: true,
          indent: { left: pt(66), ...(!n && { hanging: pt(63) }) }, tabStops: [{ type: TabStopType.LEFT, position: pt(66) }],
          spacing: { line: pt(15.8), lineRule: LineRuleType.EXACT },
          children: [...(n || !b.head.dates ? [] : [new TextRun(xml(b.head.dates))]), tab(), ...rich(l, [{ s: b.head.title, b: true }])],
        }));
        return;
      case 'bullet':
        return put({ numbering: { reference: 'bullets', level: 0 }, children: rich(b.text, b.runs) });
      case 'label':
        return put({ above: 8, under: 3.5, keepNext: next?.kind === 'bullet', indent: { left: pt(18) }, children: rich(b.text, b.runs) });
      default:
        // Only the job's skills line is a plain block of no record line.
        if (!isPair(b)) return put({ ...(b.kind === 'plain' && !b.ids.length && { above: 8, under: 3.5, indent: { left: pt(18) } }), children: rich(b.text, b.runs) });
    }
    const [label, value] = cells(b.text);
    put({
      above: isPair(prev) ? 0 : 4, pad: 8.9,
      indent: { left: pt(column), hanging: pt(column) }, tabStops: [{ type: TabStopType.RIGHT, position: pt(column - 6) }, { type: TabStopType.LEFT, position: pt(column) }],
      children: [tab(), ...rich(label, b.runs, { bold: true }), tab(), ...rich(value, b.runs)],
    });
  };
  for (const { title, blocks } of doc.sections) {
    put({ above: 13, under: 6, keepNext: true, border: { left: { style: BorderStyle.SINGLE, size: 16, color: 'FF8000', space: 4 } }, children: rich(title, [], { size: 36 }) });
    blocks.forEach((b, n) => block(b, blocks[n + 1], blocks[n - 1]));
  }

  return Packer.toBuffer(new Document({
    title: 'Resume', creator: xml(name), lastModifiedBy: xml(name),
    styles: { default: { document: { run: { font: FONT, size: 21, language: { value: 'en-US' } } } } },
    numbering: { config: [{ reference: 'bullets', levels: [{ level: 0, format: LevelFormat.BULLET, text: '●', style: { run: { size: 17, font: FONT }, paragraph: { indent: { left: pt(36), hanging: pt(18) } } } }] }] },
    sections: [{
      properties: { titlePage: true, page: { size: { width: pt(612), height: pt(792) }, margin: { top: pt(73.5), bottom: pt(56.7), left: pt(SIDE), right: pt(SIDE), header: pt(57.7) } } },
      // From page 2 on, as on the PDF.
      headers: { first: new Header({ children: [new Paragraph('')] }), default: new Header({ children: [new Paragraph(name ? { ...right, children: [new TextRun(xml(name)), ...(reach ? [tab(), new TextRun(xml(reach))] : [])] } : '')] }) },
      children: out,
    }],
  }));
}
