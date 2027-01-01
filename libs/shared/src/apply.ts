import { z } from 'zod';

/** An Apply for me run's states (the feature is removed, its rows stay): the table's two unique indexes name them. */
export const APPLY_SLOT_STATES = ['starting', 'running', 'waiting', 'review', 'submitting', 'stopped'] as const;
export const APPLY_OPEN_STATES = [...APPLY_SLOT_STATES, 'queued', 'confirm'] as const;

const S = z.string().trim().max(300);
export const ApplyDetails = z
  .strictObject({
    fullName: S, email: S, phone: S, city: S, linkedin: S, website: S, earliestStart: S,
    authorizedUs: z.enum(['Yes', 'No']),
    sponsorship: z.enum(['No, now or later', 'Yes']),
    employment: z.enum(['Employed, open to offers', 'Not employed', 'Notice period']),
    gender: z.enum(['Decline to self-identify', 'Male', 'Female', 'Non-binary']),
    race: z.enum(['Decline to self-identify', 'Asian', 'Black or African American', 'Hispanic or Latino', 'White', 'Two or more races']),
    veteran: z.enum(['I am not a protected veteran', 'I am a protected veteran', 'Decline to self-identify']),
    disability: z.enum(['I do not wish to answer', 'Yes', 'No']),
    hispanic: z.enum(['No', 'Yes', 'Decline to answer']),
    pronouns: z.enum(['He/him', 'She/her', 'They/them', 'Decline to answer']),
    orientation: z.enum(['Heterosexual or straight', 'Gay', 'Lesbian', 'Bisexual', 'Asexual', 'Queer', 'Decline to answer']),
    transgender: z.enum(['No', 'Yes', 'Decline to answer']),
    fillSelfId: z.boolean(),
    basicsConfirmed: z.boolean(),
  })
  .partial();
export type ApplyDetails = z.infer<typeof ApplyDetails>;

/** `aimed`: a field aimed at an AI that the agent left alone; `left-blank`: a question about your AI use that you left blank. `drafted`: an essay the agent wrote into the form itself, unseen by you (reviewed as a check). `loose` is kept only for older run records: nothing produces it now. `today`: the day the rule wrote for a field labelled today's date. */
export type FieldSource = 'profile' | 'resume-file' | 'saved' | 'today' | 'asked' | 'essay' | 'essay-edited' | 'drafted' | 'guess' | 'loose' | 'typed' | 'aimed' | 'left-blank';
export const MARKED: Record<FieldSource, 'you answered' | 'check' | 'aimed at AI' | 'left blank' | null> = {
  profile: null, 'resume-file': null, saved: null, today: null,
  asked: 'you answered', essay: 'you answered', 'essay-edited': 'you answered', typed: 'you answered',
  drafted: 'check', guess: 'check', loose: 'check',
  aimed: 'aimed at AI', 'left-blank': 'left blank',
};
/** A source's mark, null when it is none; a source this build does not know is marked check (the safe side). */
export const markOf = (s: FieldSource) => (Object.prototype.hasOwnProperty.call(MARKED, s) ? MARKED[s] : 'check');
/** `savedId`: the saved answer the value came from, when known (older records have none). `you`: the user chose to leave it blank. */
export type SentField = { page: number; label: string; value: string; source: FieldSource; savedId?: number; you?: true };
/** `rememberable`: false for a secret, voluntary, consent, signature, cut or aimed question, one in another person's section, and a lone box labelled only "Yes": its answer is never remembered; `placeholder`: a select's own empty choice ("Select..."), not among `options`. */
export type Question = { fieldId: string; label: string; kind: 'text' | 'essay' | 'choice'; options: string[]; required: boolean; reason: 'salary' | 'required' | 'essay' | 'voluntary'; context: string | null; draft: string | null; rememberable: boolean; placeholder: string | null; /** MCP report lookups the draft used (0 when none or not drafted). */ lookups: number; /** Report folders the draft read, in the Reports row's include list. */ folders: string[]; /** The question is text aimed at an AI, or asks about your AI use: never answered by the app, never remembered. */ aim?: 'trap' | 'ai-use'; /** Only the user may agree, sign or answer. */ gate?: 'consent' | 'signature' | 'you' };
export type ApplyRecord = { host: string; pages: number; fields: SentField[]; answered: number; tookControl: number; confirmation: string | null; sent: { method: string; path: string; status: number | null; /** An Ashby autosave or upload: listed, never a send. */ draft?: true }[] };
export const SavedAnswerInput = z.strictObject({ question: z.string().trim().min(1).max(500), answer: z.string().trim().min(1).max(5000) });
export type SavedAnswerInput = z.infer<typeof SavedAnswerInput>;
/** `lastUsedOn`: the company of the last use. `secret`: the question looks secret (the API's isSecret), so it fills only a question worded the same and never goes to the AI. */
export type SavedAnswer = { id: number; key: string; question: string; answer: string; uses: number; lastUsedOn: string | null; secret: boolean };
/** The model's second opinion that a field's own text addresses an AI. A flag it spells wrong is no flag, never a failed answer. */
const aimedAtAi = z.boolean().optional().catch(undefined);
export const ApplyMapOutput = z.object({ fields: z.array(z.object({ id: z.string(), value: z.string().nullable(), basis: z.enum(['profile', 'resume', 'saved', 'guess', 'unknown']), essay: z.boolean(), saved: z.number().nullable().optional(), quote: z.string().nullable().optional(), aimedAtAi })) });
/** What a reading of a form's outline gives back (backlog 5): its questions, each with the numbers of the elements that answer it. */
export const FormReadOutput = z.object({
  questions: z.array(z.object({ label: z.string(), kind: z.enum(['text', 'list', 'radio', 'checkbox', 'file', 'add']), required: z.boolean(), refs: z.array(z.number().int()), choices: z.array(z.string()) })),
  aimedAtAi: z.array(z.string()),
});
export type FormReadOutput = z.infer<typeof FormReadOutput>;
export const ApplyEssayOutput = z.object({ text: z.string(), aimedAtAi });
