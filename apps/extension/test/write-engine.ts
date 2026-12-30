// Shared by src/fill/write-engine.spec.ts and write-undo.spec.ts: the engine over the real writer, and its helpers.
import type { Field } from '@jh/shared/form-scan';
import type { FillItem } from '@jh/shared';
import { ghPage, rsBox } from './fixtures/forms/api-fixtures';
import { beforeEach, expect, vi } from 'vitest';
import { gave, gestureSince, locate, readBack, readFields, restore, touched, writeField } from '../src/fill/write';
import { idle, listOptions } from '../src/fill/dropdown';
import { held } from '../src/content/submit-guard';
import { createEngine } from '../src/fill/engine';
import { press, $, target, NAME_EMAIL, mouse, load } from './write-jsdom';

export const REQ = '<label>Full name<input name="name" required></label><label>Email<input type="email" name="email" required></label>';
export const VALUES: Record<string, string> = { 'Full name': 'Ann Lee', Email: 'a@b.co', Country: 'Canada', City: 'Oslo', Colour: 'Red' };
export const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
export const name = () => $<HTMLInputElement>('input[name=name]');
export const leave = () => (document.activeElement as HTMLElement).blur();
export const shows = (label: string) => {
  const f = readFields().find((x) => x.label.startsWith(label));
  return f && (f.value || (Array.isArray(f.chosen) ? f.chosen : []).join());
};
export const boxes = (...labels: string[]) => load(ghPage(`${NAME_EMAIL}${labels.map((label, i) => rsBox({ id: `q${i}`, label, options: ['Canada', 'Oslo', 'Red'], clearable: true })).join('')}`));

export function real() {
  const asks: Field[][] = [];
  const app = { pending: false, polled: undefined as unknown, focusAt: 0 };
  let last = '';
  const answer = (fields: Field[]) =>
    fields.map((f): FillItem => {
      const value = Object.entries(VALUES).find(([k]) => f.label.startsWith(k))?.[1] ?? '';
      return { id: f.id, required: true, state: 'fill', value, from: 'ai', ...(f.options.includes(value) && { option: f.options.indexOf(value) }) };
    });
  const engine = createEngine({
    readFields, listOptions, writeField, readBack, touched, gave, gestureSince, restore, idle, locate, held,
    element: (id) => document.querySelector(`[data-jh-f="${id}"]`) ?? undefined,
    ask: async (fields) => {
      asks.push(fields);
      if (app.focusAt === asks.length) name().focus();
      const items = app.pending ? fields.map((f) => ({ id: f.id, required: true, state: 'pending' as const, essay: false })) : answer(fields);
      return { ok: true, reply: { id: `r${asks.length}`, job: null, items } };
    },
    poll: async () => app.polled as never,
    stop: () => undefined,
    report: (r) => void (last = r['name'] as string),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    clock: () => Date.now(),
    page: () => 'p1',
  });
  const states = () => Object.fromEntries(engine.entries().map((e) => [e.label.replace('*', ''), e.state]));
  return { engine, app, asks, answer, states, last: () => last };
}

export const COLOURS = ['Country', 'City', 'Colour'];
export const filled = async () => {
  boxes(...COLOURS);
  const w = real();
  void w.engine.start();
  await run(15_000);
  expect(COLOURS.map(shows)).toEqual(['Canada', 'Oslo', 'Red']);
  return w;
};
/** The person picks `option` in a box by hand: opens it, clicks. */
export const pick = async (label: string, option: string) => {
  const el = target(label).el;
  press();
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await run(0);
  const chosen = [...document.querySelectorAll('[role=option]')].filter((o) => o.textContent === option).pop() as HTMLElement;
  mouse(chosen);
  chosen.click();
  await run(0);
};

/** The page takes our first name out as it hears it, and shows it again 1.8 s later. Stop, then Try again. */
export async function shownLate() {
  load(`<form>${REQ}</form>`);
  name().addEventListener('change', () => {
    name().value = '';
    setTimeout(() => (name().value = 'Ann Lee'), 1_800);
  }, { once: true });
  const w = real();
  void w.engine.start();
  await run(50);
  w.engine.stop();
  await run(500);
  return w;
}


/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeEach(() => void vi.useFakeTimers());
}
