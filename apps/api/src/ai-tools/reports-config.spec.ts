import { describe, expect, it } from 'vitest';
import { prefixedInclude, probeArgv, reportsArgv, reportsConfig } from './reports-config';

describe('reportsConfig', () => {
  it('I6: an old-shape row reads as one root with the same values, and nothing else', () => {
    expect(reportsConfig(JSON.stringify({ bin: '/b', root: '/h/reports', include: ['atlas'], folders: [{ name: 'atlas', files: 2 }], stray: 1 })))
      .toEqual({ bin: '/b', roots: [{ root: '/h/reports', include: ['atlas'], folders: [{ name: 'atlas', files: 2 }] }] });
  });
  it('a new-shape row is read as stored', () => {
    const roots = [{ root: '/h/reports', include: ['atlas'] }, { root: '/h/cents', include: [] }];
    expect(reportsConfig(JSON.stringify({ bin: '/b', roots }))).toEqual({ bin: '/b', roots });
  });
  it('prefixes include by root basename only on the way out', () => {
    const c = { bin: '/b', roots: [{ root: '/h/reports', include: ['atlas', 'notes'] }, { root: '/h/src/cents', include: ['essays'] }] };
    expect(prefixedInclude(c)).toEqual(['reports/atlas', 'reports/notes', 'cents/essays']);
    expect(reportsArgv(c, 8)).toEqual(['/b', '--dir=/h/reports', '--dir=/h/src/cents', '--include=reports/atlas,reports/notes,cents/essays', '--max-calls=8']);
    expect(probeArgv('/b', ['/h/reports', '/h/src/cents'])).toEqual(['/b', '--dir=/h/reports', '--dir=/h/src/cents', '--all', '--max-calls=1000']);
  });
});
