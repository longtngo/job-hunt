// Fictional demo data for the showcase screenshots. Everything here is invented: the applicant (Maya Torres),
// every company, person, URL (*.example.com/.net/.org) and figure. Written straight into a throwaway SQLite
// database that the API has already migrated. All dates are relative to now.

import { RESUME, reply, resumeKey, skillListRow } from './skills.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

/** companyKey() of libs/shared, for names made of plain words. */
const companyKey = (n) => n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/ (inc|llc|co|ltd|corp|company)$/, '');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// An interview never falls on a weekend or a US holiday, whatever day the script runs.
const dayOff = (t) => {
  const d = new Date(t), m = d.getUTCMonth() + 1, day = d.getUTCDate(), weekday = d.getUTCDay(), nth = Math.ceil(day / 7);
  const fixed = (x) => ['1-1', '6-19', '7-4', '11-11', '12-24', '12-25', '12-31'].includes(`${x.getUTCMonth() + 1}-${x.getUTCDate()}`);
  return (
    weekday === 0 || weekday === 6 || fixed(d) ||
    // a holiday on a weekend is taken the Friday before or the Monday after
    (weekday === 1 && fixed(new Date(t - DAY))) || (weekday === 5 && fixed(new Date(t + DAY))) ||
    // Martin Luther King, Presidents, Memorial, Labor, Columbus, Thanksgiving and the day after
    (weekday === 1 && ((nth === 3 && m <= 2) || (m === 5 && day > 24) || (m === 9 && nth === 1) || (m === 10 && nth === 2))) ||
    (m === 11 && ((weekday === 4 && nth === 4) || (weekday === 5 && day >= 23 && day <= 29)))
  );
};

const HOME = 'Austin, TX';
const PROFILE_VERSION = 3;

