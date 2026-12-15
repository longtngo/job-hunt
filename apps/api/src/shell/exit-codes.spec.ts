import { describe, expect, it } from 'vitest';
import { DbNewerThanApp, MigrationFailed } from '../db/db';
import { exitCodeFor } from './exit-codes';

describe('exitCodeFor', () => {
  it('maps the two database errors and nothing else', () => {
    expect(exitCodeFor(new DbNewerThanApp())).toBe(78);
    expect(exitCodeFor(new MigrationFailed('x'))).toBe(79);
    expect(exitCodeFor(new Error())).toBeUndefined();
    expect(exitCodeFor('DbNewerThanApp')).toBeUndefined();
    expect(exitCodeFor(undefined)).toBeUndefined();
  });
});
