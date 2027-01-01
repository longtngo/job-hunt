// Fill the form meets a trap field (backlog 294): bunq's "Website", a box no person can see, in a wrapper of 1 px by
// 1 px that clips. Measured on the code before the fix: the reader listed it, the bar showed it as a question the
// person could not reach (the row stayed "left", why "not-seen", and it counted as optional), and Fill left the box
// empty. After the fix it is in no list, in no count, and untouched. The markup below is the real one off
// careers.bunq.com (saved page b5/probe/out/recruitee-bunq-1-0.html); the input's own box measures 185x21, which is
// why `visible` read it as shown.
import { describe, expect, it } from 'vitest';
import { app, entry, form, NAME, setup, start, values, when } from './fill-run';

const TRAP =
  '<div aria-hidden="true" style="position: absolute; width: 1px; height: 1px; padding: 0px; margin: -1px; overflow: hidden; clip: rect(0px, 0px, 0px, 0px); white-space: nowrap; border: 0px;">' +
  '<label for="job-application-honeypot-r31">Website</label>' +
  '<input id="job-application-honeypot-r31" type="text" name="website" tabindex="-1" autocomplete="off" value="">' +
  '</div>';

describe('Fill the form past a trap field (real Chrome)', () => {
  setup();

  it('the trap is in no list and no count, and the box stays empty', async () => {
    app.state.answers = {
      'Full name': 'Ada',
      Website: 'https://ada.example.com',
      Email: 'ada@example.com',
      Phone: '4155552671',
    };
    const run = await start(
      form(NAME + TRAP + '<label for="em">Email</label><input id="em" name="em" type="email"><label for="ph">Phone</label><input id="ph" name="ph" type="tel">'),
    );
    const done = await when(run, (s) => s.name === 'done', 30_000);

    // No question for it: nothing was sent to the app, and the bar has no row.
    expect(app.state.posts[0]?.map((f) => f.label)).toEqual(['Full name', 'Email', 'Phone', 'CV']);
    expect(done.entries.map((e) => e.label)).toEqual(['Full name', 'Email', 'Phone', 'CV']);
    // Not counted either: only the CV is left, and nothing is optional.
    expect(done.counts).toEqual({ check: 0, left: 0, optional: 1, writing: 0 });
    // The box itself is untouched, and the rest is filled as always.
    expect((await values()).website).toBe('');
    expect(['Full name', 'Email', 'Phone'].map((l) => entry(done, l).state)).toEqual(['yours', 'yours', 'yours']);
  }, 60_000);
});