import { describe, expect, it } from 'vitest';
import { CALL_BOUND, cpuMs, reference } from './test/fixture';
import { cutAt, redactLine, redactLines, redactPath } from './redact';

const b = (s: string, n: number) => s.repeat(n);
// [input, the secret part that must be gone] - token shapes are built at runtime
const HIDE: [string, string][] = [
  ['mail jane.doe@acme.example', 'jane'], ['jane%40acme.example', 'jane'], ['jane [at] acme.example', 'jane'],
  ['+1 604 555 1212', '555'], ['604-555-1212', '555'], ['10.0.3.17', '10.0'], ['fe80::1ff:fe23:4567:890a', 'fe23'],
  ['DCR-4064', '4064'], ['DCR-4064-notes.md', '4064'], ['DCR-4064_notes.md', '4064'], ['DCR-4064-2026-11-30.md', '4064'], ['dcr-4064', '4064'], ['AC_1234', '1234'],
  ['see https://bob:hunter22@host.example/x', 'hunter22'],
  ['see https://bob:hunter22@localhost/x', 'bob'], ['https://x.example/a?sig=zz99yy', 'zz99yy'],
  ['authorization: abcdef', 'abcdef'], ['Authorization: token abcdef123', 'abcdef123'],
  ['+16045551212', '604'], ['(604)555-1212', '555'],
  ['Authorization: Bearer abcd1234efgh', 'abcd1234'], ['Authorization: Basic dXNlcjpwYXNz', 'dXNlcj'],
  ['https://x.example/a?token=abc123', 'abc123'], ['db_password=hunter22', 'hunter22'], ['x-api-key: kk99zz', 'kk99zz'],
  ['"password": "xyzzy"', 'xyzzy'], ['{"apiKey":"vvvv1"}', 'vvvv1'], ['password = xyzzy', 'xyzzy'],
  ['api.internal', 'api'], ['db.prod.rds.amazonaws.com', 'prod'],
  [b('QUJD', 12), 'QUJD'],
  ['sk-' + 'ant-' + b('a', 24), 'aaaa'], ['gh' + 'p_' + b('A', 36), 'AAAA'], ['github_' + 'pat_' + '11' + b('A', 20), 'AAAA'],
  ['AK' + 'IA' + b('B', 16), 'BBBB'], ['eyJ' + b('a', 10) + '.' + b('b', 10) + '.' + b('c', 10), 'bbbbb'],
];
// credential-shaped values are built at runtime so no literal sits in this file
const pw = 'hun' + 'ter' + '22';
HIDE.push(
  ['mysql -u root -p' + pw + ' -h db', pw], ['mysqldump -uroot -p' + pw + ' app > x.sql', pw], ['mysqladmin -p' + pw + ' status', pw],
  ["mysql -u root -p'" + pw + "' app", pw], ['docker exec c mysql -p' + pw, pw],
  ['curl --password ' + pw + ' host', pw], ['tool --password "' + pw + '" x', pw], ['tool --passwd ' + pw, pw],
  ['sshpass -p ' + pw + ' ssh host', pw], ['sshpass -p' + pw + ' ssh host', pw], ["sshpass -p '" + pw + "' ssh host", pw],
  ['redis-cli -h cache -a ' + pw + ' ping', pw], ['redis-cli -a ' + pw, pw],
  ['mariadb -u root -p' + pw + ' app', pw], ['mariadb-dump -uroot -p' + pw + ' app', pw], ['mariadb-admin -p' + pw + ' status', pw],
  ['mysql ' + 'x'.repeat(900) + ' -p' + pw, pw],
  ['redis-cli -h cache --pass ' + pw + ' ping', pw], ['redis-cli -h cache AUTH ' + pw, pw],
  ['PWA_' + 'PASS=' + pw, pw], ['PASS=' + pw, pw], ['pass=' + pw, pw], ['GOOGLE_' + 'CREDENTIALS=' + pw, pw], ['credential: ' + pw, pw],
  ['curl -u admin:' + pw + ' https://x', pw], ['curl -s --user admin:' + pw + ' https://x', pw], ["curl -u 'admin:" + pw + "' https://x", pw],
  ['> AUTH ' + pw, pw], ['redis> AUTH ' + pw, pw], ['10.0.0.9:6379> AUTH ' + pw, pw], ['cache:6379> AUTH app ' + pw, pw], ['  127.0.0.1:6379> AUTH ' + pw, pw],
  ['docker login -u me -p ' + pw, pw], ['docker login reg.example -p ' + pw + ' -u me', pw], ['docker login --password ' + pw, pw],
  ['mongo -u admin -p ' + pw, pw], ['mongosh -u admin -p ' + pw + ' host', pw], ['mongosh --password ' + pw, pw], ['mongo --password ' + pw, pw],
  ['htpasswd -b users.txt bob ' + pw, pw], ['htpasswd -bc users.txt bob ' + pw, pw], ['htpasswd -nb bob ' + pw, pw],
  ['htpasswd -nb user ' + pw + ' > out', pw], ['htpasswd -nbB user ' + pw + ' | tee x', pw], ['htpasswd -nb user ' + pw, pw], ['htpasswd -b -B f user ' + pw, pw], ['htpasswd -bB f user ' + pw + ' && ok', pw],
  ['redis 127.0.0.1:6379> AUTH ' + pw, pw], ['127.0.0.1:6379> auth ' + pw, pw], ['127.0.0.1:6379> Auth default ' + pw, pw],
  ['mongodump -u a -p ' + pw, pw], ['mongorestore -u a -p ' + pw, pw], ['mongoexport -u a -p ' + pw, pw], ['mongoimport -u a -p ' + pw, pw], ['mongostat -u a -p ' + pw, pw], ['mongotop -u a -p ' + pw, pw], ['mongofiles -u a -p ' + pw, pw],
  ['curl -uadmin:' + pw + ' https://x', pw], ['curl -u :' + pw + ' https://x', pw], ['curl -u:' + pw + ' https://x', pw],
  ['the password is `Zq9' + 'xWv7Kp2`', 'Zq9' + 'xWv7Kp2'], ['Login creds: `Ab3' + '!defghij`', 'Ab3' + '!defghij'], ['credentials for staging are `Ab3' + 'xyzwvut` ok', 'Ab3' + 'xyzwvut'],
  ['creds (jo' + '@x.com / jo' + '@y.com ' + pw + ')', pw],
  ['KEY_' + 'PASSPHRASE=' + pw, pw], ['passphrase: ' + pw, pw], ['"passphrase": "' + pw + '"', pw],
  ['Run `htpasswd -b f user ' + pw + '` to add.', pw], ['htpasswd -bc f user ' + pw + ' 2>/dev/null', pw], ['htpasswd -bc f user ' + pw + ' 2>&1', pw],
  ['htpasswd -nbB -C 12 user ' + pw, pw], ['htpasswd -b f user ' + pw + ' # add', pw], ["htpasswd -b f user 'ab|" + pw + "' x", pw], ['htpasswd -b f user "ab;' + pw + '" x', pw],
  ['{\\"password\\":\\"' + pw + '\\"}', pw],
  ['the password is is above and below so we say one two three `Zq9' + 'xWv7Kp2`', 'Zq9' + 'xWv7Kp2'],
  // password after a redacted email, on a line that names a login
  ['login `jo' + '@x.com` / `' + pw + '`', pw], ['password: jo' + '@x.com / ' + pw, pw], ['creds jo' + '@x.com : ' + pw, pw], ['Login: jo' + '@x.com/' + pw, pw],
);
const KEEP = ['Updated 2026-11-30', 'in 2023', 'from 2019-2023', 'port 3340', 'June 2026', '/tmp/claude-1000', '12:30:45', 'Version 1.2.3.4', 'ISO-8601', 'UTF-8', 'SHA-256', 'Session: Monday standup', 'Pass: 12 tests', 'max_tokens: 200', 'Co-Authored-By: x', '/home/user/src/personal/atlas/', '127.0.0.1', '+2026-11-30', '+1 604 555', '/' + b('QUJD', 12), 'at 12:30:45:: done', 'abc::def', 'dead::beef', 'a:b:c::',
  'mysql -u root -p', 'mysql -u root -p mydb', 'mysql -P 3306 -h host', 'mysql -P3306', 'mysql -p -D app', 'the password field', 'use --password-stdin', 'tool --password --verbose',
  'sshpass -f file ssh host', 'redis-cli -h host -p 6379', 'redis-cli -a --raw', 'ls -p x', 'grep -a foo',
  'htpasswd -nb user > out', 'htpasswd -b f', 'htpasswd -nb', 'AUTH flow > notes', 'the password is `short1A`', 'the password is `alllowercasetoken`', 'password file `/etc/Foo9/bar.conf`', 'see `Zq9' + 'xWv7Kp2` for details', 'creds are one two three four five six seven eight nine ten eleven twelve thirteen fourteen `Zq9' + 'xWv7Kp2`', 'curl -u admin https://x', 'curl -u admin: https://x', 'curl -s https://x/a:b', 'AUTH flow notes', 'redis-cli -h h AUTH', 'docker login -u me', 'docker login --password-stdin', 'docker run -p 8080:80 x', 'mongo -p', 'mongosh --port 27017', 'htpasswd users.txt bob', 'htpasswd -D users.txt bob', 'passphrase policy applies', 'STRIPE_KEY=abc123', 'bypass=1', 'passed=12', 'compass=north', 'redis-cli --pass', 'redis-cli -h host'];

