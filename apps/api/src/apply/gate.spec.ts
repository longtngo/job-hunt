import type { BrowserContext } from 'playwright';
import { describe, expect, it } from 'vitest';
import { ASHBY_DRAFT_OPS } from './ashby-ops';
import { carries, decide, draftOf, Gate, preflightOf, type GateEvent, type GateWindow, isGraphqlQuery } from './gate';
import { sendsOf, sentRecord } from './outcome';

describe('decide', () => {
  const row = (method: string, resourceType: string, topLevel: boolean, window: GateWindow, firstFill: boolean) =>
    decide({ method, resourceType, topLevel }, { window, firstFill });
  it.each([
    ['POST Document top-level, none', 'POST', 'Document', true, 'none', false, '204'],
    ['POST XHR, none', 'POST', 'XHR', false, 'none', false, 'fail'],
    ['POST Ping', 'POST', 'Ping', false, 'none', true, 'fail'],
    ['POST Document subframe', 'POST', 'Document', false, 'none', true, 'fail'],
    ['POST Document top-level in nav', 'POST', 'Document', true, 'nav', false, '204'],
    ['GET Document top-level after first fill', 'GET', 'Document', true, 'none', true, '204'],
    ['GET Document top-level before first fill', 'GET', 'Document', true, 'none', false, 'pass'],
    ['GET Document subframe after first fill', 'GET', 'Document', false, 'none', true, 'pass'],
    ['GET Image after first fill', 'GET', 'Image', true, 'none', true, 'pass'],
    ['POST in release', 'POST', 'XHR', false, 'release', true, 'pass'],
    ['POST Document top-level in user', 'POST', 'Document', true, 'user', true, 'pass'],
    ['GET Document top-level in nav after first fill', 'GET', 'Document', true, 'nav', true, 'pass'],
    ['method PROPFIND', 'PROPFIND', 'Other', false, 'none', false, 'fail'],
    ['method get (not GET)', 'get', 'Image', false, 'none', false, 'fail'],
  ] as const)('%s', (_n, method, type, top, window, ff, want) => expect(row(method, type, top, window, ff)).toBe(want));

  // Untouched (no fill, no filled value, no send window yet): a GraphQL query POST passes, as Ashby's form load needs.
  it.each([
    ['GraphQL query XHR untouched, none', 'POST', 'XHR', false, true, 'none', false, true, 'pass'],
    ['GraphQL query Fetch untouched, nav', 'POST', 'Fetch', false, true, 'nav', false, true, 'pass'],
    ['other POST untouched, nav (one-click apply)', 'POST', 'Fetch', false, false, 'nav', false, true, 'fail'],
    ['GraphQL query not untouched', 'POST', 'XHR', false, true, 'none', false, false, 'fail'],
    ['GraphQL query untouched but first fill', 'POST', 'XHR', false, true, 'none', true, true, 'fail'],
    ['GraphQL query as PUT', 'PUT', 'XHR', false, true, 'none', false, true, 'fail'],
    ['GraphQL query as top-level Document', 'POST', 'Document', true, true, 'none', false, true, '204'],
  ] as const)('%s', (_n, method, resourceType, topLevel, graphqlQuery, window, firstFill, untouched, want) =>
    expect(decide({ method, resourceType, topLevel, graphqlQuery }, { window, firstFill, untouched })).toBe(want));
});

// Ashby's own text, kept apart from ASHBY_DRAFT_OPS so editing the pin turns the allow row red.
const LOOKUP =
  'query ApiAutocompleteGeoLocation($text: String!, $locationTypes: [GeoLocationType!]) {\n  result: autocompleteGeoLocation(text: $text, locationTypes: $locationTypes) {\n    ...AutocompleteLocationResultParts\n    __typename\n  }\n}\n\nfragment AutocompleteGeoLocationParts on GeoLocation {\n  name\n  type\n  providerLocationId\n  __typename\n}\n\nfragment AutocompleteLocationParts on AutocompleteLocation {\n  name\n  geoLocationPath {\n    ...AutocompleteGeoLocationParts\n    __typename\n  }\n  __typename\n}\n\nfragment AutocompleteLocationResultParts on AutocompleteLocationResult {\n  suggestions {\n    ...AutocompleteLocationParts\n    __typename\n  }\n  __typename\n}';

