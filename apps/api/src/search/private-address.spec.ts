// The apply gate and the search's liveness check share one private-address rule (privateAddress). Every range either of them
// blocked before the merge is pinned at both edges, with the address just outside it: deleting a range from the list turns
// its row red. Each entry: [range, first, last, just below, just above] (null: nothing public sits on that side, or it is another blocked range).
import { describe, expect, it } from 'vitest';
import { nonPublic } from '../apply/gate';
import { privateAddress } from './liveness';

type Row = [range: string, first: string, last: string, below: string | null, above: string | null];

/** The apply gate's old NON_PUBLIC list (and its NAT64 rule). */
const GATE: Row[] = [
  ['127.0.0.0/8', '127.0.0.0', '127.255.255.255', '126.255.255.255', '128.0.0.0'],
  ['10.0.0.0/8', '10.0.0.0', '10.255.255.255', '9.255.255.255', '11.0.0.0'],
  ['172.16.0.0/12', '172.16.0.0', '172.31.255.255', '172.15.255.255', '172.32.0.0'],
  ['192.168.0.0/16', '192.168.0.0', '192.168.255.255', '192.167.255.255', '192.169.0.0'],
  ['169.254.0.0/16', '169.254.0.0', '169.254.255.255', '169.253.255.255', '169.255.0.0'],
  ['100.64.0.0/10', '100.64.0.0', '100.127.255.255', '100.63.255.255', '100.128.0.0'],
  ['0.0.0.0', '0.0.0.0', '0.0.0.0', null, null],
  ['::1', '::1', '::1', null, null],
  ['::', '::', '::', null, null],
  ['fe80::/10', 'fe80::', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff', null],
  ['fc00::/7', 'fc00::', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe00::'],
  ['fec0::/10', 'fec0::', 'feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', null, 'ff00::'],
  ['::/96 (IPv4-compatible)', '::0.0.0.1', '::ffff:ffff', null, '::1:0:0'],
  ['64:ff9b::/96 carrying a private IPv4', '64:ff9b::a00:0', '64:ff9b::a00:ffff', '64:ff9b::9ff:ffff', '64:ff9b::b00:0'],
];

/** The liveness check's old PRIVATE list (and its carried-IPv4 rules). */
const LIVENESS: Row[] = [
  ['0.0.0.0/8', '0.0.0.0', '0.255.255.255', null, '1.0.0.0'],
  ['127.0.0.0/8', '127.0.0.0', '127.255.255.255', '126.255.255.255', '128.0.0.0'],
  ['10.0.0.0/8', '10.0.0.0', '10.255.255.255', '9.255.255.255', '11.0.0.0'],
  ['172.16.0.0/12', '172.16.0.0', '172.31.255.255', '172.15.255.255', '172.32.0.0'],
  ['192.168.0.0/16', '192.168.0.0', '192.168.255.255', '192.167.255.255', '192.169.0.0'],
  ['169.254.0.0/16', '169.254.0.0', '169.254.255.255', '169.253.255.255', '169.255.0.0'],
  ['100.64.0.0/10', '100.64.0.0', '100.127.255.255', '100.63.255.255', '100.128.0.0'],
  ['::1', '::1', '::1', null, null],
  ['::', '::', '::', null, null],
  ['fc00::/7', 'fc00::', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe00::'],
  ['fe80::/10', 'fe80::', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff', null],
  ['::ffff:0:0/96 (IPv4-mapped) carrying a private IPv4', '::ffff:10.0.0.0', '::ffff:10.255.255.255', '::ffff:9.255.255.255', '::ffff:11.0.0.0'],
  ['2002::/16 (6to4) carrying a private IPv4', '2002:a00:0::', '2002:aff:ffff::', '2002:9ff:ffff::', '2002:b00:0::'],
  ['64:ff9b::/96 (NAT64) carrying a private IPv4', '64:ff9b::a00:0', '64:ff9b::a00:ffff', '64:ff9b::9ff:ffff', '64:ff9b::b00:0'],
];

const RULES: [string, (a: string) => boolean][] = [['nonPublic (the gate)', nonPublic], ['privateAddress (the search)', privateAddress]];

describe.each(RULES)('%s blocks every range either old list blocked', (_name, blocked) => {
  it.each([...GATE, ...LIVENESS])('%s: both edges blocked, the neighbours outside it open', (range, first, last, below, above) => {
    expect([first, blocked(first)]).toEqual([first, true]);
    expect([last, blocked(last)]).toEqual([last, true]);
    for (const open of [below, above]) if (open !== null) expect([open, blocked(open)]).toEqual([open, false]);
  });
});

describe('a public address stays public', () => {
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700::1111', '2001:db8::1', '64:ff9b::808:808', '::ffff:8.8.8.8', '2002:808:808::'])('%s', (ip) => {
    expect([ip, nonPublic(ip), privateAddress(ip)]).toEqual([ip, false, false]);
  });
});

describe('what is not an address', () => {
  it('the gate reads a non-IP as no address (not blocked); the search reads it and a zone id as private (the safe side)', () => {
    expect([nonPublic('not-an-ip'), nonPublic('[::1]'), nonPublic('[8.8.8.8]')]).toEqual([false, true, false]);
    expect([privateAddress('not-an-ip'), privateAddress('fe80::1%eth0')]).toEqual([true, true]);
  });
});