// survivors of the mutation walk: each row fails when its one defence is removed
const bearer = 'abcd' + '1234efgh', basic = 'dXNl' + 'cjpwYXNz';
HIDE.push(['send Bearer ' + bearer + ' to the api', bearer], ['use Basic ' + basic + ' in the header', basic]);
KEEP.push('Reset the password with `reset_password1` first.', 'Auth          : see section 3', 'section 10.20.30.400 of the spec', 'see 300.2.3.4', 'htpasswd /etc/nginx/.htpasswd alice then reload');

describe('redactLine table', () => {
  it.each(HIDE)('hides %s', (input, secret) => {
    const out = redactLine(input);
    expect(out).toContain('[hidden]');
    expect(out).not.toContain(secret);
  });
  it.each(KEEP)('keeps %s', (input) => expect(redactLine(input)).toBe(input));
  it('caps input at 4,000 chars', () => expect(redactLine('x y '.repeat(2000)).length).toBe(4000));
});

describe('prose rule spans', () => {
  it('two keywords reaching one token hide it once and keep the text after', () => {
    expect(redactLine('password credentials `Zq9' + 'xWv7Kp2` then more text')).toBe('password credentials `[hidden]` then more text');
  });
});

// CPU time, not wall clock: it moves far less than wall time; a busy sibling thread can double it.
// Ratio: whole line vs its first 250 chars run 16x as often. 16 x 250 = CAP (src/redact.ts:3), so both sides cover the same 4,000 chars.
// It stays near 1 when cost is linear and jumps for n^2 inside the cap or a removed cap, whatever the core speed.
// legit up to ~190 (sibling busy after calibration); the 10x mutant 650+ on the 1. line, 790+ on a-
const scaling = (line: string) => {
  const part = line.slice(0, 250);
  redactLine(line); redactLine(part); // warm up
  let r = 0; const t0 = cpuMs();
  do { redactLine(line); r++; } while (cpuMs() - t0 < 20);
  const whole = cpuMs() - t0;
  expect(whole / r / reference()).toBeLessThan(CALL_BOUND); // a constant-factor slowdown (rules run 10x) keeps the ratio but not this
  const t1 = cpuMs();
  for (let i = 0; i < 16 * r; i++) redactLine(part);
  return whole / (cpuMs() - t1);
};
const linear = (line: string, max: number) => expect(Math.min(scaling(line), scaling(line), scaling(line))).toBeLessThan(max);