describe('draftOf', () => {
  type Req = Parameters<typeof draftOf>[0];
  const GQL = 'https://jobs.ashbyhq.com/api/non-user-graphql';
  const BUCKET =
    'ashbyhq-infra-prd-main-app-uploaded-files-us-east-1.s3.us-east-1.amazonaws.com';
  const ashby = (op: string, body?: string, over: Partial<Req> = {}): Req => ({
    url: `${GQL}?op=${encodeURIComponent(op)}`,
    method: 'POST',
    resourceType: 'XHR',
    headers: {
      Origin: 'https://jobs.ashbyhq.com',
      'content-type': 'application/json',
    },
    postData:
      body ??
      JSON.stringify({
        operationName: op,
        variables: { a: 1 },
        query: ASHBY_DRAFT_OPS[op],
      }),
    ...over,
  });
  const s3 = (
    over: Partial<Req> = {},
    headers: Record<string, string> = {},
  ): Req => ({
    url: `https://${BUCKET}/`,
    method: 'POST',
    resourceType: 'XHR',
    headers: {
      Origin: 'https://jobs.ashbyhq.com',
      'Content-Type': 'multipart/form-data; boundary=----x',
      ...headers,
    },
    postData: 'ignored',
    ...over,
  });
  const set = ASHBY_DRAFT_OPS['ApiSetFormValue']!;
  const GH = 'grnhse-prod-jben-us-east-1.s3.amazonaws.com';
  const gh = (over: Partial<Req> = {}, headers: Record<string, string> = {}): Req => ({
    url: `https://${GH}/`,
    method: 'POST',
    resourceType: 'XHR',
    headers: { Origin: 'https://job-boards.greenhouse.io', 'content-type': 'multipart/form-data; boundary=x', ...headers },
    postData: 'ignored',
    ...over,
  });
  it('draftOf: Greenhouse resume upload passes', () => expect(draftOf(gh())).toBe(true));
  it.each([
    ['method GET', gh({ method: 'GET' })],
    ['resourceType Document', gh({ resourceType: 'Document' })],
    ['host with -evil suffix', gh({ url: 'https://grnhse-prod-jben-us-east-1-evil.s3.amazonaws.com/' })],
    ['other region host', gh({ url: 'https://grnhse-prod-jben-eu-west-1.s3.amazonaws.com/' })],
    ['origin boards.greenhouse.io', gh({}, { Origin: 'https://boards.greenhouse.io' })],
    ['origin with .evil.test suffix', gh({}, { Origin: 'https://job-boards.greenhouse.io.evil.test' })],
    ['Ashby origin on the Greenhouse bucket', gh({}, { Origin: 'https://jobs.ashbyhq.com' })],
    ['Greenhouse origin on the Ashby bucket', s3({}, { Origin: 'https://job-boards.greenhouse.io' })],
    ['path /x', gh({ url: `https://${GH}/x` })],
    ['query ?a=1', gh({ url: `https://${GH}/?a=1` })],
    ['port :8443', gh({ url: `https://${GH}:8443/` })],
    ['http:', gh({ url: `http://${GH}/` })],
    ['content-type application/json', gh({}, { 'content-type': 'application/json' })],
    ['content-type not starting with multipart', gh({}, { 'content-type': 'text/x-multipart/form-data' })],
  ])('Greenhouse rejects: %s', (_n, req) => expect(draftOf(req)).toBe(false));
  it.each([
    ['ApiSetFormValue', ashby('ApiSetFormValue'), true],
    ['ApiCreateFileUploadHandle', ashby('ApiCreateFileUploadHandle'), true],
    ['ApiSetFormValueToFile', ashby('ApiSetFormValueToFile'), true],
    [
      'lower-case origin',
      ashby('ApiSetFormValue', undefined, {
        headers: {
          origin: 'https://jobs.ashbyhq.com',
          'Content-Type': 'application/json; charset=utf-8',
        },
      }),
      true,
    ],
    [
      'resourceType Fetch',
      ashby('ApiSetFormValue', undefined, { resourceType: 'Fetch' }),
      true,
    ],
    ['S3 multipart POST', s3(), true],
    ['ApiAutocompleteGeoLocation', ashby('ApiAutocompleteGeoLocation', JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ber' }, query: LOOKUP })), true],
    ['ApiAutocompleteGeoLocation, one query character changed', ashby('ApiAutocompleteGeoLocation', JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ber' }, query: LOOKUP.replace('suggestions', 'suggestionz') })), false],
    ['ApiAutocompleteGeoLocation, another Origin', ashby('ApiAutocompleteGeoLocation', JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ber' }, query: LOOKUP }), { headers: { Origin: 'https://evil.example', 'content-type': 'application/json' } }), false],
    ['ApiAutocompleteGeoLocation, an extra body key', ashby('ApiAutocompleteGeoLocation', JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: {}, query: LOOKUP, documentId: 'd1' })), false],
    [
      'submit with its own text',
      ashby(
        'ApiSubmitSingleApplicationFormAction',
        JSON.stringify({
          operationName: 'ApiSubmitSingleApplicationFormAction',
          query: 'mutation ApiSubmitSingleApplicationFormAction { x }',
        }),
      ),
      false,
    ],
    [
      'draft name, submit text',
      ashby(
        'ApiSetFormValue',
        JSON.stringify({
          operationName: 'ApiSetFormValue',
          query:
            'mutation ApiSetFormValue { ApiSubmitSingleApplicationFormAction(a:1){ok} }',
        }),
      ),
      false,
    ],
    [
      'pinned text plus a second operation',
      ashby(
        'ApiSetFormValue',
        JSON.stringify({
          operationName: 'ApiSetFormValue',
          query: `${set}\nmutation ApiSubmitSingleApplicationFormAction { x }`,
        }),
      ),
      false,
    ],
    [
      'two query keys',
      ashby(
        'ApiSetFormValue',
        `{"operationName":"ApiSetFormValue","query":${JSON.stringify(set)},"query":"mutation X { y }"}`,
      ),
      false,
    ],
    [
      'hidden first query, pinned last',
      ashby(
        'ApiSetFormValue',
        `{"operationName":"ApiSetFormValue","query":"mutation X { ApiSubmitSingleApplicationFormAction }","query":${JSON.stringify(set)},"variables":{}}`,
      ),
      false,
    ],
    [
      'escaped duplicate key',
      ashby(
        'ApiSetFormValue',
        `{"operationName":"ApiSetFormValue","\\u0071uery":"mutation X { y }","query":${JSON.stringify(set)}}`,
      ),
      false,
    ],
    [
      'two operationName keys',
      ashby(
        'ApiSetFormValue',
        `{"operationName":"X","operationName":"ApiSetFormValue","query":${JSON.stringify(set)}}`,
      ),
      false,
    ],
    [
      'JSON array body',
      ashby(
        'ApiSetFormValue',
        `[${JSON.stringify({ operationName: 'ApiSetFormValue', query: set })}]`,
      ),
      false,
    ],
    [
      'query op',
      ashby(
        'ApiJobPosting',
        JSON.stringify({
          operationName: 'ApiJobPosting',
          query: 'query ApiJobPosting { x }',
        }),
      ),
      false,
    ],
    [
      'no body',
      ashby('ApiSetFormValue', undefined, { postData: undefined }),
      false,
    ],
    ['bad JSON', ashby('ApiSetFormValue', '{"operationName":"query"'), false],
    [
      'text/plain',
      ashby('ApiSetFormValue', undefined, {
        headers: {
          Origin: 'https://jobs.ashbyhq.com',
          'content-type': 'text/plain',
        },
      }),
      false,
    ],
    [
      'no content-type',
      ashby('ApiSetFormValue', undefined, {
        headers: { Origin: 'https://jobs.ashbyhq.com' },
      }),
      false,
    ],
    [
      'http',
      ashby('ApiSetFormValue', undefined, {
        url: GQL.replace('https', 'http'),
      }),
      false,
    ],
    [
      'port 8443',
      ashby('ApiSetFormValue', undefined, {
        url: 'https://jobs.ashbyhq.com:8443/api/non-user-graphql',
      }),
      false,
    ],
    [
      'other path',
      ashby('ApiSetFormValue', undefined, {
        url: 'https://jobs.ashbyhq.com/api/other',
      }),
      false,
    ],
    [
      'host suffix',
      ashby('ApiSetFormValue', undefined, {
        url: 'https://jobs.ashbyhq.com.evil.io/api/non-user-graphql',
      }),
      false,
    ],
    [
      'unparsable url',
      ashby('ApiSetFormValue', undefined, { url: 'not a url' }),
      false,
    ],
    [
      'evil origin',
      ashby('ApiSetFormValue', undefined, {
        headers: {
          Origin: 'https://evil.io',
          'content-type': 'application/json',
        },
      }),
      false,
    ],
    [
      'origin missing',
      ashby('ApiSetFormValue', undefined, {
        headers: { 'content-type': 'application/json' },
      }),
      false,
    ],
    ['PUT', ashby('ApiSetFormValue', undefined, { method: 'PUT' }), false],
    [
      'Document',
      ashby('ApiSetFormValue', undefined, { resourceType: 'Document' }),
      false,
    ],
    [
      'S3 evil bucket',
      s3({ url: 'https://ashbyhq-evil.s3.us-east-1.amazonaws.com/' }),
      false,
    ],
    ['S3 other path', s3({ url: `https://${BUCKET}/x` }), false],
    ['S3 http', s3({ url: `http://${BUCKET}/` }), false],
    ['S3 port', s3({ url: `https://${BUCKET}:8443/` }), false],
    [
      'S3 json content-type',
      s3({}, { 'Content-Type': 'application/json' }),
      false,
    ],
    ['S3 with a query string', s3({ url: `https://${BUCKET}/?x=1` }), false],
    ['S3 evil origin', s3({}, { Origin: 'https://evil.io' }), false],
    ['S3 PUT', s3({ method: 'PUT' }), false],
    ['S3 Document', s3({ resourceType: 'Document' }), false],
    ['operationName names an inherited property (constructor)', ashby('constructor', JSON.stringify({ operationName: 'constructor', query: set })), false],
    ['an extra top-level key (documentId)', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: {}, query: set, documentId: 'd1' })), false],
    ['extensions.persistedQuery', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: {}, query: set, extensions: { persistedQuery: { sha256Hash: 'x' } } })), false],
    ['search is ?query=', ashby('ApiSetFormValue', undefined, { url: `${GQL}?query=mutation%20X` }), false],
    ['?op= names another operation than the body', ashby('ApiSetFormValue', undefined, { url: `${GQL}?op=ApiSubmitSingleApplicationFormAction` }), false],
    ['extra search parameter', ashby('ApiSetFormValue', undefined, { url: `${GQL}?op=ApiSetFormValue&x=1` }), false],
    ['empty ?op=', ashby('ApiSetFormValue', undefined, { url: `${GQL}?op=` }), false],
    ['operationName is an array (it would coerce to the op name)', ashby('ApiSetFormValue', `{"operationName":["ApiSetFormValue"],"variables":{},"query":${JSON.stringify(set)}}`), false],
    ['a bare ?', ashby('ApiSetFormValue', undefined, { url: `${GQL}?` }), true],
    ['a path value with \\u inside it (C:\\users\\ada)', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: { v: 'C:\\users\\ada' }, query: set })), true],
    // An answer's text is a value: what it holds never refuses the autosave; only the top-level keys are checked.
    ['a real \\u escape in a value', ashby('ApiSetFormValue', `{"operationName":"ApiSetFormValue","variables":{"v":"\\u0065"},"query":${JSON.stringify(set)}}`), true],
    ['an escaped backslash then a real escape in a value', ashby('ApiSetFormValue', `{"operationName":"ApiSetFormValue","variables":{"v":"\\\\\\u0065"},"query":${JSON.stringify(set)}}`), true],
    ['a value that is the word query', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: { value: 'query' }, query: set })), true],
    ['a value that is the word operationName', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: { value: 'operationName' }, query: set })), true],
    ['a value with a control character (a\\u0001b)', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: { value: 'a\u0001b' }, query: set })), true],
    ['a value with a lone surrogate', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: { value: 'x\ud800y' }, query: set })), true],
    ['a nested key named query and a hostile value', ashby('ApiSetFormValue', JSON.stringify({ operationName: 'ApiSetFormValue', variables: { query: ' -$|[*\n "query":' }, query: set })), true],
    ['an escaped top-level key (\\u006fperationName)', ashby('ApiSetFormValue', `{"\\u006fperationName":"ApiSetFormValue","variables":{},"query":${JSON.stringify(set)}}`), false],
    ['two variables keys', ashby('ApiSetFormValue', `{"operationName":"ApiSetFormValue","variables":{},"variables":{},"query":${JSON.stringify(set)}}`), false],
    ['no operationName key', ashby('ApiSetFormValue', JSON.stringify({ variables: {}, query: set })), false],
    // A nested array before a hidden first query: the key scan must track `[`/`]` depth or the duplicate is missed.
    ['an array value, then a hidden first query and the pinned one', ashby('ApiSetFormValue', `{"operationName":"ApiSetFormValue","variables":{"value":["a","b"]},"query":"mutation X { submit }","query":${JSON.stringify(set)}}`), false],
  ] as const)('%s', (_n, req, want) => expect(draftOf(req)).toBe(want));
});

