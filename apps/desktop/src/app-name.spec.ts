import { describe, expect, it } from 'vitest';
import { pinAppName } from './app-name';

function fakeApp(userDataSwitch: boolean) {
  const calls: string[][] = [];
  return {
    calls,
    app: {
      setName: (n: string) => calls.push(['name', n]),
      getPath: (k: string) => (k === 'appData' ? '/home/u/.config' : ''),
      setPath: (k: string, v: string) => calls.push(['path', k, v]),
      commandLine: { hasSwitch: (s: string) => userDataSwitch && s === 'user-data-dir' },
    },
  };
}

describe('pinAppName', () => {
  it('names the app job-hunt and puts userData at <appData>/job-hunt', () => {
    const { app, calls } = fakeApp(false);
    pinAppName(app);
    expect(calls).toEqual([['name', 'job-hunt'], ['path', 'userData', '/home/u/.config/job-hunt']]);
  });

  it('leaves userData alone when --user-data-dir was given (smoke, tests)', () => {
    const { app, calls } = fakeApp(true);
    pinAppName(app);
    expect(calls).toEqual([['name', 'job-hunt']]);
  });
});
