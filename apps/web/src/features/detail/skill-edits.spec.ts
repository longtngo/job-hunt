import { skillKey, type EffectiveSkill, type JudgedOption, type SkillResult } from '@jh/shared';
import { asEdit, haveIt, stillOurs, turnOff } from './skill-edits';

const skill = (name: string, o: Partial<EffectiveSkill> = {}): EffectiveSkill => ({
  name, kind: 'tool', lastYear: 2026, platform: null, from: 'list', evidence: '', added: false, edit: null, state: 'now', why: 'recent', ownNow: true, ...o,
});
const option = (name: string, o: Partial<JudgedOption> = {}): JudgedOption => ({ skill: name, match: 'no', by: null, year: null, evidence: '', ...o });
const gate = (by: 'language' | 'kind', ...names: string[]): NonNullable<SkillResult['limit']> => ({ by, name: names[0], quote: 'q', options: names.map((n) => option(n)) });

describe('asEdit', () => {
  it('is the stored edit without name and listKind, or null', () => {
    expect(asEdit(skill('Go', { edit: { name: 'Go', listKind: 'language', kind: 'tool', lastYear: 2020, counts: 'half' } }))).toEqual({ kind: 'tool', lastYear: 2020, counts: 'half' });
    expect(asEdit(skill('Go'))).toBeNull();
    expect(asEdit(undefined)).toBeNull();
  });
});

describe('haveIt', () => {
  it('adds a missing skill with its kind: language from the main-language note, tool from the post, else practice', () => {
    expect(haveIt(option('Ruby'), [], gate('language', 'Ruby'), ['Ruby']).edits).toEqual({ Ruby: { kind: 'language', counts: 'always' } });
    expect(haveIt(option('Node.js'), [], null, ['nodejs']).edits).toEqual({ 'Node.js': { kind: 'tool', counts: 'always' } });
    // Only the main-language note makes a language: another gate does not.
    expect(haveIt(option('CLIs'), [], gate('kind', 'CLIs'), ['Go']).edits).toEqual({ CLIs: { kind: 'practice', counts: 'always' } });
    expect(haveIt(option('CLIs'), [], null, []).undo).toEqual({ CLIs: null });
  });

  it('keeps the kind, year and earlier edit of a skill on your list, and undoes to them', () => {
    const list = [skill('Kafka', { edit: { name: 'Kafka', kind: 'database', lastYear: 2019 } })];
    const r = haveIt(option('kafka', { by: 'Kafka', match: 'close' }), list, null, []);
    expect(r.edits).toEqual({ kafka: { kind: 'database', lastYear: 2019, counts: 'always' } });
    expect(r.undo).toEqual({ kafka: { kind: 'database', lastYear: 2019 } });
    expect(haveIt(option('Docker'), [skill('Docker')], null, []).edits).toEqual({ Docker: { counts: 'always' } });
  });

  it('adds Ruby on Rails with the Ruby it is built on, as two edits with one Undo', () => {
    const r = haveIt(option('Ruby on Rails'), [], gate('language', 'Ruby'), []);
    expect(r.names).toEqual(['Ruby on Rails', 'Ruby']);
    expect(r.edits).toEqual({ 'Ruby on Rails': { kind: 'practice', counts: 'always' }, Ruby: { kind: 'language', counts: 'always' } });
    expect(r.undo).toEqual({ 'Ruby on Rails': null, Ruby: null });
  });

  it('adds only itself when the gate word is part of a longer word, or the skill is a gate language itself', () => {
    expect(haveIt(option('Rubyist mentoring'), [], gate('language', 'Ruby'), []).names).toEqual(['Rubyist mentoring']);
    expect(haveIt(option('Ruby'), [], gate('language', 'Ruby', 'JRuby'), []).names).toEqual(['Ruby']);
    expect(haveIt(option('Ruby on Rails'), [], gate('kind', 'Ruby'), []).names).toEqual(['Ruby on Rails']);
    expect(haveIt(option('JRuby on Ruby'), [], gate('language', 'Ruby', 'JRuby on Ruby'), []).names).toEqual(['JRuby on Ruby']);
  });

  it('turns a skill you turned off on again, keeping what else you said of it', () => {
    const list = [skill('LangChain', { state: 'no', edit: { name: 'LangChain', lastYear: 2025, counts: 'never' } })];
    const r = haveIt(option('RAG', { off: 'LangChain' }), list, null, []);
    expect(r).toEqual({ names: ['LangChain'], edits: { LangChain: { lastYear: 2025 } }, undo: { LangChain: { lastYear: 2025, counts: 'never' } } });
    expect(haveIt(option('Go', { off: 'Go' }), [skill('Go', { edit: { name: 'Go', counts: 'never' } })], null, []).edits).toEqual({ Go: null });
  });

  it('turns an added skill on again as counting in full, since removing its edit would remove the skill', () => {
    const list = [skill('Zig', { added: true, edit: { name: 'Zig', kind: 'language', counts: 'never' } })];
    expect(haveIt(option('Zig', { off: 'Zig' }), list, null, []).edits).toEqual({ Zig: { kind: 'language', counts: 'always' } });
  });

  it('takes names as they are, whatever is in them', () => {
    for (const name of ['a b', 'x\ny', '$HOME', 'a|b', '[c]', 'C*', '-flag', '__proto__']) {
      const r = haveIt(option(name), [], null, []);
      expect(Object.keys(r.edits)).toEqual([name]);
      expect(skillKey(r.names[0])).toBe(skillKey(name));
    }
  });
});

