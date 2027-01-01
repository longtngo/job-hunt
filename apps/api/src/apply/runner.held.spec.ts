// A held text area keeps the multi-line box but is no essay (backlog 264): the runner never drafts it, and records and remembers
// the user's words as their answer. No browser: the rules and the question wait are the runner's own.
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { fakeModels } from '../ai/models';
import type { Field } from '../fill/extract';
import { ApplyRunner, type RunnerOpts } from './runner';

const field: Field = { id: 'f1', kind: 'textarea', label: 'Explain any criminal convictions', name: null, required: true, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '' };

describe('a held text area', () => {
  it('is asked without a draft; the answer is asked, not an essay, to record and to remember; the AI step logs it as held', async () => {
    const applyEssay = vi.fn();
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const o = {
      host: { saved: () => [], step: () => undefined, setState: () => undefined, changed: () => undefined, include: () => [] },
      models: { ...fakeModels(), applyEssay },
    } as unknown as RunnerOpts;
    const runner = new ApplyRunner(o);
    const inner = runner as unknown as {
      questions: { fieldId: string }[];
      answers: Record<string, unknown>;
      resolve(fields: Field[], prof: object, job: object): Promise<unknown>;
    };
    const plain: Field = { ...field, id: 'f2', kind: 'text', label: 'Nickname' }; // the AI's, so the AI step runs
    const done = inner.resolve([field, plain], { details: {}, resumeName: null, resumeText: null }, { company: 'Acme', title: 'Eng' });
    await vi.waitFor(() => expect(inner.questions).toHaveLength(2));
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: 'applyMap', call: 'main', held: 1 }));
    await expect(runner.draftAgain('f1')).rejects.toThrow('not an essay');
    const remember = vi.fn();
    runner.answer({ fieldId: 'f1', value: 'None.', remember: true }, remember);
    runner.answer({ fieldId: 'f2', skip: true, remember: false }, remember);
    await done;
    expect(inner.answers.f1).toEqual({ value: 'None.', source: 'asked' });
    expect(remember).toHaveBeenCalledWith(field.label, 'None.', false);
    expect(applyEssay).not.toHaveBeenCalled();
  });
});
