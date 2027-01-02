// The check before a push, on real git repositories with a made-up live database. What it must find is put together
// here from pieces, so this file does not stop its own push.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

const SCRIPT = join(import.meta.dirname, 'push.mjs');
const TEMP = mkdtempSync(join(tmpdir(), 'push-spec-'));
after(() => rmSync(TEMP, { recursive: true, force: true }));
const BARE = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

const MAIL = ['pat.quill', 'realmail.com'].join('@');
const NET = ['tailq7', 'ts', 'net'].join('.');
const RESUME = 'Led the move of nine billing services to a shared event log in one quarter';
const write = (dir, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); } };

/** A home folder with a live database and a tailscale that answers. */
function home({ resume = RESUME, tailscale = true, db = true } = {}) {
  const dir = mkdtempSync(join(TEMP, 'home-'));
  write(dir, { 'bin/tailscale': tailscale ? `#!/bin/sh\necho '${JSON.stringify({ MagicDNSSuffix: NET, Self: { HostName: 'quillbox', DNSName: `quillbox.${NET}.`, TailscaleIPs: [['100', '71', '2', '3'].join('.')] } })}'\n` : '#!/bin/sh\nexit 1\n', '.job-hunt/pat/x': '' });
  chmodSync(join(dir, 'bin/tailscale'), 0o755);
  if (db) {
    const d = new DatabaseSync(join(dir, '.job-hunt/pat/jobs.sqlite'));
    d.exec('create table profile (resume_text text, apply_json text); create table career (career_json text); create table saved_answers (answer text); create table jobs (url text); create table runs (output_json text); create table sent_forms (form_json text)');
    const put = (table, ...v) => d.prepare(`insert into ${table} values (${v.map(() => '?')})`).run(...v);
    put('profile', resume, JSON.stringify({ email: MAIL, phone: '(312) 867-' + '4410' }));
    put('career', JSON.stringify({ jobs: [{ employer: 'Quill Harbor Freight' }] }));
    put('saved_answers', 'Because "slow" queues\nare what I like fixing');
    put('jobs', 'https://jobs.quillboard.com/acme/' + '99812');
    put('runs', JSON.stringify({ companyName: 'Zorblat' }));
    put('runs', JSON.stringify({ said: 'It asks how many years have you run a harbour crane at night' }));
    put('runs', JSON.stringify({ said: 'A crane may be authorized to work in the US without the harbour office helping you' }));
    put('runs', JSON.stringify({ companyName: 'Quand' + 'rix' }));
    put('sent_forms', JSON.stringify({ answers: [{ label: 'Where did you hear about us', value: 'from Dana Whitlock' }, { label: 'Why', value: 'the harbour office asked me to come back' }, { label: 'How many years have you run a harbour crane at night?', value: 'nine' }, { label: 'Is this right: led the move of nine billing services?', value: 'yes' }] }));
    d.close();
  }
  return { ...BARE, HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` };
}
const HOME = home();

/** A clone whose GitHub has a main. */
function clone() {
  const dir = mkdtempSync(join(TEMP, 'repo-'));
  const remote = `${dir}.git`;
  const run = (...args) => spawnSync('git', args, { cwd: dir, env: BARE, encoding: 'utf8' });
  const git = (...args) => { const r = run(...args); assert.equal(r.status, 0, `git ${args.join(' ')}\n${r.stderr}`); return r.stdout.trim(); };
  const commit = (files, message = 'x') => { write(dir, files); git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '--bare', remote);
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Pat');
  git('config', 'user.email', MAIL);
  git('remote', 'add', 'origin', remote);
  commit({ 'README.md': 'see /home/' + 'public1\nby Zorblat\n', 'kept.txt': 'one\nmove of\n' });
  git('push', '-q', 'origin', 'main');
  git('switch', '-qc', 'work');
  const push = (args, env = HOME) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, encoding: 'utf8' });
  const there = (ref) => run('ls-remote', remote, ref).stdout.split('\t')[0];
  return { dir, run, git, commit, push, there };
}

test('each kind of private data is found, in any commit, by its place and never by its text', () => {
  const r = clone();
  const planted = {
    'path.txt': 'ok\nlog in /home/' + 'patq/x\n',
    'mail.txt': ['someone', 'othermail.com'].join('@'),
    'own-mail.txt': 'pat.quill at ' + 'realmail dot com is fine, "pat.quill" +\n  "@realmail' + '.com" is not',
    'phone.txt': 'call 312.867.' + '4410',
    'other-phone.txt': 'call (415) 222-' + '0199',
    'token.txt': 'ghp' + '_abcdefghijklmnopqrstuvwxyz0123456789',
    'split-token.js': "const t = 'ghp" + "_abcdefghijklmnopqr' +\n  'stuvwxyz0123456789';",
    'host.txt': 'on ' + 'quill' + 'box',
    'net.txt': `https://a.${NET}`,
    'ip.txt': ['100', '71', '2', '3'].join('.'),
    'resume.txt': 'x\nmove of nine' + ' billing services\n',
    'resume-split.ts': '// move of nine' + '\n// billing services\n',
    'answer.json': JSON.stringify('because "slow" queues\n' + 'are what'),
    'sent.txt': 'From dana ' + 'whitlock',
    'line-end.txt': 'cd /home/' + 'alex\nls\nto a@b.test\n\nNext\na task' + '-notification-handler-for-web\n',
    'html.html': '<p>move of <b>nine' + '</b>&nbsp;billing services</p>',
    'wide-phone.txt': 'call (415)-222' + ' - 0199',
    'address.txt': 'https://boards.test/quand' + 'rix/1',
    'sent-part.txt': 'office asked' + ' me to come',
    'kept.txt': 'one\nmove of\nnine billing' + ' services\n',
    'employer.txt': 'at quill harbor ' + 'freight',
    'job.txt': 'jobs.quillboard.com/acme/' + '99812',
  };
  const first = r.commit({ ...planted, ['quill' + 'box.txt']: 'nine' + ' quill harbor ' + 'freight', 'fine.txt': 'you@example.com 555-0100 /home/alex Where did you hear about it' });
  const second = r.commit(Object.fromEntries([...Object.keys(planted), 'quill' + 'box.txt'].map((f) => [f, 'gone\n'])), 'tidy up\n\nfor Zorbl' + 'at Inc, on quill' + 'box');
  const end = r.push(['work']);
  assert.equal(end.status, 2, end.stderr);
  const [a, b] = [first.slice(0, 10), second.slice(0, 10)];
  const db = (c) => `text of ${c} in the live database`;
  const want = [
    ['path.txt:2', 'a home folder'], ['mail.txt:1', 'an email address'], ['own-mail.txt:1', 'an email address'], ['own-mail.txt:1', "the user's email or phone"], ['own-mail.txt:1', db('profile.apply_json')],
    ['phone.txt:1', 'a phone number'], ['phone.txt:1', "the user's email or phone"], ['phone.txt:1', db('profile.apply_json')], ['other-phone.txt:1', 'a phone number'], ['token.txt:1', 'a key or token'], ['split-token.js:1', 'a key or token'],
    ['host.txt:1', "a machine's name"], ['net.txt:1', 'a tailnet name'], ['net.txt:1', "a machine's name"], ['ip.txt:1', 'a tailnet address'],
    ['resume.txt:2', db('profile.resume_text')], ['resume-split.ts:1', db('profile.resume_text')], ['answer.json:1', db('saved_answers.answer')], ['sent.txt:1', db('sent_forms.form_json')],
    ['sent-part.txt:1', db('sent_forms.form_json')], ['kept.txt:3', db('profile.resume_text')],
    ['html.html:1', db('profile.resume_text')], ['wide-phone.txt:1', 'a phone number'], ['address.txt:1', 'a company of the job list'],
    ['(a file name that is itself private):1', db('career.career_json')], ['employer.txt:1', db('career.career_json')], ['job.txt:1', db('jobs.url')],
  ].map(([at, what]) => `  ${at} (commit ${a}): ${what}`);
  want.push(`  commit ${a}, a file name: a machine's name`, `  commit ${b}, its message: a machine's name`);
  const got = end.stderr.split('\n').filter((l) => l.startsWith('  '));
  assert.deepEqual(got.sort(), want.sort());
  assert.doesNotMatch(end.stderr + end.stdout, /patq|dana|harbor|quillbox|realmail|4410|ghp_/i);
  assert.equal(r.there('refs/heads/work'), '');
});

