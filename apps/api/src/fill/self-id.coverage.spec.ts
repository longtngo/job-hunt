// The pre-merge metric: what the rules and the split into the two AI calls do with every fixture row, switch off against
// switch on. Prints the table (run with --silent=false).
import type { ApplyDetails } from '@jh/shared';
import { expect, it } from 'vitest';
import { selfIdTopic } from './resolve';
import { BASE, DON, I4, ON, planOf, ROWS, row } from './self-id.fixture';

const KINDS = ['filled', 'AI', 'asked', 'blank'] as const;
function kind(plan: string): (typeof KINDS)[number] {
  if (/^(fill|select|check|keep):/.test(plan)) return 'filled';
  if (plan === 'MAIN' || plan.startsWith('VOL:')) return 'AI';
  if (plan === 'ASK') return 'asked';
  if (plan === 'SKIP') return 'blank';
  throw new Error(`unknown plan ${plan}`);
}

it('coverage per self-ID shape: the switch asks fewer and fills nothing it must not', () => {
  const column = (d: ApplyDetails) => ROWS.map((_, i) => planOf(row(i), d));
  const cols = { off: column(BASE), on: column(ON), 'on-decline': column(DON) };
  const topics = ROWS.map((_, i) => selfIdTopic(row(i)) ?? 'other');
  const count = (plans: string[], k: string, topic?: string) =>
    plans.filter((p, i) => kind(p) === k && (!topic || topics[i] === topic))
      .length;
  const totals = (name: string, topic?: string) =>
    `${name.padEnd(12)} ${Object.entries(cols)
      .map(
        ([c, plans]) =>
          `${c} ${KINDS.map((k) => count(plans, k, topic)).join('/')}`,
      )
      .join(' | ')}`;
  console.log(
    [
      `i | label | ${Object.keys(cols).join(' | ')}`,
      ...ROWS.map(
        ([label], i) =>
          `${i} | ${label.slice(0, 60)} | ${Object.values(cols)
            .map((p) => kind(p[i]))
            .join(' | ')}`,
      ),
      '',
      `totals: ${KINDS.join('/')}`,
      totals('all'),
      ...[...new Set(topics)].map((t) => totals(t, t)),
    ].join('\n'),
  );

  expect.soft(count(cols.on, 'asked')).toBeLessThan(count(cols.off, 'asked'));
  expect
    .soft(count(cols.on, 'filled'))
    .toBeGreaterThanOrEqual(count(cols.off, 'filled'));
  // Row by row: the switch never stops filling what is filled without it, outside I4.
  expect
    .soft(
      cols.off.flatMap((p, i) =>
        kind(p) === 'filled' && kind(cols.on[i]) !== 'filled' && !I4.includes(i)
          ? [i]
          : [],
      ),
    )
    .toEqual([]);
  for (const plans of [cols.on, cols['on-decline']])
    expect
      .soft(
        I4.filter((i) => kind(plans[i]) === 'filled'),
      )
      .toEqual([]);
  expect
    .soft(
      cols.on.flatMap((p, i) =>
        p.startsWith('VOL:') && topics[i] === 'other' ? [i] : [],
      ),
    )
    .toEqual([]);
  expect
    .soft(
      cols['on-decline'].flatMap((p, i) => (p.startsWith('VOL:') ? [i] : [])),
    )
    .toEqual([]);
});
