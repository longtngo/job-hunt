import { beforeEach, describe, expect, it, vi } from 'vitest';

const write = vi.hoisted(() => vi.fn());
vi.mock('node:fs', async (orig) => ({ ...(await orig<typeof import('node:fs')>()), writeSync: write }));
import { writeCrash } from './process-handlers';

beforeEach(() => write.mockReset());

describe('writeCrash', () => {
  it('writes synchronously to stderr (fd 2) with a trailing newline', () => {
    writeCrash('boom');
    expect(write).toHaveBeenCalledWith(2, 'boom\n');
  });
  it('falls back to console.error when the synchronous write fails', () => {
    write.mockImplementationOnce(() => {
      throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' });
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => writeCrash('boom')).not.toThrow();
    expect(err).toHaveBeenCalledWith('boom');
    err.mockRestore();
  });
});