test('a company of the job list and an author that is not public yet are found; what main says already is not', () => {
  const r = clone();
  r.commit({ 'a.txt': '/home/' + 'public1 by Zorblat\n' });
  assert.equal(r.push(['work']).status, 0);
  // main no longer names it, so it is not public for this check
  r.commit({ 'README.md': 'x\n', 'a.txt': 'x\n' });
  r.git('push', '-q', 'origin', 'work:main');
  r.git('fetch', '-q');
  r.git('-c', 'user.email=' + ['pat', 'quill-laptop'].join('@'), 'commit', '-q', '--allow-empty', '-m', 'y');
  r.commit({ 'b.txt': 'Zorbl' + 'at again' });
  const end = r.push(['work']);
  assert.equal(end.status, 2);
  assert.match(end.stderr, /b\.txt:1 \(.*\): a company of the job list/);
  assert.match(end.stderr, /its author fields: a name or email no public commit has/);
  assert.equal(end.stderr.split('\n').filter((l) => l.startsWith('  ')).length, 2, end.stderr);
});

test('a clean branch is pushed as the commit that was checked; --dry-run pushes nothing; a file that is no text waits for --seen', () => {
  const r = clone();
  const one = r.commit({ 'kept.txt': 'moved\none\n', 'pic.bin': Buffer.from([1, 0, 2]) });
  r.git('tag', '-am', 'x', 'named', r.commit({ ['quill' + 'box.bin']: Buffer.from([0]) }));
  assert.doesNotMatch(r.push(['named']).stderr, /quillbox/);
  r.git('reset', '-q', '--hard', one);
  const unread = r.push(['work']);
  assert.equal(unread.status, 2);
  assert.match(unread.stderr, /pic\.bin: no text/);
  const dry = r.push(['--dry-run', '--seen', 'pic.bin', 'work']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(r.there('refs/heads/work'), '');
  assert.equal(r.push(['--seen', 'pic.bin', `${one}:refs/heads/other`]).status, 0);
  assert.equal(r.there('refs/heads/other'), one);
  r.git('reset', '-q', '--hard', 'main');
  const two = r.commit({ 'kept.txt': 'rebased\n' });
  assert.notEqual(r.push([`${two}:refs/heads/other`]).status, 0);
  assert.match(r.push(['--replace', `${two}:refs/heads/other`]).stdout, new RegExp(`^pushed ${two} to refs/heads/other$`, 'm'));
  assert.equal(r.there('refs/heads/other'), two);
  r.git('tag', '-am', 'from /home/' + 'patq', 'v1');
  assert.match(r.push(['v1']).stderr, /tag \w+, its message:?.*a home folder/);
  assert.equal(r.push([`HEAD:refs/heads/on-quill${'box'}`]).status, 2);
  r.git('tag', '-am', 'x', 'outer', 'v1');
  assert.match(r.push(['outer']).stderr, /a home folder/);
  r.git('tag', 'file', 'HEAD:kept.txt');
  assert.equal(r.push(['file']).status, 2);
  r.git('tag', 'v2');
  assert.equal(r.push(['v2']).status, 0);
  r.git('reset', '-q', '--hard', 'main');
  r.git('commit', '-q', '--amend', '--allow-empty', '-m', 'another root');
  const main = r.there('refs/heads/main');
  for (const no of [['HEAD:refs/heads/main'], ['--replace', 'HEAD:refs/heads/main'], [':refs/heads/main'], [':refs/tags/v2'], ['--replace', 'HEAD:refs/tags/v2']]) assert.notEqual(r.push(no).status, 0, no.join(' '));
  assert.equal(r.there('refs/heads/main'), main);
  assert.equal(r.there('refs/tags/v2'), two);
  assert.equal(r.push([':refs/heads/other']).status, 0);
  assert.equal(r.there('refs/heads/other'), '');
});

test('with pushes turned off in the shared settings only this script pushes, from every worktree and with --no-verify too', () => {
  const r = clone();
  r.git('config', 'url.off: use scripts/push.mjs.pushInsteadOf', `${r.dir}`);
  const tree = `${r.dir}-tree`;
  r.git('worktree', 'add', '-q', '--detach', tree);
  for (const to of ['origin', `${r.dir}.git`]) assert.notEqual(r.run('-C', tree, 'push', '--no-verify', to, 'HEAD:refs/heads/w').status, 0);
  assert.equal(r.there('refs/heads/w'), '');
  assert.equal(r.push(['HEAD:refs/heads/w']).status, 0);
  assert.notEqual(r.there('refs/heads/w'), '');
});

test('a file name that main has is public: the file can be changed, and its new lines are still read', () => {
  const name = 'src/led-the-move-of-nine-billing-services.ts';
  const { git, commit, push } = clone();
  commit({ [name]: 'one\n' });
  const first = push(['work']);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /, a file name: text of profile\.resume_text/);
  git('push', '-q', 'origin', 'work:main');
  git('fetch', '-q', 'origin');
  commit({ [name]: 'two\n' });
  const second = push(['work']);
  assert.equal(second.status, 0, second.stderr);
  commit({ [name]: `two\n${RESUME}\n` });
  assert.equal(push(['work']).status, 2);
});

