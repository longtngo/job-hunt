import { join } from 'node:path';

const APP_NAME = 'job-hunt';

interface NameableApp {
  setName(name: string): void;
  getPath(k: 'appData'): string;
  setPath(k: 'userData', v: string): void;
  commandLine: { hasSwitch(s: string): boolean };
}

/**
 * Packaged, Electron names the app after package.json's name (@jh/desktop); unpackaged (dev, smoke) it is "Electron". Either way
 * userData would land somewhere other than <appData>/job-hunt, and moving it after release orphans friends' data. Call before
 * anything reads a path. An explicit --user-data-dir (smoke, tests) wins.
 */
export function pinAppName(app: NameableApp): void {
  app.setName(APP_NAME);
  if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), APP_NAME));
}