// Known gap: sshpass, redis-cli, docker, ipv6 and after-login rules have no unit. Their bounded windows are
// not quadratic on the lines these units feed, and a `docker login ` line scores ~2.6 unchanged because its
// nested {0,200}? windows saturate inside the 250-char prefix, so it would fail on legit code.
describe('linear time', () => {
  // Bounds: mysql 1.4 because the old form scores 1.56-2.1 against legit 0.8-0.9; curl 2 because legit reaches 1.3 and the mutant about 3.
  it.each([['mysql ', 1.4], ['mysql -p ', 1.4], ['mariadb ', 1.4], ['x -p', 1.4], ["mysql -p' ", 1.4], ['curl ', 2]] as const)('%s x many: cost grows linearly', (u, max) => linear(u.repeat(Math.ceil(4000 / u.length)), max));
});

describe('ticket id followed by a separator', () => {
  it('hides only the ticket part', () => {
    expect(redactLine('DCR-4064-notes.md')).toBe('[hidden]-notes.md');
    expect(redactLine('DCR-4064_notes.md')).toBe('[hidden]_notes.md');
    expect(redactLine('DCR-4064-2026-11-30.md')).toBe('[hidden]-2026-11-30.md');
  });
  it('a letter or digit right after still stops the match', () => {
    expect(redactLine('DCR-4064x')).toBe('DCR-4064x');
    expect(redactLine('DCR-40641')).toBe('[hidden]');
  });
});