test("a form's question may be written, also where the AI repeated it; what the user wrote may not, also where a question repeats it", () => {
  const { commit, push } = clone();
  commit({ 'rule.txt': 'How many years have you run a harbour crane at night?\n' });
  const ok = push(['work']);
  assert.equal(ok.status, 0, ok.stderr);
  // Said by half of all posts: no finding, until the words around it are one post's.
  commit({ 'rule.txt': 'Will you be authorized to work in the US without help?\n' });
  assert.equal(push(['work']).status, 0);
  commit({ 'rule.txt': 'to work in the US without the harbour office\n' });
  assert.match(push(['work']).stderr, /rule\.txt:1 .*: text of runs\.output_json/);
  commit({ 'rule.txt': 'led the move of nine billing services\n' });
  const no = push(['work']);
  assert.equal(no.status, 2);
  assert.match(no.stderr, /rule\.txt:1 .*: text of profile\.resume_text/);
  commit({ 'rule.txt': 'the harbour office asked me to come back\n' });
  assert.match(push(['work']).stderr, /rule\.txt:1 .*: text of sent_forms\.form_json/);
});

test('a picture that main has already can be merged and moved', () => {
  const r = clone();
  r.git('switch', '-q', 'main');
  r.commit({ 'pic.bin': Buffer.from([0, 1]) });
  r.git('push', '-q', 'origin', 'main');
  r.git('switch', '-q', 'work');
  r.commit({ 'w.txt': 'w' });
  r.git('merge', '-q', '-m', 'm', 'main');
  r.git('mv', 'pic.bin', 'moved.bin');
  r.commit({});
  assert.equal(r.push(['work']).status, 0);
});

test('a long line takes no long time', { timeout: 20_000 }, () => {
  const r = clone();
  r.commit({ 'a.txt': `${'ab12'.repeat(50_000)}\n${' '.repeat(50_000)}x` });
  assert.equal(r.push(['work']).status, 0);
});

test('nothing is pushed when the check cannot run', () => {
  const r = clone();
  r.commit({ 'a.txt': 'fine' });
  for (const [why, env, says] of [
    ['no database', home({ db: false }), /no live database/],
    ['no resume in it', home({ resume: '' }), /nothing in profile\.resume_text/],
    ['no tailscale', home({ tailscale: false }), /the check failed/],
  ]) {
    const end = r.push(['work'], env);
    assert.equal(end.status, 2, why);
    assert.match(end.stderr, says, why);
  }
  r.git('remote', 'set-url', 'origin', '/nowhere');
  assert.equal(r.push(['work']).status, 2);
  r.git('remote', 'set-url', 'origin', `${r.dir}.git`);
  assert.equal(r.there('refs/heads/work'), '');
});
