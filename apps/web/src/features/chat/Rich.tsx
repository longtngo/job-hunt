import { useLayoutEffect, useRef } from 'react';

/** Text that only grows while an answer arrives: what is new is added to the same node, so a selection in it stays. */
function Grow({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const node = el.firstChild as Text | null;
    if (!node) el.textContent = text;
    else if (text.startsWith(node.data)) { if (text.length > node.data.length) node.appendData(text.slice(node.data.length)); }
    else if (node.data.startsWith(text)) node.deleteData(text.length, node.data.length - text.length);
    else node.data = text;
  }, [text]);
  return <span ref={ref} />;
}

// A `**` with no partner yet shows as typed.
const BOLD = /(\*\*(?=\S)[^\n]*?\S\*\*)/;
const Inline = ({ text }: { text: string }) => text.split(BOLD).map((s, i) => (i % 2 ? <strong key={i} className="font-semibold"><Grow text={s.slice(2, -2)} /></strong> : <Grow key={i} text={s} />));

const ITEM = /^\s*(?:[-*•]|(\d{1,3})[.)])\s+/;
type Block = { kind: 'p' | 'ul' | 'ol'; start?: number; lines: string[] };
function blocks(chunk: string): Block[] {
  const out: Block[] = [];
  for (const line of chunk.split('\n')) {
    const m = ITEM.exec(line);
    const last = out.at(-1);
    // An indented line under an item carries it on.
    if (!m && last && last.kind !== 'p' && /^\s+\S/.test(line)) { last.lines[last.lines.length - 1] += `\n${line.trim()}`; continue; }
    const kind = !m ? 'p' : m[1] ? 'ol' : 'ul';
    const text = m ? line.slice(m[0].length) : line;
    if (last?.kind === kind) last.lines.push(text);
    else out.push({ kind, start: m?.[1] ? Number(m[1]) : undefined, lines: [text] });
  }
  return out;
}

/** An answer's text with its bold and its lists, as React elements: no other mark-up, no links, no HTML. */
export const Rich = ({ text }: { text: string }) => text.split(/\n\s*\n/).map((chunk, c) => (
  <div key={c} className="mb-2 grid gap-1 last:mb-0">
    {blocks(chunk).map((b, i) => {
      if (b.kind === 'p') return <p key={i} className="whitespace-pre-wrap"><Inline text={b.lines.join('\n')} /></p>;
      const List = b.kind;
      return <List key={i} start={b.start} className={b.kind === 'ul' ? 'list-disc pl-5' : 'list-decimal pl-5'}>{b.lines.map((l, n) => <li key={n} className="whitespace-pre-wrap"><Inline text={l} /></li>)}</List>;
    })}
  </div>
));
