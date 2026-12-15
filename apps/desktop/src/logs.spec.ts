import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostileDir } from './test-dir';
import { RotatingLog, redactHome } from './logs';

describe('RotatingLog', () => {
  it('appends lines, creating the folder', () => {
    const f = join(hostileDir(), 'sub', 'app log.txt');
    const log = new RotatingLog(f);
    log.write('a');
    log.write('b $x\n|');
    expect(readFileSync(f, 'utf8')).toBe('a\nb $x\n|\n');
  });
  it('rotates to .1 past maxBytes, keeping exactly one old file', () => {
    const f = join(hostileDir(), 'l.txt');
    const log = new RotatingLog(f, 20);
    for (const l of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee']) log.write(l); // 9 bytes each
    expect(readFileSync(f, 'utf8')).toBe('eeeeeeee\n');
    expect(readFileSync(`${f}.1`, 'utf8')).toBe('cccccccc\ndddddddd\n');
    expect(existsSync(`${f}.2`)).toBe(false);
  });
  it('counts the size of an existing file, and counts bytes not characters', () => {
    const f = join(hostileDir(), 'l.txt');
    writeFileSync(f, 'x'.repeat(15));
    const log = new RotatingLog(f, 20);
    log.write('é'); // 3 bytes -> 18, fits
    expect(existsSync(`${f}.1`)).toBe(false);
    log.write('yy'); // 3 more -> 21 > 20
    expect(readFileSync(`${f}.1`, 'utf8')).toBe(`${'x'.repeat(15)}é\n`);
    expect(readFileSync(f, 'utf8')).toBe('yy\n');
  });
  it('never throws when the file cannot be written, and still writes later', () => {
    const dir = hostileDir();
    const blocked = join(dir, 'file');
    writeFileSync(blocked, '');
    expect(() => new RotatingLog(join(blocked, 'l.txt')).write('x')).not.toThrow(); // parent is a file
    const ok = join(dir, 'ok.txt');
    new RotatingLog(ok).write('y');
    expect(statSync(ok).size).toBe(2);
  });
});

describe('redactHome', () => {
  it('replaces every home occurrence at a path boundary', () => {
    expect(redactHome('open /home/long/a and /home/long', '/home/long')).toBe('open ~/a and ~');
  });
  it('leaves longer sibling names alone', () => {
    expect(redactHome('/home/longer/x /home/long-x', '/home/long')).toBe('/home/longer/x /home/long-x');
  });
  it('treats a hostile home literally (regex metacharacters, trailing slash)', () => {
    const home = '/h/-a b\n$x|[y]*.+';
    expect(redactHome(`p ${home}/f and /h/-a b\n$x|[y]*.+zz /h/Xa b`, `${home}/`)).toBe('p ~/f and /h/-a b\n$x|[y]*.+zz /h/Xa b');
  });
  it('does nothing for an empty or root home', () => {
    expect(redactHome('/a/b', '')).toBe('/a/b');
    expect(redactHome('/a/b', '/')).toBe('/a/b');
  });
});
