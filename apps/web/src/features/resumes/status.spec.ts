import type { GeneralView } from '@jh/shared';
import { shortDate } from '@/lib/format';
import { statusLine } from './status';

const ISO = '2026-12-05T10:00:00.000Z';
const view = (o: Partial<GeneralView>): GeneralView => ({ state: 'ready', reason: null, action: null, check: null, hash: 'h', approvedAt: null, changed: false, looks: false, uploadedName: 'cv.pdf', generalName: 'AD-Resume.pdf', career: 'done', ...o });
const CHANGED = `Changed since you approved it on ${shortDate(ISO)}. Applications get the approved copy until you approve again.`;

describe('statusLine', () => {
  it.each<[Partial<GeneralView>, string | null]>([
    [{}, 'Not approved. Applications still get cv.pdf.'],
    [{ uploadedName: null }, 'Not approved. Applications still get no resume file.'],
    [{ approvedAt: ISO }, `Approved ${shortDate(ISO)}. Applications get AD-Resume.pdf.`],
    [{ approvedAt: ISO, changed: true }, CHANGED],
    [{ approvedAt: ISO, looks: true }, `Approved ${shortDate(ISO)}. The look changed since; approve again to send this version.`],
    [{ approvedAt: ISO, changed: true, state: 'reading' }, CHANGED],
    [{ approvedAt: ISO, changed: true, state: 'not-read' }, CHANGED],
    [{ state: 'not-read' }, null],
    [{ approvedAt: ISO, state: 'check-failed' }, null],
    [{ state: 'unmatched' }, null],
    [{ state: 'chrome-failed' }, null],
  ])('%o', (v, line) => expect(statusLine(view(v))).toBe(line));
});
