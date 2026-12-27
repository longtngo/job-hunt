/** The way from a job to its company's page: how many jobs it has, and the press. */
export interface CompanyLink { n: number; open: () => void }
/** A company's name in a job's heading: a way to its page where there is one, else its words. */
export const CompanyName = ({ name, link }: { name: string; link?: CompanyLink }) => (!link ? name
  : <button type="button" data-company-name title={`All ${link.n} jobs at ${name}`} onClick={link.open} className="relative rounded text-left font-medium text-primary underline underline-offset-4 outline-none wrap-anywhere focus-visible:ring-3 focus-visible:ring-ring/50 compact:after:absolute compact:after:-inset-x-2 compact:after:-inset-y-3">{name}</button>);
