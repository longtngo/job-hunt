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
  it('score asks for a rationale of at most 2 sentences and a breakdown, defining each sub-score', () => {
    const p = prompts.score({ resumeText: 'R', linkedinText: null, preferences }, parse, { facts: [] });
    expect(p).toMatch(/rationale of at most 2 sentences/);
    for (const line of ['skills = tech and stack match', 'level = seniority and title', 'location = location and work mode', 'pay = salary versus the minimum', 'culture = company and research signals, and dealbreakers']) {
      expect(p).toContain(line);
    }
  });
  it('score without research says research was skipped and scores from the post and profile', () => {
    const p = prompts.score({ resumeText: 'R', linkedinText: null, preferences }, parse, null);
    expect(p).toContain('Research: none. Research was skipped');
    expect(prompts.score({ resumeText: 'R', linkedinText: null, preferences }, parse, { facts: [] })).toContain('Research: {"facts":[]}');
  });
  it('screen embeds the post and the profile, names the misfit cases and says to answer false when unsure', () => {
    const p = prompts.screen({ resumeText: 'MY RESUME', linkedinText: 'MY LINKEDIN', preferences }, parse);
    for (const s of ['MY RESUME', 'MY LINKEDIN', '"companyName":"Acme"', '- Onsite 5 days', 'role family', 'seniority', 'location', 'dealbreaker', 'When unsure, obviousMisfit is false', 'at most 1 sentence']) {
      expect(p).toContain(s);
    }
  });
  it('parse, research, round embed their inputs', () => {
    expect(prompts.parse('POSTING')).toContain('POSTING');
    expect(prompts.research(parse)).toContain('Acme');
    const r = prompts.round({ companyName: 'Acme', positionTitle: 'Eng' }, { n: 2, kind: 'technical' }, ['PAGE1']);
    expect(r).toContain('round 2');
    expect(r).toContain('PAGE1');
  });
});
