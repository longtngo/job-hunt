import { ApiProcess } from './api-process';
import type { HealthShell } from './tray';

type Blocker = { start(type: 'prevent-app-suspension'): number; stop(id: number): void };

/**
 * Holds the OS "do not suspend" blocker only while the API reports work (`shell.busy`: the agent is actually working, not waiting on
 * the user). A failed poll keeps the last state; the API exiting or the app quitting is what releases it, and a late health answer
 * after either never takes it again.
 */
export function makePowerGate(blocker: Blocker): { apiStarted(): void; apiExited(): void; quit(): void; poll(health: HealthShell | null): void } {
  let id: number | null = null;
  let apiAlive = false;
  let quitting = false;
  const set = (busy: boolean) => {
    if (busy) id ??= blocker.start('prevent-app-suspension');
    else if (id !== null) {
      const held = id;
      id = null;
      blocker.stop(held);
    }
  };
  return {
    apiStarted: () => void (apiAlive = true),
    apiExited() {
      apiAlive = false;
      set(false);
    },
    quit() {
      quitting = true;
      set(false);
    },
    poll(health) {
      if (health && apiAlive && !quitting) set(health.busy === true);
    },
  };
}

/** The API child the shell runs, wired to the gate: every fork the process makes, automatic restarts included, re-arms it. */
export function createApi(opts: ConstructorParameters<typeof ApiProcess>[0], power: Pick<ReturnType<typeof makePowerGate>, 'apiStarted' | 'apiExited'>): ApiProcess {
  const api = new ApiProcess(opts);
  api.on('listening', () => power.apiStarted());
  api.on('exit', () => power.apiExited());
  return api;
}
