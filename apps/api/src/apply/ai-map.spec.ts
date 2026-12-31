import type { ApplyDetails, SavedAnswer } from '@jh/shared';
import type { LanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { mapLeftover, mapVol } from './ai-map';
import type { Field } from './extract';
import type { ResolveCtx, VolIn } from './resolve';
import { ON, row } from './self-id.fixture';

const f = (label: string, o: Partial<Field> = {}): Field => ({
  id: 'f', kind: 'text', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o,
});
const details: ApplyDetails = { fullName: 'Alex Example', email: 'alex@example.com', gender: 'Male', race: 'Asian', veteran: 'I am not a protected veteran', disability: 'No, I do not have a disability' as ApplyDetails['disability'] }; // the brief's long form, kept so the main-text absence check is meaningful
const ctx = (saved: SavedAnswer[] = []): ResolveCtx => ({ details, resumeName: null, saved, answers: {} });
const sv = (question: string, answer: string): SavedAnswer => ({ id: 1, key: question.toLowerCase(), question, answer, uses: 0, lastUsedOn: null, secret: false });
const g = f('Gender', { id: 'g', kind: 'select', options: ['Man', 'Woman', 'Decline'] });
const title = f('Title', { id: 'title', kind: 'select', options: ['Mr', 'Ms', 'Mx'] });
const acc = f('Will you need any accommodations?', { id: 'acc', kind: 'radio', options: ['Yes', 'No'], required: true });
const pay = f('What total compensation are you targeting?', { id: 'pay', required: true });
const sp = f('Spouse employer', { id: 'sp', required: true });
const nick = f('Nickname', { id: 'nick', required: true });

type Out = { fields: { id: string; value: string | null; basis: string; essay: boolean; saved?: unknown }[] };
type Kind = 'main' | 'voluntary';
/** fakeModels whose applyMap answers each call with `answer(promptText, kind)`; null fails that call. `seen` gets every call. */
function mapModels(answer: (text: string, kind: Kind) => Out | null | Promise<Out | null>, seen: { kind: Kind; text: string }[] = []): Models {
  const base = fakeModels();
  const model = base.applyMap() as Exclude<LanguageModel, string>;
  type Call = { prompt: { content: unknown }[] };
  const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
  const textOf = (o: Call) => o.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n');
  return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
    const text = textOf(o);
    const kind: Kind = text.includes('"detail":') ? 'voluntary' : 'main';
    seen.push({ kind, text });
    const out = await answer(text, kind);
    if (!out) throw new Error(`${kind} call failed`);
    return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify(out) }] };
  } }) } as unknown as Models;
}
const run = (leftover: Field[], c: ResolveCtx, models: Models, extra: Partial<Parameters<typeof mapLeftover>[2]> = {}) =>
  mapLeftover(leftover, c, { models, job: { company: 'Acme', title: 'Eng' }, resume: 'R-TEXT', signal: new AbortController().signal, ...extra });
const none: Out = { fields: [] };
const sel = (id: string, value: string, basis = 'profile', saved?: unknown): Out['fields'][number] => ({ id, value, basis, essay: false, ...(saved === undefined ? {} : { saved }) });