describe('isGraphqlQuery', () => {
  const j = (o: unknown) => JSON.stringify(o);
  it('a URL parameter a server may read as the operation fails, whatever the body', () => {
    const body = j({ operationName: 'Q', variables: {}, query: 'query Q { a }' });
    expect(isGraphqlQuery(body, 'application/json', 'https://x.io/graphql?op=Q')).toBe(true);
    for (const k of ['query', 'Query', 'id', 'documentId', 'doc_id', 'queryId', 'extensions', 'op=Q;query', '+query', 'extensions[persistedQuery][sha256Hash]', 'query[]', '%71uery', 'query.x', 'doc.id', 'doc+id', 'doc[id', '%ZZ']) expect(isGraphqlQuery(body, 'application/json', `https://x.io/graphql?${k}=mutation%20M%7Bx%7D`)).toBe(false);
  });
  it.each([
    ['Ashby query', j({ operationName: 'ApiJobPosting', variables: { a: 1 }, query: 'query ApiJobPosting($a: String!) { x }' }), 'application/json', true],
    ['shorthand query', j({ query: '  { x }' }), 'application/json; charset=utf-8', true],
    ['a duplicate query key hides a mutation after an escaped newline', '{"query":"\\nmutation X{s}","query":"query{a}"}', 'application/json', false],
    ['an escaped mutation in a Query key', '{"query":"query{a}","Query":"\\nmutation M{x}"}', 'application/json', false],
    ['an escaped mutation in extensions', '{"query":"query{a}","extensions":{"x":"\\nmutation M{x}"}}', 'application/json', false],
    ['a persisted-query hash beside the query', j({ query: 'query{a}', extensions: { persistedQuery: { sha256Hash: 'h' } } }), 'application/json', false],
    ['a duplicate extensions key hides a persisted-query hash', '{"query":"query{a}","extensions":{"persistedQuery":{"sha256Hash":"h"}},"extensions":{}}', 'application/json', false],
    ['an id beside the query', j({ query: 'query{a}', id: 'x' }), 'application/json', false],
    ['a doc_id beside the query', j({ query: 'query{a}', doc_id: 'x' }), 'application/json', false],
    ['Apollo extensions without a persisted query', j({ query: 'query{a}', extensions: { clientLibrary: { name: 'apollo' } } }), 'application/json', true],
    ['a documentId beside the query', j({ query: 'query{a}', documentId: 'd1' }), 'application/json', false],
    ['comment first', j({ query: '# hi\nquery Q { x }' }), 'application/json', true],
    ['mutation', j({ query: 'mutation Submit { x }' }), 'application/json', false],
    ['query then mutation in one document', j({ operationName: 'S', query: 'query Q { x } mutation S { y }' }), 'application/json', false],
    ['subscription', j({ query: 'subscription S { x }' }), 'application/json', false],
    ['mutation after a # in a string', j({ query: 'query Q { a(s: "#") } mutation M { x }' }), 'application/json', false],
    ['mutation inside a comment (safe side)', j({ query: '# mutation\nquery Q { x }' }), 'application/json', false],
    ['field named mutation (safe side)', j({ query: 'query Q { mutation }' }), 'application/json', false],
    ['batch array', j([{ query: 'query Q { x }' }]), 'application/json', false],
    ['no query field', j({ operationName: 'Q', extensions: { persistedQuery: {} } }), 'application/json', false],
    ['not JSON content type', j({ query: 'query Q { x }' }), 'text/plain', false],
    ['urlencoded', 'query=query+Q+%7B+x+%7D', 'application/x-www-form-urlencoded', false],
    ['bad JSON', '{query', 'application/json', false],
    ['duplicate query key hiding a mutation', '{"query":"mutation M{x}","query":"query Q{x}"}', 'application/json', false],
    ['a backslash-u inside a plain value (C:\\users)', j({ query: 'query Q { x }', variables: { p: 'C:\\users\\ada' } }), 'application/json', true],
    ['an escaped backslash then a real escape', '{"query":"query Q { x }","v":"\\\\\\u0065"}', 'application/json', false],
    ['escaped mutation in a duplicate key', '{"query":"\\u006dutation M{x}","query":"query Q{x}"}', 'application/json', false],
    ['application/jsonx', j({ query: 'query Q { x }' }), 'application/jsonx', false],
    ['application/json-patch+json', j({ query: 'query Q { x }' }), 'application/json-patch+json', false],
    ['no body', undefined, 'application/json', false],
  ] as const)('%s', (_n, body, ct, want) => expect(isGraphqlQuery(body, ct)).toBe(want));
});

describe('carries', () => {
  it.each([
    ['urlencoded', 'fn=Ada+Lovelace&em=ada%40x.io', 'application/x-www-form-urlencoded', ['Ada Lovelace'], true],
    ['JSON string', '{"n":"Zoë"}', 'application/json', ['Zoë'], true],
    ['JSON escape', '{"n":"Zo\\u00eb"}', 'text/plain', ['Zoë'], true],
    ['JSON deep', '{"a":[{"b":"x ada@x.io y"}]}', 'text/plain', ['ada@x.io'], true],
    ['percent-encoded UTF-8', 'n=Zo%C3%AB', undefined, ['Zoë'], true],
    ['multipart raw', '--b\r\nContent-Disposition: form-data; name="em"\r\n\r\nada@x.io\r\n--b--', 'multipart/form-data; boundary=b', ['ada@x.io'], true],
    ['multipart + is literal', '--b\r\n\r\nAda+Lovelace\r\n--b--', 'multipart/form-data; boundary=b', ['Ada Lovelace'], false],
    ['no value', 'draft1', 'text/plain', ['ada@x.io'], false],
    ['value under 2 chars', 'a=Y', 'application/x-www-form-urlencoded', ['Y'], false],
    ['bad percent', 'n=100%&m=ada%40x.io', 'application/x-www-form-urlencoded', ['ada@x.io'], true],
  ] as const)('%s', (_n, body, ct, values, want) => expect(carries(body, ct, [...values])).toBe(want));
});

/** A fake browser-level CDP session: records sends, lets the test emit Fetch/Target events. */
function fakeCtx(o: { targets?: { targetId: string; type: string }[]; childFrames?: string[]; treeHangs?: boolean; getTargetsThrows?: boolean; attachFailsOnce?: boolean } = {}) {
  const handlers = new Map<string, (e: unknown) => void>();
  const sent: { method: string; params?: Record<string, unknown> }[] = [];
  const bc = {
    on: (ev: string, fn: (e: unknown) => void) => void handlers.set(ev, fn),
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push({ method, params });
      if (method === 'Target.getTargets') {
        if (o.getTargetsThrows) throw new Error('target closed');
        return { targetInfos: o.targets ?? [] };
      }
      return {};
    },
  };
  const page = {};
  const tree = { frameTree: { frame: { id: 'P1' }, childFrames: (o.childFrames ?? []).map((id) => ({ frame: { id } })) } };
  const ps = { send: () => (o.treeHangs ? new Promise(() => undefined) : Promise.resolve(tree)) };
  let attachFails = o.attachFailsOnce ?? false;
  const newCDPSession = async () => {
    if (attachFails) throw ((attachFails = false), new Error('Target closed'));
    return ps;
  };
  const ctx = { browser: () => ({ newBrowserCDPSession: async () => bc }), pages: () => [page], newCDPSession } as unknown as BrowserContext;
  const emit = (ev: string, e: unknown) => handlers.get(ev)!(e);
  const paused = (requestId: string, frameId: string, method = 'GET', resourceType = 'Document', extra: Record<string, unknown> = {}) =>
    emit('Fetch.requestPaused', { requestId, frameId, resourceType, request: { url: 'http://127.0.0.1:9/p?q=1', method, headers: {}, ...extra } });
  /** The Fetch command that answered `requestId`, once it has. */
  const answer = async (requestId: string) => {
    for (let i = 0; i < 300; i++) {
      const s = sent.find((x) => x.method.startsWith('Fetch.') && x.method !== 'Fetch.enable' && x.params?.['requestId'] === requestId);
      if (s) return s.method === 'Fetch.fulfillRequest' ? `204:${String(s.params?.['responseCode'])}` : s.method;
      await new Promise((r) => setTimeout(r, 10));
    }
    return 'none';
  };
  /** The response stage of `requestId`. */
  const respond = (requestId: string, status = 200, responseHeaders: { name: string; value: string }[] = []) =>
    emit('Fetch.requestPaused', { requestId, frameId: 'P1', resourceType: 'XHR', responseStatusCode: status, responseHeaders, request: { url: 'http://127.0.0.1:9/p', method: 'POST', headers: {} } });
  return { ctx, sent, emit, paused, answer, respond };
}

