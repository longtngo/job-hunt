import { getDocumentProxy } from 'unpdf';
import { expect, it, vi } from 'vitest';
import { readPdf } from './pdf';

vi.mock('unpdf', () => ({ getDocumentProxy: vi.fn() }));

it('a PDF is closed, also when a page cannot be read', async () => {
  const destroy = vi.fn(async () => undefined);
  vi.mocked(getDocumentProxy).mockResolvedValue({ numPages: 1, getPage: async () => Promise.reject(new TypeError('bad page')), loadingTask: { destroy } } as never);
  await expect(readPdf(Buffer.from('x'))).rejects.toThrow('bad page');
  expect(destroy).toHaveBeenCalledTimes(1);
});
