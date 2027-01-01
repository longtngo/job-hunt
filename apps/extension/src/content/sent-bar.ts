// The bar once the form was submitted (backlog 287; ui-spec "Panel"): what the site and Job hunt said of it. No answer comes here: the worker tells
// a state, counts and the job. The job's words are drawn by the sheet, as all such words in the bar.
import type { SentDo } from '../messages';
import type { SentView } from '../fill/sent';
import { TEXTS } from '../texts';
import type { Spec } from './fill-bar';

export type { SentView };
const line = (k: string, t: string, cls = 'jh-s', attrs?: Record<string, string>): Spec => ({ k, cls, t, attrs });
const btn = (k: string, label: string, press: () => void, more: Partial<Spec> = {}): Spec => ({ k, tag: 'button', own: label, press, ...more });
const row = (k: string, ...kids: Spec[]): Spec => ({ k, cls: 'jh-row', kids });

/** Still at the form: small, not closed. */
export const atForm = (v: SentView) => v.state === 'sending' || v.state === 'refused';
/** The line the whole panel is about; one element for its life, so a screen reader hears each change. */
export function sentStatus(v: SentView): string {
  switch (v.state) {
    case 'sending': return TEXTS.sentWaiting;
    case 'refused': return TEXTS.sentRefused;
    case 'unclear': return TEXTS.sentAsk;
    case 'saving': case 'offline': return TEXTS.sentOk;
    case 'nojob': return v.note ?? v.err ?? TEXTS.sentNoJob;
    case 'linking': return TEXTS.linking(v.title ?? '');
    case 'adding': return TEXTS.reading;
    case 'done': return v.kept ? TEXTS.sentKept(v.stage ?? '') : TEXTS.sentMoved(v.via);
    case 'undone': return v.kept ? TEXTS.sentStill(v.stage) : TEXTS.sentBack(v.stage);
    case 'no': return TEXTS.sentNo;
    case 'dropped': return TEXTS.sentDropped;
  }
}
/** Our own words of it, for a screen reader: never the job's. */
export const sentSpoken = (v: SentView): string => (v.state === 'linking' ? TEXTS.sentSafe : [sentStatus(v), v.state === 'offline' ? (v.tried ? TEXTS.sentStillAway : TEXTS.sentAway) : undefined, v.state !== 'nojob' ? v.err : undefined].filter(Boolean).join(' '));

export function sentSpecs(v: SentView, head: Spec, act: { send: (what: SentDo) => void; have: () => void }): (Spec | false | undefined)[] {
  const go = (what: SentDo) => () => act.send(what);
  const bad = v.state === 'refused' || (v.state === 'nojob' && !!v.err && !v.note);
  const undo = { done: ['undo', TEXTS.undoLink], undone: ['back', TEXTS.putBack], no: ['back', TEXTS.undoLink], dropped: ['back', TEXTS.undoLink] }[v.state as 'done'] as [SentDo, string] | undefined;
  const ask = v.state === 'nojob' && v.maybe;
  const name = v.job && TEXTS.forJob(v.job.title, v.job.company);
  return [
    head,
    { k: 'sumrow', cls: 'jh-for', kids: [
      { k: 'sum', cls: bad ? 'jh-t jh-err' : 'jh-t jh-sum', t: sentStatus(v), attrs: { tabindex: '-1' } },
      !!undo && btn('undo', undo[1], go(undo[0]), { guard: ['sum'] }),
    ] },
    v.state === 'sending' && line('noted', TEXTS.sentNoted),
    v.state === 'unclear' && line('unsaid', v.later ? TEXTS.sentLater : TEXTS.sentUnsaid),
    v.state === 'unclear' && row('answer', btn('yes', TEXTS.sentYes, go('yes'), { cls: 'jh-pri', guard: ['sum'] }), btn('no', TEXTS.no, go('no'), { guard: ['sum'] })),
    v.state === 'offline' && line('away', v.tried ? TEXTS.sentStillAway : TEXTS.sentAway, 'jh-t jh-err'),
    v.state === 'offline' && row('again', btn('retry', TEXTS.tryAgain, go('retry'), { cls: 'jh-pri', guard: ['away'] })),
    v.state !== 'nojob' && !!v.err && line('err', v.err, 'jh-t jh-err'),
    (v.state === 'linking' || v.state === 'adding' || v.state === 'saving') && line('safe', TEXTS.sentSafe),
    v.state === 'done' && line('count', TEXTS.sentCount(v.n)),
    v.state === 'done' && row('seerow', btn('see', TEXTS.sentSee, go('see'))),
    v.state === 'nojob' && !!v.err && !v.note && row('again', btn('retry', TEXTS.tryAgain, go('again'), { cls: 'jh-pri', guard: ['sum'] })),
    !!ask && line('ask', TEXTS.isThis(ask.title, ask.company), 'jh-t jh-three', { title: TEXTS.isThis(ask.title, ask.company) }),
    !!ask && !!ask.link && line('ask-from', ask.link),
    !!ask && row('answer', btn('yes', TEXTS.yes, go('is'), { cls: 'jh-pri', guard: ['ask'] }), btn('no', TEXTS.no, go('is-not'), { guard: ['ask'] })),
    v.state === 'nojob' && !ask && line('draft', TEXTS.sentAddOrLink),
    v.state === 'nojob' && !ask && row('add', btn('job', TEXTS.addJob, go('add'), { guard: ['draft'] }), btn('have', TEXTS.haveJob, act.have), btn('drop', TEXTS.sentDrop, go('drop'), { guard: ['draft'] })),
    !v.free && !!name ? line('for', name, 'jh-s jh-three', { title: name }) : line('site', TEXTS.site(v.site)),
  ];
}