// b = [skills, level, location, pay, bonus_equity, culture]. The app shows their average as the score.
const inbox = [
  { key: 'calmthistle', company: 'Calmthistle', title: 'Senior Backend Engineer, Platform', age: 0.2, isNew: true,
    location: 'United States', mode: 'Remote', salary: '$185,000 - $215,000', b: [9, 10, 10, 9, 8, 9],
    tech: ['TypeScript', 'Node.js', 'PostgreSQL', 'Kafka', 'AWS'],
    desc: 'Calmthistle builds scheduling and messaging infrastructure for home-care agencies. You will own the platform services that every product team builds on: the event pipeline, the public API and the multi-tenant data layer.',
    benefits: ['401(k) with 4% match', 'Equity (ISOs, 4-year vest)', '$2,000 yearly learning budget', '16 weeks paid parental leave'],
    claims: ['Remote-first since 2021', 'Four-day deploy freeze never needed: trunk-based with feature flags'],
    why: 'A close match: six years of Node.js and PostgreSQL line up with the platform team they describe, the band sits above your floor, and it is fully remote.',
    strengths: ['You built and ran a multi-tenant billing API, which is the core of this role', 'PostgreSQL partitioning and query tuning are named in both the post and your resume', 'Remote-first team with written design reviews, which you asked for'],
    gaps: ['Kafka is listed as required; your event work has been on SQS and RabbitMQ', 'No home-care or scheduling domain experience'] },
  { key: 'thistledown', company: 'Thistledown Data', title: 'Staff Full-Stack Engineer', age: 0.3, isNew: true,
    location: 'United States', mode: 'Remote', salary: '$200,000 - $235,000', b: [9, 8, 10, 10, 9, 8],
    tech: ['TypeScript', 'React', 'Python', 'PostgreSQL', 'dbt'],
    desc: 'Thistledown Data makes a reporting product for mid-size nonprofits. This staff role leads the query builder and dashboard experience end to end, from React to the warehouse.',
    benefits: ['401(k) match', 'Equity', 'Home office stipend'], claims: ['Profitable since 2024'],
    why: 'Strong on stack, pay and remote work. The one stretch is the Staff title: they want someone who has set direction across teams.',
    strengths: ['React and TypeScript front ends plus API ownership match "end to end"', 'You led the dashboard rewrite, close to their query builder', 'Top of the band is well above your floor'],
    gaps: ['They ask for cross-team technical leadership; your resume shows it for one team', 'dbt is not on your resume'] },
  { key: 'fernbridge', company: 'Fernbridge Robotics', title: 'Senior Software Engineer, Fleet Services', age: 1,
    location: 'Austin, TX', mode: 'Hybrid', salary: '$178,000 - $205,000', b: [9, 9, 9, 8, 8, 8],
    tech: ['Go', 'TypeScript', 'gRPC', 'PostgreSQL', 'Kubernetes'],
    desc: 'Fernbridge builds autonomous carts for hospital supply runs. Fleet Services tracks every robot, plans routes and gives operators a live view.',
    benefits: ['401(k) match', 'RSUs', 'Commuter benefit'], claims: ['Two days a week in the Austin office'],
    why: 'Good fit for your backend and real-time UI work, in your own city, with pay inside your range.',
    strengths: ['Live operator dashboard matches your websocket and streaming work', 'Austin office, two days a week', 'Kubernetes on-call experience'],
    gaps: ['Go is the main language; you list it as secondary', 'gRPC between services, and no robotics background'] },
  { key: 'moonwillow', company: 'Moonwillow Health', title: 'Senior Full-Stack Engineer', age: 1,
    location: 'United States', mode: 'Remote', salary: '$170,000 - $195,000', b: [9, 9, 10, 7, 7, 8],
    tech: ['TypeScript', 'React', 'Node.js', 'GraphQL', 'PostgreSQL'],
    desc: 'Moonwillow helps physical therapy clinics with intake, plans of care and patient messaging.',
    benefits: ['401(k) match', 'Stock options', 'Flexible PTO'], claims: ['HIPAA-compliant platform'],
    why: 'The stack is almost exactly yours and the team is remote. Pay starts below your floor but the top of the band clears it.',
    strengths: ['React, Node.js and GraphQL match line for line', 'You have shipped HIPAA-scoped audit logging', 'Small team with product ownership'],
    gaps: ['Bottom of the band is under your minimum', 'The patient app needs React Native'] },
  { key: 'pebblecrest', company: 'Pebblecrest Pay', title: 'Backend Engineer, Ledger', age: 2,
    location: 'New York, NY', mode: 'Remote', salary: '$190,000 - $220,000', b: [8, 8, 9, 10, 8, 7],
    tech: ['Kotlin', 'PostgreSQL', 'Kafka', 'AWS'],
    desc: 'Pebblecrest runs payouts for marketplaces. The ledger team keeps money movement correct and auditable.',
    benefits: ['401(k) match', 'Equity', 'Annual bonus target 10%'], claims: ['SOC 2 Type II'],
    why: 'Your billing and reconciliation work is directly relevant and the pay is strong. The service code is Kotlin, which you have not used in production.',
    strengths: ['Reconciliation jobs and idempotent APIs on your resume', 'Pay comfortably above your floor'],
    gaps: ['Kotlin is required', 'On-call rotation is weekly every fifth week'] },
  { key: 'orreryworks', company: 'Orreryworks', title: 'Senior Platform Engineer', age: 2,
    location: 'United States', mode: 'Remote', salary: '$175,000 - $200,000', b: [8, 8, 10, 8, 6, 8],
    tech: ['TypeScript', 'Terraform', 'AWS', 'Kubernetes'],
    desc: 'Orreryworks sells developer tooling for data teams. The platform group owns build, deploy and observability.',
    benefits: ['401(k)', 'Stock options'], claims: ['Fully distributed team'],
    why: 'Solid remote platform role. It leans more toward infrastructure than the product engineering you prefer.',
    strengths: ['You set up the Terraform modules and CI at your current job', 'Remote with a four-hour overlap window'],
    gaps: ['Mostly infrastructure work, little product surface', 'Prometheus and Helm are not on your resume'] },
  { key: 'saltmarsh', company: 'Saltmarsh Learning', title: 'Full-Stack Engineer (Senior)', age: 3,
    location: 'Denver, CO', mode: 'Remote', salary: '$160,000 - $185,000', b: [9, 8, 9, 6, 6, 9],
    tech: ['Ruby on Rails', 'React', 'PostgreSQL'],
    desc: 'Saltmarsh makes a reading-practice app used in elementary classrooms.',
    benefits: ['403(b) match', 'Summer Fridays'], claims: ['Public benefit corporation'],
    why: 'Mission and culture score high. The pay tops out near your floor and the backend is Rails.',
    strengths: ['React front end and accessibility work', 'Team values match your note about education products'],
    gaps: ['Ruby on Rails is the backend; you have not used it recently', 'Band is mostly below your minimum'] },
  { key: 'brineharbor', company: 'Brineharbor Logistics', title: 'Senior Software Engineer, Integrations', age: 3,
    location: 'US Central time', mode: 'Remote', salary: '$165,000 - $190,000', b: [8, 8, 8, 7, 5, 6],
    tech: ['Node.js', 'TypeScript', 'MySQL', 'EDI'],
    desc: 'Brineharbor connects shippers and regional carriers. Integrations owns partner APIs, webhooks and file feeds.',
    benefits: ['401(k) match', 'Annual bonus'], claims: [],
    why: 'You can do this work well, but it is mostly partner integrations and there is little about how the team works.',
    strengths: ['Webhook delivery and retry design is on your resume', 'Central time matches Austin'],
    gaps: ['EDI experience preferred', 'No equity offered'] },
  { key: 'nimblewick', company: 'Nimblewick', title: 'Product Engineer', age: 4,
    location: 'Americas', mode: 'Remote', salary: '$150,000 - $180,000', b: [8, 6, 9, 5, 7, 7],
    tech: ['TypeScript', 'Next.js', 'Postgres'],
    desc: 'Nimblewick is a seven-person company building quoting software for trade contractors.',
    benefits: ['Equity 0.2% - 0.5%', 'Health, dental, vision'], claims: ['Seed stage'],
    why: 'Fun product and real equity, but the level and pay sit below what you asked for.',
    strengths: ['Full-stack TypeScript from day one', 'Direct customer contact'],
    gaps: ['Not a senior-titled role', 'Band is mostly below your floor', 'Seed-stage risk'] },
  { key: 'cindervale', company: 'Cindervale Security', title: 'Senior Backend Engineer, Detection', age: 5,
    location: 'Boston, MA', mode: 'Hybrid', salary: '$185,000 - $210,000', b: [7, 8, 2, 9, 7, 7],
    tech: ['Rust', 'Go', 'ClickHouse'],
    desc: 'Cindervale builds log-based threat detection for small security teams.',
    benefits: ['401(k) match', 'Equity'], claims: ['Three days a week in the Boston office'],
    why: 'Pay and level fit, but the role needs you in Boston three days a week.',
    strengths: ['High-volume ingestion experience', 'Pay inside your range'],
    gaps: ['Hybrid in Boston; you listed Austin or remote', 'Rust is preferred'] },
  { key: 'bramblewire', company: 'Bramblewire', title: 'Full-Stack Developer', age: 6,
    location: 'United States', mode: 'Remote', salary: '$120,000 - $145,000', b: [7, 4, 9, 2, 3, 6],
    tech: ['PHP', 'Vue', 'MySQL'],
    desc: 'Bramblewire maintains websites and storefronts for independent retailers.',
    benefits: ['Health insurance'], claims: [],
    why: 'Below your level and well below your pay floor.',
    strengths: ['Remote', 'Some overlap on front-end work'],
    gaps: ['Mid-level role', 'Top of the band is $35,000 under your minimum', 'PHP and Vue stack'] },
  { key: 'thrushgate', company: 'Thrushgate Games', title: 'Gameplay Services Engineer', age: 7,
    location: 'Seattle, WA', mode: 'Onsite', salary: '$155,000 - $180,000', b: [6, 7, 1, 5, 4, 4],
    tech: ['C++', 'C#', 'Redis'],
    desc: 'Thrushgate makes online multiplayer games. This role works on matchmaking and session services.',
    benefits: ['401(k)'], claims: ['Onsite five days'],
    why: 'Onsite in Seattle and a C++ codebase. It does not match what you are looking for.',
    strengths: ['Redis and low-latency service work'],
    dealbreakers: ['Onsite five days a week'],
    gaps: ['Onsite in Seattle, five days', 'C++ and C# required'] },
  { key: 'gullstone', company: 'Gullstone Staffing', title: 'Java Developer (6-month contract)', age: 8,
    location: 'Dallas, TX', mode: 'Onsite', salary: '$60 - $70 per hour', b: [4, 3, 2, 2, 1, 2],
    tech: ['Java', 'Spring', 'Oracle'],
    desc: 'A staffing agency posting for an unnamed client maintaining an internal claims system.',
    benefits: [], claims: [],
    why: 'A short onsite contract on a stack you do not use.',
    strengths: ['Backend role in Texas'],
    gaps: ['Contract, not full time', 'Onsite in Dallas', 'Java and Oracle'] },
  { key: 'tamberlane', company: 'Tamberlane', title: 'Senior Software Engineer, API', age: 0.6, isNew: true,
    location: 'United States', mode: 'Remote', salary: '$180,000 - $200,000', b: [9, 9, 10, 8, 8, 8],
    tech: ['TypeScript', 'Node.js', 'PostgreSQL', 'OpenAPI'],
    desc: 'Tamberlane offers an API for property managers to run leases, deposits and maintenance requests.',
    benefits: ['401(k) match', 'Equity', 'Company offsites twice a year'], claims: ['API-first product'],
    why: 'Public API design is your strongest area and they make it the whole job.',
    strengths: ['You designed and versioned a public REST API', 'Remote, with pay at or above your floor'],
    gaps: ['They want experience running developer-facing docs', 'No property-tech background'] },
];