describe('Gate.install (fake CDP)', () => {
  it('enables discovery, auto-attach and Fetch at both stages on the browser session', async () => {
    const f = fakeCtx();
    await new Gate().install(f.ctx);
    expect(f.sent.map((s) => s.method)).toEqual(['Target.setDiscoverTargets', 'Target.setAutoAttach', 'Fetch.enable']);
    expect(f.sent[2]!.params).toEqual({ patterns: [{ urlPattern: '*', requestStage: 'Request' }, { urlPattern: '*', requestStage: 'Response' }] });
  });

  it('throws without a browser-level session', async () => {
    await expect(new Gate().install({ browser: () => null } as unknown as BrowserContext)).rejects.toThrow('browser-level');
  });

  it('a document of a discovered page is top-level: 204 after first fill', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page' } });
    g.markFirstFill();
    f.paused('r1', 'P1');
    expect(await f.answer('r1')).toBe('204:204');
    expect(f.sent.some((s) => s.method === 'Target.getTargets')).toBe(false);
  });

  it('an unknown frame found by Target.getTargets as a page is top-level', async () => {
    const f = fakeCtx({ targets: [{ targetId: 'POP', type: 'page' }], childFrames: ['POP'] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'POP');
    expect(await f.answer('r1')).toBe('204:204');
  });

  it('a child frame in a page frame tree is a subframe: its GET document passes after first fill', async () => {
    const f = fakeCtx({ childFrames: ['SUB'] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'SUB');
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]).toMatchObject({ topLevel: false, path: '/p', host: '127.0.0.1:9' });
  });

  it('an out-of-process iframe target is a subframe', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'OOPIF', type: 'iframe' } });
    g.markFirstFill();
    f.paused('r1', 'OOPIF');
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
  });

  it('a page root frame is not taken for a subframe, and a frame still unknown is top-level (fail closed)', async () => {
    const f = fakeCtx({ childFrames: [] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'P1');
    f.paused('r2', 'NOWHERE');
    expect(await f.answer('r1')).toBe('204:204');
    expect(await f.answer('r2')).toBe('204:204');
  });

  it('a frame tree that never answers is bounded, then fails closed', async () => {
    const f = fakeCtx({ treeHangs: true });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    const t0 = Date.now();
    f.paused('r1', 'SUB');
    expect(await f.answer('r1')).toBe('204:204');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
  }, 10_000);

  it('a destroyed page target is forgotten', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'P9', type: 'page' } });
    f.emit('Target.targetDestroyed', { targetId: 'P9' });
    g.markFirstFill();
    f.paused('r1', 'P9', 'GET', 'Image');
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]!.topLevel).toBe(false);
  });

  it('a page whose CDP attach failed is attached again on the next unknown frame', async () => {
    const f = fakeCtx({ attachFailsOnce: true, childFrames: ['SUB'] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'SUB');
    expect(await f.answer('r1')).toBe('204:204'); // attach failed: fail closed
    f.paused('r2', 'SUB');
    expect(await f.answer('r2')).toBe('Fetch.continueRequest');
  });

  it('a handler error fails the request instead of leaving it paused', async () => {
    const f = fakeCtx({ getTargetsThrows: true });
    const g = new Gate();
    await g.install(f.ctx);
    f.paused('r1', 'UNKNOWN');
    expect(await f.answer('r1')).toBe('Fetch.failRequest');
    expect(g.passes()).toEqual([]);
  });

  it('onEvent reports every decision, in or out of a window; the gate keeps no list of them (B6)', async () => {
    const seen: GateEvent[] = [];
    const f = fakeCtx();
    const g = new Gate({ now: () => 42 });
    g.onEvent = (e) => seen.push(e);
    await g.install(f.ctx);
    g.markFirstFill(); // an untouched run would pass the POST
    f.paused('r1', 'P1', 'POST', 'XHR');
    expect(await f.answer('r1')).toBe('Fetch.failRequest');
    expect(f.sent.find((s) => s.method === 'Fetch.failRequest')!.params).toEqual({ requestId: 'r1', errorReason: 'BlockedByClient' });
    expect(seen).toEqual([{ verdict: 'fail', method: 'POST', host: '127.0.0.1:9', path: '/p', resourceType: 'XHR', window: 'none', at: 42 }]);
    f.paused('r2', 'P1', 'GET', 'Image');
    expect(await f.answer('r2')).toBe('Fetch.continueRequest');
    expect(seen.map((e) => [e.verdict, e.method, e.window])).toEqual([['fail', 'POST', 'none'], ['pass', 'GET', 'none']]);
    expect('events' in g).toBe(false);
  });

  it('a pass in a release window records the body check, then its status at the response stage, and is reported', async () => {
    const seen: GateEvent[] = [];
    let t = 1;
    const f = fakeCtx();
    const g = new Gate({ now: () => t++ });
    g.onEvent = (e) => seen.push(e);
    await g.install(f.ctx);
    g.addFilled('ada@x.io');
    (g as unknown as { win: GateWindow }).win = 'release'; // the window methods arrive in Task 9
    f.paused('r1', 'P1', 'POST', 'XHR', { postData: 'em=ada%40x.io', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]).toMatchObject({ requestId: 'r1', method: 'POST', window: 'release', carries: true, status: null, at: 1, respondedAt: null });
    expect(g.hasCarryingPass()).toBe(true);
    expect(seen.map((e) => e.verdict)).toEqual(['pass']);
    f.emit('Fetch.requestPaused', { requestId: 'r1', frameId: 'P1', resourceType: 'XHR', responseStatusCode: 201, request: { url: 'http://127.0.0.1:9/p', method: 'POST', headers: {} } });
    await new Promise((r) => setTimeout(r, 20));
    expect(g.passes()[0]).toMatchObject({ status: 201, respondedAt: 2 });
    expect(f.sent.filter((s) => s.method === 'Fetch.continueRequest')).toHaveLength(2);
  });

  it('a passed document records its origin once; a GET subresource none', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page' } });
    f.paused('r1', 'P1');
    f.paused('r2', 'P1');
    f.paused('r3', 'P1', 'GET', 'Image', { url: 'http://127.0.0.2:7/i.png' });
    for (const r of ['r1', 'r2', 'r3']) await f.answer(r);
    expect(g.origins()).toEqual(['http://127.0.0.1:9']);
    expect(g.hasCarryingPass()).toBe(false);
  });

  it('reset starts a new run', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    g.addFilled('ada@x.io');
    f.paused('r1', 'P1', 'GET', 'Image');
    await f.answer('r1');
    g.reset();
    expect([g.firstFill, g.window, g.passes(), g.origins()]).toEqual([false, 'none', [], []]);
    (g as unknown as { win: GateWindow }).win = 'release';
    f.paused('r2', 'P1', 'POST', 'XHR', { postData: 'em=ada%40x.io' });
    await f.answer('r2');
    expect(g.passes()[0]!.carries).toBe(false); // the filled values went with the old run
  });
});

