// Sanitize round 4 on real headless Chrome behind the gate: two required resume-like files (R4).
import { describe, expect, it } from 'vitest';
import { NE, OK_PAGE } from './test/forms';
import { posts, withRunner } from './test/host';

const T = 60_000;
const page = (inner: string) => ({ html: `<form method=post action=/done enctype=multipart/form-data>${inner}<button type=submit>Submit</button></form>` });

describe('one resume goes to one required file field (R4)', () => {
  it('Resume * and CV * both required: the second gets no file, so the run stops needs-file with nothing sent', withRunner({
    '/p': page(NE + '<label for=r>Resume *</label><input id=r type=file name=r required><label for=c>CV *</label><input id=c type=file name=c required>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(h.steps.some((s) => s.text.includes("can't attach: CV"))).toBe(true);
    expect(posts(f)).toEqual([]);
  }), T);
});
