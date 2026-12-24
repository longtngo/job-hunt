import { HOST } from '@/lib/return-focus';

/** The first of `sels` in the job on screen, else its heading: where focus goes when a message or a box closes. Null with no job open.
 * `sels`: only the button a box was opened from. Focus the app moves by itself never lands on a control that acts. */
export function jobControl(...sels: string[]): HTMLElement | null {
  const view = document.querySelector('[data-job-view]');
  for (const sel of [...sels, '[data-job-title]']) { const e = view?.querySelector<HTMLElement>(sel); if (e) return e; }
  return null;
}
/** Where focus is held when a pressed message goes: the box around the job. */
export const jobPanel = () => [document.querySelector('[data-job-view]')?.closest(HOST) ?? null];
