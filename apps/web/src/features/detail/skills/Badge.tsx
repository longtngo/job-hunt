import { Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SkillActions } from './actions';
import { afterPress, canHave, canTurnOff, haveOption, KeyIcon, skillRow, StateIcon, type Item } from './parts';
import { SkillBox, useBox } from './SkillBox';

/** The list skills the requirement was met through, by any of its options: name, and whether it is on your list. */
const mine = (i: Item) => [...new Map(i.options.filter((o) => o.match !== 'no' && canTurnOff(o)).map((o) => [o.by ?? o.skill, o.by !== null]))];
export const bestOf = (i: Item) => i.options.find((o) => o.match === 'yes') ?? i.options.find((o) => o.match === 'close') ?? i.options[0];

export const FILL = {
  missing: 'border-border bg-card',
  close: 'border-mid/35 bg-close-soft',
  match: 'border-hi/30 bg-hi-soft',
} as const;
// On a phone the badge is 36 px high and takes a press over 44.
const PART = 'relative flex items-center outline-none hover:bg-foreground/7 focus-visible:z-10 focus-visible:ring-[3px] focus-visible:ring-ring/50 compact:before:absolute compact:before:inset-x-0 compact:before:-inset-y-[5px]';
// In px: a button that grew with the text would leave the name a letter a line.
export const SIGN = cn(PART, 'w-[32px] shrink-0 justify-center border-l border-inherit last:rounded-r-[7px] compact:w-[44px]');

export const SHELL = 'flex min-h-8 max-w-full rounded-lg border outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring compact:min-h-9';
export const NAME = cn(PART, 'min-w-0 flex-1 gap-[6px] rounded-l-[7px] py-1 pr-[10px] pl-[8px] text-left');
type Sign = Pick<React.ComponentProps<'button'>, 'onClick'> & { label: string };
export const Have = ({ label, onClick }: Sign) => <button type="button" title="I have this" aria-label={label} className={cn(SIGN, 'text-hi')} onClick={onClick}><Plus aria-hidden className="size-[16px] stroke-[3.5]" /></button>;
export const Off = ({ label, title = label, onClick }: Sign & { title?: string }) => <button type="button" title={title} aria-label={label} className={cn(SIGN, 'text-lo')} onClick={onClick}><X aria-hidden className="size-[14px] stroke-[2.5]" /></button>;
// The row stays while its buttons change: focus goes to its name, so a second Enter opens the box and changes nothing.
export const stay = (button: HTMLElement) => afterPress(button)?.focus({ preventScroll: true });
const RESULT = { yes: 'match', close: 'close', no: 'missing' } as const;

/** A requirement met by one of several skills: a badge for each, so the ones you lack show too. */
export function SkillGroup({ item, actions, onSettings }: { item: Item; actions: SkillActions; onSettings?: () => void }) {
  const box = useBox();
  return (
    <SkillBox box={box} name={item.name} item={item} options={item.options} own actions={actions} onSettings={onSettings}>
      <li data-item={item.name} data-result={item.result} tabIndex={-1} className="w-full rounded-lg border px-2 pt-1 pb-2 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
        <p className="flex min-h-7 items-center gap-[6px]">
          <StateIcon result={item.result} />
          <KeyIcon item={item} />
          <span className="min-w-0 wrap-anywhere">{item.name} <span className="text-xs text-muted-foreground">any one is enough</span></span>
        </p>
        <ul aria-label={item.name} className="flex flex-wrap gap-2">
          {item.options.map((o, n) => {
            const result = RESULT[o.match];
            // Each skill is a row of its own to the actions, so one pressed does not hold the next.
            const row = skillRow(item.name, o.skill);
            const by = o.by ?? o.skill;
            return (
              <li key={n} data-item={row} data-result={result} tabIndex={-1} className={cn(SHELL, FILL[result])}>
                <button type="button" aria-haspopup="dialog" aria-expanded={box.mode === 'why'} className={NAME} onClick={(e) => { if (!actions.held(row, e)) box.open('why', e); }}>
                  <StateIcon result={result} />
                  <span className="min-w-0 tabular-nums wrap-anywhere">{o.skill}{o.match === 'yes' && !!o.year && <> <span className="text-foreground/70">{o.year}</span></>}</span>
                </button>
                {o.match === 'yes'
                  ? canTurnOff(o) && <Off label={`Turn off ${by}`} onClick={(e) => { stay(e.currentTarget); actions.off(row, by, o.by !== null, e); }} />
                  : canHave(o) && <Have label={`I have ${o.skill}`} onClick={(e) => { stay(e.currentTarget); actions.have(row, o, e); }} />}
              </li>
            );
          })}
        </ul>
      </li>
    </SkillBox>
  );
}

export function SkillBadge({ item, actions, onSettings }: { item: Item; actions: SkillActions; onSettings?: () => void }) {
  const box = useBox();
  const behind = mine(item);
  const year = item.result === 'missing' ? null : bestOf(item).year;
  const off = behind.length === 1 ? `Turn off ${behind[0][0]}` : `Turn off a skill for ${item.name}`;
  const plus = item.result !== 'match' && item.options.some(canHave);
  return (
    <SkillBox box={box} name={item.name} item={item} options={item.options} actions={actions} onSettings={onSettings}>
      <li data-item={item.name} data-result={item.result} tabIndex={-1} className={cn(SHELL, FILL[item.result])}>
        <button type="button" aria-haspopup="dialog" aria-expanded={box.mode === 'why'} className={NAME}
          onClick={(e) => { if (!actions.held(item.name, e)) box.open('why', e); }}>
          <StateIcon result={item.result} />
          <KeyIcon item={item} />
          <span className="min-w-0 tabular-nums wrap-anywhere">
            {item.name}{!!year && <> <span className={item.result === 'missing' ? 'text-muted-foreground' : 'text-foreground/70'}>{year}</span></>}
          </span>
        </button>
        {plus && (
          <Have label={`I have ${item.name}`} onClick={(e) => {
            const option = haveOption(item.options);
            if (!option) { if (!actions.held(item.name, e)) box.open('add', e); return; }
            stay(e.currentTarget);
            actions.have(item.name, option, e);
          }} />
        )}
        {behind.length > 0 && (
          <Off label={off} onClick={(e) => {
            if (behind.length > 1) { if (!actions.held(item.name, e)) box.open('why', e); return; }
            stay(e.currentTarget);
            actions.off(item.name, ...behind[0], e);
          }} />
        )}
      </li>
    </SkillBox>
  );
}
