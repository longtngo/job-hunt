// The gate on real headless Chrome before the run touches the form: a page that loads its form over a GraphQL query POST
// (Ashby) gets it; a mutation or any other POST is blocked, and so is the query once a value is filled or typed or a send
// window has opened.
import { describe, expect, it } from 'vitest';
import { agentFill, eventsOf, type Forms, type Gated, NE, seen, until, withGated } from '../fill/test/forms';

const T = 30_000;
const evt = (verdict: string, method: string, path: string) => expect.objectContaining({ verdict, method, path });
/** The name/email form, a button that POSTs a GraphQL query to /gql and one that POSTs a mutation to /mut, each with the name field as a variable. */
const send = (id: string, path: string, query: string) =>
  `<button id=${id} onclick="fetch('${path}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:'${query}',variables:{q:document.getElementById('fn').value}})})">${id}</button>`;
const PAGE = `<form method=post action=/sent>${NE}</form>${send('go', '/gql', 'query Q { x }')}${send('mut', '/mut', 'mutation M { x }')}${send('urlop', '/gql?query=mutation%20M%7Bx%7D', 'query Q { x }')}`;
const routes = { '/': { html: PAGE }, '/gql': { html: '{}', contentType: 'application/json' }, '/mut': { html: '{}', contentType: 'application/json' } };
const gqlSent = (f: Forms) => f.log.filter((l) => l.method === 'POST' && l.url.startsWith('/gql'));

async function post(f: Forms, g: Gated): Promise<void> {
  await g.page.click('#go');
  await seen(f, g.gate, 'POST', '/gql');
}

describe('gate: before the run touches the form', () => {
  it('an untouched page POST passes (Ashby loads its form this way)', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await post(f, g);
      await until(() => gqlSent(f).length > 0, 'the server seeing /gql'); // the gate decides before the server logs it
      expect(gqlSent(f)).toHaveLength(1);
      expect(eventsOf(g.gate)).toContainEqual(evt('pass', 'POST', '/gql'));
    }), T);

  it('an untouched GraphQL mutation is blocked (Ashby submits with one)', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await g.page.click('#mut');
      await seen(f, g.gate, 'POST', '/mut');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(g.gate)).toContainEqual(evt('fail', 'POST', '/mut'));
    }), T);

  it('an untouched query whose URL names an operation is blocked (a server may run the URL one)', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await g.page.click('#urlop');
      await seen(f, g.gate, 'POST', '/gql');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(g.gate)).toContainEqual(evt('fail', 'POST', '/gql'));
    }), T);

  it('an untouched query that never answers is not waited for at hand-back', () =>
    withGated({ ...routes, '/gql': { hang: true } }, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await post(f, g);
      expect(eventsOf(g.gate)).toContainEqual(evt('pass', 'POST', '/gql'));
      expect(g.gate.inFlight()).toBe(0);
    }), T);

  it('after the agent fills, the same POST is blocked', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await agentFill(g.page, g.gate, '#fn', 'Ada Lovelace');
      await post(f, g);
      expect(gqlSent(f)).toEqual([]);
      expect(eventsOf(g.gate)).toContainEqual(evt('fail', 'POST', '/gql'));
    }), T);

  it('a value the user typed before any agent fill blocks it too', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      g.gate.addFilled('Ada Lovelace');
      await g.page.fill('#fn', 'Ada Lovelace');
      await post(f, g);
      expect(gqlSent(f)).toEqual([]);
      expect(eventsOf(g.gate)).toContainEqual(evt('fail', 'POST', '/gql'));
    }), T);

  it('once a user window has opened and closed, it is blocked with nothing filled', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      g.gate.armUser();
      g.gate.noteUserAction('click');
      g.gate.closeUser();
      await post(f, g);
      expect(gqlSent(f)).toEqual([]);
      expect(eventsOf(g.gate)).toContainEqual(evt('fail', 'POST', '/gql'));
    }), T);

  it('reset() makes the next run untouched again', () =>
    withGated(routes, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await agentFill(g.page, g.gate, '#fn', 'Ada Lovelace');
      g.gate.reset();
      await g.page.fill('#fn', '');
      await post(f, g);
      await until(() => gqlSent(f).length > 0, 'the server seeing /gql'); // the gate decides before the server logs it
      expect(gqlSent(f)).toHaveLength(1);
    }), T);

  it('an untouched top-level form POST still gets a 204', () =>
    withGated({ '/': { html: `<form id=f method=post action=/sent>${NE}</form><button id=s onclick="document.getElementById('f').submit()">s</button>` } }, {}, async (f, g) => {
      await g.page.goto(f.url('/'));
      await g.page.click('#s');
      await seen(f, g.gate, 'POST', '/sent');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(g.gate)).toContainEqual(evt('204', 'POST', '/sent'));
    }), T);
});
