// What the public page must keep true. Run: node --test site/site.spec.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const read = (path) => readFileSync(at(path), 'utf8');
// what a browser ignores must not satisfy a check
const html = read('public/index.html').replace(/<!--[\s\S]*?-->/g, '');
// comments out, strings kept whole, so that `//` inside a string is still seen; only JavaScript has line comments
const STRING = String.raw`("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\])*\x60)`;
const code = (path, comment) => read(path).replace(new RegExp(`${STRING}|${comment}`, 'g'), (_, string) => string ?? ' ');
const BLOCK = String.raw`\/\*[\s\S]*?\*\/`;
const css = code('public/style.css', BLOCK);
const js = code('public/site.js', String.raw`${BLOCK}|\/\/[^\n]*`);
// an address of another host, with a scheme or without, in quotes, url() or image-set()
const ELSEWHERE = /:\/\/|["'`(]\s*\/\//;
const SITE = 'https://longtngo.github.io/job-hunt/';
const CSP = "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";
// a file of the site's own, by relative address: the one kind of address the page may load
const OWN = /^(img\/)?[a-zA-Z0-9-]+\.[a-z0-9]+$/;

const tags = [...html.matchAll(/<([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g)].map(([, name, rest]) => ({
  name: name.toLowerCase(),
  attrs: Object.fromEntries(
    [...rest.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map(([, k, a, b, c]) => [k.toLowerCase(), a ?? b ?? c ?? '']),
  ),
}));
const named = (name) => tags.filter((t) => t.name === name);

/** [width, height] from a WebP file's first chunk: VP8 (lossy), VP8L (lossless) or VP8X (extended). */
function webpSize(b) {
  assert.equal(b.toString('latin1', 0, 4) + b.toString('latin1', 8, 12), 'RIFFWEBP', 'not a WebP file');
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === 'VP8 ' && b.readUIntBE(23, 3) === 0x9d012a) return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8L' && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  throw new Error(`unknown WebP chunk ${kind}`);
}

test('the WebP size reader reads all three kinds, and refuses anything else', () => {
  // 5 x 3 pictures written by libwebp
  const files = {
    lossy: 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoFAAMAAUAmJaACdLoB+AADsAD+9hNf/izkYjs83/4E78Cd+BO/8AAAAAA=',
    lossless: 'UklGRh4AAABXRUJQVlA4TBEAAAAvBIAAAAdQhSJXof+BiOh/AAA=',
    extended:
      'UklGRkgAAABXRUJQVlA4WAoAAAAQAAAABAAAAgAAQUxQSAoAAAABB1CyiAhERP8DVlA4IBgAAAAwAQCdASoFAAMAAUAmJaQAA3AA/v0gUAA=',
  };
  for (const [kind, data] of Object.entries(files)) assert.deepEqual(webpSize(Buffer.from(data, 'base64')), [5, 3], kind);
  assert.throws(() => webpSize(Buffer.from('RIFF\0\0\0\0WEBPJUNK')), /unknown WebP chunk/);
  assert.throws(() => webpSize(Buffer.from('\x89PNG\r\n\x1a\n and more')), /not a WebP file/);
});

test('the page loads nothing from another host', () => {
  const policies = named('meta').filter((t) => 'http-equiv' in t.attrs);
  assert.deepEqual(
    policies.map((t) => [t.attrs['http-equiv'], t.attrs.content]),
    [['Content-Security-Policy', CSP]],
  );
  const mayNameTheSite = (t, key) =>
    (t.name === 'link' && key === 'href' && t.attrs.rel === 'canonical' && t.attrs.href === SITE) ||
    (t.name === 'meta' && key === 'content' && ['og:url', 'og:image'].includes(t.attrs.property) && t.attrs.content.startsWith(SITE));
  const loads = ['src', 'srcset', 'href', 'xlink:href', 'poster', 'data', 'action', 'formaction', 'background', 'manifest'];
  for (const t of tags) {
    assert.ok(!('ping' in t.attrs), 'no ping');
    for (const [key, value] of Object.entries(t.attrs)) {
      // a link the reader follows may go anywhere
      if (t.name === 'a' && key === 'href') continue;
      if (mayNameTheSite(t, key)) continue;
      const where = `<${t.name} ${key}="${value}">`;
      if (loads.includes(key)) assert.match(value, OWN, where);
      else assert.doesNotMatch(value, /:\/\/|^\s*\/\/|url\((?!#)/, where);
      if (loads.includes(key)) assert.ok(existsSync(at(`public/${value}`)), `${where} names a missing file`);
    }
  }
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, ELSEWHERE);
  for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]*)/g)) {
    assert.match(url, OWN);
    assert.ok(existsSync(at(`public/${url}`)), `${url} is missing`);
  }
  assert.doesNotMatch(js, ELSEWHERE);
  assert.doesNotMatch(js, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bimport\b/);
  assert.doesNotMatch(read('public/icon.svg').replaceAll('xmlns="http://www.w3.org/2000/svg"', ''), /:\/\/|url\((?!#)|href=/);
});

test('the page has its parts, and they parse', () => {
  assert.ok(!html.includes('<!--'), 'an HTML comment is left open');
  assert.ok(named('link').some((t) => t.attrs.rel === 'stylesheet' && t.attrs.href === 'style.css'), 'the stylesheet');
  assert.ok(named('script').some((t) => t.attrs.src === 'site.js' && 'defer' in t.attrs), 'site.js, deferred');
  execFileSync(process.execPath, ['--check', at('public/site.js')], { stdio: 'pipe' });
  let depth = 0;
  for (const [brace] of css.replace(new RegExp(STRING, 'g'), '').matchAll(/[{}]/g)) assert.ok((depth += brace === '{' ? 1 : -1) >= 0, 'a stray } in style.css');
  assert.equal(depth, 0, 'a { in style.css is never closed');
  assert.equal(named('dialog').length, 1, 'one <dialog>');
  for (const { attrs } of named('a')) {
    if (attrs.href?.startsWith('#')) assert.ok(tags.some((t) => t.attrs.id === attrs.href.slice(1)), `nothing has the id of ${attrs.href}`);
  }
  // without JavaScript both systems' commands show: only what the script reveals may start hidden
  for (const t of tags) if ('hidden' in t.attrs) assert.ok(['nowin', 'os', 'exp'].includes(t.attrs.class) || t.name === 'button', `<${t.name} class="${t.attrs.class}"> is hidden`);
  assert.deepEqual(readdirSync(at('public')).sort(), ['GEIST-LICENSE.txt', 'geist.woff2', 'icon.svg', 'img', 'index.html', 'site.js', 'social.png', 'style.css']);
});

test('nothing is inline, as the content security policy requires', () => {
  assert.equal(named('style').length, 0, 'no <style>');
  for (const t of tags) {
    for (const key of Object.keys(t.attrs)) assert.ok(key !== 'style' && !key.startsWith('on'), `<${t.name} ${key}>`);
  }
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, named('script').length);
  for (const [whole, body] of scripts) assert.ok(/\ssrc="/.test(whole) && body.trim() === '', whole);
});

test('the install commands are the ones in the README', () => {
  const readme = read('../README.md');
  const inReadme = (heading) => {
    const section = readme.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
    const blocks = [...section.matchAll(/```sh\n([\s\S]*?)\n```/g)].map((m) => m[1]).filter((c) => c.includes('/releases/latest/download/'));
    assert.equal(blocks.length, 1, `one install command under ## ${heading}`);
    return blocks[0];
  };
  const onPage = (os) => {
    const block = html.split(`data-for="${os}"`)[1]?.split('data-for="')[0] ?? '';
    const codes = [...block.matchAll(/<code>([\s\S]*?)<\/code>/g)].map((m) => m[1].replaceAll('&amp;', '&'));
    assert.equal(codes.length, 1, `one command for ${os}`);
    return codes[0];
  };
  assert.equal(onPage('mac'), inReadme('Install on a Mac'));
  assert.equal(onPage('ubuntu'), inReadme('Install on Ubuntu'));
  assert.deepEqual(
    named('a').map((t) => t.attrs.href).filter((href) => href?.endsWith('.deb')),
    inReadme('Install on Ubuntu').match(/https:\S+\.deb/g),
    'the download link is the address in the Ubuntu command',
  );
});

test('the pictures named and the picture files are the same set', () => {
  const used = tags
    .flatMap((t) => [t.attrs.src, t.attrs.srcset])
    .filter((v) => v?.startsWith('img/'))
    .map((v) => v.slice(4));
  const files = readdirSync(at('public/img')).sort();
  assert.deepEqual([...new Set(used)].sort(), files);
  // every screen has a wide and a phone picture, each in light and dark
  const screens = [...new Set(files.map((f) => f.replace(/(-phone)?-(light|dark)\.webp$/, '')))];
  const expected = screens.flatMap((n) => ['', '-phone'].flatMap((phone) => ['light', 'dark'].map((theme) => `${n}${phone}-${theme}.webp`)));
  assert.deepEqual(files, expected.sort());
  const shots = [...html.matchAll(/class="shot (wide|narrow)"[\s\S]*?<img src="([^"]*)"/g)];
  assert.ok(shots.length > 0);
  for (let i = 0; i < shots.length; i += 2) {
    const screen = /^img\/(.*)-light\.webp$/.exec(shots[i][2])?.[1];
    assert.deepEqual(
      shots.slice(i, i + 2).map((m) => [m[1], m[2]]),
      [['wide', `img/${screen}-light.webp`], ['narrow', `img/${screen}-phone-light.webp`]],
    );
  }
});

test('every picture has a description, a dark version and the proportions of its file', () => {
  const size = (src) => webpSize(readFileSync(at(`public/${src}`)));
  const pictures = [...html.matchAll(/<picture>[\s\S]*?<\/picture>/g)];
  assert.equal(pictures.length, named('picture').length);
  assert.equal(named('img').filter((t) => t.attrs.src.startsWith('img/')).length, pictures.length, 'every picture file sits in a <picture>');
  for (const [block] of pictures) {
    const sources = [...block.matchAll(/<source media="([^"]*)" srcset="([^"]*)">/g)];
    const src = /<img src="([^"]*)"/.exec(block)[1];
    const { alt, width, height, loading } = named('img').find((t) => t.attrs.src === src).attrs;
    assert.deepEqual(
      sources.map((m) => [m[1], m[2]]),
      [['(prefers-color-scheme: dark)', src.replace('-light.webp', '-dark.webp')]],
      src,
    );
    assert.ok(alt?.trim(), `${src} needs a description`);
    assert.equal(loading, 'lazy', src);
    assert.match(`${width} ${height}`, /^[1-9]\d* [1-9]\d*$/, src);
    const [w, h] = size(src);
    assert.ok(Math.abs((width * h) / w - height) <= 0.5, `${src}: ${width}x${height} is not the shape of ${w}x${h}`);
    assert.deepEqual(size(sources[0][2]), [w, h], `${sources[0][2]} must be the size of ${src}`);
  }
});

test('the picture for shared links is a 1200 by 630 PNG', () => {
  const image = named('meta').find((t) => t.attrs.property === 'og:image').attrs.content;
  assert.equal(image, `${SITE}social.png`);
  const png = readFileSync(at('public/social.png'));
  assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 1200, 630]);
});

// The whole workflow, comments and blank lines aside: any other trigger, step or condition is a change to agree to here.
const WORKFLOW = `name: site
on:
  push:
    branches: [main]
    paths: ['site/public/**', 'site/site.spec.mjs', 'README.md', '.github/workflows/site.yml']
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
jobs:
  deploy:
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    environment:
      name: github-pages
      url: \${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          persist-credentials: false
      - name: Check the site
        run: node --test site/site.spec.mjs
      - uses: actions/upload-pages-artifact@184611a949513b20f61dfa428290541c8711cfdf
        with:
          path: site/public
      - id: deploy
        uses: actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346`;

test('the workflow publishes only site/public, from main, after these checks, with pinned actions', () => {
  const lines = read('../.github/workflows/site.yml').split('\n').map((line) => line.replace(/(^|\s)#.*/, '').trimEnd());
  assert.equal(lines.filter(Boolean).join('\n'), WORKFLOW);
});
