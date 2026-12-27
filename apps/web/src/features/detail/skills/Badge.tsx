import { Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SkillActions } from './actions';
import { afterPress, canHave, canTurnOff, haveOption, KeyIcon, StateIcon, type Item } from './parts';
import { SkillBox, useBox } from './SkillBox';

/** The list skills the requirement was met through, by any of its options: name, and whether it is on your list. */
const mine = (i: Item) => [...new Map(i.options.filter((o) => o.match !== 'no' && canTurnOff(o)).map((o) => [o.by ?? o.skill, o.by !== null]))];
export const bestOf = (i: Item) => i.options.find((o) => o.match === 'yes') ?? i.options.find((o) => o.match === 'close') ?? i.options[0];

const FILL = {
  missing: 'border-border bg-card',
  close: 'border-mid/35 bg-close-soft',
  match: 'border-hi/30 bg-hi-soft',
} as const;
// On a phone the badge is 36 px high and takes a press over 44.
const PART = 'relative flex items-center outline-none hover:bg-foreground/7 focus-visible:z-10 focus-visible:ring-[3px] focus-visible:ring-ring/50 compact:before:absolute compact:before:inset-x-0 compact:before:-inset-y-[5px]';
// In px: a button that grew with the text would leave the name a letter a line.
const SIGN = cn(PART, 'w-[32px] shrink-0 justify-center border-l border-inherit last:rounded-r-[7px] compact:w-[44px]');

export function SkillBadge({ item, actions, onSettings }: { item: Item; actions: SkillActions; onSettings?: () => void }) {
  const box = useBox();
  const behind = mine(item);
  const year = item.result === 'missing' ? null : bestOf(item).year;
  const off = behind.length === 1 ? `Turn off ${behind[0][0]}` : `Turn off a skill for ${item.name}`;
  const plus = item.result !== 'match' && item.options.some(canHave);
  // The row stays while its buttons change: focus goes to its name, so a second Enter opens the box and changes nothing.
  const stay = (button: HTMLElement) => afterPress(button)?.focus({ preventScroll: true });
  return (
    <SkillBox box={box} name={item.name} item={item} options={item.options} actions={actions} onSettings={onSettings}>
      <li data-item={item.name} data-result={item.result} tabIndex={-1} className={cn('flex min-h-8 max-w-full rounded-lg border outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring compact:min-h-9', FILL[item.result])}>
        <button type="button" aria-haspopup="dialog" aria-expanded={box.mode === 'why'} className={cn(PART, 'min-w-0 flex-1 gap-[6px] rounded-l-[7px] py-1 pr-[10px] pl-[8px] text-left')}
          onClick={(e) => { if (!actions.held(item.name, e)) box.open('why', e); }}>
          <StateIcon result={item.result} />
          <KeyIcon item={item} />
          <span className="min-w-0 tabular-nums wrap-anywhere">
            {item.name}{!!year && <> <span className={item.result === 'missing' ? 'text-muted-foreground' : 'text-foreground/70'}>{year}</span></>}
          </span>
        </button>
        {plus && (
          <button type="button" title="I have this" aria-label={`I have ${item.name}`} className={cn(SIGN, 'text-hi')} onClick={(e) => {
            const option = haveOption(item.options);
            if (!option) { if (!actions.held(item.name, e)) box.open('add', e); return; }
            stay(e.currentTarget);
            actions.have(item.name, option, e);
          }}><Plus aria-hidden className="size-[16px] stroke-[3.5]" /></button>
        )}
        {behind.length > 0 && (
          <button type="button" title={off} aria-label={off} className={cn(SIGN, 'text-lo')} onClick={(e) => {
            if (behind.length > 1) { if (!actions.held(item.name, e)) box.open('why', e); return; }
            stay(e.currentTarget);
            actions.off(item.name, ...behind[0], e);
          }}><X aria-hidden className="size-[14px] stroke-[2.5]" /></button>
        )}
      </li>
    </SkillBox>
  );
}