describe('redactPath', () => {
  it('redacts per segment and keeps the slashes', () => {
    expect(redactPath('a/DCR-4064/jane@acme.example')).toBe('a/[hidden]/[hidden]');
    expect(redactPath('2026-11/x.md')).toBe('2026-11/x.md');
  });
});

describe('redactLines PEM', () => {
  const key = '-----BEGIN RSA PRIV' + 'ATE KEY-----';
  it('hides the block lines only', () => {
    const l = ['a', 'b', key, 'MIIB', 'zzzz', 'qqqq', '-----END RSA PRIVATE KEY-----', 'tail'];
    expect(redactLines(l)).toEqual(['a', 'b', '[hidden]', '[hidden]', '[hidden]', '[hidden]', '[hidden]', 'tail']);
  });
  it('PGP block', () => {
    expect(redactLines(['-----BEGIN PGP PRIVATE KEY BLOCK-----', 'x', '-----END PGP PRIVATE KEY BLOCK-----', 'k'])).toEqual(['[hidden]', '[hidden]', '[hidden]', 'k']);
  });
  it('unterminated BEGIN hides to the end', () => {
    expect(redactLines(['a', key, 'x', 'y'])).toEqual(['a', '[hidden]', '[hidden]', '[hidden]']);
  });
  it('BEGIN past char 4,000 is detected', () => {
    expect(redactLines(['x'.repeat(4100) + key, 'body', 'ok'])).toEqual(['[hidden] [line cut]', '[hidden]', '[hidden]']);
  });
  it('BEGIN and END on one line end the block', () => {
    expect(redactLines([key + 'AAAA-----END RSA PRIVATE KEY-----', 'after'])).toEqual(['[hidden]', 'after']);
  });
  it('a public key block is not hidden', () => {
    expect(redactLines(['-----BEGIN PUBLIC KEY-----', 'x'])).toEqual(['-----BEGIN PUBLIC KEY-----', 'x']);
  });
  it('ordinary lines still go through redactLine', () => expect(redactLines(['DCR-4064'])).toEqual(['[hidden]']));
});

describe('redactLine timing', () => {
  it.each([['a-', 50000], ['1.', 50000], ['@', 50000], ['a:', 50000], ['a', 50000], ['1 ', 50000]] as const)('%s x %i: cost grows linearly', (u, n) => {
    linear(u.repeat(n), 2);
  });
});

describe('cutAt', () => {
  it('keeps short lines', () => expect(cutAt('abc def', 10)).toBe('abc def'));
  it('cuts at the last whitespace before max', () => expect(cutAt('aaa bbb ccc', 9)).toBe('aaa bbb'));
  it('cuts cleanly when whitespace sits exactly at max', () => expect(cutAt('aaa bbb ccc', 7)).toBe('aaa bbb'));
  it('hard cuts when no whitespace', () => expect(cutAt('abcdefghij', 4)).toBe('abcd'));
});