describe('turnOff', () => {
  it('turns a listed skill off and undoes to all of its earlier edit', () => {
    const list = [skill('Docker', { edit: { name: 'Docker', kind: 'cloud', lastYear: 2024, counts: 'half' } })];
    expect(turnOff('Docker', list)).toEqual({ edits: { Docker: { kind: 'cloud', lastYear: 2024, counts: 'never' } }, undo: { Docker: { kind: 'cloud', lastYear: 2024, counts: 'half' } } });
    expect(turnOff('Docker', [skill('Docker')])).toEqual({ edits: { Docker: { counts: 'never' } }, undo: { Docker: null } });
  });

  it('removes a skill you added, and undoes with its kind', () => {
    const list = [skill('Zig', { added: true, edit: { name: 'Zig', kind: 'language', counts: 'always' } })];
    expect(turnOff('zig', list)).toEqual({ edits: { Zig: null }, undo: { Zig: { kind: 'language', counts: 'always' } } });
    // Kept from a list that has dropped it: it comes back only with a kind.
    const dropped = [skill('Ada', { added: true, edit: { name: 'Ada', listKind: 'language', counts: 'half' } })];
    expect(turnOff('Ada', dropped).undo).toEqual({ Ada: { kind: 'language', counts: 'half' } });
  });

  it('does nothing to a list skill that is gone by the time its turn comes', () => {
    expect(turnOff('Zig', [], true)).toEqual({ edits: {}, undo: {} });
    expect(turnOff('Docker', [skill('Docker')], true).edits).toEqual({ Docker: { counts: 'never' } });
  });

  it('turns off what the resume alone shows, as a skill with a kind', () => {
    expect(turnOff('Mentoring', [])).toEqual({ edits: { Mentoring: { kind: 'practice', counts: 'never' } }, undo: { Mentoring: null } });
  });
});

it('changes nothing where another button has already added the skill, or turned it off', () => {
  const plus = (name: string, counts: 'always' | 'never') => [skill(name, { edit: { name, counts } })];
  expect(haveIt(option('GCP'), plus('GCP', 'always'), null, [])).toEqual({ names: [], edits: {}, undo: {} });
  expect(haveIt(option('AWS', { off: 'AWS' }), plus('AWS', 'always'), null, [])).toEqual({ names: [], edits: {}, undo: {} });
  expect(turnOff('AWS', plus('AWS', 'never'), true)).toEqual({ edits: {}, undo: {} });
});

describe('stillOurs', () => {
  const dropped = (edit: Partial<NonNullable<EffectiveSkill['edit']>>) => [skill('Zig', { added: true, edit: { name: 'Zig', counts: 'half', ...edit } })];
  const back = { edits: { Zig: null } };

  it('takes a kind the list gave and the same kind of yours as one, either way round', () => {
    const [listed, yours] = [dropped({ listKind: 'language' }), dropped({ kind: 'language' })];
    expect(stillOurs(back, listed, yours)).toEqual(back);
    expect(stillOurs(back, yours, listed)).toEqual(back);
    // Your kind beats the list's.
    expect(stillOurs(back, listed, dropped({ listKind: 'language', kind: 'tool' }))).toBeNull();
    expect(stillOurs(back, listed, dropped({ kind: 'tool' }))).toBeNull();
    expect(stillOurs(back, listed, [])).toBeNull();
  });
});
