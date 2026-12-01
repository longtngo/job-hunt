import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { aiModels, settingsFor, TOOLS, type Task } from './models';

const TASKS = Object.keys(TOOLS) as Task[];

// The CLI turns `@<path>` in a prompt into a file attachment, with or without tools; the env flag turns that off (probe: test/cli-attach.probe.spec.ts).
describe('every CLI call has file attachments off', () => {
  const home = mkdtempSync(join(tmpdir(), 'jh-models-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('covers every task, chat included', () => {
    expect(TASKS).toEqual(expect.arrayContaining(['chat', 'applyEssay', 'applyMap', 'parse']));
    expect(TASKS).toHaveLength(11);
  });
  it.each(TASKS)('%s: the settings set CLAUDE_CODE_DISABLE_ATTACHMENTS=1', (task) => {
    expect(settingsFor(task, join(home, 'ai-cwd')).env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });
  });
  it.each(TASKS)('%s: the model the app builds carries it', (task) => {
    const model = aiModels(home)[task]() as unknown as { settings: { env?: Record<string, string> } };
    expect(model.settings.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });
  });
});
