import type { ParseOutput, Preferences, ResearchOutput } from './schemas';

type Profile = { resumeText: string | null; linkedinText: string | null; preferences: Preferences };
const dealbreakers = (p: Profile) => p.preferences.dealbreakers.map((d) => `- ${d}`).join('\n') || '(none)';
const about = (p: Profile) => `Preferences: ${JSON.stringify(p.preferences)}
Resume:\n${p.resumeText ?? '(none)'}
LinkedIn:\n${p.linkedinText ?? '(none)'}`;

const RULES = 'Use only the text and tools given. Answer in the requested schema; use null or [] when unknown. Do not invent facts.';

export const prompts = {
  parse: (text: string) => `Extract the job posting fields from the text below. Set isJobPosting to false only when the text has no single job's description: the page is mainly a careers or search listing, an error or "page not found" page, or a notice that the job is closed with no description of it. A posting marked closed that still shows its description, or a posting followed by a "similar jobs" list, is a job posting. ${RULES}\n\n---\n${text}`,

  research: (parse: ParseOutput) =>
    `Research the company "${parse.companyName}" (role: ${parse.positionTitle}) with the web tools. For each fact give sources, and say whether it is confirmed, conflicting or not_in_post versus these posting claims: ${JSON.stringify(parse.companyClaims)}. ${RULES}`,

  screen: (profile: Profile, parse: ParseOutput) =>
    `Quick check before any research: is this job an obvious misfit for the candidate? Obvious misfit means one of: a clearly wrong role family, a seniority far off from the candidate's, a location the candidate cannot work from, or a dealbreaker hit. When unsure, obviousMisfit is false. Give a reason of at most 1 sentence. ${RULES}
Dealbreakers:
${dealbreakers(profile)}
${about(profile)}
Job: ${JSON.stringify(parse)}`,

  score: (profile: Profile, parse: ParseOutput, research: ResearchOutput | null) =>
    `Score this job 0-10 for the candidate (0 = do not proceed, 10 = ideal), with a rationale of at most 2 sentences. ${RULES}
Also give a breakdown, each 0-10:
- skills = tech and stack match
- level = seniority and title
- location = location and work mode
- pay = salary versus the minimum
- culture = company and research signals, and dealbreakers
Dealbreakers (verbatim):
${dealbreakers(profile)}
Put in dealbreakersHit only items from that list that this job triggers, copied exactly.
${about(profile)}
Job: ${JSON.stringify(parse)}
Research: ${research ? JSON.stringify(research) : 'none. Research was skipped, so score from the job post and the profile only.'}`,

  round: (job: { companyName: string; positionTitle: string }, round: { n: number; kind: string }, pages: string[]) =>
    `Prepare the candidate for interview round ${round.n} (${round.kind}) for ${job.positionTitle} at ${job.companyName}. Summarise each interviewer from the pages below, then give likely topics and tips. ${RULES}\n\n${pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join('\n')}`,
};
