import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import { ApiProcess } from './api-process';
import { RestartPolicy } from './restart-policy';
import { createApi, makePowerGate } from './power';
import type { HealthShell } from './tray';

const fake = () => {
  const calls: string[] = [];
  let next = 7;
  const blocker = { start: (t: string) => (calls.push(`start ${t}`), next++), stop: (id: number) => void calls.push(`stop ${id}`) };
  const g = makePowerGate(blocker);
  g.apiStarted();
  return { calls, g };
};
const apply = { queued: 0, running: false, paused: false };
const busy = { apply, busy: true as const } as HealthShell;
const idle = { apply } as HealthShell;
const START = 'start prevent-app-suspension';

describe('makePowerGate', () => {
  it('idle -> busy starts once, busy -> busy does not start again', () => {
    const { calls, g } = fake();
    g.poll(idle);
    expect(calls).toEqual([]);
    g.poll(busy);
    g.poll(busy);
    expect(calls).toEqual([START]);
  });
  it('busy -> idle stops the blocker it started, once; busy again starts a new one', () => {
    const { calls, g } = fake();
    g.poll(busy);
    g.poll(idle);
    g.poll(idle);
    g.poll(busy);
    expect(calls).toEqual([START, 'stop 7', START]);
  });
  it('only shell.busy counts: a running or queued Apply slot without busy is idle', () => {
    const { calls, g } = fake();
    g.poll({ apply: { queued: 2, running: true, paused: false } } as HealthShell);
    expect(calls).toEqual([]);
  });
  it('a failed or timed-out poll (null) keeps the last state, held or not', () => {
    const { calls, g } = fake();
    g.poll(null);
    g.poll(busy);
    g.poll(null);
    g.poll(null);
    expect(calls).toEqual([START]);
    g.poll(idle);
    g.poll(null);
    expect(calls).toEqual([START, 'stop 7']);
  });
  it('an update-installed fatal raised on focus does not touch the gate: held until the API exits', () => {
    const { calls, g } = fake();
    g.poll(busy);
    g.poll(null); // the focus fatal refreshes; the poll may fail or still answer busy
    g.poll(busy);
    expect(calls).toEqual([START]);
    g.apiExited();
    expect(calls).toEqual([START, 'stop 7']);
  });
  it('API exit releases, is safe when idle, and a late busy answer does not take it again', () => {
    const { calls, g } = fake();
    g.apiExited();
    expect(calls).toEqual([]);
    g.apiStarted();
    g.poll(busy);
    g.apiExited();
    g.poll(busy);
    expect(calls).toEqual([START, 'stop 7']);
  });
  it('a restarted API can hold again', () => {
    const { calls, g } = fake();
    g.poll(busy);
    g.apiExited();
    g.apiStarted();
    g.poll(busy);
    expect(calls).toEqual([START, 'stop 7', START]);
  });
  it('quit releases, is safe twice, and a late busy answer does not take it again', () => {
    const { calls, g } = fake();
    g.poll(busy);
    g.quit();
    g.quit();
    g.poll(busy);
    expect(calls).toEqual([START, 'stop 7']);
  });
});

describe('createApi (what main.ts builds) with the real ApiProcess', () => {
  it('re-arms after the automatic restart: busy -> crash -> restart -> listening -> busy', () => {
    vi.useFakeTimers();
    class FakeChild extends EventEmitter { stdout = new PassThrough(); stderr = new PassThrough(); kill = vi.fn(); pid = 1; }
    const children: FakeChild[] = [];
    const calls: string[] = [];
    const power = makePowerGate({ start: () => (calls.push('start'), 1), stop: () => void calls.push('stop') });
    const api = createApi({ entry: 'a', env: {}, fork: (() => { const c = new FakeChild(); children.push(c); return c; }) as never,
      bundleVersionChanged: () => false, policy: new RestartPolicy(), log: () => undefined, childLog: () => undefined }, power);
    expect(api).toBeInstanceOf(ApiProcess);
    const busy = { apply: { queued: 0, running: false, paused: false }, busy: true as const };
    api.start();
    children[0].emit('message', { type: 'listening', port: 47480 });
    power.poll(busy);
    children[0].emit('exit', 1);
    vi.advanceTimersByTime(60_000);
    expect(children.length).toBe(2);
    children[1].emit('message', { type: 'listening', port: 47480 });
    power.poll(busy);
    expect(calls).toEqual(['start', 'stop', 'start']);
    vi.useRealTimers();
  });
});
