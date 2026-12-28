import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, ImageOff, TriangleAlert } from 'lucide-react';
import type { Token, Tokens } from 'marked';
import { useCopy } from '@/lib/use-copy';
import { cn } from '@/lib/utils';
import { blank, chomp, clean, closed, draftOf, hrefOf, isCode, isDraft, lex, linkOf, MAX_DEPTH, numberOf, shownHref, words } from './markdown-parse';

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

/** How the whole message is drawn: `tail` is the last unspaced run of an arriving one (an address in it may not be finished).
 * It is passed only to what may reach the end of the text, so finished text never changes. */
type Ctx = { live: boolean; drafts: boolean; tail: string };
const done = (ctx: Ctx): Ctx => ({ ...ctx, tail: '' });

/** An address after its link: the site, then the path, cut short past 44 characters. */
function Address({ host, rest, warn }: { host: string; rest: string; warn: 'goes' | 'data' | null }) {
  const [open, setOpen] = useState(false);
  const more = host.length + rest.length > 44 ? rest.length - 12 : 0;
  return (
    <span data-address data-warn={warn ?? undefined} className={cn(warn ? 'text-mid' : 'text-muted-foreground')}>
      {warn && <><TriangleAlert aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />{warn === 'goes' ? 'goes to ' : 'sends data to '}</>}
      <bdi dir="ltr"><span className="text-foreground">{host}</span>{more > 0 && !open ? rest.slice(0, 12) : rest}</bdi>
      {more > 0 && <button type="button" aria-expanded={open} className="ml-1 rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-primary pointer-coarse:min-h-11" onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show ${more} more characters`}</button>}
    </span>
  );
}

// An allowlist: a token of any other kind shows its source text.
function inline(tokens: Token[], ctx: Ctx, inLink = false, d = 0): ReactNode {
  const spaced = tokens.map((t) => /\s/.test(t.raw)).lastIndexOf(true); // tokens before it are followed by a space
  return tokens.map((t, i) => {
    if (d > MAX_DEPTH) return <Grow key={i} text={t.raw} />;
    const here = i < spaced ? done(ctx) : ctx;
    const inner = (x: Token[] = []) => inline(x, here, inLink, d + 1);
    switch (t.type) {
      case 'text': return t.tokens ? <span key={i}>{inner(t.tokens)}</span> : <Grow key={i} text={t.raw} />;
      case 'escape': return <Grow key={i} text={t.text} />;
      case 'strong': return <strong key={i} className="font-semibold">{inner(t.tokens)}</strong>;
      case 'em': return <em key={i}>{inner(t.tokens)}</em>;
      case 'del': return <del key={i}>{inner(t.tokens)}</del>;
      case 'codespan': return <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]"><Grow text={t.text} /></code>;
      // A link's label stays on one line (with whitespace-normal there): a break ends a bidi paragraph.
      case 'br': return inLink ? ' ' : <br key={i} />;
      case 'link': {
        const link = t as Tokens.Link & { autolink?: boolean };
        // Inside a link there is no second one; a title would be lost.
        if (inLink || link.title) return <Grow key={i} text={t.raw} />;
        // Arriving: a bare address at the very end may be half of itself.
        if (link.autolink && !t.raw.startsWith('<') && here.tail.includes(t.raw)) return <Grow key={i} text={t.raw} />;
        const label = words(link.tokens, true);
        const l = linkOf(hrefOf(link), label);
        if (!l) return <Grow key={i} text={t.raw} />;
        // One left-to-right unit: right-to-left text around two links cannot put one's address beside the other.
        return (
          <bdi dir="ltr" key={i}>
            <a href={l.href} title={l.href} target="_blank" rel="noopener noreferrer" className="rounded text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-primary">
              <bdi className="whitespace-normal">{blank(label) ? l.href : inline(link.tokens, here, true, d + 1)}</bdi>
            </a>
            {!l.bare && <> <Address host={l.host} rest={l.rest} warn={l.warn} /></>}
          </bdi>
        );
      }
      case 'image': {
        if (t.title) return <Grow key={i} text={t.raw} />;
        if (inLink) return <Grow key={i} text={t.text} />;
        return <bdi dir="ltr" key={i} className="whitespace-normal text-muted-foreground"><ImageOff aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />Image not loaded: <bdi>{t.text || 'no name'}</bdi> · <bdi dir="ltr">{shownHref(t.href)}</bdi></bdi>;
      }
      default: return <Grow key={i} text={t.raw} />;
    }
  });
}

function DraftCard({ text, open }: { text: string; open: boolean }) {
  const { state, copy } = useCopy();
  const Icon = state === 'copied' ? Check : Copy;
  return (
    // overflow-clip, not hidden: the header must stick to the messages pane, not to this box.
    <section className="overflow-clip rounded-lg border">
      {/* The top offset cancels the pane's top padding (p-4, 4px on short windows). */}
      <div className="sticky -top-4 z-10 flex min-h-9 flex-wrap items-center gap-2 bg-accent py-1 pr-1 pl-3 [@media(height<480px)]:-top-[4px]">
        <b className="mr-auto font-semibold">Draft answer</b>
        <span role="status" className={cn('text-xs', state === 'failed' ? 'text-mid' : 'sr-only')}>{state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : ''}</span>
        <button type="button" aria-label="Copy draft" title="Copy draft" aria-disabled={open || undefined} onClick={() => { if (!open) void copy(text); }} className="grid size-7 place-items-center rounded hover:bg-card focus-visible:outline-2 focus-visible:outline-primary aria-disabled:opacity-50 pointer-coarse:size-11">
          <Icon className="size-4" />
        </button>
      </div>
      <div data-draft className="px-3 py-2 whitespace-pre-wrap"><Grow text={text} /></div>
    </section>
  );
}

/** A list item's blocks as they stay when a blank line loosens the list: a checkbox inside its text, where marked puts it in a loose item. */
function itemBlocks(tokens: Token[]): Token[] {
  const [box, text, ...rest] = tokens;
  if (box?.type === 'checkbox' && text?.type === 'text') return [{ ...text, tokens: [box, ...((text as Tokens.Text).tokens ?? [text])] } as Tokens.Text, ...rest];
  return tokens;
}

function blocks(tokens: Token[], all: Ctx, d = 0): ReactNode {
  return tokens.map((t, i) => {
    const ctx = i < tokens.length - 1 ? done(all) : all;
    const typed = () => <p key={i} className="whitespace-pre-wrap"><Grow text={chomp(t.raw)} /></p>;
    if (d > MAX_DEPTH) return typed();
    switch (t.type) {
      case 'space': return null;
      case 'paragraph': return <p key={i} className="whitespace-pre-wrap">{inline(t.tokens ?? [], ctx)}</p>;
      case 'heading': return <p key={i} className="font-semibold">{inline(t.tokens ?? [], ctx)}</p>;
      // A tight list item's text: the same elements as a loose item's paragraph, so a blank line that loosens a list remounts nothing.
      case 'text': return <p key={i} className="whitespace-pre-wrap">{inline(t.tokens ?? [t], ctx)}</p>;
      case 'code':
        if (ctx.drafts && isDraft(t)) return <DraftCard key={i} text={draftOf(t as Tokens.Code)} open={ctx.live && !closed(t as Tokens.Code)} />;
        if (!isDraft(t) && !isCode(t)) return typed();
        return <pre key={i} role="region" aria-label="Code" tabIndex={0} className="overflow-x-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[13px] focus-visible:outline-2 focus-visible:outline-primary"><Grow text={t.text} /></pre>;
      // No card inside a quote: it is not the AI's own draft.
      case 'blockquote': return <blockquote key={i} className="grid grid-cols-[minmax(0,1fr)] gap-2 border-l-2 pl-3 text-muted-foreground">{blocks(t.tokens ?? [], { ...ctx, drafts: false }, d + 1)}</blockquote>;
      case 'hr': return <hr key={i} />;
      case 'list': {
        const list = t as Tokens.List;
        const List = list.ordered ? 'ol' : 'ul';
        // pl-5 holds two digits; a longer number ("2024. I joined") would be cut off.
        const digits = list.ordered ? Math.max(...list.items.map((item) => String(Number(numberOf(item)?.[1])).length)) : 0;
        return (
          <List key={i} className={cn('pl-5', list.ordered ? 'list-decimal' : 'list-disc')} style={digits > 2 ? { paddingLeft: `${digits + 2}ch` } : undefined}>
            {list.items.map((item, n) => <li key={n} value={list.ordered ? Number(numberOf(item)?.[1]) : undefined}>{blocks(itemBlocks(item.tokens), n < list.items.length - 1 ? done(ctx) : ctx, d + 1)}</li>)}
          </List>
        );
      }
      case 'table': {
        const table = t as Tokens.Table;
        // The header is finished: its delimiter line follows. The whole last row may not be: one still arriving is padded with empty cells.
        // In the last row, only the last cell with anything in it may still be arriving.
        const end = table.rows.at(-1)?.map((c) => !!c.text).lastIndexOf(true);
        return (
          <div key={i} role="region" aria-label="Table" tabIndex={0} className="max-h-[min(440px,60dvh)] overflow-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-primary">
            <table className="min-w-full border-collapse text-left [overflow-wrap:break-word]">
              <thead><tr>{table.header.map((c, k) => <th key={k} className="sticky top-0 bg-muted px-2.5 py-1.5 align-top font-semibold whitespace-nowrap">{inline(c.tokens, done(ctx))}</th>)}</tr></thead>
              <tbody>{table.rows.map((row, j) => <tr key={j} className="border-t">{row.map((c, k) => <td key={k} className="min-w-[104px] px-2.5 py-1.5 align-top">{inline(c.tokens, j === table.rows.length - 1 && k === end ? ctx : done(ctx))}</td>)}</tr>)}</tbody>
            </table>
          </div>
        );
      }
      default: return typed();
    }
  });
}

/** A message's Markdown as our own elements: no HTML string, no image, only http(s) links. `live`: still arriving.
 * `drafts`: ```answer blocks are cards with their own copy. */
export function Markdown({ text, live = false, drafts = false }: { text: string; live?: boolean; drafts?: boolean }) {
  const tokens = useMemo(() => lex(text), [text]);
  return <div className="grid grid-cols-[minmax(0,1fr)] gap-2">{blocks(tokens, { live, drafts, tail: live ? clean(text).split(/\s/).at(-1)! : '' })}</div>;
}
