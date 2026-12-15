import { onApiListening } from './listening';

const make = (fatal: 'update-installed' | null) => {
  const calls: string[] = [];
  const on = onApiListening({
    fatal: () => fatal,
    setToken: (t) => calls.push(`token ${t}`),
    log: () => undefined,
    loadApp: () => calls.push('load'),
    refresh: () => calls.push('refresh'),
  });
  return { on, calls };
};

describe('onApiListening', () => {
  it('no fatal: keeps the token, loads the app, refreshes', () => {
    const { on, calls } = make(null);
    on({ port: 4800, token: 'abc' });
    expect(calls).toEqual(['token abc', 'load', 'refresh']);
  });
  it('a fatal is set: the token and refresh still happen, the fatal screen is not replaced', () => {
    const { on, calls } = make('update-installed');
    on({ port: 4800, token: 'abc' });
    expect(calls).toEqual(['token abc', 'refresh']);
  });
});