// The Board, and jobs elsewhere. hist = [status, days ago].
const board = [
  { key: 'heronfield', company: 'Heronfield', title: 'Senior Full-Stack Engineer', age: 9, location: 'United States', salary: '$180,000 - $205,000', b: [9, 9, 10, 8, 8, 8], hist: [['applied', 6]], follow: [0, 'Ask about the timeline'] , apply: true },
  { key: 'oakenshore', company: 'Oakenshore', title: 'Backend Engineer, Billing', age: 8, location: 'United States', salary: '$175,000 - $195,000', b: [8, 8, 9, 8, 7, 8], hist: [['applied', 4]], apply: true },
  { key: 'wrenhollow', company: 'Wrenhollow Labs', title: 'Senior Software Engineer', age: 7, location: 'Austin, TX', mode: 'Hybrid', salary: '$172,000 - $198,000', b: [8, 9, 9, 7, 7, 7], hist: [['applied', 2]], apply: true },
  { key: 'kestrelmoor', company: 'Kestrelmoor', title: 'Senior API Engineer', age: 16, location: 'United States', salary: '$185,000 - $210,000', b: [8, 9, 10, 9, 7, 7], hist: [['applied', 12]], follow: [-1, 'No reply yet, send a short note'] },
  { key: 'larkspindle', company: 'Larkspindle', title: 'Senior Backend Engineer', age: 18, location: 'United States', salary: '$188,000 - $212,000', b: [9, 9, 10, 9, 8, 7], hist: [['applied', 14], ['screening', 5]],
    rounds: [['Recruiter screen', 1, 'Pending', 'Dana Whitcomb', 'Recruiter']] },
  { key: 'stitchmoor', company: 'Stitchmoor', title: 'Full-Stack Engineer, Checkout', age: 20, location: 'United States', salary: '$170,000 - $190,000', b: [9, 8, 10, 7, 7, 8], hist: [['applied', 16], ['screening', 8]] },
  { key: 'brackenvolt', company: 'Brackenvolt', title: 'Senior Software Engineer, Grid', age: 25, location: 'Houston, TX', salary: '$182,000 - $208,000', b: [8, 9, 9, 9, 7, 8], hist: [['applied', 21], ['screening', 14], ['interviewing', 6]],
    rounds: [['Recruiter screen', -12, 'Passed', 'Priya Raman-Holt', 'Recruiter'], ['System design', 2, 'Pending', 'Theo Vance', 'Engineering manager']] },
  { key: 'glasshollow', company: 'Glasshollow', title: 'Staff Backend Engineer', age: 27, location: 'United States', salary: '$205,000 - $230,000', b: [8, 8, 10, 10, 8, 8], hist: [['applied', 23], ['screening', 17], ['interviewing', 9]],
    rounds: [['Coding interview', -4, 'Passed', 'Imani Okwu', 'Senior engineer'], ['Onsite loop', 5, 'Pending', 'Sam Lindqvist', 'Director of engineering']] },
  { key: 'vellumpine', company: 'Vellumpine', title: 'Senior Full-Stack Engineer', age: 34, location: 'United States', salary: '$195,000 - $215,000', b: [9, 9, 10, 9, 8, 9], hist: [['applied', 30], ['screening', 24], ['interviewing', 15], ['offered', 2]] },
  { key: 'quillfen', company: 'Quillfen', title: 'Senior Backend Engineer', age: 12, location: 'United States', salary: '$178,000 - $196,000', b: [8, 8, 9, 8, 6, 7], hist: [['snoozed', 3]], wake: 4 },
  { key: 'harborlantern', company: 'Harbor Lantern', title: 'Platform Engineer', age: 11, location: 'United States', salary: '$168,000 - $192,000', b: [7, 8, 9, 7, 6, 8], hist: [['snoozed', 2]], wake: 9 },
  { key: 'ashgrove', company: 'Ashgrove Metrics', title: 'Software Engineer II', age: 10, location: 'Chicago, IL', mode: 'Onsite', salary: '$130,000 - $150,000', b: [6, 4, 2, 3, 4, 5], hist: [['done', 9]], outcome: 'Abandoned', note: 'Onsite in Chicago' },
  { key: 'mistvale', company: 'Mistvale', title: 'Senior Web Engineer', age: 15, location: 'United States', salary: '$160,000 - $175,000', b: [8, 8, 10, 5, 5, 6], hist: [['applied', 13], ['done', 3]], outcome: 'Rejected', note: 'Form letter after the screen' },
];

