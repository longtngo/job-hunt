import { bareName, companyKey, rejectName, roleKey } from './role-key';

describe('roleKey', () => {
  it.each([
    ['case', ['Acme', 'Senior Engineer'], ['ACME', 'senior engineer']],
    ['punctuation', ['Acme, Inc.', 'Senior Engineer (Backend)'], ['Acme Inc', 'Senior Engineer - Backend']],
    ['extra and odd spaces', ['  Acme\t Inc ', 'Senior\n\nEngineer'], ['Acme Inc', 'Senior Engineer']],
    ['an accent written as one or two code points', ['Café Co', 'Engineer'], ['Café Co', 'Engineer']],
  ])('same key across %s', (_, a, b) => {
    expect(roleKey(a[0], a[1])).toBe(roleKey(b[0], b[1]));
    expect(roleKey(a[0], a[1])).not.toBeNull();
  });

  it('keeps accents and other letters as they are', () => {
    expect(roleKey('Café', 'Ingénieur')).toBe('café\ningénieur');
    expect(roleKey('Café', 'Engineer')).not.toBe(roleKey('Cafe', 'Engineer'));
    expect(roleKey('株式会社', 'エンジニア')).toBe('株式会社\nエンジニア');
    expect(roleKey('Tata', 'हिंदी अनुवादक')).toBe('tata\nहिंदी अनुवादक'); // vowel signs are combining marks, not punctuation
  });

  it('keeps company and title apart, so words cannot move between them', () => {
    expect(roleKey('Acme Eng', 'Lead')).not.toBe(roleKey('Acme', 'Eng Lead'));
  });

  it.each([
    ['', 'Engineer'], ['Acme', ''], ['  ', 'Engineer'], ['Acme', '!!! ---'], [null, 'Engineer'], ['Acme', undefined],
  ])('no key when company or title is empty: %j / %j', (company, title) => {
    expect(roleKey(company, title)).toBeNull();
  });
});

describe('companyKey', () => {
  it.each([
    ['Datadog, Inc.', 'datadog'], ['DATADOG INC.', 'datadog'], ['Datadog', 'datadog'], ['Acme Co., Ltd.', 'acme'],
    ['Nestlé S.A.', 'nestlé'], ['Inc', 'inc'], ['U S A Holdings', 'usa holdings'], ['', ''], ['—', ''],
    ['Acme Incorporated', 'acme'], ['Acme LLP', 'acme'], ['Acme N.V.', 'acme'], ['Acme S.p.A.', 'acme'], ['Acme Pty Ltd', 'acme'],
    ['Acme GmbH & Co. KG', 'acme'], ['Acme Oy', 'acme'], ['Acme AB', 'acme'], ['ACME ＩＮＣ', 'acme'], ['Ａｃｍｅ', 'acme'],
  ])('%j -> %j', (name, key) => {
    expect(companyKey(name)).toBe(key);
    expect(companyKey(key)).toBe(key); // a key keys to itself, so rejectName may be given keys or names
  });
  it('a suffix word alone is the name, and a suffix only ends a name', () => {
    for (const s of ['Inc', 'Incorporated', 'LLP', 'KG', 'Oy']) expect(companyKey(s)).toBe(s.toLowerCase());
    expect(companyKey('Oy Acme')).toBe('oy acme');
  });
});

