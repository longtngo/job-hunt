/** The first of `sels` in the job on screen, else its heading: where focus goes when a message or a box closes. Null with no job open. */
export function jobControl(...sels: string[]): HTMLElement | null {
  const view = document.querySelector('[data-job-view]');
  for (const sel of [...sels, '[data-job-title]']) { const e = view?.querySelector<HTMLElement>(sel); if (e) return e; }
  return null;
}
/** What the focus trap holds focus on when a pressed message goes: the panel around the job. */
export const jobPanel = () => [document.querySelector('[data-job-view]')?.closest('[role="dialog"]') ?? null];
