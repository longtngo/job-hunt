import { useEffect, useRef } from 'react';
import { copy, type JobsData } from '@jh/shared';
import { jobAndStanding } from '@/lib/folded';
import { isSaid, toast, unsay } from '@/lib/messages';

const ID = 'links-added';

/** "Link added to ..." for the links you added that reading found to be posts of jobs you have (backlog 289). Called once, from the App.
 * A link is new when it was folded after the server built the list before this one, so nothing is said on load. While the message shows
 * or waits it counts every link of its own that still waits in Filtered: one unfolded or cleared since leaves it. */
export function useFoldedToasts(data: JobsData | undefined, open: (id: number) => void, seeThem: () => void) {
  const acts = useRef({ open, seeThem });
  acts.current = { open, seeThem }; // a message outlives the render that made it
  const since = useRef<string | undefined>(undefined);
  /** What the message holds: each link's id -> the job it went to. */
  const said = useRef<ReadonlyMap<number, number>>(new Map());
  useEffect(() => {
    if (!data?.now) return; // an older API has no clock to tell new from old
    const after = since.current;
    since.current = data.now;
    if (!isSaid(ID)) said.current = new Map();
    const links = (data.folded ?? []).filter((f) => f.waiting && (said.current.has(f.jobId) || (after !== undefined && f.mine && f.at > after)));
    if (links.length === said.current.size && links.every((f) => said.current.get(f.jobId) === f.into.id)) return; // a new root is said again, with its Open
    said.current = new Map(links.map((f) => [f.jobId, f.into.id]));
    const [one] = links;
    if (!one) return unsay(ID);
    toast(links.length === 1 ? copy.copies.sameToast(jobAndStanding(one.into)) : copy.folded.linksAdded(links.length), {
      id: ID, waits: true,
      action: links.length === 1 ? { label: 'Open', onClick: () => acts.current.open(one.into.id) } : { label: copy.folded.seeThem, onClick: () => acts.current.seeThem() },
    });
  }, [data]);
}
