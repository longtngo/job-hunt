// A file the page did not take (its upload blocked by the gate, answered non-2xx or never answered) stops the run on that
// field with needs-file, never in review. The page is Greenhouse-shaped: it uploads by XHR as soon as the file is set. The
// fixture host has no upload rule in the gate, so the agent's upload there is blocked unless UNGATED=1.
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { GH_FIRST_NAME, ghPage, ghUpload } from '../fill/test/react-select';
import { until } from '../fill/test/forms';
import { posts, type FakeHost, withRunner } from './test/host';
import type { ApplyRunner } from './runner';

const T = 90_000;
/** Greenhouse's on-change upload (entry.client: Xa/ke + uo.uploadFile): a multipart XHR POST of the file, `delay` ms after the change. */
const script = (delay: number) => `<script>document.addEventListener('change', (e) => { const el = e.target; if (!(el instanceof HTMLInputElement) || el.type !== 'file') return;
  setTimeout(() => { const fd = new FormData(); fd.append('key', 'k'); fd.append('file', el.files[0]); const x = new XMLHttpRequest(); x.open('POST', '/s3');
  x.onloadend = () => { document.body.dataset.upload = String(x.status); }; x.send(fd); }, ${delay}); }, true);</script>`;
const form = (i: string) => `<form method="post" action="/done" id="application-form"><div class="application--questions">${i}</div><button type="submit" class="btn btn--pill">Submit application</button></form>`;
const routes = (o: { delay?: number; status?: number; answerMs?: number } = {}) => ({
  '/p': { html: ghPage(GH_FIRST_NAME + ghUpload('resume', 'Resume/CV', true), { form }) + script(o.delay ?? 0) },
  '/s3': { html: 'ok', status: o.status ?? 200, delayMs: o.answerMs },
  '/done': { html: 'thanks' },
});
const ungated = <A>(body: () => Promise<A>) => async () => {
  process.env['UNGATED'] = '1';
  try {
    return await body();
  } finally {
    delete process.env['UNGATED'];
  }
};
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const texts = (h: FakeHost) => h.steps.map((s) => s.text);
const s3 = (f: { log: { method: string; url: string }[] }) => f.log.filter((l) => l.method === 'POST' && l.url === '/s3').length;
/** Stopped needs-file on the Resume/CV field, never at review, nothing posted to the form. */
const stoppedOnResume = (h: FakeHost, runner: ApplyRunner, f: Parameters<typeof posts>[0], why: string | RegExp, reviewed = false) => {
  expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
  expect(h.states.some((x) => x.s === 'review')).toBe(reviewed);
  expect(runner.snapshot().review).toBeNull(); // I3
  expect(texts(h).some((t) => t.endsWith('was not ready'))).toBe(false); // a refused upload is not a field that was not ready
  expect(texts(h).some((t) => t.startsWith('Resume/CV needs a file. The page did not take it (') && (typeof why === 'string' ? t.includes(why) : why.test(t)))).toBe(true);
  expect(posts(f).filter((x) => x !== 'POST /s3')).toEqual([]); // the upload is the only post
};

