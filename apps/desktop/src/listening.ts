import type { ApiFatalKind } from './api-process';

/**
 * The API said it is listening: remember its token and poll health, and show the app unless a fatal screen is up
 * (an update was installed over this shell while the API was starting: the window must keep saying so).
 */
export function onApiListening(d: {
  fatal: () => ApiFatalKind | null;
  setToken: (t: string) => void;
  log: (l: string) => void;
  loadApp: () => void;
  refresh: () => void;
}): (e: { port: number; token: string }) => void {
  return ({ port, token }) => {
    d.setToken(token);
    d.log(`api listening on ${port}`);
    if (d.fatal() === null) d.loadApp();
    else d.log(`not loading the app: fatal ${d.fatal()}`);
    d.refresh();
  };
}
