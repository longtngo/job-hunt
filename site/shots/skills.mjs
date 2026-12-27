// Fictional skill-match data: Maya Torres's skill list (from her invented resume) and, for each job, what the post asks for.
// The app works the match and the score out from these itself.
import { createHash } from 'node:crypto';

const sha = (s) => createHash('sha256').update(s).digest('hex');

// [name, kind, last year used relative to this year, platform]
const LIST = [
  ['TypeScript', 'language', 0], ['JavaScript', 'language', 0], ['Go', 'language', -2], ['Python', 'language', -3], ['SQL', 'language', 0], ['Java', 'language', -8],
  ['Node.js', 'framework', 0], ['React', 'framework', 0], ['Ruby on Rails', 'framework', -7], ['Next.js', 'framework', -7],
  ['PostgreSQL', 'database', 0], ['Redis', 'database', -1], ['MySQL', 'database', -6],
  ['AWS', 'cloud', 0], ['SQS', 'cloud', 0, 'AWS'],
  ['Terraform', 'tool', 0], ['Docker', 'tool', 0], ['Kubernetes', 'tool', 0], ['RabbitMQ', 'tool', -2], ['GraphQL', 'tool', -1],
  ['REST API design', 'practice', 0], ['Webhooks', 'practice', 0], ['Idempotent APIs', 'practice', 0], ['Technical leadership', 'practice', 0],
  ['HIPAA audit logging', 'practice', -3], ['Event ingestion', 'practice', -1],
];

export const RESUME = [
  'Maya Torres', 'maya.torres@example.com · (512) 555-0142 · Austin, TX', '',
  'Senior software engineer, 8 years.', `Skills: ${LIST.map((s) => s[0]).join(', ')}.`,
  'Led a multi-tenant billing API and a customer dashboard rewrite.',
].join('\n');

// Per job: main language, required and nice-to-have. "Name:core|normal|minor", "~" close, "-" missing.
const JOBS = {
  calmthistle: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, AWS, REST API design, -Kafka', 'Terraform, SQS, Docker:minor, Kubernetes:minor, GraphQL:minor'],
  thistledown: ['TypeScript', 'TypeScript:core, React:core, PostgreSQL:core, Python, ~Technical leadership:minor', '-dbt, GraphQL:minor'],
  fernbridge: ['Go', 'Go:core, TypeScript, PostgreSQL:core, Kubernetes, -gRPC', 'React:minor, -ROS'],
  tamberlane: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, REST API design:core, -OpenAPI:minor', '-Developer documentation, Webhooks:minor'],
  moonwillow: ['TypeScript', 'TypeScript:core, React:core, Node.js:core, GraphQL, PostgreSQL, -React Native', 'HIPAA audit logging, -FHIR:minor'],
  orreryworks: ['TypeScript', 'TypeScript, Terraform:core, AWS:core, Kubernetes:core, -Prometheus', 'Go:minor, -Helm'],
  pebblecrest: ['-Kotlin', '-Kotlin:core, PostgreSQL:core, -Kafka, AWS', 'Idempotent APIs'],
  saltmarsh: ['~Ruby on Rails', '~Ruby on Rails:core, React:core, PostgreSQL', 'JavaScript:minor'],
  brineharbor: ['TypeScript', 'TypeScript:core, Node.js:core, ~MySQL, -EDI, Webhooks', 'Python:minor'],
  nimblewick: ['TypeScript', 'TypeScript:core, ~Next.js:core, PostgreSQL', ''],
  cindervale: ['Go', 'Go:core, -ClickHouse, Event ingestion', '-Rust'],
  bramblewire: ['-PHP', '-PHP:core, -Vue:core, ~MySQL', 'JavaScript'],
  thrushgate: ['-C++', '-C++:core, -C#:core, Redis', ''],
  gullstone: ['~Java', '~Java:core, -Spring:core, -Oracle, REST API design', ''],
  heronfield: ['TypeScript', 'TypeScript:core, Node.js:core, React:core, PostgreSQL, -Elasticsearch', 'Terraform'],
  oakenshore: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, Idempotent APIs, -Kafka', 'AWS, -Stripe Billing'],
  wrenhollow: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, AWS, -Kafka', 'Terraform, -Elixir'],
  kestrelmoor: ['TypeScript', 'TypeScript:core, Node.js:core, REST API design:core, -OpenAPI', 'Webhooks, -gRPC'],
  larkspindle: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, AWS, -Kafka', 'Redis'],
  stitchmoor: ['TypeScript', 'TypeScript:core, React:core, Node.js, -Payments PCI', 'Redis, -Vue'],
  brackenvolt: ['Go', 'Go:core, PostgreSQL:core, AWS, -Kafka', 'Terraform'],
  glasshollow: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, Technical leadership, -Kafka', 'Kubernetes, -Rust'],
  vellumpine: ['TypeScript', 'TypeScript:core, React:core, Node.js:core, PostgreSQL, AWS', 'Terraform, -Elasticsearch:minor'],
  quillfen: ['TypeScript', 'TypeScript:core, Node.js:core, PostgreSQL:core, -Kafka', 'AWS, -Scala'],
  harborlantern: ['Go', 'Go:core, Kubernetes:core, -Prometheus, -Helm', 'Terraform'],
  ashgrove: ['-C#', '-C#:core, SQL, -Azure', 'React'],
  mistvale: ['TypeScript', 'TypeScript:core, React:core, ~Next.js, Node.js', '-Vue'],
};

/** The stored reply for one job. */
export function reply(key, company) {
  const [language, required, nice] = JOBS[key];
  const option = (token) => {
    const match = token.startsWith('-') ? 'no' : token.startsWith('~') ? 'close' : 'yes';
    const skill = token.replace(/^[-~]/, '');
    return { skill, match, evidence: match === 'no' ? '' : skill, listSkill: match === 'no' ? null : skill, proven: match !== 'no' };
  };
  const item = (need) => (entry) => {
    const [token, importance = 'normal'] = entry.split(':');
    const o = option(token);
    return { name: o.skill, options: [o], similarOk: false, quote: `${company} asks for ${o.skill}.`, need, importance };
  };
  const split = (s) => (s ? s.split(', ') : []);
  const main = option(language);
  return {
    items: [...split(required).map(item('required')), ...split(nice).map(item('nice'))],
    mainLanguage: { name: main.skill, options: [main], similarOk: false, quote: `Our services are written in ${main.skill}.` },
    kindOfWork: null,
  };
}

/** The list and its settings, as the app stores them once it has read the resume. */
export function skillListRow(madeAt, year) {
  const key = sha(JSON.stringify([RESUME, '']));
  return {
    id: 1, resume_key: key, resume_hash: sha(RESUME), tried_key: key, made_at: madeAt, state: 'done', mode: 'on', window_years: 5, share: 80,
    list_json: LIST.map(([name, kind, ago, platform = null]) => ({ name, kind, lastYear: year + ago, platform, from: 'role', evidence: name })),
  };
}

export const resumeKey = () => sha(JSON.stringify([RESUME, '']));