describe('the agent attaches the resume on a page that uploads on change', () => {
  it('blocked by the gate (no rule for this host): needs-file naming Resume/CV, never review', withRunner(routes(), { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'net::ERR_BLOCKED_BY_CLIENT.Inspector');
    expect(texts(h)).toContain('Resume/CV: the page did not take the file (net::ERR_BLOCKED_BY_CLIENT.Inspector)'); // Playwright's failure text for a request the gate failed
    expect(s3(f)).toBe(0);
  }), T);

  it('answered 403: the same stop, reason status 403', ungated(() => withRunner(routes({ status: 403 }), { stop: 'always' }, async ({ f, h, runner }) => {
    const logged = vi.spyOn(Logger.prototype, 'log');
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'status 403');
    expect(s3(f)).toBe(1);
    expect(logged.mock.calls.map(([m]) => (m as { event?: string }).event)).not.toContain('resume-source'); // a refused upload logs no resume
    logged.mockRestore();
  })()), T);

  it('answered 200: attached, and review lists the Resume', ungated(() => withRunner(routes(), { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await until(() => h.state?.s === 'review' || h.state?.s === 'stopped', 'review or stop', 30_000);
    expect(h.state?.s).toBe('review');
    expect(runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('resume.pdf');
    expect(s3(f)).toBe(1);
  })()), T);

  it('raised 1.3 s after the change and answering 403: still needs-file before review (the 3 s quiet time waits for it)', ungated(() => withRunner(routes({ delay: 1300, status: 403 }), { stop: 'always', timing: { upload: { window: 10_000, quiet: 3000, pending: 60_000 } } }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'status 403');
  })()), T);

  it('a slow answer (1.5 s, past the quiet time) of 403: waited for, then needs-file', ungated(() => withRunner(routes({ status: 403, answerMs: 1500 }), { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'status 403');
  })()), T);

  it('a slow answer (1.5 s) of 200: taken only once answered, then review', ungated(() => withRunner(routes({ answerMs: 1500 }), { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await until(() => h.state?.s === 'review' || h.state?.s === 'stopped', 'review or stop', 30_000);
    expect(h.state?.s).toBe('review');
    expect(await runner.page?.evaluate(() => document.body.dataset['upload'])).toBe('200');
  })()), T);

  it('never answered: did not finish at the pending bound', ungated(() => withRunner({ ...routes(), '/s3': { html: 'x', hang: true } }, { stop: 'always', timing: { upload: { window: 10_000, quiet: 1000, pending: 2500 } } }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'did not finish');
  })()), T);
});

/** The design's bounds: 10 s window, 3 s quiet time. */
const design = { upload: { window: 10_000, quiet: 3000, pending: 60_000 } };
describe('a page that refuses after the agent moved on', () => {
  it('stop never: raised 4.5 s after the change (past the 3 s quiet time) and answering 403: needs-file, never a send (the wait is before the send)', ungated(() => withRunner(routes({ delay: 4500, status: 403 }), { stop: 'never', timing: design }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'status 403');
  })()), T);

  // Review is shown at once (the agent does not wait out the window); the late 403 is caught when the OK is given.
  it('stop always: the same page shows review, and the OK that follows the 403 stops the run instead of sending', ungated(() => withRunner(routes({ delay: 4500, status: 403 }), { stop: 'always', timing: design }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await until(() => h.state?.s === 'review', 'review', 30_000);
    await until(() => s3(f) === 1, 'the late upload', 15_000);
    await pause(500); // the 403 is in
    runner.approve();
    await until(() => h.state?.s === 'stopped', 'stopped', 15_000);
    stoppedOnResume(h, runner, f, 'status 403', true);
  })()), T);

  // Two uploads in the window: the first answered 200 at once, the second raised at 5 s and answered 403 at 11 s, after the window ended and review is shown.
  const two = (n = { v: 0 }) => ({
    '/p': { html: ghPage(GH_FIRST_NAME + ghUpload('resume', 'Resume/CV', true), { form }) + script(0) + script(5000) },
    '/s3': () => (++n.v === 1 ? { html: 'ok' } : { html: 'no', status: 403, delayMs: 6000 }),
    '/done': { html: 'thanks' },
  });
  it('a 403 that arrives while review is shown stops the run when it is approved', ungated(() => withRunner(two() as never, { stop: 'always', timing: design }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await until(() => h.state?.s === 'review', 'review', 30_000);
    await until(() => f.log.filter((l) => l.url === '/s3').length === 2, 'both uploads sent', 15_000);
    await pause(7000); // the 403 is in: answered 6 s after the second upload
    runner.approve();
    await until(() => h.state?.s === 'stopped', 'stopped', 15_000);
    stoppedOnResume(h, runner, f, 'status 403', true); // review was shown before the 403; the OK did not send
    expect(texts(h)).not.toContain('The page changed just before the send'); // stopped on approval, before the release was tried
  })()), T);
  it('a 403 that arrives just before the send stops the run instead of clicking', ungated(() => withRunner(two() as never, {
    stop: 'never',
    timing: design,
    beforeRelease: () => pause(7000), // the 403 lands while the release waits
  }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    stoppedOnResume(h, runner, f, 'status 403');
  })()), T);
});

