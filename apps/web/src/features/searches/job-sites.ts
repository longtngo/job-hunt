// Job-site catalog and matching rules for the Search form's Sites suggestions. Web-only, no UI.

/** Case-insensitive spelling of a lowercase word list, so region names and case-sensitive region codes can share one RegExp. */
const ci = (names: string) => names.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const region = (names: string, codes = '') => new RegExp(`\\b(?:${ci(names)})\\b${codes && '|' + codes}`);

// Fields match the folded text (see fold). Words that clash with common ones are kept specific.
export const FIELDS = {
  remote: /(?<!\b(?:not|no|non)[\s-])\bremote\b/i,
  startup: /\bstart-?ups?\b/i,
  tech: /\b(?:software|(?<!\b(?:business|real estate|property)\s)developers?|programm(?:er|ing)|devops|typescript|javascript|python|react|node(?:js)?|ios|android|data scien\w*|data analysts?|backend|frontend|full-?stack|ai|llm|machine learning|sre|(?:data|ml|qa|test(?:ing)?|platform|systems?|site reliability|cloud|mobile|web|security|infrastructure|application|api)[\s-]+(?:engineers?|developers?))\b|(?<![\w.#+])(?:java|rust|c\+\+|c#|\.net|ruby|php|kotlin|swift|scala)[\s-]+(?:engineers?|developers?)\b|(?<!\bto\s+)(?<![\w.#+])go[\s-]+(?:engineers?|developers?)\b|\bgolang\b|lap trinh|ky su phan mem/i,
  design: /\b(?:designers?|ux|ui|graphic design|product design)\b/i,
  crypto: /\b(?:crypto|web3|blockchain|defi|solidity)\b/i,
  gamedev: /\b(?:games?|gaming|gamedev|unity|unreal)\b/i,
  healthcare: /\b(?:nurse|nursing|physicians?|doctors?|clinicians?|clinical|healthcare|medical|pharmacists?|dentists?|therapists?)\b/i,
  education: /\b(?:teachers?|teaching assistants?|tutors?|professors?|faculty|lecturers?|schools?|education|instructors?|academic)\b/i,
  government: /\b(?:government|federal|municipal|civil service|public sector)\b/i,
  nonprofit: /\b(?:non-?profits?|charity|ngo)\b/i,
  climate: /\b(?:climate|renewables?|sustainability|clean energy|solar)\b/i,
  finance: /\b(?:finance|financial|banking|bankers?|accountants?|accounting|investment|traders?)\b/i,
  media: /\b(?:journalis[mt]s?|editors?|reporters?|media|publishing|copywriters?)\b/i,
  science: /(?<!\b(?:data|computer)\s)\b(?:science|scientists?|biolog(?:y|ist)|chemist(?:ry)?|physicists?)\b/i,
  hospitality: /\b(?:hospitality|hotels?|restaurants?|chefs?|baristas?|bartenders?|waite?rs?|waitress|cooks?(?!\s+county)|housekeep\w*|front desk)\b/i,
  entry: /\b(?:entry[\s-]level|new grad\w*|graduates?|interns?|internships?|juniors?)\b/i,
  veterans: /\b(?:veterans?|military)\b/i,
};
type Field = keyof typeof FIELDS;

// Region names match case-insensitively; the codes US, U.S., USA, UK, U.K., EU only in capitals (never `in`/`ca`/`de`).
export const REGIONS = {
  // ponytail: state codes are matched as capitals after a comma, or standalone only for TX, NY, DC, NJ (the others are ordinary words or abbreviations); a city list covers the rest.
  // upgrade path: a place gazetteer if cities outside the list matter.
  us: region('united states|(?<!(?:latin|south|central)[ -]+)america|(?<!(?:latin|south|central)[ -]+)american|nyc|new york|new jersey|new mexico|washington,?[ ]+d\\.?c\\.?|san francisco|bay area|silicon valley|chicago|seattle|austin|boston|los angeles|houston|dallas|atlanta|denver|philadelphia|phoenix|san jose|san diego|miami|charlotte|portland|minneapolis|detroit|nashville|texas|california',
    '\\b(?:US|USA)\\b|\\bU\\.S\\.A?\\.?(?!\\w)|,\\s*(?:TX|NY|CA|DC|WA|MA|IL|FL|GA|CO|NC|VA|PA|MN|NJ|OR)(?![\\w-])|\\b(?:TX|NY|DC|NJ)\\b'),
  canada: region('canada|canadian|toronto|vancouver|montreal|ottawa|calgary'),
  uk: region('united kingdom|britain|british(?![ ]+columbia)|(?<!new[ ]+)england|scotland|(?<!new[ ]+south[ ]+)wales|london|manchester|edinburgh', '\\bUK\\b|\\bU\\.K\\.(?!\\w)'),
  europe: region('europe|european|paris|lyon|madrid|barcelona|amsterdam|dublin|lisbon|stockholm|vienna|zurich|france|spain|portugal|italy|netherlands|belgium|ireland|poland(?![ ]+spring)|sweden|denmark|norway|finland|austria|switzerland|czech|czechia|greece|romania|hungary|estonia|lithuania|latvia|croatia|bulgaria|slovakia|slovenia|serbia|luxembourg|iceland', '\\bEU\\b|\\bEMEA\\b'),
  germany: region('germany|deutschland|berlin|munich|hamburg|frankfurt|cologne|koln'),
  india: region('india|indian|bangalore|bengaluru|mumbai|delhi|hyderabad|pune|chennai'),
  singapore: region('singapore'),
  vietnam: region('vietnam|viet nam|hanoi|ha noi|ho chi minh|saigon|sai[ -]+gon|tp[ ./-]*hcm|hcm[ ]+city|da nang|hcmc'),
  japan: region('japan|tokyo|osaka|kyoto'),
  latam: region('latin[ -]+america|latin[ -]+american|south[ -]+america|south[ -]+american|central[ -]+america|central[ -]+american|latam|brazil|(?<!new[ ]+)mexico|argentina|colombia|chile|sao paulo|buenos aires'),
  nigeria: region('nigeria|lagos|abuja'),
  gulf: region('gulf(?![ ]+coast)|middle east|dubai|abu dhabi|uae|saudi|riyadh|qatar|doha'),
};
type Region = keyof typeof REGIONS;

/** Plain-language names for every field and region key, for copy shown to the user. */
export const LABELS: Record<Field | Region, string> = {
  remote: 'remote', startup: 'startups', tech: 'tech', design: 'design', crypto: 'crypto', gamedev: 'game dev', healthcare: 'healthcare', education: 'education',
  government: 'government', nonprofit: 'nonprofit', climate: 'climate', finance: 'finance', media: 'media', science: 'science', hospitality: 'hospitality', entry: 'entry-level', veterans: 'veterans',
  us: 'US', canada: 'Canada', uk: 'UK', europe: 'Europe', germany: 'Germany', india: 'India', singapore: 'Singapore', vietnam: 'Vietnam', japan: 'Japan', latam: 'Latin America', nigeria: 'Nigeria', gulf: 'the Gulf',
};

/** A searched child region also counts its parent. */
const PARENT: Partial<Record<Region, Region>> = { germany: 'europe', uk: 'europe' };

export interface JobSite { name: string; domain: string; fields: Field[]; regions?: Region[]; ats?: true; why: string; note?: string; probed: string }

const PROBED = '2026-11-30';
type Row = Omit<JobSite, 'probed'>;
const ROWS: Row[] = [
  { name: 'LinkedIn', domain: 'linkedin.com', fields: [], why: 'Largest board; most roles show up here' },
  { name: 'Greenhouse', domain: 'greenhouse.io', fields: [], ats: true, why: 'Company job pages; many tech employers post here first' },
  { name: 'Lever', domain: 'jobs.lever.co', fields: [], ats: true, why: 'Company job pages, startups and mid-size' },
  { name: 'Ashby', domain: 'jobs.ashbyhq.com', fields: ['startup'], ats: true, why: 'Company job pages, newer startups' },
  { name: 'Workable', domain: 'apply.workable.com', fields: [], ats: true, why: 'Company job pages, small and mid-size' },
  { name: 'Workday', domain: 'myworkdayjobs.com', fields: [], ats: true, why: 'Company job pages, large employers' },
  { name: 'SmartRecruiters', domain: 'jobs.smartrecruiters.com', fields: [], ats: true, why: 'Company job pages, large employers' },
  { name: 'Rippling', domain: 'ats.rippling.com', fields: [], ats: true, why: 'Company job pages, fast-growing companies' },
  { name: 'Breezy', domain: 'breezy.hr', fields: [], ats: true, why: 'Company job pages, small businesses' },
  { name: 'Gem', domain: 'jobs.gem.com', fields: ['startup'], regions: ['us'], ats: true, why: 'Company job pages, funded startups' },
  { name: 'Jobvite', domain: 'jobs.jobvite.com', fields: [], regions: ['us'], ats: true, why: 'Company job pages, US employers' },
  { name: 'JazzHR', domain: 'applytojob.com', fields: [], regions: ['us'], ats: true, why: 'Company job pages, US small businesses' },
  { name: 'Lever EU', domain: 'jobs.eu.lever.co', fields: [], regions: ['europe'], ats: true, why: 'Company job pages, European employers' },
  { name: 'Recruitee', domain: 'recruitee.com', fields: [], regions: ['europe'], ats: true, why: 'Company job pages, European employers' },
  { name: 'Teamtailor', domain: 'teamtailor.com', fields: [], regions: ['europe'], ats: true, why: 'Company job pages, Nordic and European employers' },
  { name: 'Personio', domain: 'jobs.personio.de', fields: [], regions: ['germany'], ats: true, why: 'Company job pages, German-speaking employers' },
  { name: 'Join', domain: 'join.com', fields: [], regions: ['germany'], ats: true, why: 'Company job pages, German employers' },
  { name: 'Pinpoint', domain: 'pinpointhq.com', fields: [], regions: ['uk'], ats: true, why: 'Company job pages, UK employers' },
  { name: 'We Work Remotely', domain: 'weworkremotely.com', fields: ['remote', 'tech'], why: 'Remote-only board' },
  { name: 'Remote OK', domain: 'remoteok.com', fields: ['remote', 'tech'], why: 'Remote-only, pay often shown', note: 'Some posts are closed or need Premium' },
  { name: 'Working Nomads', domain: 'workingnomads.com', fields: ['remote'], why: 'Curated remote roles' },
  { name: 'Remote.co', domain: 'remote.co', fields: ['remote'], why: 'Remote roles across fields' },
  { name: 'Jobicy', domain: 'jobicy.com', fields: ['remote'], why: 'Remote roles across fields' },
  { name: 'Wellfound', domain: 'wellfound.com', fields: ['startup', 'tech'], why: 'Startup roles with pay and equity shown', note: 'Lists need a Wellfound sign-in; posts open' },
  { name: 'Y Combinator', domain: 'ycombinator.com', fields: ['startup', 'tech'], why: 'Jobs at Y Combinator companies' },
  { name: 'Tech Jobs for Good', domain: 'techjobsforgood.com', fields: ['tech', 'nonprofit'], why: 'Tech roles at mission-driven groups' },
  { name: 'Welcome to the Jungle', domain: 'welcometothejungle.com', fields: ['startup', 'tech'], regions: ['europe'], why: 'Startups, strong in France and Europe' },
  { name: 'Built In', domain: 'builtin.com', fields: ['tech', 'startup'], regions: ['us'], why: 'US tech companies' },
  { name: 'Dice', domain: 'dice.com', fields: ['tech'], regions: ['us'], why: 'US tech and contract roles' },
  { name: 'Simplify', domain: 'simplify.jobs', fields: ['tech', 'entry'], regions: ['us'], why: 'New-grad and early-career tech roles' },
  { name: 'Landing.jobs', domain: 'landing.jobs', fields: ['tech'], regions: ['europe'], why: 'European tech roles' },
  { name: 'Berlin Startup Jobs', domain: 'berlinstartupjobs.com', fields: ['startup', 'tech'], regions: ['germany'], why: 'Berlin startups' },
  { name: 'TopDev', domain: 'topdev.vn', fields: ['tech'], regions: ['vietnam'], why: 'Vietnam IT roles', note: 'Salary needs a sign-in' },
  { name: 'TokyoDev', domain: 'tokyodev.com', fields: ['tech'], regions: ['japan'], why: 'Japan dev roles open to English speakers' },
  { name: 'Japan Dev', domain: 'japan-dev.com', fields: ['tech'], regions: ['japan'], why: 'Japan dev roles open to English speakers' },
  { name: 'Get on Board', domain: 'getonbrd.com', fields: ['tech'], regions: ['latam'], why: 'Latin America tech roles' },
  { name: 'Dribbble', domain: 'dribbble.com', fields: ['design'], why: 'Design roles' },
  { name: 'Authentic Jobs', domain: 'authenticjobs.com', fields: ['design'], regions: ['us'], why: 'Design and web roles', note: 'Old posts can stay up' },
  { name: 'Web3 Career', domain: 'web3.career', fields: ['crypto'], why: 'Crypto and web3 roles' },
  { name: 'CryptoJobsList', domain: 'cryptojobslist.com', fields: ['crypto'], why: 'Crypto and web3 roles' },
  { name: 'Cryptocurrency Jobs', domain: 'cryptocurrencyjobs.co', fields: ['crypto'], why: 'Curated crypto roles', note: 'Old posts can stay up' },
  { name: 'Work With Indies', domain: 'workwithindies.com', fields: ['gamedev'], why: 'Indie game studio roles' },
  { name: 'PracticeLink', domain: 'practicelink.com', fields: ['healthcare'], regions: ['us'], why: 'US physician and clinician roles' },
  { name: 'NHS Jobs', domain: 'jobs.nhs.uk', fields: ['healthcare'], regions: ['uk'], why: 'UK National Health Service jobs' },
  { name: 'HigherEdJobs', domain: 'higheredjobs.com', fields: ['education'], regions: ['us'], why: 'US university jobs' },
  { name: 'Inside Higher Ed Careers', domain: 'careers.insidehighered.com', fields: ['education'], regions: ['us'], why: 'US faculty and campus jobs' },
  { name: 'Chronicle Jobs', domain: 'jobs.chronicle.com', fields: ['education'], regions: ['us'], why: 'US faculty and campus jobs' },
  { name: 'SchoolSpring', domain: 'schoolspring.com', fields: ['education'], regions: ['us'], why: 'US K-12 school jobs', note: 'Old posts can stay up' },
  { name: 'EdJoin', domain: 'edjoin.org', fields: ['education'], regions: ['us'], why: 'California K-12 school jobs', note: 'Old posts can stay up' },
  { name: 'Academic Positions', domain: 'academicpositions.com', fields: ['education', 'science'], regions: ['europe'], why: 'European academic and research jobs' },
  { name: 'Science Careers', domain: 'jobs.sciencecareers.org', fields: ['science'], why: 'Science and research jobs' },
  { name: 'USAJOBS', domain: 'usajobs.gov', fields: ['government'], regions: ['us'], why: 'US federal jobs' },
  { name: 'GovernmentJobs', domain: 'governmentjobs.com', fields: ['government'], regions: ['us'], why: 'US state and local government jobs' },
  { name: 'Idealist', domain: 'idealist.org', fields: ['nonprofit'], why: 'Nonprofit and mission roles' },
  { name: 'ClimateTechList', domain: 'climatetechlist.com', fields: ['climate'], why: 'Climate tech roles' },
  { name: 'eFinancialCareers', domain: 'efinancialcareers.com', fields: ['finance'], why: 'Finance and banking roles' },
  { name: 'JournalismJobs', domain: 'journalismjobs.com', fields: ['media'], regions: ['us'], why: 'Journalism and media jobs' },
  { name: 'Mediabistro', domain: 'mediabistro.com', fields: ['media'], regions: ['us'], why: 'Media, publishing and marketing jobs' },
  { name: 'Hcareers', domain: 'hcareers.com', fields: ['hospitality'], regions: ['us'], why: 'Hotel and restaurant jobs' },
  { name: 'Hospitality Online', domain: 'hospitalityonline.com', fields: ['hospitality'], regions: ['us'], why: 'Hotel and resort jobs' },
  { name: 'Culinary Agents', domain: 'culinaryagents.com', fields: ['hospitality'], regions: ['us'], why: 'Restaurant and kitchen jobs' },
  { name: 'Snagajob', domain: 'snagajob.com', fields: ['hospitality', 'entry'], regions: ['us'], why: 'Hourly jobs: retail, food, service' },
  { name: 'RecruitMilitary', domain: 'recruitmilitary.com', fields: ['veterans'], regions: ['us'], why: 'Jobs for veterans and military spouses' },
  { name: 'Job Bank', domain: 'jobbank.gc.ca', fields: [], regions: ['canada'], why: 'Government of Canada job board' },
  { name: 'Reed', domain: 'reed.co.uk', fields: [], regions: ['uk'], why: 'Large UK job board' },
  { name: 'CV-Library', domain: 'cv-library.co.uk', fields: [], regions: ['uk'], why: 'Large UK job board' },
  { name: 'StepStone', domain: 'stepstone.de', fields: [], regions: ['germany'], why: 'Large German job board' },
  { name: 'Jobsuche', domain: 'arbeitsagentur.de', fields: [], regions: ['germany'], why: 'German federal job exchange' },
  { name: 'Naukri', domain: 'naukri.com', fields: [], regions: ['india'], why: 'Largest Indian job board' },
  { name: 'MyCareersFuture', domain: 'mycareersfuture.gov.sg', fields: [], regions: ['singapore'], why: 'Singapore government job portal' },
  { name: 'TopCV', domain: 'topcv.vn', fields: [], regions: ['vietnam'], why: 'Largest Vietnamese job board' },
  { name: 'VietnamWorks', domain: 'vietnamworks.com', fields: [], regions: ['vietnam'], why: 'Large Vietnamese job board' },
  { name: 'Jobberman', domain: 'jobberman.com', fields: [], regions: ['nigeria'], why: 'Large Nigerian job board' },
  { name: 'Bayt', domain: 'bayt.com', fields: [], regions: ['gulf'], why: 'Gulf and Middle East job board' },
];
export const JOB_SITES: readonly JobSite[] = ROWS.map((r) => ({ ...r, probed: PROBED }));

/** Open-anywhere sites, shown for every search: LinkedIn, then the global company-page (ats) rows. */
export const ANY_SEARCH: readonly JobSite[] = ['linkedin.com', 'greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com', 'apply.workable.com', 'myworkdayjobs.com']
  .map((d) => JOB_SITES.find((s) => s.domain === d)!);

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd');
const keys = <K extends string>(o: Record<K, RegExp>) => Object.keys(o) as K[];

export function suggestSites(text: string, locations: string[] = []): { fields: Field[]; regions: Region[]; where: Region | undefined; boards: JobSite[]; missing: Field[] } {
  const own = fold(text);
  const all = fold([text, ...locations].join('\n'));
  const fields = keys(FIELDS).filter((f) => FIELDS[f].test(own));
  const found = keys(REGIONS).filter((r) => REGIONS[r].test(all));
  const regions = keys(REGIONS).filter((r) => found.includes(r) || found.some((c) => PARENT[c] === r));
  const first = fields.slice(0, 5);
  const taken = new Set(ANY_SEARCH);
  // A regional site qualifies when a searched region covers it and a searched field matches (or it has no fields: a general board).
  const qualifies = (s: JobSite) => !taken.has(s)
    && (!s.fields.includes('remote') || fields.includes('remote'))
    && (!s.regions || s.regions.some((r) => regions.includes(r)))
    && (s.fields.some((f) => fields.includes(f)) || (!s.fields.length && !!s.regions));
  const score = (s: JobSite) => 2 * s.fields.filter((f) => fields.includes(f)).length + (s.regions ? 3 : 0) + (s.ats ? 0 : 1);
  const pool = JOB_SITES.filter(qualifies);
  const best = (list: JobSite[]) => list.reduce<JobSite | undefined>((b, s) => (!b || score(s) > score(b) ? s : b), undefined);
  const boards: JobSite[] = [];
  const missing: Field[] = [];
  for (const f of first) {
    const pick = best(pool.filter((s) => s.fields.includes(f) && !boards.includes(s)));
    if (pick) boards.push(pick); else missing.push(f);
  }
  while (boards.length < 5) {
    const pick = best(pool.filter((s) => !boards.includes(s)));
    if (!pick) break;
    boards.push(pick);
  }
  // The most specific searched region: one that is not the parent of another searched region.
  const where = regions.find((r) => !regions.some((c) => PARENT[c] === r));
  return { fields, regions, where, boards, missing };
}

/** True when some item of Sites already covers the domain (equal, or one is a dot-suffix of the other). */
export function siteAdded(sites: string, domain: string): boolean {
  return sites.toLowerCase().split(/[\s,;]+/).some((item) => {
    const t = item.match(/[a-z0-9-]+(\.[a-z0-9-]+)+/)?.[0];
    return !!t && (t === domain || t.endsWith('.' + domain) || domain.endsWith('.' + t));
  });
}

/** Append each uncovered domain on its own line while the text stays within the 1000-char Sites limit; a domain that does not fit is skipped and later ones still tried. */
export function addSites(sites: string, domains: string[]): { sites: string; full: boolean } {
  let out = sites;
  let full = false;
  for (const d of domains) {
    if (siteAdded(out, d)) continue;
    const next = out === '' || out.endsWith('\n') ? out + d : `${out}\n${d}`;
    if (next.length <= 1000) out = next; else full = true;
  }
  return { sites: out, full };
}

export type Tab = 'search' | 'company' | 'remote' | 'startup' | 'tech' | 'other';

export function inTab(site: JobSite, tab: Exclude<Tab, 'search'>): boolean {
  if (tab === 'company') return !!site.ats;
  if (tab === 'other') return !site.ats && !site.fields.some((f) => f === 'remote' || f === 'startup' || f === 'tech');
  return site.fields.includes(tab);
}