const boardCopy = (j) => ({
  tech: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS'],
  desc: `${j.company} is hiring a ${j.title} to own customer-facing services and the data behind them.`,
  benefits: ['401(k) match', 'Equity'], claims: [],
  why: `Your API and PostgreSQL experience match what ${j.company} asks for, and the role is ${j.mode === 'Hybrid' ? 'in Austin' : j.mode === 'Onsite' ? 'onsite' : 'remote'}.`,
  strengths: ['Backend ownership and API design', 'TypeScript and PostgreSQL in production'],
  gaps: ['No direct experience in their domain'],
});

const PAY = (title, lo, hi) => [
  { source: 'Open Pay Survey', title, figure: `$${lo - 8},000 - $${hi + 4},000 base`, shape: 'range', low: (lo - 8) * 1000, high: (hi + 4) * 1000, basis: 'base', asOf: null, url: 'https://pay.example.net/senior-backend' },
  { source: 'Tech Comp Index', title, figure: `$${lo + 6},000 median base`, shape: 'point', low: (lo + 6) * 1000, high: (lo + 6) * 1000, basis: 'base', asOf: null, url: 'https://comp.example.org/remote-us' },
  { source: 'Employee reports', title, figure: `$${lo - 2},000 - $${hi - 6},000 base`, shape: 'range', low: (lo - 2) * 1000, high: (hi - 6) * 1000, basis: 'base', asOf: null, url: 'https://reviews.example.com/pay' },
];

