import { prompts } from './prompts';
import type { ParseOutput, Preferences } from './schemas';

const parse: ParseOutput = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [] };
const preferences: Preferences = { minSalary: '', workMode: 'any', locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: ['Onsite 5 days', 'No $ equity'], note: '' };

describe('prompts', () => {
  it('score lists dealbreakers verbatim and restricts dealbreakersHit', () => {
    const p = prompts.score({ resumeText: 'R', linkedinText: null, preferences }, parse, { facts: [] });
    expect(p).toContain('- Onsite 5 days\n- No $ equity');
    expect(p).toMatch(/dealbreakersHit only items from that list/);
  });
  it('score asks for 0-10, where 0 means do not proceed (the schema and normalizeScore bounds)', () => {
    const p = prompts.score({ resumeText: 'R', linkedinText: null, preferences }, parse, { facts: [] });
    expect(p).toMatch(/0-10/);
    expect(p).toMatch(/0 = do not proceed/);
    expect(p).not.toMatch(/1-10/);
  });
  it('parse, research, round embed their inputs', () => {
    expect(prompts.parse('POSTING')).toContain('POSTING');
    expect(prompts.research(parse)).toContain('Acme');
    const r = prompts.round({ companyName: 'Acme', positionTitle: 'Eng' }, { n: 2, kind: 'technical' }, ['PAGE1']);
    expect(r).toContain('round 2');
    expect(r).toContain('PAGE1');
  });
});