describe('Gate windows (fake CDP)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A gate with a 200 ms minimum and a 600 ms cap, a filled value, and whether its release `closed` has resolved. */
  const setup = async () => {
    const f = fakeCtx();
    const g = new Gate({ windowMinMs: 200, windowCapMs: 600 });
    await g.install(f.ctx);
    g.addFilled('ada@x.io');
    const open = () => {
      const t0 = Date.now();
      const rel = g.openRelease();
      const out = { rel, closedAfter: -1 };
      void rel.closed.then(() => (out.closedAfter = Date.now() - t0));
      return out;
    };
    const carrying = (id: string) => f.paused(id, 'P1', 'POST', 'XHR', { postData: 'em=ada%40x.io' });
    return { f, g, open, carrying };
  };

  it('a carrying response before the minimum closes the window at the minimum', async () => {
    const { f, g, open, carrying } = await setup();
    const w = open();
    carrying('r1');
    await f.answer('r1');
    f.respond('r1');
    await sleep(100);
    expect([g.window, w.closedAfter]).toEqual(['release', -1]);
    await w.rel.closed;
    expect(w.closedAfter).toBeGreaterThanOrEqual(190);
    expect(w.closedAfter).toBeLessThan(350);
    expect(g.window).toBe('none');
  });

  it('a carrying response after the minimum closes the window at that response', async () => {
    const { f, g, open, carrying } = await setup();
    const w = open();
    carrying('r1');
    await f.answer('r1');
    await sleep(350);
    expect(g.window).toBe('release');
    f.respond('r1');
    await w.rel.closed;
    expect(w.closedAfter).toBeGreaterThanOrEqual(340);
    expect(w.closedAfter).toBeLessThan(550);
  });

  it.each([
    ['a non-carrying POST', { postData: 'draft1' }, 'POST', 200],
    ['a carrying upload whose postData is missing', { headers: { 'Content-Type': 'multipart/form-data; boundary=b' } }, 'POST', 200],
    ['a carrying GET', { url: 'http://127.0.0.1:9/p?em=ada%40x.io', postData: 'em=ada%40x.io' }, 'GET', 200],
    ['a carrying POST that failed (no status)', { postData: 'em=ada%40x.io' }, 'POST', undefined],
  ] as const)('%s responding keeps the window open to the cap', async (_n, extra, method, status) => {
    const { f, g, open } = await setup();
    const w = open();
    f.paused('r1', 'P1', method, 'XHR', extra);
    await f.answer('r1');
    if (status === undefined) f.emit('Fetch.requestPaused', { requestId: 'r1', frameId: 'P1', resourceType: 'XHR', responseErrorReason: 'Failed', request: { url: 'http://127.0.0.1:9/p', method, headers: {} } });
    else f.respond('r1', status);
    await sleep(400);
    expect(g.window).toBe('release');
    await w.rel.closed;
    expect(w.closedAfter).toBeGreaterThanOrEqual(590);
    expect(g.window).toBe('none');
  });

  it('a late response of an earlier window pass does not close a new release', async () => {
    const { f, g, open, carrying } = await setup();
    const w1 = open();
    carrying('old');
    await f.answer('old');
    w1.rel.close();
    const w2 = open();
    await sleep(250);
    f.respond('old');
    await sleep(100);
    expect([g.window, w2.closedAfter]).toEqual(['release', -1]);
    w2.rel.close();
  });

  it('close() is at once; a stale close() leaves a later window alone; opening nav ends a release', async () => {
    const { g, open } = await setup();
    const w1 = open();
    w1.rel.close();
    await w1.rel.closed;
    expect(g.window).toBe('none');
    const closeNav = g.openNav();
    expect(g.window).toBe('nav');
    const w2 = open(); // opening a window closes nav
    expect(g.window).toBe('release');
    closeNav();
    w1.rel.close();
    expect(g.window).toBe('release');
    g.openNav();
    await sleep(20);
    expect(w2.closedAfter).toBeGreaterThanOrEqual(0); // ended by the nav, well before its 600 ms cap
    expect(w2.closedAfter).toBeLessThan(200);
    expect(g.window).toBe('nav');
  });

  it.each([
    ['click', 'user'],
    ['key', 'user'],
    ['text', 'user'],
    ['wheel', 'none'],
    ['back', 'none'],
    ['reload', 'none'],
  ] as const)('armed, %s opens window %s', async (kind, want) => {
    const { g } = await setup();
    g.armUser();
    expect(g.window).toBe('none');
    g.noteUserAction(kind);
    expect(g.window).toBe(want);
  });

  it('user actions before armUser and after closeUser open nothing; armUser ends a release', async () => {
    const { g, open } = await setup();
    g.noteUserAction('click');
    expect(g.window).toBe('none');
    const w = open();
    g.armUser();
    expect(g.window).toBe('none');
    await w.rel.closed;
    g.noteUserAction('key');
    expect(g.window).toBe('user');
    g.closeUser();
    expect(g.window).toBe('none');
    g.noteUserAction('key');
    expect(g.window).toBe('none');
  });

  it('a lingering nav window outlives armUser, until its close or a user action; no later window does', async () => {
    const { g } = await setup();
    const close = g.openNav();
    g.linger();
    g.armUser();
    expect(g.window).toBe('nav');
    g.noteUserAction('click');
    expect(g.window).toBe('user');
    close(); // stale by now
    expect(g.window).toBe('user');
    g.openNav();
    g.armUser();
    expect(g.window).toBe('none'); // nothing lingered this one
    const again = g.openNav();
    g.linger();
    again();
    expect(g.window).toBe('none');
  });

  it('inFlight counts non-GET passes without a response; waitPending stops at the cap', async () => {
    const { f, g, carrying } = await setup();
    g.armUser();
    g.noteUserAction('click');
    carrying('r1');
    carrying('r2');
    f.paused('r3', 'P1', 'GET', 'XHR');
    for (const r of ['r1', 'r2', 'r3']) await f.answer(r);
    expect(g.inFlight()).toBe(2);
    f.respond('r1');
    await sleep(20);
    expect(g.inFlight()).toBe(1);
    const t0 = Date.now();
    await g.waitPending(300);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(g.inFlight()).toBe(1);
    setTimeout(() => f.respond('r2'), 100);
    const t1 = Date.now();
    await g.waitPending(5000);
    expect(Date.now() - t1).toBeLessThan(300);
    expect(g.inFlight()).toBe(0);
  });

  it('reset ends a release and disarms', async () => {
    const { g, open } = await setup();
    g.armUser();
    const w = open();
    g.reset();
    expect(g.window).toBe('none');
    await w.rel.closed;
    g.noteUserAction('key');
    expect(g.window).toBe('none');
  });

  it('a 303 hop is not the answer: the window closes on the redirected request, and a 3xx without location is final', async () => {
    const { f, g, open, carrying } = await setup();
    const w = open();
    carrying('r1');
    await f.answer('r1');
    await sleep(250); // past the minimum
    f.respond('r1', 303, [{ name: 'Location', value: '/thanks' }]);
    await sleep(50);
    expect([g.window, w.closedAfter]).toEqual(['release', -1]);
    f.paused('r2', 'P1', 'GET', 'XHR', { url: 'http://127.0.0.1:9/thanks' });
    f.emit('Fetch.requestPaused', { requestId: 'r2b', redirectedRequestId: 'nope', frameId: 'P1', resourceType: 'XHR', request: { url: 'http://127.0.0.1:9/x', method: 'GET', headers: {} } });
    await f.answer('r2');
    await f.answer('r2b');
    f.respond('r2b'); // a GET that is not a hop of a tracked request
    await sleep(50);
    expect(g.window).toBe('release');
    f.emit('Fetch.requestPaused', { requestId: 'r3', redirectedRequestId: 'r1', frameId: 'P1', resourceType: 'XHR', request: { url: 'http://127.0.0.1:9/thanks', method: 'GET', headers: {} } });
    await f.answer('r3');
    f.respond('r3', 200);
    await w.rel.closed;
    expect(w.closedAfter).toBeLessThan(450);

    const w2 = open();
    carrying('r4');
    await f.answer('r4');
    f.respond('r4', 302); // no location: Chrome does not follow it, so it is the answer
    await w2.rel.closed;
    expect(w2.closedAfter).toBeLessThan(400);
  });

  it('inFlight is scoped to the latest send window, and kept across the keys of one control period', async () => {
    const { f, g, carrying } = await setup();
    g.armUser();
    g.noteUserAction('key');
    carrying('r1'); // never answered (cancelled by a navigation)
    await f.answer('r1');
    g.noteUserAction('key');
    g.noteUserAction('click');
    g.closeUser();
    expect(g.inFlight()).toBe(1);
    const w = g.openRelease();
    expect(g.inFlight()).toBe(0);
    const t0 = Date.now();
    await g.waitPending(5000);
    expect(Date.now() - t0).toBeLessThan(100);
    w.close();
  });
});