describe('redactLines markdown tables', () => {
  const v1 = 'zq' + 'x81', v2 = 'wv' + 'k92';
  const tbl = ['| user | Password | note |', '|------|:--------:|------|', `| bob | ${v1} | a |`, `| amy | ${v2} | b |`, '', `| bob | ${v1} | after the table |`];
  it('hides the secret column cell in body rows until the table ends', () => {
    const o = redactLines(tbl);
    expect(o[0]).toBe(tbl[0]);
    expect(o[1]).toBe(tbl[1]);
    expect(o[2]).toBe('| bob | [hidden] | a |');
    expect(o[3]).toBe('| amy | [hidden] | b |');
    expect(o[5]).toBe(tbl[5]);
  });
  it.each(['Token', 'API key', 'Secret', 'pwd', 'api_key', '`Password`', 'Password (prod)', 'Authorization'])('header %s', (h) => {
    const o = redactLines([`| a | ${h} |`, '|---|---|', `| 1 | ${v1} |`]);
    expect(o[2]).toBe('| 1 | [hidden] |');
  });
  it('a table with no secret column is unchanged', () => {
    const t = ['| a | b |', '|---|---|', '| xyz | qrs |'];
    expect(redactLines(t)).toEqual(t);
  });
  it('words that merely contain a secret word do not make a column secret', () => {
    const t = ['| Author | Authority |', '|---|---|', '| xyz | qrs |'];
    expect(redactLines(t)).toEqual(t);
  });
  it('works without outer pipes, and a row short of the column is left alone', () => {
    expect(redactLines(['a | token', '--- | ---', `1 | ${v1}`, 'only-one'])[2]).toBe('1 | [hidden]');
    expect(redactLines(['| a | token |', '|---|---|', '| 1 |'])[2]).toBe('| 1 |');
  });
  it('a second table starts afresh', () => {
    const o = redactLines(['| a | token |', '|---|---|', `| 1 | ${v1} |`, '', '| a | b |', '|---|---|', '| 1 | keepme |']);
    expect(o[6]).toBe('| 1 | keepme |');
  });
  it('a secret-looking header row followed by a hyphenated row is not a table without a separator', () => {
    const w = 'hun' + 'ter2';
    const t = ['| password | note |', '| a-b | c |', `| ${w} | x |`];
    expect(redactLines(t)).toEqual(t);
  });
  it('an escaped pipe does not split a cell, so the secret column stays aligned', () => {
    const v = 'zq' + 'x81';
    const o = redactLines(['| a | password |', '|---|---|', `| x\\|y | ${v} |`]);
    expect(o[2]).toBe('| x\\|y | [hidden] |');
  });
  it('a pipe line that is not a table (no separator row) is unchanged', () => {
    const t = ['| token | x |', '| 1 | keepme |'];
    expect(redactLines(t)[1]).toBe(t[1]);
  });
});

describe('redactLines key/value table rows', () => {
  const v = 'zq' + 'x81';
  it.each(['Password', 'VAPID_PRIVATE_KEY', '`API key`', '**Token**', '__Password__', 'Credentials', 'GOOGLE_CREDENTIALS'])('first cell %s hides the rest', (k) => {
    const o = redactLines(['| Key | Value | Note |', '|---|---|---|', `| ${k} | ${v} | n${v} |`, '| Host | example | ok |']);
    expect(o[2]).toBe(`| ${k} | [hidden] | [hidden] |`);
    expect(o[3]).toBe('| Host | example | ok |');
  });
  it('works without outer pipes and ends with the table', () => {
    const o = redactLines(['Key | Value', '--- | ---', `Password | ${v}`, '', `Password | ${v}`]);
    expect(o[2]).toBe('Password | [hidden]');
    expect(o[4]).toBe(`Password | ${v}`);
  });
  it('no keyword on the line: the token after a redacted email stays', () => {
    expect(redactLine('see jo' + '@x.com / plain')).toBe('see [hidden] / plain');
    expect(redactLine('login jo' + '@x.com / ' + v)).toBe('login [hidden] / [hidden]');
  });
  it('a first cell that only contains a secret word is not a key', () => {
    const t = ['| k | v |', '|---|---|', '| Author | jane |', '| Password policy | ok |'];
    expect(redactLines(t).slice(2)).toEqual(t.slice(2));
  });
  it('combines with a secret column', () => {
    expect(redactLines(['| k | Token |', '|---|---|', `| Password | ${v} |`])[2]).toBe('| Password | [hidden] |');
  });
});