describe('the wait before review ends with the upload, not with the 10 s window', () => {
  const noUpload = { '/p': { html: ghPage(GH_FIRST_NAME + ghUpload('resume', 'Resume/CV', true), { form }) }, '/s3': { html: 'ok' }, '/done': { html: 'thanks' } };
  /** From the start of the run to its review (or stop), at the design's bounds: 10 s window, 3 s quiet time. */
  const toReview = async (h: FakeHost, runner: ApplyRunner, url: string) => {
    const at = Date.now();
    void runner.run(url);
    await until(() => h.state?.s === 'review' || h.state?.s === 'stopped', 'review or stop', 30_000);
    expect(h.state?.s).toBe('review');
    return Date.now() - at;
  };
  it('an upload answered 200 at once: review comes well inside the window', ungated(() => withRunner(routes(), { stop: 'always', timing: design }, async ({ f, h, runner }) => {
    expect(await toReview(h, runner, f.url('/p'))).toBeLessThan(6500); // the 10 s window is not waited before review
    expect(s3(f)).toBe(1);
  })()), T);

  it('nothing opened (the page uploads only on submit): review waits the quiet time, not the window', ungated(() => withRunner(noUpload, { stop: 'always', timing: design }, async ({ f, h, runner }) => {
    expect(await toReview(h, runner, f.url('/p'))).toBeLessThan(8500);
    expect(s3(f)).toBe(0);
  })()), T);

  it('a slow upload (answered 200 after 5 s, past the quiet time) is still waited for before review', ungated(() => withRunner(routes({ answerMs: 5000 }), { stop: 'always', timing: design }, async ({ f, h, runner }) => {
    const ms = await toReview(h, runner, f.url('/p'));
    expect(ms).toBeGreaterThanOrEqual(5000);
    expect(await runner.page?.evaluate(() => document.body.dataset['upload'])).toBe('200'); // answered before review, not after
  })()), T);
});

describe('the form opens in a new tab', () => {
  it('the upload is tracked on the page the run adopted, not the one it started on', ungated(() => withRunner({ ...routes({ status: 403 }), '/job': { html: '<h1>Engineer</h1><a href=/p target=_blank>Apply now</a>' } }, { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/job'));
    stoppedOnResume(h, runner, f, 'status 403');
  })()), T);
});

describe('Take control while the agent waits for the upload', () => {
  const during = (hand: 'at once' | 'after the answer') => ungated(() => withRunner(routes({ delay: 1300, status: 403 }), { stop: 'always', timing: { upload: { window: 10_000, quiet: 3000, pending: 60_000 } } }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    // The file is in the input: the agent is in its wait for the upload.
    for (;;) {
      if (await runner.page?.locator('#resume').evaluate((e) => (e as HTMLInputElement).files?.length === 1).catch(() => false)) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    runner.takeControl();
    if (hand === 'after the answer') {
      await until(() => s3(f) === 1, 'the upload reached the server', 10_000);
      await new Promise((r) => setTimeout(r, 500)); // the 403 is in; the agent's wait was cut by Take control and must not act on it
      expect(h.states.some((x) => x.s === 'stopped')).toBe(false);
      expect(texts(h).some((t) => t.includes('did not take'))).toBe(false);
    }
    await runner.handBack();
    await until(() => h.state?.s === 'stopped' || h.state?.s === 'review', 'stop or review', 30_000);
    stoppedOnResume(h, runner, f, 'status 403');
    expect(s3(f)).toBe(1); // one upload: the agent did not set the file again
  })());
  it('403 answered before the hand back: needs-file, never typed', during('after the answer'), T);
  it('handed back before the upload was even raised: the run waits for it, then needs-file', during('at once'), T);
});
