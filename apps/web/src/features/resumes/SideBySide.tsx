import { useMemo, useState, type ReactNode } from 'react';
import { isOut, kindOf, lineOf, openAsk, wordDiff, type Gap, type ResumeDoc, type WordingChange, type WordingDraft } from '@jh/shared';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { blockClass, Head, isChecked, KindTag, labelEnd, pressable, quiet, Tick, Words } from './DraftDocument';
import { sideRows, type Item, type Row } from './side-rows';

const TITLE = 'mt-4 mb-2 -ml-2.5 border-l-[3px] border-[#ff8000] pl-1.5 text-xl compact:ml-0';
const CELL = 'min-w-0 px-7 py-0.5 compact:px-3.5';

/** The general resume beside this job's (backlog 250): row by row, with what changed, why, and its buttons under the line. On a phone only this
 * job's, which says what the line was. `note`: a change's reason and buttons; `editor`: an unchanged line's, open. */
export function SideBySide({ heads, general, doc, draft, ids, gaps, note, editor, onEdit, onCheck, career }: {
  heads: [string, string]; general: ResumeDoc; doc: ResumeDoc; draft: WordingDraft; ids: Record<string, string>; gaps: Gap[];
  note: (change: WordingChange) => { body: ReactNode; /** Its editor takes the line's place. */ editing: boolean };
  editor: (lineId: string) => ReactNode;
  onEdit: (lineId: string) => void;
  onCheck: (change: WordingChange) => void;
  career: () => void;
}) {
  const compact = useCompact();
  const [head, setHead] = useState<string | null>(null);
  const rows = useMemo(() => sideRows({ general, doc, draft, ids, gaps }), [general, doc, draft, ids, gaps]);

  const plain = (item: Item, marked?: boolean[]) =>
    'title' in item ? <h3 className={TITLE}>{item.title}</h3>
      : 'head' in item ? <Head block={item.head} />
        : <p className={blockClass(item.line)}><Words text={item.line.text} runs={item.line.runs} head={labelEnd(item.line, item.line.text)} marked={marked} as="del" /></p>;

  const leftOf = ({ left, stands, change: c }: Row) =>
    left ? plain(left, c?.status === 'new' && lineOf(c) !== c.old ? wordDiff(c.old, lineOf(c)).removed : undefined) : stands && <p className="ml-9 text-neutral-600 italic">This line stands {stands}.</p>;

  const rightOf = ({ right, change, out }: Row) => {
    if (right && 'title' in right) return plain(right);
    if (right && 'head' in right) return <Head block={right.head} press={{ open: head === right.head.id, toggle: () => setHead(head === right.head.id ? null : right.head.id), career }} />;
    const block = right?.line;
    const lineId = block?.ids[0] ?? change?.lineId;
    const typing = lineId && editor(lineId);
    const c = change && !quiet(change) ? change : undefined;
    const under = c && note(c);
    const body = under && <div className={cn('mt-1 mb-2.5 font-sans text-[0.8125rem]', block?.kind !== 'pair' && 'ml-9 compact:ml-5')}>{under.body}</div>;
    if (typing) return <div data-line={lineId} data-change={c?.id} className="my-1.5 rounded-lg border border-hi p-2.5">{typing}</div>;
    if (c && under?.editing) return <div data-change={c.id} data-line={lineId} className="my-1.5 rounded-lg border border-hi p-2.5 font-sans text-sm">{under.body}</div>;
    if (c && out) {
      return (
        <div data-change={c.id} data-line={lineId} tabIndex={-1} className="outline-none">
          <p className="my-1 ml-5 compact:ml-0"><span className="rounded-md border border-dashed border-neutral-500 px-2 py-0.5 font-sans text-[0.8125rem] text-neutral-700">{isOut(c) ? '1 line left out' : '1 line taken out'}</span>
            {isOut(c) && <Tick change={c} said={c.old} onCheck={onCheck} />}</p>
          {body}
        </div>
      );
    }
    if (!block) return null;
    if (!c || c.status === 'old') {
      const id = block.ids.length === 1 && block.ids[0];
      const words = <Words text={block.text} runs={block.runs} head={labelEnd(block, block.text)} />;
      return (
        <>
          <p className={blockClass(block)} data-change={c?.id}>
            {id ? <span {...pressable(() => onEdit(id))} data-line={id} aria-label={`Edit: ${block.text}`} className="cursor-text rounded-sm hover:bg-neutral-100">{words}</span> : words}
          </p>
          {body}
        </>
      );
    }
    const text = lineOf(c);
    const checked = isChecked(c);
    return (
      <>
        {/* A press on a changed line opens nothing: Edit is under it. */}
        <p data-change={c.id} data-line={lineId} tabIndex={-1} className={cn('outline-none', blockClass(block))}>
          <span><Words text={text} runs={block.runs} head={labelEnd(block, text)} marked={checked ? [] : wordDiff(c.old, text).added} /></span>
          {!openAsk(c) && <Tick change={c} said={text} onCheck={onCheck} />}
          {!checked && <KindTag kind={kindOf(c)} />}
        </p>
        {body}
      </>
    );
  };
  /** Tinted until it is checked. */
  const live = ({ change: c }: Row) => !!c && c.status === 'new' && !quiet(c) && !isChecked(c);

  return (
    <div {...(!compact && { role: 'table', 'aria-label': 'Side-by-side' })}
      className="paper mx-auto w-full max-w-[1240px] border bg-white pb-8 font-[Carlito,Calibri,sans-serif] text-sm leading-snug text-black wrap-anywhere compact:pb-3.5 compact:text-[0.9375rem]">
      {!compact && (
        <div role="row" className="sticky top-0 z-10 grid grid-cols-2 border-b bg-white font-sans font-semibold">
          {heads.map((h, n) => <div key={n} role="columnheader" className={cn('min-w-0 px-7 py-3', n === 0 && 'border-r')}>{h}</div>)}
        </div>
      )}
      {rows.map((r) => {
        const right = rightOf(r);
        if (compact) return right && <div key={r.key} className={cn(CELL, live(r) && 'bg-[#eef8f1]')}>{right}</div>;
        return (
          <div key={r.key} role="row" className="grid grid-cols-2">
            <div role="cell" className={cn(CELL, 'border-r', live(r) && r.left && 'bg-[#fbeceb]')}>{leftOf(r)}</div>
            <div role="cell" className={cn(CELL, live(r) && 'bg-[#eef8f1]')}>{right}</div>
          </div>
        );
      })}
    </div>
  );
}