describe('Gate: onUserPost (the person sends anything in the user window)', () => {
  const json = { 'content-type': 'application/json' };
  const gql = (query: string, operationName = 'Q') => JSON.stringify({ operationName, variables: {}, query });
  const setup = async () => {
    const f = fakeCtx();
    const g = new Gate({ windowMinMs: 200, windowCapMs: 600 });
    await g.install(f.ctx);
    const posts: unknown[] = [];
    g.onUserPost = (r) => posts.push(r);
    let n = 0;
    /** Pauses one request and returns how the gate answered it: a silent hook must not be a blocked request. */
    const send = async (method: string, resourceType: string, extra: Record<string, unknown> = {}) => {
      const id = `q${++n}`;
      f.paused(id, 'P1', method, resourceType, extra);
      return f.answer(id);
    };
    const user = () => {
      g.armUser();
      g.noteUserAction('click');
    };
    return { g, posts, send, user };
  };

  it('onUserPost fires for a user-window non-GET of any type', async () => {
    const { posts, send, user } = await setup();
    user();
    await send('POST', 'Document', { postData: 'a=1' });
    await send('POST', 'XHR', { postData: 'a=1' });
    await send('PUT', 'Fetch', { postData: 'a=1' });
    expect(posts).toEqual([
      { method: 'POST', host: '127.0.0.1:9', path: '/p', resourceType: 'Document' },
      { method: 'POST', host: '127.0.0.1:9', path: '/p', resourceType: 'XHR' },
      { method: 'PUT', host: '127.0.0.1:9', path: '/p', resourceType: 'Fetch' },
    ]);
  });

  it('a user-window POST that carries nothing keeps its body only when onUserPost returns true', async () => {
    const { g, send, user } = await setup();
    user();
    const answers: unknown[] = [true, 1, true]; // only `true` asks for the body, and only of a request that has one
    g.onUserPost = () => answers.shift();
    await send('POST', 'XHR', { postData: 'a=1', headers: json });
    await send('POST', 'XHR', { postData: 'b=2' });
    await send('POST', 'XHR');
    expect(g.passes().map((p) => [p.carries, p.body])).toEqual([[false, { text: 'a=1', contentType: 'application/json' }], [false, undefined], [false, undefined]]);
  });

  it('onUserPost counts what only looks like a read: a PUT of a query body, and a mutation', async () => {
    const { posts, send, user } = await setup();
    user();
    await send('PUT', 'Fetch', { headers: json, postData: gql('query Q { x }') });
    await send('POST', 'Fetch', { headers: json, postData: gql('mutation Q { x }') });
    expect(posts).toHaveLength(2);
  });

  it('onUserPost skips beacons, CSP reports, GraphQL reads, non-send ops, preflights and drafts', async () => {
    const { posts, send, user } = await setup();
    user();
    const answers = [
      await send('POST', 'Ping', { postData: 'e=1' }),
      await send('POST', 'CSPViolationReport', { postData: '{}' }),
      await send('POST', 'Fetch', { url: 'https://jobs.ashbyhq.com/api/non-user-graphql', headers: json, postData: gql('query Q { x }') }),
      await send('POST', 'Fetch', { headers: json, postData: gql('mutation ApiRecordCookieConsent { x }', 'ApiRecordCookieConsent') }),
      await send('OPTIONS', 'Fetch', { headers: { 'access-control-request-method': 'PUT' } }),
      await send('GET', 'XHR'),
      await send('POST', 'XHR', { url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiSetFormValue', headers: { ...json, Origin: 'https://jobs.ashbyhq.com' }, postData: gql(ASHBY_DRAFT_OPS['ApiSetFormValue']!, 'ApiSetFormValue') }),
    ];
    expect(answers).toEqual(answers.map(() => 'Fetch.continueRequest'));
    expect(posts).toEqual([]);
  });

  it('onUserPost is silent outside the user window', async () => {
    const { g, posts, send } = await setup();
    expect(await send('POST', 'XHR', { postData: 'a=1' })).toBeDefined(); // none
    const close = g.openNav();
    await send('POST', 'XHR', { postData: 'a=1' });
    close();
    const rel = g.openRelease();
    expect(await send('POST', 'XHR', { postData: 'a=1' })).toBe('Fetch.continueRequest');
    rel.close();
    expect(posts).toEqual([]);
  });
});

describe('Gate: a slow frame lookup does not change which window decides (fake CDP)', () => {
  /** An unknown frame's document: its lookup hangs to the 2 s bound. */
  const slow = async (o: { windowMinMs?: number; windowCapMs?: number } = {}) => {
    const f = fakeCtx({ treeHangs: true });
    const events: GateEvent[] = [];
    const g = new Gate(o);
    g.onEvent = (e) => events.push(e);
    await g.install(f.ctx);
    g.markFirstFill();
    g.addFilled('ada@x.io');
    const doc = (id: string) => f.paused(id, 'NEW', 'POST', 'Document', { postData: 'em=ada%40x.io' });
    return { f, g, doc, events };
  };

  it('paused in a release that closes during the lookup: passes in release', async () => {
    const { f, g, doc, events } = await slow();
    const w = g.openRelease();
    doc('r1');
    w.close();
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(events[0]).toMatchObject({ verdict: 'pass', window: 'release' });
  }, 10_000);

  it('paused with no window, a release opening during the lookup: 204', async () => {
    const { f, g, doc } = await slow();
    doc('r1');
    const w = g.openRelease();
    expect(await f.answer('r1')).toBe('204:204');
    w.close();
  }, 10_000);

  it('paused in the user window, a release opening during the lookup: counted for the user window, not the release', async () => {
    const { f, g, doc } = await slow({ windowMinMs: 50, windowCapMs: 10_000 });
    g.armUser();
    g.noteUserAction('click');
    doc('r1');
    g.closeUser();
    const w = g.openRelease();
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.inFlight()).toBe(0);
    w.close();
  }, 10_000);

  it('paused in an earlier release: its response does not close the next one', async () => {
    const { f, g, doc } = await slow({ windowMinMs: 50, windowCapMs: 10_000 });
    const w1 = g.openRelease();
    doc('r1');
    w1.close();
    let closed = false;
    const w2 = g.openRelease();
    void w2.closed.then(() => (closed = true));
    await f.answer('r1');
    f.respond('r1');
    await new Promise((r) => setTimeout(r, 150));
    expect([g.window, closed]).toEqual(['release', false]);
    w2.close();
  }, 10_000);
});

describe('blocks: the app itself (API or web) on loopback', () => {
  const g = new Gate({ appPorts: [3430, 4200] });
  it.each([
    ['http://127.0.0.1:3430/api/apply/basics', true],
    ['http://localhost:3430/', true],
    ['http://LOCALHOST.:3430/x', true],
    ['http://app.localhost:4200/', true],
    ['http://127.9.8.7:4200/', true],
    ['http://2130706433:3430/', true],
    ['http://0x7f.1:3430/', true],
    ['http://0.0.0.0:3430/', true],
    ['http://[::1]:3430/', true],
    ['http://[::]:4200/', true],
    ['http://[::ffff:127.0.0.1]:3430/', true],
    ['https://127.0.0.1:4200/', true],
    // another loopback port: only its /api/ (a web dev server's proxy on a port not in the list)
    ['http://127.0.0.1:4290/api/apply/answers', true],
    // Vite proxies by plain '/api' prefix: every spelling that reaches it is blocked
    ['http://127.0.0.1:4290/api', true],
    ['http://127.0.0.1:4290/api?x=1', true],
    ['http://127.0.0.1:4290/apix', true],
    ['http://127.0.0.1:4290/api%2Fapply%2Fbasics', true],
    ['http://127.0.0.1:4290/form', false],
    ['http://127.0.0.1:41234/', false],
    ['http://127.0.0.1/', false],
    // not loopback, whatever the port or path
    ['http://10.0.0.1:3430/api/x', false],
    ['https://acme.example:3430/api/x', false],
    ['https://127.0.0.1.example:3430/', false],
    ['data:text/html,x', false],
  ])('%s -> %s', (url, out) => expect(g.blocks(url)).toBe(out));
  it('a gate given no app ports blocks nothing here (the gate specs and the API-guard arm)', () => {
    expect(new Gate().blocks('http://127.0.0.1:3430/')).toBe(false);
    expect(new Gate().blocks('http://127.0.0.1:3430/api/apply')).toBe(false);
    expect(new Gate({ appPorts: [] }).blocks('http://127.0.0.1:3430/api/apply')).toBe(true);
  });
  it('an unparsable URL is blocked (fail closed)', () => expect(g.blocks('http://[zz/')).toBe(true));
});

describe('Gate: Ashby drafts (fake CDP)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const headers = { Origin: 'https://jobs.ashbyhq.com', 'content-type': 'application/json' };
  const draftBody = (extra = '') =>
    JSON.stringify({ operationName: 'ApiSetFormValue', variables: { v: `Ada Lovelace${extra}` }, query: ASHBY_DRAFT_OPS['ApiSetFormValue'] });
  const draftReq = (over: Record<string, unknown> = {}) => ({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiSetFormValue', headers, postData: draftBody(), ...over });
  const setup = async (now?: () => number) => {
    const f = fakeCtx();
    const g = new Gate(now ? { now, windowMinMs: 200, windowCapMs: 600 } : { windowMinMs: 200, windowCapMs: 600 });
    await g.install(f.ctx);
    const events: GateEvent[] = [];
    g.onEvent = (e) => events.push(e);
    g.markFirstFill();
    g.addFilled('Ada Lovelace');
    return { f, g, events };
  };

  it('an honest autosave with no window is continued and recorded as a draft without a body', async () => {
    const { f, g, events } = await setup();
    f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
    expect(await f.answer('d1')).toBe('Fetch.continueRequest');
    expect(g.passes()).toHaveLength(1);
    expect(g.passes()[0]).toMatchObject({ draft: true, carries: true, window: 'none', topLevel: false, status: null });
    expect(g.passes()[0]).not.toHaveProperty('body');
    expect(events.map((e) => e.verdict)).toEqual(['pass']);
  });

  it('the location lookup after the first fill is continued and recorded as a draft', async () => {
    const { f, g } = await setup();
    const body = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ber' }, query: LOOKUP });
    f.paused('d1', 'P1', 'POST', 'XHR', draftReq({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiAutocompleteGeoLocation', postData: body }));
    expect(await f.answer('d1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]).toMatchObject({ draft: true, lookup: true, window: 'none' });
  });

  it('a lookup that carries a filled value does not count as a carrying pass', async () => {
    const { f, g } = await setup();
    const body = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ada Lovelace' }, query: LOOKUP });
    f.paused('d1', 'P1', 'POST', 'XHR', draftReq({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiAutocompleteGeoLocation', postData: body }));
    await f.answer('d1');
    expect(g.passes()[0]).toMatchObject({ lookup: true, carries: true });
    expect(g.hasCarryingPass()).toBe(false);
  });

  it('a bucket POST whose JSON body names the lookup is a draft, not a lookup, and is recorded', async () => {
    const { f, g } = await setup();
    const body = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ada Lovelace' }, query: LOOKUP });
    f.paused('d1', 'P1', 'POST', 'XHR', {
      url: `https://${'ashbyhq-infra-prd-main-app-uploaded-files-us-east-1.s3.us-east-1.amazonaws.com'}/`,
      headers: { Origin: 'https://jobs.ashbyhq.com', 'content-type': 'multipart/form-data; boundary=----x' },
      postData: body,
    });
    expect(await f.answer('d1')).toBe('Fetch.continueRequest');
    const p = g.passes()[0];
    expect(p).toMatchObject({ draft: true });
    expect(p).not.toHaveProperty('lookup');
    expect(sentRecord(g.passes())).toHaveLength(1);
  });

  it('in a user window it is not a user send', async () => {
    const { f, g } = await setup();
    let sends = 0;
    g.onUserSend = () => sends++;
    g.armUser();
    g.noteUserAction('click');
    f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
    expect(await f.answer('d1')).toBe('Fetch.continueRequest');
    expect(sends).toBe(0);
    expect(g.inFlight()).toBe(0);
    expect(g.passes()[0]).toMatchObject({ draft: true, window: 'user' });
  });

  describe('Gate: Greenhouse drafts', () => {
    it('a Greenhouse resume upload with no window is continued and recorded as a draft, not a send', async () => {
      const { f, g } = await setup();
      f.paused('d1', 'P1', 'POST', 'XHR', {
        url: 'https://grnhse-prod-jben-us-east-1.s3.amazonaws.com/',
        headers: { Origin: 'https://job-boards.greenhouse.io', 'content-type': 'multipart/form-data; boundary=x' },
        postData: 'ignored',
      });
      expect(await f.answer('d1')).toBe('Fetch.continueRequest');
      expect(g.passes()).toHaveLength(1);
      expect(g.passes()[0]).toMatchObject({ draft: true, window: 'none' });
      expect(sendsOf(g.passes())).toHaveLength(0);
      expect(sentRecord(g.passes())).toEqual([{ method: 'POST', path: 'grnhse-prod-jben-us-east-1.s3.amazonaws.com/', status: null, draft: true }]);
    });

    it('in a user window the upload is a draft, not a user send (I2)', async () => {
      const { f, g } = await setup();
      let sends = 0;
      g.onUserSend = () => sends++;
      g.armUser();
      g.noteUserAction('click');
      f.paused('d1', 'P1', 'POST', 'XHR', {
        url: 'https://grnhse-prod-jben-us-east-1.s3.amazonaws.com/',
        headers: { Origin: 'https://job-boards.greenhouse.io', 'content-type': 'multipart/form-data; boundary=x' },
        postData: 'ignored',
      });
      expect(await f.answer('d1')).toBe('Fetch.continueRequest');
      expect(sends).toBe(0);
      expect(g.passes()[0]).toMatchObject({ draft: true, window: 'user' });
      expect(sendsOf(g.passes())).toHaveLength(0);
    });
  });

  describe('a user submit after a carrying draft (S1)', () => {
    // Ashby's own value-less submit: a mutation POST to the draft host.
    const submit = (over: Record<string, unknown> = {}) => ({
      url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiSubmitSingleApplicationFormAction',
      headers,
      postData: JSON.stringify({ operationName: 'ApiSubmitSingleApplicationFormAction', variables: {}, query: 'mutation ApiSubmitSingleApplicationFormAction { x }' }),
      ...over,
    });
    const userSubmit = async (draftFirst: boolean, over: Record<string, unknown> = {}, later: Record<string, unknown> = submit()) => {
      const { f, g } = await setup();
      let sends = 0;
      g.onUserSend = () => sends++;
      if (draftFirst) {
        f.paused('d1', 'P1', 'POST', 'XHR', draftReq(over));
        await f.answer('d1');
      }
      g.armUser();
      g.noteUserAction('click');
      f.paused('u1', 'P1', 'POST', 'XHR', later);
      expect(await f.answer('u1')).toBe('Fetch.continueRequest');
      return sends;
    };

    it('a beacon to another host after a carrying draft is not a send', async () => {
      expect(await userSubmit(true, {}, { url: 'https://telemetry.example/collect', headers: {}, postData: 'e=1' })).toBe(0);
    });

    it('a read-only query to the draft host after a carrying draft is not a send', async () => {
      const q = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: {}, query: 'query ApiAutocompleteGeoLocation { x }' });
      expect(await userSubmit(true, {}, submit({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiAutocompleteGeoLocation', postData: q }))).toBe(0);
    });

    it('a query whose URL names an operation, after a carrying draft, is a user send', async () => {
      const q = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: {}, query: 'query ApiAutocompleteGeoLocation { x }' });
      expect(await userSubmit(true, {}, submit({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?query=mutation%20M%7Bx%7D', postData: q }))).toBe(1);
    });

    it('a lookup that happens to carry a filled value is not a carrying draft: a later value-less submit is no send', async () => {
      const body = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ada Lovelace' }, query: LOOKUP });
      expect(await userSubmit(true, { url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiAutocompleteGeoLocation', postData: body })).toBe(0);
    });

    it('a value-less non-draft POST in the user window after a carrying draft is a user send, once', async () => {
      expect(await userSubmit(true)).toBe(1);
    });

    it('onUserSend is named the request the send was seen on, and its path has no query', async () => {
      const { f, g } = await setup();
      const seen: unknown[] = [];
      g.onUserSend = (r) => seen.push(r);
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq()); // the carrying draft
      await f.answer('d1');
      g.armUser();
      g.noteUserAction('click');
      f.paused('u1', 'P1', 'POST', 'XHR', submit()); // its URL carries ?op=...: the path stays bare
      expect(await f.answer('u1')).toBe('Fetch.continueRequest');
      expect(seen).toEqual([{ method: 'POST', host: 'jobs.ashbyhq.com', path: '/api/non-user-graphql', resourceType: 'XHR' }]);
    });

    const opBody = (op: string) => JSON.stringify({ operationName: op, variables: {}, query: `mutation ${op} { x }` });
    it.each(['ApiRecordCookieConsent', 'ApiRemoveFileFromFormValue', 'ApiAddManyFilesToFormValue', 'ApiAutofillApplicationFormWithUploadedResume'])(
      'Ashby\'s own %s mutation after a carrying draft is not a send',
      async (op) => {
        expect(await userSubmit(true, {}, submit({ url: `https://jobs.ashbyhq.com/api/non-user-graphql?op=${op}`, postData: opBody(op) }))).toBe(0);
      },
    );

    // The op name is not trusted alone: the query text must be that one mutation and nothing else.
    const consent = (query: string, raw?: string) => submit({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiRecordCookieConsent', postData: raw ?? JSON.stringify({ operationName: 'ApiRecordCookieConsent', variables: {}, query }) });
    it.each([
      ['a different mutation', 'mutation X { submit }'],
      ['an anonymous mutation', 'mutation { submit }'],
      ['the op plus a second mutation', 'mutation ApiRecordCookieConsent { x }\nmutation ApiSubmitSingleApplicationFormAction { submit }'],
      ['the op as a subscription', 'subscription ApiRecordCookieConsent { x }'],
      ['a query text that names the op only in a comment', '# mutation ApiRecordCookieConsent\nmutation X { submit }'],
    ])('a consent op name with %s is a send', async (_n, query) => {
      expect(await userSubmit(true, {}, consent(query))).toBe(1);
    });

    it('a consent body with two query keys (the first a different mutation) is a send', async () => {
      const raw = '{"operationName":"ApiRecordCookieConsent","variables":{},"query":"mutation X { submit }","query":"mutation ApiRecordCookieConsent { x }"}';
      expect(await userSubmit(true, {}, consent('', raw))).toBe(1);
    });

    it('a consent body with an escaped duplicate query key (\\u0071uery, a different mutation) is a send', async () => {
      const raw = '{"operationName":"ApiRecordCookieConsent","variables":{},"\\u0071uery":"mutation X { submit }","query":"mutation ApiRecordCookieConsent { x }"}';
      expect(await userSubmit(true, {}, consent('', raw))).toBe(1);
    });

    it.each([
      ['documentId', { documentId: 'd1' }],
      ['extensions.persistedQuery', { extensions: { persistedQuery: { sha256Hash: 'x' } } }],
    ])('a consent body with an extra top-level key (%s) is a send', async (_n, extra) => {
      expect(await userSubmit(true, {}, consent('', JSON.stringify({ operationName: 'ApiRecordCookieConsent', variables: {}, query: 'mutation ApiRecordCookieConsent { x }', ...extra })))).toBe(1);
    });

    it.each([
      ['a mutation after a leading query', 'query Q { x } mutation ApiRecordCookieConsent { y }', 1],
      ['the op after leading whitespace', '\n  mutation ApiRecordCookieConsent { x }', 0],
      ['an upper-case second keyword', 'mutation ApiRecordCookieConsent { x } MUTATION', 1],
    ])('consent with %s: sends counted %#', async (_n, query, want) => {
      expect(await userSubmit(true, {}, consent(query))).toBe(want);
    });

    it('a consent body whose op name is \\u-escaped, with the right query, is a send (the escape is refused, the safe side)', async () => {
      const raw = '{"operationName":"ApiRecordCookie\\u0043onsent","variables":{},"query":"mutation ApiRecordCookieConsent { x }"}';
      expect(await userSubmit(true, {}, consent('', raw))).toBe(1);
    });

    it('a consent body with no query text is a send', async () => {
      expect(await userSubmit(true, {}, consent('', JSON.stringify({ operationName: 'ApiRecordCookieConsent', variables: {} })))).toBe(1);
    });

    it('a consent body whose query is an array of the op text is a send', async () => {
      expect(await userSubmit(true, {}, consent('', JSON.stringify({ operationName: 'ApiRecordCookieConsent', variables: {}, query: ['mutation ApiRecordCookieConsent { x }'] })))).toBe(1);
    });

    it('the real submit mutation is still a send', async () => {
      expect(await userSubmit(true, {}, submit({ postData: opBody('ApiSubmitSingleApplicationFormAction') }))).toBe(1);
    });

    it('a body with a duplicate operationName key is not recognised as consent, so it counts', async () => {
      // JSON.parse keeps the last key, so consent is the one the parse sees: only the key-count check makes this count.
      const dup = '{"operationName":"ApiSubmitSingleApplicationFormAction","operationName":"ApiRecordCookieConsent","variables":{},"query":"mutation X { x }"}';
      expect(await userSubmit(true, {}, submit({ postData: dup }))).toBe(1);
    });

    it('a \\u-escaped consent body is not recognised, so it counts', async () => {
      const esc = '{"operationName":"ApiRecordCookie\\u0043onsent","variables":{},"query":"mutation X { x }"}';
      expect(await userSubmit(true, {}, submit({ postData: esc }))).toBe(1);
    });

    it('control: with no earlier draft a value-less POST is not a user send', async () => {
      expect(await userSubmit(false)).toBe(0);
    });

    it('a draft that carried no filled value does not make a later value-less POST a send', async () => {
      expect(await userSubmit(true, { postData: draftBody().replace('Ada Lovelace', 'Grace H') })).toBe(0);
    });

    it('a carrying draft passed in an earlier window still counts in the user window (any window)', async () => {
      const { f, g } = await setup();
      let sends = 0;
      g.onUserSend = () => sends++;
      const rel = g.openRelease();
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
      await f.answer('d1');
      rel.close();
      g.armUser();
      g.noteUserAction('key');
      f.paused('u1', 'P1', 'POST', 'XHR', submit());
      await f.answer('u1');
      expect(sends).toBe(1);
    });

    it('a GET in the user window after a carrying draft is not a send', async () => {
      const { f, g } = await setup();
      let sends = 0;
      g.onUserSend = () => sends++;
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
      await f.answer('d1');
      g.armUser();
      g.noteUserAction('click');
      f.paused('u1', 'P1', 'GET', 'XHR');
      await f.answer('u1');
      expect(sends).toBe(0);
    });

  });

  it('in a release window it is continued and not waited for', async () => {
    const { f, g } = await setup();
    const rel = g.openRelease();
    f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
    expect(await f.answer('d1')).toBe('Fetch.continueRequest');
    expect(g.inFlight()).toBe(0);
    // not a release carrier either: its response does not end the window early
    f.respond('d1');
    let closed = false;
    void rel.closed.then(() => (closed = true));
    await sleep(300); // past the 200 ms minimum: a carrier's response would have closed it
    expect(closed).toBe(false);
    rel.close();
  });

  it('a draft-shaped request that fails draftOf is blocked', async () => {
    const { f, g } = await setup();
    f.paused('d1', 'P1', 'POST', 'XHR', draftReq({ headers: { ...headers, Origin: 'https://evil.example' } }));
    expect(await f.answer('d1')).toBe('Fetch.failRequest');
    expect(g.passes()).toHaveLength(0);
  });

  describe('onDraftBlocked: a blocked Ashby GraphQL POST from an Ashby page names its op', () => {
    const blockedOps = async (reqs: Record<string, unknown>[]) => {
      const { f, g } = await setup();
      const ops: string[] = [];
      g.onDraftBlocked = (op) => ops.push(op);
      for (const [i, r] of reqs.entries()) {
        f.paused(`b${i}`, 'P1', 'POST', 'XHR', r);
        await f.answer(`b${i}`);
      }
      return ops;
    };
    const tampered = (op = 'ApiSetFormValue') =>
      draftReq({ postData: JSON.stringify({ operationName: op, variables: { v: 'Ada Lovelace' }, query: `${ASHBY_DRAFT_OPS['ApiSetFormValue']} ` }) });

    it('a crafted autosave the gate blocks is reported with its op, each time', async () => {
      expect(await blockedOps([tampered(), tampered()])).toEqual(['ApiSetFormValue', 'ApiSetFormValue']);
    });

    it('a passed autosave is not reported', async () => {
      expect(await blockedOps([draftReq()])).toEqual([]);
    });

    it('a blocked PUT of the same body is not reported', async () => {
      const { f, g } = await setup();
      const ops: string[] = [];
      g.onDraftBlocked = (op) => ops.push(op);
      f.paused('p1', 'P1', 'PUT', 'XHR', tampered());
      expect(await f.answer('p1')).toBe('Fetch.failRequest');
      expect(ops).toEqual([]);
    });

    it('a blocked POST to another Ashby path is not reported', async () => {
      expect(await blockedOps([{ ...tampered(), url: 'https://jobs.ashbyhq.com/api/other?op=ApiSetFormValue' }])).toEqual([]);
    });

    it('an operationName that is an array of a draft op is not reported', async () => {
      expect(await blockedOps([draftReq({ postData: JSON.stringify({ operationName: ['ApiSetFormValue'], variables: {}, query: 'x' }) })])).toEqual([]);
    });

    it('the same non-draft Ashby POST passed in the user window is not reported', async () => {
      const { f, g } = await setup();
      const ops: string[] = [];
      g.onDraftBlocked = (op) => ops.push(op);
      g.armUser();
      g.noteUserAction('click');
      f.paused('u1', 'P1', 'POST', 'XHR', tampered());
      expect(await f.answer('u1')).toBe('Fetch.continueRequest');
      expect(ops).toEqual([]);
    });

    it('a blocked POST to another host, or to Ashby from another page, is not reported', async () => {
      const other = { url: 'https://example.com/api/non-user-graphql', headers, postData: draftBody() };
      expect(await blockedOps([other, draftReq({ headers: { ...headers, Origin: 'https://evil.example' } })])).toEqual([]);
    });

    it('a blocked ApiSetFormValue-shaped request is reported once', async () => {
      expect(await blockedOps([tampered('ApiSetFormValue')])).toEqual(['ApiSetFormValue']);
    });

    // Only Ashby's answer-saving draft ops: cookie consent, the location lookup, a submit or any other name is no lost answer.
    it.each(['ApiRecordCookieConsent', 'ApiAutocompleteGeoLocation', 'ApiSubmitSingleApplicationFormAction', 'constructor', ' -$|[*', 'a\nb', 'x'.repeat(101)])(
      'a blocked %j is not reported',
      async (op) => {
        expect(await blockedOps([tampered(op)])).toEqual([]);
      },
    );
  });

  describe('waitDrafts', () => {
    it('resolves at once with no drafts', async () => {
      const { g } = await setup();
      const t0 = Date.now();
      await g.waitDrafts(5000);
      expect(Date.now() - t0).toBeLessThan(50);
    });

    it('waits for a fresh unanswered draft until it responds', async () => {
      const { f, g } = await setup();
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
      await f.answer('d1');
      setTimeout(() => f.respond('d1', 200), 100);
      const t0 = Date.now();
      await g.waitDrafts(5000);
      const took = Date.now() - t0;
      expect(took).toBeGreaterThanOrEqual(90);
      expect(took).toBeLessThan(400);
      expect(g.passes()[0]!.respondedAt).not.toBeNull();
    });

    it('stops waiting for a draft that ages past the cap while waiting', async () => {
      let t = 0;
      const { f, g } = await setup(() => t);
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
      await f.answer('d1');
      setTimeout(() => (t = 10_000), 40);
      const t0 = Date.now();
      await g.waitDrafts(400);
      expect(Date.now() - t0).toBeLessThan(200);
    });

    it('does not wait for a location lookup that never answers', async () => {
      const { f, g } = await setup();
      const body = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ber' }, query: LOOKUP });
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiAutocompleteGeoLocation', postData: body }));
      await f.answer('d1');
      const t0 = Date.now();
      await g.waitDrafts(5000);
      expect(Date.now() - t0).toBeLessThan(50);
    });

    it('a lookup that never answers does not stop it waiting for a pending autosave', async () => {
      const { f, g } = await setup();
      const body = JSON.stringify({ operationName: 'ApiAutocompleteGeoLocation', variables: { text: 'Ber' }, query: LOOKUP });
      f.paused('l1', 'P1', 'POST', 'XHR', draftReq({ url: 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiAutocompleteGeoLocation', postData: body }));
      await f.answer('l1');
      f.paused('d1', 'P2', 'POST', 'XHR', draftReq());
      await f.answer('d1');
      setTimeout(() => f.respond('d1', 200), 100);
      const t0 = Date.now();
      await g.waitDrafts(5000);
      const took = Date.now() - t0;
      expect(took).toBeGreaterThanOrEqual(90);
      expect(took).toBeLessThan(400);
    });

    it('does not wait for a draft already older than the cap', async () => {
      let t = 0;
      const { f, g } = await setup(() => t);
      f.paused('d1', 'P1', 'POST', 'XHR', draftReq());
      await f.answer('d1');
      t = 10_000;
      const t0 = Date.now();
      await g.waitDrafts(5000);
      expect(Date.now() - t0).toBeLessThan(50);
    });

    it('ignores an unanswered non-draft pass', async () => {
      const { f, g } = await setup();
      g.armUser();
      g.noteUserAction('click');
      f.paused('r1', 'P1', 'POST', 'XHR', { postData: 'em=Ada+Lovelace', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
      await f.answer('r1');
      const t0 = Date.now();
      await g.waitDrafts(5000);
      expect(Date.now() - t0).toBeLessThan(50);
    });
  });
});

describe('preflightOf', () => {
  const GH = 'grnhse-prod-jben-us-east-1.s3.amazonaws.com';
  const AS = 'ashbyhq-infra-prd-main-app-uploaded-files-us-east-1.s3.us-east-1.amazonaws.com';
  type Req = Parameters<typeof preflightOf>[0];
  const pf = (over: Partial<Req> = {}, headers: Record<string, string> = {}): Req => ({
    url: `https://${GH}/`,
    method: 'OPTIONS',
    resourceType: 'XHR',
    headers: { Origin: 'https://job-boards.greenhouse.io', 'Access-Control-Request-Method': 'POST', ...headers },
    ...over,
  });
  it('the Greenhouse bucket preflight from the Greenhouse page passes; so does Ashby\'s from Ashby', () => {
    expect(preflightOf(pf())).toBe(true);
    expect(preflightOf(pf({ url: `https://${AS}/` }, { Origin: 'https://jobs.ashbyhq.com' }))).toBe(true);
  });
  it.each([
    ['method POST', pf({ method: 'POST' })],
    ['method GET', pf({ method: 'GET' })],
    ['a body', pf({ postData: 'x=1' })],
    ['no Access-Control-Request-Method', pf({ headers: { Origin: 'https://job-boards.greenhouse.io' } })],
    ['asks for PUT', pf({}, { 'Access-Control-Request-Method': 'PUT' })],
    ['resourceType Document', pf({ resourceType: 'Document' })],
    ['another origin', pf({}, { Origin: 'https://evil.test' })],
    ['Ashby origin on the Greenhouse bucket', pf({}, { Origin: 'https://jobs.ashbyhq.com' })],
    ['another host', pf({ url: 'https://example.test/' })],
    ['host with -evil suffix', pf({ url: 'https://grnhse-prod-jben-us-east-1-evil.s3.amazonaws.com/' })],
    ['path /x', pf({ url: `https://${GH}/x` })],
    ['a query', pf({ url: `https://${GH}/?a=1` })],
    ['port :8443', pf({ url: `https://${GH}:8443/` })],
    ['http:', pf({ url: `http://${GH}/` })],
    ['an unparsable url', pf({ url: 'not a url' })],
  ])('rejects: %s', (_n, req) => expect(preflightOf(req)).toBe(false));
});
