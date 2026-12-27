import { useRef, useState, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import type { JudgedOption } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { focusLost } from '@/lib/return-focus';
import { justOpened, tooSoon } from '@/lib/too-soon';
import type { SkillActions } from './actions';
import { afterPress, canHave, canTurnOff, LinkButton, rowOf, type Item } from './parts';

const RESULT = (i: Item) => (i.result === 'missing' ? 'Missing' : i.result === 'match' ? 'You have it' : i.importance === 'core' ? 'Close, not enough for a key skill' : 'Close, counts half');
const behind = (o: JudgedOption) => (o.year ? `Used ${o.year}` : o.by ? 'On your resume, no year' : (o.evidence || 'On your resume').slice(0, 90));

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

/** The box of one requirement, beside what opened it (`children`). `status`: none on a limit's box. */
export function SkillBox({ box, name, item, options, actions, onSettings, children }: {
  box: ReturnType<typeof useBox>; name: string; item?: Item; options: JudgedOption[]; actions: SkillActions; onSettings?: () => void; children: ReactNode;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  // Set by a press that changes a skill: focus then goes where a second Enter changes nothing, not back to the button that opened the box.
  const after = useRef<HTMLElement | null>(null);
  const press = (e: { detail: number }, on: () => void) => {
    after.current = box.opener.current && afterPress(box.opener.current);
    box.close();
    on();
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
            {options.map((o, n) => {
              const got = o.match !== 'no' && box.mode === 'why';
              const by = o.by ?? o.skill;
              return (
                <li key={n} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5">
                  <span className="min-w-28 flex-1 wrap-anywhere">
                    {box.mode === 'add' ? o.skill : <>{got ? by : o.skill}<span className="block text-xs text-muted-foreground">{got ? behind(o) : 'Not on your resume'}</span></>}
                  </span>
                  {got
                    ? canTurnOff(o) && <Button ref={justOpened} variant="outline" className="h-auto min-h-8 max-w-full shrink whitespace-normal wrap-anywhere compact:min-h-11" onClick={(e) => press(e, () => actions.off(name, by, o.by !== null, e))}>Turn off {by}</Button>
                    : canHave(o) && <Button ref={justOpened} variant="outline" className="h-8 compact:h-11" aria-label={`I have ${o.skill}`} onClick={(e) => press(e, () => actions.have(name, o, e))}>I have this</Button>}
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
