import { ApplyDetails, ApplyMapOutput, MARKED, markOf } from './apply';

describe('apply', () => {
  it('MARKED', () => {
    expect(MARKED).toEqual({ profile: null, 'resume-file': null, saved: null, today: null, asked: 'you answered', essay: 'you answered', 'essay-edited': 'you answered', drafted: 'check', typed: 'you answered', guess: 'check', loose: 'check', aimed: 'aimed at AI', 'left-blank': 'left blank' });
  });

  it('ApplyDetails: four new answers end with "Decline to answer"; fillSelfId is a boolean', () => {
    const opts = (k: 'hispanic' | 'pronouns' | 'orientation' | 'transgender') => ApplyDetails.shape[k].unwrap().options;
    expect([opts('hispanic'), opts('transgender')]).toEqual([['No', 'Yes', 'Decline to answer'], ['No', 'Yes', 'Decline to answer']]);
    expect(opts('pronouns')).toEqual(['He/him', 'She/her', 'They/them', 'Decline to answer']);
    expect(opts('orientation')).toEqual(['Heterosexual or straight', 'Gay', 'Lesbian', 'Bisexual', 'Asexual', 'Queer', 'Decline to answer']);
    expect(ApplyDetails.parse({ fillSelfId: false })).toEqual({ fillSelfId: false });
    expect(() => ApplyDetails.parse({ fillSelfId: 'yes' })).toThrow();
  });

  it('ApplyDetails rejects a value outside its options and keeps a partial', () => {
    expect(() => ApplyDetails.parse({ gender: 'Other' })).toThrow();
    expect(() => ApplyDetails.parse({ nope: 'x' })).toThrow();
    expect(ApplyDetails.parse({ city: ' Oslo ' })).toEqual({ city: 'Oslo' });
  });

  it('one rule says which rows are marked: every source with a word, blanks included, and any it does not know', () => {
    expect(['profile', 'saved', 'today', 'asked', 'guess', 'aimed', 'left-blank', 'new-kind', 'constructor'].map((s) => markOf(s as never))).toEqual([null, null, null, 'you answered', 'check', 'aimed at AI', 'left blank', 'check', 'check']);
  });
});

it('ApplyMapOutput takes an optional saved index: a number, null or absent; never a string', () => {
  const row = { id: 'f1', value: null, basis: 'saved', essay: false };
  expect(ApplyMapOutput.parse({ fields: [{ ...row, saved: 2 }] }).fields[0].saved).toBe(2);
  expect(ApplyMapOutput.parse({ fields: [{ ...row, saved: null }] }).fields[0].saved).toBeNull();
  expect(ApplyMapOutput.parse({ fields: [row] }).fields[0].saved).toBeUndefined();
  expect(ApplyMapOutput.safeParse({ fields: [{ ...row, saved: '1' }] }).success).toBe(false);
  expect(ApplyMapOutput.parse({ fields: [{ ...row, saved: 1.5 }] }).fields[0].saved).toBe(1.5); // a float reaches applyAi and is refused there
});