describe('mapLeftover', () => {
  it('I4: each call carries only its own fields, detail and resume', async () => {
    const seen: { kind: Kind; text: string }[] = [];
    await run([g, title, acc], ctx(), mapModels(() => none, seen));
    expect(seen.map((s) => s.kind).sort()).toEqual(['main', 'voluntary']);
    const main = seen.find((s) => s.kind === 'main')!.text;
    const vol = seen.find((s) => s.kind === 'voluntary')!.text;
    for (const d of ['Male', 'Asian', 'I am not a protected veteran', 'No, I do not have a disability']) expect(main).not.toContain(d);
    expect(main).toContain('R-TEXT');
    expect(main).not.toContain('"detail":');
    expect(vol).toContain('"detail":"Male"');
    expect(vol).toContain('Candidate profile: {}');
    expect(vol).toContain('Saved answers: []');
    expect(vol).toContain('<resume>\n(none)\n</resume>');
    for (const t of ['R-TEXT', '"id":"title"', '"id":"acc"']) expect(vol).not.toContain(t);
  });

  it('I4: a failed call leaves its own fields to the fallback and the other call still applies, only to its own fields', async () => {
    const both = { fields: [sel('g', 'Man'), sel('acc', 'Yes')] };
    const a = await run([g, title, acc], ctx(), mapModels((_t, k) => (k === 'main' ? null : both)));
    expect(a).toMatchObject([{ fieldId: 'g', action: 'select', value: 'Man', source: 'guess' }, { fieldId: 'title', action: 'skip' }, { fieldId: 'acc', action: 'ask', ask: { reason: 'required' } }]);
    const b = await run([g, title, acc], ctx(), mapModels((_t, k) => (k === 'voluntary' ? null : { fields: [sel('g', 'Man')] })));
    expect(b[0]).toMatchObject({ fieldId: 'g', action: 'ask', ask: { reason: 'voluntary' } });
  });

  it('I8: with both calls failed every field falls back as its class would', async () => {
    const p = await run([pay, sp, g, nick], ctx(), mapModels(() => null));
    expect(p.map((x) => [x.action, x.ask?.reason])).toEqual([['ask', 'salary'], ['ask', 'required'], ['ask', 'voluntary'], ['ask', 'required']]);
  });

  it('one vol call per field; one failing call asks only its field; I8: one count-only event each', async () => {
    const logs: Record<string, unknown>[] = [];
    const seen: { kind: Kind; text: string }[] = [];
    const models = mapModels((text, kind) => (kind === 'main' ? none : text.includes('"id":"r73"') ? null
      : { fields: [text.includes('"id":"r4"') ? sel('r4', 'Asian (Not Hispanic or Latino)') : sel('r100', 'No')] }), seen);
    const p = await run([row(4), row(73), row(100), f('Nickname', { id: 'nick', required: true })], { ...ctx(), details: ON }, models, { log: (e) => logs.push(e) });
    expect(p.map((x) => [x.fieldId, x.action, x.value ?? x.ask?.reason])).toEqual([['r4', 'select', 'Asian (Not Hispanic or Latino)'], ['r73', 'ask', 'voluntary'], ['r100', 'check', 'No'], ['nick', 'ask', 'required']]);
    expect(seen.filter((s) => s.kind === 'voluntary').map((s) => s.text.match(/"detail":/g)!.length)).toEqual([1, 1, 1]);
    const vol = logs.filter((e) => e.call === 'voluntary');
    expect(vol.map((e) => [e.ok, e.sent, e.kept])).toEqual([[true, { voluntary: 1 }, { voluntary: 1 }], [false, { voluntary: 1 }, {}], [true, { voluntary: 1 }, { voluntary: 1 }]]);
    expect(JSON.stringify(logs)).not.toMatch(/Orientation|Hispanic|Asian|Heterosexual|"No"|Race/);
  });

  it('the voluntary calls are in flight together', async () => {
    let release!: (o: Out) => void;
    const hold = new Promise<Out>((r) => (release = r));
    const seen: { kind: Kind; text: string }[] = [];
    const p = run([row(4), row(100)], { ...ctx(), details: ON }, mapModels(() => hold, seen));
    for (let t = 0; seen.length < 2 && t < 200; t++) await new Promise((r) => setTimeout(r, 10));
    expect(seen).toHaveLength(2);
    release(none);
    await p;
  });

  it('at most four voluntary calls run at once; results keep field order', async () => {
    const vol = Array.from({ length: 10 }, (_, i) => ({ field: f('Gender', { id: `v${i}` }), input: i })) as unknown as VolIn[];
    const open: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const p = mapVol(vol, async (input) => {
      most = Math.max(most, ++running);
      await new Promise<void>((r) => open.push(r));
      running--;
      return { out: null, error: String(input) };
    });
    // newest first, so calls finish out of field order
    for (let n = 0; n < 10; n++) {
      await new Promise((r) => setImmediate(r));
      open.pop()?.();
    }
    expect([most, (await p).map((r) => `${r.field.id}:${r.error}`)]).toEqual([4, vol.map((v, i) => `${v.field.id}:${i}`)]);
  });

  it('a stopped run starts no queued voluntary call', async () => {
    const vol = Array.from({ length: 10 }, (_, i) => ({ field: f('Gender', { id: `v${i}` }), input: i })) as unknown as VolIn[];
    const ac = new AbortController();
    let calls = 0;
    await mapVol(vol, async () => {
      if (++calls === 4) ac.abort();
      await new Promise((r) => setImmediate(r));
      return { out: null, error: null };
    }, ac.signal);
    expect(calls).toBe(4);
  });

  it('I11: the main answer indexes the list it was sent, not the one after the call', async () => {
    const c = ctx([sv('base salary (USD)', '150000'), sv('total compensation (USD)', '190000'), sv('salary (CAD)', '170000')]);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const seen: { kind: Kind; text: string }[] = [];
    const models = mapModels(async () => {
      await gate;
      return { fields: [sel('pay', '170000', 'saved', 1)] };
    }, seen);
    const p = run([pay], c, models);
    for (let t = 0; seen.length < 1 && t < 200; t++) await new Promise((r) => setTimeout(r, 10));
    expect(seen).toHaveLength(1);
    c.saved.splice(0, 1);
    open();
    expect((await p)[0]).toMatchObject({ action: 'fill', value: '190000', source: 'guess' });
  });

  it('the two calls run in parallel, and only the ones needed', async () => {
    const c = ctx([sv('Gender', 'Male'), sv('total compensation (USD)', '190000')]);
    let arrived!: () => void;
    const volIn = new Promise<void>((r) => (arrived = r));
    const models = mapModels(async (_t, k) => {
      if (k === 'voluntary') {
        arrived();
        return { fields: [sel('g', 'Man')] };
      }
      const ok = await Promise.race([volIn.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))]);
      return ok ? { fields: [sel('pay', '', 'saved', 0)].map((x) => ({ ...x, value: null })) } : null;
    });
    const p = await run([pay, g], c, models);
    expect(p[0]).toMatchObject({ fieldId: 'pay', action: 'fill', value: '190000', source: 'guess' });
    expect(p[1]).toMatchObject({ fieldId: 'g', action: 'select', value: 'Man' });
    const seen: { kind: Kind; text: string }[] = [];
    await run([title], ctx(), mapModels(() => none, seen));
    expect(seen.map((s) => s.kind)).toEqual(['main']);
    seen.length = 0;
    await run([g], ctx(), mapModels(() => none, seen));
    expect(seen.map((s) => s.kind)).toEqual(['voluntary']);
    seen.length = 0;
    expect(await run([], ctx(), mapModels(() => none, seen))).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('abort throws, also while one call is held open', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(run([pay], ctx(), mapModels(() => none), { signal: ac.signal })).rejects.toThrow();
    // one call held open by hand: the other result waits for it; an abort meanwhile still throws once it lands
    const live = new AbortController();
    let release!: (o: Out) => void;
    const hold = new Promise<Out>((r) => (release = r));
    const seen: { kind: Kind; text: string }[] = [];
    const p = run([pay, g], ctx(), mapModels((_t, k) => (k === 'main' ? hold : { fields: [sel('g', 'Man')] }), seen), { signal: live.signal });
    for (let t = 0; seen.length < 2 && t < 200; t++) await new Promise((r) => setTimeout(r, 10));
    live.abort();
    release(none);
    await expect(p).rejects.toThrow();
  });

  it('both calls are in flight together; both apply once the held call is released', async () => {
    let release!: (o: Out) => void;
    const hold = new Promise<Out>((r) => (release = r));
    const seen: { kind: Kind; text: string }[] = [];
    const p = run([pay, g], ctx([sv('total compensation (USD)', '190000')]), mapModels((_t, k) => (k === 'main' ? hold : { fields: [sel('g', 'Man')] }), seen));
    for (let t = 0; seen.length < 2 && t < 200; t++) await new Promise((r) => setTimeout(r, 10));
    expect(seen).toHaveLength(2);
    release({ fields: [sel('pay', '', 'saved', 0)].map((x) => ({ ...x, value: null })) });
    expect(await p).toMatchObject([{ fieldId: 'pay', action: 'fill', value: '190000' }, { fieldId: 'g', action: 'select', value: 'Man' }]);
  });

  it('a malformed saved index never throws', async () => {
    const c = ctx([sv('total compensation (USD)', '190000')]);
    for (const bad of ['1', 0.5]) {
      const p = await run([pay], c, mapModels(() => ({ fields: [sel('pay', '', 'saved', bad)] })));
      expect(p[0]).toMatchObject({ action: 'ask', ask: { reason: 'salary' } });
    }
  });

  it('a field no call may take is asked as its rule would, and is in no prompt', async () => {
    const ph = f('Phone', { id: 'ph', section: 'References', required: true });
    const seen: { kind: Kind; text: string }[] = [];
    const p = await run([ph, nick], ctx(), mapModels(() => ({ fields: [sel('ph', '555')] }), seen));
    expect(p[0]).toMatchObject({ fieldId: 'ph', action: 'ask', ask: { reason: 'required', context: 'References' } });
    for (const s of seen) expect(s.text).not.toContain('"id":"ph"');
  });

  it('logs counts only, as an object, with the error name of a failed call', async () => {
    const lines: Record<string, unknown>[] = [];
    const c = ctx([sv('total compensation (USD)', '190000')]);
    await run([pay, sp, nick, g], c, mapModels((_t, k) => (k === 'main' ? { fields: [{ id: 'pay', value: null, basis: 'saved', essay: false, saved: 0 }] } : { fields: [sel('g', 'Man')] })), { log: (l) => lines.push(l) });
    expect(lines).toEqual([
      { event: 'applyMap', call: 'main', ok: true, sent: { pay: 1, other: 1, plain: 1 }, kept: { pay: 1 }, rejected: { other: 1, plain: 1 }, flagged: 0 },
      { event: 'applyMap', call: 'voluntary', ok: true, sent: { voluntary: 1 }, kept: { voluntary: 1 }, rejected: {}, flagged: 0 },
    ]);
    // a call with no fields is not made and not logged
    const only: Record<string, unknown>[] = [];
    await run([title], ctx(), mapModels(() => none), { log: (l) => only.push(l) });
    expect(only.map((l) => l.call)).toEqual(['main']);
    for (const t of ['total compensation', 'Spouse', 'Nickname', 'Gender', '190000', 'Male', 'Man']) expect(JSON.stringify(lines)).not.toContain(t);
    // one call fails: its error name is logged (never its message), the other call's line has none
    const bad: Record<string, unknown>[] = [];
    await run([nick, g], ctx(), mapModels((_t, k) => (k === 'main' ? null : { fields: [sel('g', 'Man')] })), { log: (l) => bad.push(l) });
    expect(bad).toEqual([
      { event: 'applyMap', call: 'main', ok: false, error: 'Error', sent: { plain: 1 }, kept: {}, rejected: { plain: 1 }, flagged: 0 },
      { event: 'applyMap', call: 'voluntary', ok: true, sent: { voluntary: 1 }, kept: { voluntary: 1 }, rejected: {}, flagged: 0 },
    ]);
    expect(JSON.stringify(bad)).not.toContain('call failed');
  });

  it('O4: the main call fills only the fields it was sent; its output naming a voluntary field (here with no known detail, so in neither call) is ignored', async () => {
    const p = await run([nick, g], { ...ctx(), details: { fullName: 'Alex Example' } }, mapModels((_t, k) => (k === 'main' ? { fields: [sel('nick', 'Bob', 'profile'), sel('g', 'Man', 'profile')] } : none)));
    expect(p.find((x) => x.fieldId === 'g')).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
    expect(p.find((x) => x.fieldId === 'g')?.source).toBeUndefined();
  });
});

describe('mapLeftover: a field the model flags', () => {
  it('its value is dropped and the log counts it, with no text', async () => {
    const events: Record<string, unknown>[] = [];
    const a = f('Lieblingswort', { id: 'a' });
    const b = f('Nickname', { id: 'b' });
    const plans = await run([a, b], ctx(), mapModels(() => ({ fields: [{ ...sel('a', 'BANANE', 'guess'), aimedAtAi: true } as Out['fields'][number], sel('b', 'Al', 'guess')] })), { log: (e) => events.push(e) });
    expect(plans.map((p) => [p.action, p.aimed, p.value])).toEqual([['skip', true, undefined], ['fill', undefined, 'Al']]);
    expect(events).toMatchObject([{ call: 'main', flagged: 1 }]);
    expect(JSON.stringify(events)).not.toContain('Lieblingswort');
  });
});