/** Company research: full for Calmthistle, shorter for the rest of the strong jobs. */
function research(company, asOf) {
  const s = slug(company);
  const src = (p) => [`https://${s}.example.com/${p}`];
  const news = [`https://news.example.net/${s}`];
  const reviews = [`https://reviews.example.org/${s}`];
  const f = (key, value, sources, vsPost = 'not_in_post') => ({ key, value, sources, vsPost, asOf });
  return {
    client: { name: company, how: 'post', sure: 'high' },
    companyKey: companyKey(company),
    facts: [
      f('products', 'Scheduling, shift messaging and visit verification for home-care agencies, sold as one subscription.', src('product')),
      f('customers', 'About 400 agencies, mostly 20 to 200 caregivers, in the US.', src('customers')),
      f('size', 'About 85 people, roughly 35 of them in engineering and product.', src('about')),
      f('stage', 'Series B.', news),
      f('funding', '$32M Series B announced earlier this year.', news),
      f('financial_health', 'Leadership says revenue roughly doubled year over year; no public figures.', news),
      f('layoffs', null, []),
      f('turnover', 'Few engineering departures mentioned in recent reviews.', reviews),
      f('news', 'Opened an integration with two payroll providers this quarter.', news),
      f('culture', 'Written-first and remote; decisions go through short design documents.', src('careers'), 'confirmed'),
      f('values', '"Caregivers first" is the stated test for product decisions.', src('values')),
      f('employee_sentiment', 'Positive overall: calm on-call, supportive managers. Some say priorities shift after sales commitments.', reviews),
      f('career_growth', 'A published ladder through Staff; reviews twice a year.', src('careers')),
      f('work_life_balance', 'Meetings kept to a four-hour overlap window; on-call is one week in seven.', reviews, 'confirmed'),
      f('leadership', 'Founder-led; the VP of Engineering joined last year from a larger health software company.', src('about')),
      f('interview_process', 'Recruiter call, practical API exercise, system design, team conversation. About two weeks.', reviews),
      f('customer_sentiment', 'Agencies praise support; the mobile app gets mixed marks for offline use.', reviews),
      f('benefits', '401(k) with 4% match, 16 weeks parental leave, learning budget.', src('careers'), 'confirmed'),
      f('equity', 'Incentive stock options, 4-year vest with a 1-year cliff.', src('careers'), 'confirmed'),
      f('bonus', null, []),
    ],
    summaries: {
      overview: `People describe ${company} as a calm, written-first remote team that ships often. The common complaint is that sales promises sometimes reshuffle the roadmap.`,
      about: 'Scheduling and messaging software for home-care agencies, about 400 customers, about 85 people.',
      culture: 'Written design documents, few meetings, and "caregivers first" as the tiebreaker.',
      career: 'Published engineering ladder through Staff, with reviews twice a year.',
      worklife: 'Four-hour overlap window and a one-in-seven on-call rotation.',
      leadership: 'Founder-led, with an experienced VP of Engineering hired last year.',
      outlook: 'Raised a $32M Series B this year; no layoffs found.',
      other: 'About two weeks of interviews with a practical API exercise instead of puzzles.',
    },
    pay: PAY('Senior Backend Engineer', 185, 215),
    paySummary: 'The posted band is in line with outside figures for senior backend roles at companies of this size.',
    payTitle: 'Senior Backend Engineer',
  };
}

