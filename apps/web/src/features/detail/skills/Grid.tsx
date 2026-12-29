import { closeCounts, haveAndLack } from '@jh/shared';
import type { SkillActions } from './actions';
import { bestOf } from './Badge';
import { canHave, haveOption, hidesSome, KeyIcon, listed, LinkButton, StateIcon, type Item } from './parts';
import { SkillBox, useBox } from './SkillBox';

// The last cell of a line takes no inset, so each cell says its own right padding.
const CELL = 'border-t py-2 align-middle wrap-anywhere';

function GridRow({ item, actions, onSettings }: { item: Item; actions: SkillActions; onSettings?: () => void }) {
  const box = useBox();
  const best = bestOf(item);
  const { have, lack } = haveAndLack(item);
  const names = (options: Item['options']) => listed(options.map((o) => o.skill));
  return (
    <SkillBox box={box} name={item.name} item={item} options={item.options} actions={actions} onSettings={onSettings}>
      <tr data-item={item.name} tabIndex={-1} className="outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid">
        <td className={`${CELL} w-6 pr-1`}><StateIcon result={item.result} className="flex" /></td>
        <td className={`${CELL} pr-2`}>
          <KeyIcon item={item} className="mr-1" />{item.name}
          {item.options.length > 1 && (
            <div className="text-xs text-muted-foreground">
              {hidesSome(item) ? <>{names(have)}. <b className="font-semibold text-foreground">You lack {names(lack)}</b></> : `Any of: ${item.options.map((o) => o.skill).join(', ')}`}
            </div>
          )}
        </td>
        <td className={`${CELL} pr-2`}>
          {item.result === 'missing' ? item.options.some(canHave) && (
            <LinkButton aria-label={`I have ${item.name}`} onClick={(e) => {
              const option = haveOption(item.options);
              if (!option) { if (!actions.held(item.name, e)) box.open('add', e); return; }
              e.currentTarget.closest('tr')?.focus({ preventScroll: true });
              actions.have(item.name, option, e);
            }}>I have this</LinkButton>
          ) : (
            <LinkButton aria-haspopup="dialog" aria-expanded={box.mode === 'why'} className="wrap-anywhere" onClick={(e) => { if (!actions.held(item.name, e)) box.open('why', e); }}>{best.by ?? 'On your resume'}</LinkButton>
          )}
          {item.result === 'close' && <div className="text-xs text-muted-foreground">{closeCounts(item) ? 'Counts half' : 'Not enough for a key skill'}</div>}
        </td>
        <td className={`${CELL} text-right whitespace-nowrap text-muted-foreground compact:hidden`}>{item.result === 'missing' ? '' : best.year}</td>
      </tr>
    </SkillBox>
  );
}

const HEAD = 'pb-1 text-left text-xs font-medium text-muted-foreground';
export const SkillGrid = ({ items, actions, onSettings }: { items: { key: string; item: Item }[]; actions: SkillActions; onSettings?: () => void }) => (
  <table className="w-full border-collapse">
    <thead>
      <tr>
        <th className={`${HEAD} pr-2`}><span className="sr-only">Result</span></th>
        <th className={`${HEAD} pr-2`}>Asked for</th>
        <th className={`${HEAD} pr-2`}>You have</th>
        <th className={`${HEAD} text-right compact:hidden`}>Used</th>
      </tr>
    </thead>
    <tbody>{items.map((x) => <GridRow key={x.key} item={x.item} actions={actions} onSettings={onSettings} />)}</tbody>
  </table>
);
