import { Outcome, ParseOutput, SYSTEM_STATUSES, Status } from './schemas';

describe('schemas', () => {
  it('Outcome values are capitalised', () => {
    expect(Outcome.options).toEqual(['Accepted', 'Rejected', 'Abandoned']);
  });
  it('system statuses are statuses', () => {
    for (const s of SYSTEM_STATUSES) expect(Status.options).toContain(s);
  });
  it('ParseOutput rejects bad workMode and accepts nulls', () => {
    const ok = { companyName: 'A', positionTitle: 'B', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [] };
    expect(ParseOutput.safeParse(ok).success).toBe(true);
    expect(ParseOutput.safeParse({ ...ok, workMode: 'Home' }).success).toBe(false);
  });
});
