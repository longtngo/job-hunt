import { useRef, useState, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import { closeCounts, haveAndLack, skillKey, type JudgedOption } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { focusLost } from '@/lib/return-focus';
import { justOpened, tooSoon } from '@/lib/too-soon';
import type { SkillActions } from './actions';
import { afterPress, canHave, canTurnOff, LinkButton, rowOf, skillRow, type Item } from './parts';

const RESULT = (i: Item) => {
  if (i.result === 'match') return i.options.length > 1 ? `You have ${haveAndLack(i).have.length} of ${i.options.length}. One is enough.` : 'You have it';
  return i.result === 'missing' ? 'Missing' : closeCounts(i) ? 'Close, counts half' : 'Close, not enough for a key skill';
};
const behind = (o: JudgedOption) => (o.year ? `Used ${o.year}` : o.by ? 'On your resume, no year' : (o.evidence || 'On your resume').slice(0, 90));
/** Of several skills each goes by the post's name, with yours behind it. */
const standing = (o: JudgedOption) => {
  if (o.match === 'no') return o.off !== undefined ? 'Turned off' : 'Not on your resume';
  const other = o.by !== null && skillKey(o.by) !== skillKey(o.skill);
  const lower = behind(o).replace(/^(Used|On)/, (w) => w.toLowerCase());
  if (o.match === 'close') return `Close: ${other ? o.by : lower}`;
  return other ? `${o.by}, ${lower}` : behind(o);
};

export type BoxMode = 'why' | 'add';
/** Which box is open: the pressed name shows what stands behind it, a + with a choice asks which one. */
export function useBox() {
  const [mode, setMode] = useState<BoxMode | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openedAt = useRef(0);
  return {
    mode, opener,
    /** A second press shuts the box, but not as the second tap of the one that opened it. */
    open: (m: BoxMode, e: { detail: number; currentTarget: HTMLElement }) => {
      opener.current = e.currentTarget;
      if (mode !== m) { openedAt.current = Date.now(); setMode(m); } else if (!tooSoon(e, openedAt.current)) setMode(null);
    },
    close: () => setMode(null),
  };
}

/** The box of one requirement, beside what opened it (`children`). `own`: each option has a row of its own there. */
export function SkillBox({ box, name, item, options, own, actions, onSettings, children }: {
  box: ReturnType<typeof useBox>; name: string; item?: Item; options: JudgedOption[]; own?: boolean; actions: SkillActions; onSettings?: () => void; children: ReactNode;
}) {
  const several = options.length > 1;
  const { have, lack } = haveAndLack({ options });
  const title = useRef<HTMLHeadingElement>(null);
  // Set by a press that changes a skill: focus then goes where a second Enter changes nothing, not back to the button that opened the box.
  const after = useRef<HTMLElement | null>(null);
  const press = (e: { detail: number }, o: JudgedOption, on: (row: string) => void) => {
    const row = several ? skillRow(name, o.skill) : name; // so a slow save of one holds no other
    const from = own ? rowOf(row)?.querySelector('button') : box.opener.current;
    after.current = from ? afterPress(from) : null;
    box.close();
    on(row);
    actions.closed(e);
  };
  return (
    <Popover open={box.mode !== null} onOpenChange={(open) => { if (!open) box.close(); }}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      {box.mode !== null && (
        <PopoverContent
          aria-label={name} align="start"
          onOpenAutoFocus={(e) => { e.preventDefault(); title.current?.focus({ preventScroll: true }); }}
          // An outside press is heard after the button's own click: a + beside an open box would open the question and close it again.
          onInteractOutside={(e) => { if (box.opener.current?.contains(e.target as Node)) e.preventDefault(); }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const to = after.current;
            after.current = null;
            if (to) return to.focus({ preventScroll: true });
            const from = box.opener.current;
            // Only focus that went with the box comes back; its button may be gone, then its row takes it.
            if (from && focusLost(from)) (from.isConnected ? from : rowOf(name))?.focus({ preventScroll: true });
          }}
        >
          <Button variant="ghost" className="float-right -mt-1 -mr-1 size-8 compact:size-11" aria-label="Close" title="Close" onClick={(e) => { actions.closed(e); box.close(); }}><XIcon /></Button>
          <h4 ref={title} tabIndex={-1} className="font-semibold wrap-anywhere outline-none">{name}</h4>
          {item && <p className="text-xs text-muted-foreground">{RESULT(item)}</p>}
          <ul className="mt-1 clear-both divide-y">
            {[...have, ...lack].map((o, n) => {
              const got = o.match !== 'no' && box.mode === 'why';
              const by = o.by ?? o.skill;
              // A group you have a skill of offers the ones you lack; where only close ones stand, each can be turned off too.
              const add = canHave(o) && (!got || (several && o.match === 'close'));
              const off = got && canTurnOff(o) && !(o.match === 'close' && have.length > 0);
              return (
                <li key={n} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5">
                  <span className="min-w-28 flex-1 wrap-anywhere">
                    {box.mode === 'add' ? o.skill : <>{got && !several ? by : o.skill}<span className="block text-xs text-muted-foreground">{got && !several ? behind(o) : standing(o)}</span></>}
                  </span>
                  {add && <Button ref={justOpened} variant="outline" className="h-8 compact:h-11" aria-label={`I have ${o.skill}`} onClick={(e) => press(e, o, (row) => actions.have(row, o, e))}>I have this</Button>}
                  {off && <Button ref={justOpened} variant="outline" className="h-auto min-h-8 max-w-full shrink whitespace-normal wrap-anywhere compact:min-h-11" onClick={(e) => press(e, o, (row) => actions.off(row, by, o.by !== null, e))}>Turn off {by}</Button>}
                </li>
              );
            })}
          </ul>
          <p className="mt-1.5 text-xs text-muted-foreground">Applies to all jobs. {onSettings && <LinkButton ref={justOpened} className="text-xs compact:min-h-11" onClick={onSettings}>My skills</LinkButton>}</p>
        </PopoverContent>
      )}
    </Popover>
  );
}
