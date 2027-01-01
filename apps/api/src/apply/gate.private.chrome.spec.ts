// Sanitize round 4 (X3): a response from a loopback, private, link-local or unspecified address is aborted in real mode,
// whatever name the page used; fake mode (loopback fixtures) is unchanged. The Fetch domain's response stage has no
// remote address (measured: requestId, request, frameId, resourceType, responseStatusCode, responseHeaders, networkId),
// so the gate reads Network.responseReceived on the page's own session.
import { describe, expect, it } from 'vitest';
import { Gate, nonPublic } from './gate';
import { eventsOf, withGated } from '../fill/test/forms';

const T = 30_000;
// `probe.test` is a DNS name that resolves to loopback, as 127.0.0.1.nip.io would.
const RULES = 'MAP probe.test 127.0.0.1';

describe('nonPublic', () => {
  it('loopback, private, link-local, ULA and unspecified addresses are not public; a public one and a bracketed one are read right', () => {
    for (const ip of ['127.0.0.1', '127.8.8.8', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:10.0.0.1', '[::1]'])
      expect([ip, nonPublic(ip)]).toEqual([ip, true]);
    for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.255.255', '192.169.0.1', '2606:4700::1111', '1.1.1.1'])
      expect([ip, nonPublic(ip)]).toEqual([ip, false]);
  });
});

describe('nonPublic: CGNAT, site-local, IPv4-compatible and NAT64 spellings (F4)', () => {
  it('are not public', () => {
    for (const ip of ['100.64.0.1', '100.127.255.255', 'fec0::1', '::127.0.0.1', '::7f00:1', '::a00:1', '[::7f00:1]', '64:ff9b::7f00:1', '64:ff9b::a00:1', '64:ff9b::c0a8:101', '[64:ff9b::a9fe:a9fe]', '64:ff9b::6440:1', '64:ff9b::'])
      expect([ip, nonPublic(ip)]).toEqual([ip, true]);
  });
  it('a public address in those ranges\' neighbourhood still is', () => {
    for (const ip of ['100.63.255.255', '100.128.0.1', '64:ff9b::808:808', '64:ff9b:1::1', '2001:db8::1'])
      expect([ip, nonPublic(ip)]).toEqual([ip, false]);
  });
});

describe('a name that resolves to loopback (X3)', () => {
  const routes = { '/p': { html: '<p id=m>SECRET-INTERNAL</p>' } };
  it('real mode: the document is aborted, the page left blank, the decision reported', () =>
    withGated(routes, { rules: RULES, gate: new Gate({ blockPrivate: true }) }, async (f, { page, gate }) => {
      const port = new URL(f.url('/p')).port;
      await page.goto(`http://probe.test:${port}/p`).catch(() => undefined);
      await page.waitForURL('about:blank', { timeout: 5000 });
      expect(await page.content()).not.toContain('SECRET-INTERNAL');
      expect(eventsOf(gate).some((e) => e.verdict === 'fail' && e.host === `probe.test:${port}` && e.resourceType === 'Document')).toBe(true);
    }), T);
  it('fake mode (the default): the same page loads', () =>
    withGated(routes, { rules: RULES }, async (f, { page }) => {
      await page.goto(`http://probe.test:${new URL(f.url('/p')).port}/p`);
      expect(await page.locator('#m').textContent()).toBe('SECRET-INTERNAL');
    }), T);
});