describe('rejectName', () => {
  it.each([
    '', '—', 'Confidential', 'Confidential Client', 'Confidential Client, Inc.', 'Stealth, Inc.', 'Stealth Startup', 'Our client', 'The Company', 'Hiring Company',
  ])('rejects the placeholder %j', (n) => expect(rejectName(n, [], false)).toBe(true));
  it('judges a typed placeholder too', () => expect(rejectName('Confidential Client', [], true)).toBe(true));
  it.each(['Ladders', 'Ladders, Inc.', 'a client company of Ladders'])('rejects the poster %j', (n) => expect(rejectName(n, ['ladders'], false)).toBe(true));
  it('matches a multi-word poster as a whole run of tokens', () => expect(rejectName('Robert Half International', ['robert half'], false)).toBe(true));
  it.each([
    ['Unknown Worlds Entertainment', []], ['Anonymous Content', []], ['Stealth Software Technologies', []],
    ['Dicerna Pharmaceuticals', ['dice']], ['HiredScore', ['hired']], ['Half Moon Robert', ['robert half']],
  ])('accepts %j against posters %j', (n, p) => expect(rejectName(n, p, false)).toBe(false));
  it('a typed name skips the poster check', () => expect(rejectName('Robert Half', ['robert half'], true)).toBe(false));
  it('keys the posters itself, so a raw poster name matches like its key', () => {
    expect(rejectName('Ladders', ['Ladders, Inc.'], false)).toBe(true);
    expect(rejectName('a client of Robert Half', ['ROBERT HALF'], false)).toBe(true);
    expect(rejectName('Dicerna', ['Dice, Inc.'], false)).toBe(false);
  });
  it('cuts a poster\'s description before keying it, as the employer\'s is cut: "Ladders (theladders.com)" is the poster Ladders', () => {
    expect(rejectName('Ladders', ['Ladders (theladders.com)'], false)).toBe(true);
    expect(rejectName('Robert Half', ['Robert Half - a staffing agency'], false)).toBe(true);
    expect(rejectName('Trase Systems', ['Ladders (theladders.com)'], false)).toBe(false);
  });
  it.each([
    ['-Acme $HOME | [x] *', 'Acme Home', true], ['Line\nCo (a firm)', 'Line Co', true], ['Dice (dice.com)', 'Dicerna', false],
  ])('hostile poster %j against %j: %s', (p, n, want) => expect(rejectName(n, [p], false)).toBe(want));
  it('a company named "Mode" is a name, not a placeholder', () => {
    expect(rejectName('Mode', [], false)).toBe(false);
    expect(rejectName('Mode Analytics', [], true)).toBe(false);
  });
  it('ignores an empty poster key', () => expect(rejectName('Initech', [''], false)).toBe(false));
  it.each(['Evil $HOME', 'a|b [x] *', '-rf', 'line\nbreak Co'])('hostile name %j is judged without error', (n) => {
    expect(rejectName(n, ['ladders'], false)).toBe(false);
  });
});

describe('bareName', () => {
  it.each([
    // live client-search answers, 2026-11-25
    ['Trase Systems (an incubated portfolio company of Red Cell Partners)', 'Trase Systems'],
    ['Trase Systems (a Red Cell Partners portfolio company)', 'Trase Systems'],
    ["Ladders (theladders.com), aggregating/reposting a client company's job listing", 'Ladders'],
    ['Acme [via Ladders]', 'Acme'],
    ['Acme — the hiring company behind the post', 'Acme'],
    ['Acme – a fintech', 'Acme'],
    ['Acme - a fintech startup', 'Acme'],
    ['Acme, a Red Cell Partners company', 'Acme'],
    ['Acme, an incubated startup', 'Acme'],
    ['  Acme  ', 'Acme'],
  ])('%j -> %j', (raw, name) => expect(bareName(raw)).toBe(name));

  it.each([
    'Acme', 'Acme, Inc.', 'Robert Half', 'Coca-Cola', 'Acme - Europe', 'Acme — Berlin GmbH', 'Mercedes-Benz', 'A, B and C', 'Acme, Andover', 'AT&T',
  ])('a name with no descriptive tail is kept: %j', (n) => expect(bareName(n)).toBe(n));

  it.each(['(Stealth)', '[Confidential]', '(a client)'])('a name that would strip to nothing is kept whole: %j', (n) => expect(bareName(n)).toBe(n));

  it.each([
    ['Evil $HOME', 'Evil $HOME'], ['a|b *', 'a|b *'], ['-rf', '-rf'], ['-rf (a flag)', '-rf'], ['Acme [x] *', 'Acme'], ['Acme $x (a $y | [z])', 'Acme $x'],
    ['Line\nbreak Co', 'Line\nbreak Co'], ['Acme (one\ntwo)', 'Acme'], ['Acme - a fintech\nin Berlin', 'Acme'], ['  ', '  '],
  ])('hostile %j -> %j', (raw, name) => expect(bareName(raw)).toBe(name));

  it.each([
    ['spaces then a name', `${' '.repeat(100_000)}x`],
    ['spaces then a bracket', `${' '.repeat(100_000)}(x`],
    ['tabs then a name', `${'\t'.repeat(100_000)}a`],
  ])('a 100,000-character run of %s strips in under 50 ms', (_l, raw) => {
    const t = performance.now();
    bareName(raw);
    expect(performance.now() - t).toBeLessThan(50);
  });
});
