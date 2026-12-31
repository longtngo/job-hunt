import { expect, it } from 'vitest';
import { readEmphasis } from './emphasis';
import { printPdf } from './print';

it('reads bold and italic runs per line of the upload', async () => {
  // A running header the own lines lack, and a wrapped bold phrase.
  const pdf = await printPdf('<p><b>Page header</b></p><p><b>Key Accomplishments:</b> cut costs</p><p><i>Remote</i></p><p>Plain line</p><p><b>Cut</b> <b>costs</b> now</p><p style="width:6em;font-family:monospace"><b>Shipped the whole thing</b></p>');
  const own = ['Key Accomplishments: cut costs', 'Remote', 'Plain line', 'Cut costs now', 'Shipped the whole thing', 'Not in the file'];
  const got = await readEmphasis(pdf, own);
  expect(got.slice(0, 4)).toEqual([[{ s: 'Key Accomplishments:', b: true }], [{ s: 'Remote', i: true }], [], [{ s: 'Cut costs', b: true }]]);
  // A wrapped own line spans several lines of the PDF: each gives its own bold run.
  expect(got[4].map((r) => r.s).join(' ')).toBe('Shipped the whole thing');
  expect(got[4].every((r) => r.b)).toBe(true);
  expect(got[5]).toEqual([]);
}, 60_000);
