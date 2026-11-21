import type { ParseOutput, Preferences, ResearchOutput } from './schemas';

const RULES = 'Use only the text and tools given. Answer in the requested schema; use null or [] when unknown. Do not invent facts.';

export const prompts = {
  parse: (text: string) => `Extract the job posting fields from the text below. Set isJobPosting to false only when the text has no single job's description: the page is mainly a careers or search listing, an error or "page not found" page, or a notice that the job is closed with no description of it. A posting marked closed that still shows its description, or a posting followed by a "similar jobs" list, is a job posting. ${RULES}\n\n---\n${text}`,

  research: (parse: ParseOutput) =>
    `Research the company "${parse.companyName}" (role: ${parse.positionTitle}) with the web tools. For each fact give sources, and say whether it is confirmed, conflicting or not_in_post versus these posting claims: ${JSON.stringify(parse.companyClaims)}. ${RULES}`,

  score: (profile: { resumeText: string | null; linkedinText: string | null; preferences: Preferences }, parse: ParseOutput, research: ResearchOutput) =>
    `Score this job 0-10 for the candidate (0 = do not proceed, 10 = ideal) and explain briefly. ${RULES}
Dealbreakers (verbatim):
${profile.preferences.dealbreakers.map((d) => `- ${d}`).join('\n') || '(none)'}
Put in dealbreakersHit only items from that list that this job triggers, copied exactly.
Preferences: ${JSON.stringify(profile.preferences)}
Resume:\n${profile.resumeText ?? '(none)'}
LinkedIn:\n${profile.linkedinText ?? '(none)'}
Job: ${JSON.stringify(parse)}
Research: ${JSON.stringify(research)}`,

  round: (job: { companyName: string; positionTitle: string }, round: { n: number; kind: string }, pages: string[]) =>
    `Prepare the candidate for interview round ${round.n} (${round.kind}) for ${job.positionTitle} at ${job.companyName}. Summarise each interviewer from the pages below, then give likely topics and tips. ${RULES}\n\n${pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join('\n')}`,
};