export function seed(db, now = Date.now()) {
  const at = (daysAgo, hours = 0) => Math.round(now - daysAgo * DAY - hours * HOUR);
  const iso = (t) => new Date(t).toISOString();
  const localDay = (offsetDays) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now + offsetDays * DAY);

  // Late morning in Chicago, `inDays` from today, moved further from today until it is a working day.
  const workday = (inDays) => {
    let t = Date.parse(`${localDay(inDays)}T17:00:00Z`);
    while (dayOff(t)) t += Math.sign(inDays) * DAY;
    return t;
  };

  const ins = (table, row) => {
    const keys = Object.keys(row);
    const v = keys.map((k) => (typeof row[k] === 'boolean' ? Number(row[k]) : row[k] !== null && typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k]));
    return db.prepare(`insert into ${table} (${keys.join(',')}) values (${keys.map(() => '?').join(',')})`).run(...v).lastInsertRowid;
  };
  const run = (jobId, kind, output, when, extra = {}) =>
    ins('runs', { job_id: jobId, kind, state: 'done', attempts: 1, output_json: output, profile_version: PROFILE_VERSION, model: 'claude', created_at: when, started_at: when + 1000, finished_at: when + 40_000, ...extra });

  const ids = {};
  function addJob(j, status) {
    const url = `https://${slug(j.company)}.example.com/careers/${slug(j.title)}`;
    const created = at(j.age);
    const hist = j.hist ?? [];
    const last = hist.at(-1);
    const changed = last ? at(last[1]) : created + 3 * MIN;
    const id = Number(ins('jobs', {
      url, url_key: url, status, outcome: j.outcome ?? null, status_changed_at: changed, created_at: created,
      viewed_at: j.isNew ? null : created + HOUR,
      follow_up_on: j.follow ? localDay(j.follow[0]) : null, follow_up_reason: j.follow?.[1] ?? null,
      snooze_until: j.wake ? now + j.wake * DAY : null,
    }));
    ids[j.key] = id;
    const mode = j.mode ?? 'Remote';
    const readId = run(id, 'read', {
      companyName: j.company, positionTitle: j.title, location: j.location, workMode: mode, salary: j.salary,
      technologies: j.tech, description: j.desc, benefits: j.benefits, companyClaims: j.claims,
      postedBy: j.company === 'Gullstone Staffing' ? [{ name: 'Gullstone Staffing', kind: 'agency' }] : [], employer: j.company === 'Gullstone Staffing' ? null : j.company,
      aiLine: null,
    }, created);
    // The skill match of this read: the app scores it against the list when it is shown.
    ins('skill_matches', { job_id: id, read_run_id: Number(readId), resume_key: resumeKey(), source: 'page', reply_json: reply(j.key, j.company), model: 'claude', matched_at: created + 3 * MIN, state: 'done', attempts: 1 });
    const [skills, level, location, pay, bonus_equity, culture] = j.b;
    const score = Math.round((j.b.reduce((a, b) => a + b, 0) / 6) * 10) / 10;
    if (j.b[0] >= 8 && status !== 'done') run(id, 'research', research(j.company, iso(created).slice(0, 7)), created + MIN);
    run(id, 'score', {
      score, rationale: j.why, strengths: j.strengths, gaps: j.gaps, dealbreakersHit: j.dealbreakers ?? [],
      ...(j.key === 'calmthistle' && { learned: { sent: [1], runId: 1, adjustments: [{ criterion: 'culture', delta: 2, preferenceId: 1, because: 'You rate written, low-meeting teams higher' }] } }),
      breakdown: { skills, level, location, pay, bonus_equity, culture }, bonusEquityFrom: j.benefits.find((b) => /equity|stock|rsu|bonus/i.test(b)) ?? null,
    }, created + 2 * MIN);

    ins('status_events', { job_id: id, from_status: null, to_status: 'initialized', at: created });
    ins('status_events', { job_id: id, from_status: 'initialized', to_status: 'ingested', at: created + 3 * MIN });
    let from = 'ingested';
    for (const [to, ago] of hist) {
      ins('status_events', { job_id: id, from_status: from, to_status: to, outcome: to === 'done' ? j.outcome : null, note: to === 'done' ? j.note : null, undo_json: {}, at: at(ago) });
      from = to;
    }
    (j.rounds ?? []).forEach(([kind, inDays, outcome, name, role], n) =>
      ins('rounds', { job_id: id, n: n + 1, kind, scheduled_at: workday(inDays), people_json: [{ name, role }], notes: '', outcome }));
    return id;
  }

  // The profile.
  db.prepare('delete from profile').run();
  ins('profile', {
    id: 1,
    linkedin_name: 'Maya Torres',
    resume_file: 'maya-torres-resume.pdf',
    resume_text: RESUME,
    prefs_json: {
      minSalary: '$180,000', workMode: 'remote-or-hybrid', locations: ['Austin, TX', 'Remote (US)'],
      titles: 'Senior backend or full-stack', companySize: '50 to 500 people',
      preferredTech: ['TypeScript', 'Node.js', 'PostgreSQL'],
      dealbreakers: ['Onsite five days a week', 'Crypto trading'],
      note: 'I want product ownership, written design reviews and a calm on-call. Health and education products are a plus.',
    },
    version: PROFILE_VERSION,
    home_city: HOME,
    apply_json: {
      fullName: 'Maya Torres', email: 'maya.torres@example.com', phone: '(512) 555-0142', city: 'Austin, TX',
      linkedin: 'https://example.com/in/maya-torres', website: 'https://mayatorres.example.com', earliestStart: 'Three weeks after an offer',
      authorizedUs: 'Yes', sponsorship: 'No, now or later', employment: 'Employed, open to offers', basicsConfirmed: true,
    },
    apply_enabled: true,
    closed_every_hours: null, // the still-open check is off, or it could close a seeded job while the pictures are taken
    apply_stop: 'unsure',
    auto_dismiss_on: false,
  });

  db.prepare('delete from skill_list').run();
  ins('skill_list', skillListRow(now - 30 * DAY * 2, new Date(now).getFullYear()));

  ins('learn_runs', { id: 1, state: 'done', fresh: false, trigger: 'auto', rated: 6, weight: 6, max_event_id: 0, job_ids: [], sent_ids: [], started_at: at(2), finished_at: at(2) + 60_000 });
  ins('learned_prefs', { id: 1, text: 'Prefers written-first teams with few meetings', criterion: 'culture', direction: 'higher', origin: 'learned', state: 'active', support: 4, learn_run_id: 1, created_at: at(2), updated_at: at(2) });

  for (const j of inbox) addJob({ mode: j.mode, ...j }, 'ingested');
  for (const j of board) {
    const status = j.hist.at(-1)[0];
    addJob({ ...boardCopy(j), ...j }, status);
  }

  // ---- Apply for me: one run waiting at review, three finished.
  const reviewJob = ids.tamberlane;
  const step = (t, kind, text, sub) => ({ at: iso(t), kind, text, ...(sub && { sub }) });
  const field = (label, value, source, page = 1) => ({ page, label, value, source });
  const baseFields = [
    field('Full name', 'Maya Torres', 'profile'), field('Email', 'maya.torres@example.com', 'profile'), field('Phone', '(512) 555-0142', 'profile'),
    field('Resume', 'maya-torres-resume.pdf', 'resume-file'), field('Location', 'Austin, TX', 'profile'),
    field('Are you authorized to work in the US?', 'Yes', 'profile'), field('Will you need visa sponsorship?', 'No', 'profile'),
  ];
  const reviewId = Number(ins('apply_runs', {
    job_id: reviewJob, state: 'review', created_at: at(0, 0.12), started_at: at(0, 0.11),
    fields_json: { host: 'tamberlane.example.com', pages: 1, fields: [], answered: 1, tookControl: 0, confirmation: null, sent: [], filled: true, screenshot: null },
    steps_json: [
      step(at(0, 0.11), 'ok', 'Opened the job post'),
      step(at(0, 0.10), 'ok', 'Found the application form', 'tamberlane.example.com'),
      step(at(0, 0.08), 'ok', 'Filled 7 fields from your profile'),
      step(at(0, 0.07), 'ok', 'Attached your resume', 'maya-torres-resume.pdf'),
      step(at(0, 0.05), 'you', 'You answered 2 questions'),
      step(at(0, 0.02), 'now', 'Paused before Submit'),
    ],
  }));
  const reviewFields = [
    ...baseFields,
    field('Salary expectation', '$195,000', 'asked'),
    field('Why do you want to work on our API?', 'I have spent the last three years designing and versioning a public billing API, including the unglamorous parts: idempotency, webhooks and deprecation notices. Your API-first product is the kind of work I want to do more of.', 'essay-edited'),
  ];

  const finishedDays = { heronfield: 6, oakenshore: 4, wrenhollow: 2 };
  for (const [key, ago] of Object.entries(finishedDays)) {
    const host = `${slug(board.find((b) => b.key === key).company)}.example.com`;
    const t = at(ago);
    ins('apply_runs', {
      job_id: ids[key], state: 'submitted', created_at: t - 5 * MIN, started_at: t - 4 * MIN, ended_at: t,
      fields_json: { host, pages: 2, fields: baseFields, answered: 1, tookControl: 0, confirmation: 'Thanks for applying. We received your application.', sent: [{ method: 'POST', path: '/careers/apply', status: 200 }], filled: true, screenshot: null },
      steps_json: [step(t - 4 * MIN, 'ok', 'Opened the job post'), step(t - 2 * MIN, 'ok', 'Filled the form'), step(t, 'sent', 'Application submitted')],
    });
  }

  // ---- Side chat about the top job.
  const chatJob = ids.calmthistle;
  const say = (role, text, when, trace) => ins('chat_messages', { job_id: chatJob, role, text, outcome: role === 'assistant' ? 'done' : null, trace_json: trace ?? null, created_at: when });
  say('user', 'What should I lead with if I apply here?', at(0, 0.4));
  say('assistant', 'Lead with the billing API. It shows the three things the post names:\n\n- **Multi-tenant data** in PostgreSQL\n- **A public API** others build on\n- **Running it** on call\n\nBe plain about Kafka: your event work was on SQS and RabbitMQ.', at(0, 0.39));
  say('user', 'What pay should I ask for?', at(0, 0.2));
  say('assistant', 'The posted band, **$185,000 - $215,000**, matches the outside figures.\n\nAsk for **$205,000** and keep $190,000 as your floor. Ask how the options are priced before trading base for equity.', at(0, 0.19),
    { v: 1, down: [], calls: [{ id: 'w1', source: 'web', sourceName: 'Web search', tool: 'search', arg: 'remote pay', status: 'done', ms: 2300, result: { text: '3 results', hosts: ['pay.example.net', 'comp.example.org'] } }] });

  // ---- Saved searches, with their last runs.
  const nextSeven = now + DAY;
  const searchSeeds = [
    ['Remote senior backend', 'senior backend engineer TypeScript remote US\nsenior API engineer PostgreSQL remote', 24, 15],
    ['Austin full-stack', 'senior full-stack engineer Austin hybrid', 72, 10],
    ['Health and education', 'senior software engineer health tech remote\nsenior engineer education software remote', 168, 10],
  ];
  const hit = (runId, company, title, verdict, extra = {}) => {
    const url = `https://${slug(company)}.example.com/careers/${slug(title)}`;
    ins('search_hits', { run_id: runId, url, url_key: url, title, company, snippet: `${title} at ${company}`, verdict, reason: null, detail: null, job_id: null, ...extra });
  };
  searchSeeds.forEach(([name, queries, every, cap], i) => {
    const searchId = Number(ins('searches', { name, queries, sites: '', every_hours: every, cap, next_run_at: nextSeven + i * DAY, created_at: at(28), updated_at: at(28) }));
    const runAt = [[0.25, 1.25, 2.25, 3.25, 4.25], [1, 4, 7], [3, 10]][i];
    [...runAt].reverse().forEach((ago, n) => {
      const newest = n === runAt.length - 1;
      const added = newest && i === 0 ? ['calmthistle', 'thistledown', 'tamberlane'] : [];
      const count = newest && i === 0 ? 3 : [1, 2, 0, 1, 2][n % 5];
      const runId = Number(ins('search_runs', {
        search_id: searchId, trigger: 'schedule', state: 'done', cost_usd: null, found: newest && i === 0 ? 11 : 6 + n, added: count, note: null,
        adapter_results: { windowStart: iso(at(ago + 1)), entries: [] }, started_at: at(ago), finished_at: at(ago) + 94_000,
      }));
      for (const key of added) {
        const j = inbox.find((x) => x.key === key);
        hit(runId, j.company, j.title, 'added', { job_id: ids[key] });
      }
      if (newest && i === 0) {
        hit(runId, 'Ashgrove Metrics', 'Backend Engineer', 'dropped', { reason: 'not_remote', detail: 'Onsite' });
        hit(runId, 'Sorrelbrook', 'Senior Developer', 'dropped', { reason: 'pay', detail: 'Top $140,000, you want $180,000' });
        hit(runId, 'Pinefold', 'Software Engineer, Backend', 'dropped', { reason: 'pay', detail: 'Top $155,000, you want $180,000' });
        hit(runId, 'Larkspindle', 'Senior Backend Engineer', 'dropped', { reason: 'in_app', detail: 'Larkspindle - Senior Backend Engineer' });
        hit(runId, 'Coppermere', 'Senior Backend Engineer', 'dropped', { reason: 'gone' });
      }
    });
  });

  return { ids, reviewId, reviewFields };
}
