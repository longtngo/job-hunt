// Sanitize round 5 on real headless Chrome behind the gate: a footer newsletter is not the form (F1).
import { describe, expect, it } from 'vitest';
import { NE, OK_PAGE } from './test/forms';
import { answering, posts, withRunner } from './test/host';

describe('a footer newsletter beside Apply (F1)', () => {
  it('Apply is clicked and the newsletter is never posted', withRunner({
    '/job': { html: "<h1>Engineer</h1><button type=button onclick=\"location='/apply'\">Apply now</button><footer><form method=post action=/news><label for=n>First name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email><button type=submit>Subscribe</button></form></footer>" },
    '/news': { html: '<p>Subscribed.</p>' },
    '/apply': { html: '<form method=post action=/done><label for=fn>Full name *</label><input id=fn name=fn><label for=em>Email *</label><input id=em name=em type=email><button type=submit>Submit application</button></form>' },
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/job'));
    expect(f.log.some((l) => l.url === '/apply')).toBe(true);
    expect(posts(f)).toEqual(['POST /done']);
    expect(posts(f)).not.toContain('POST /news');
  }), 60_000);
});

describe('a live character counter in the label (F2)', () => {
  it('the essay keeps its source essay-edited and its review label has no counter', withRunner({
    '/p': { html: `<form method=post action=/done>${NE}<label for=w id=l>Why us? (0/500) *</label><textarea id=w name=w required oninput="document.getElementById('l').textContent='Why us? ('+this.value.length+'/500) *'"></textarea><button type=submit>Submit</button></form>` },
    '/done': { html: OK_PAGE },
  }, { stop: 'never', reviewAt: 'page', firstForEmployer: () => true }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await answering(h, runner, 'review', 'a long answer here', 25_000);
    expect(runner.snapshot().review?.fields).toContainEqual(expect.objectContaining({ label: 'Why us?', value: 'a long answer here', source: 'essay-edited' }));
  }), 60_000);
});
