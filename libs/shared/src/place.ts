// The user's place ("Houston, TX[, Country]") among a list's own options, which write it their own way.

/** 50 states and DC, code then name. */
const US_STATES = (
  'al alabama,ak alaska,az arizona,ar arkansas,ca california,co colorado,ct connecticut,de delaware,dc district of columbia,' +
  'fl florida,ga georgia,hi hawaii,id idaho,il illinois,in indiana,ia iowa,ks kansas,ky kentucky,la louisiana,me maine,' +
  'md maryland,ma massachusetts,mi michigan,mn minnesota,ms mississippi,mo missouri,mt montana,ne nebraska,nv nevada,' +
  'nh new hampshire,nj new jersey,nm new mexico,ny new york,nc north carolina,nd north dakota,oh ohio,ok oklahoma,' +
  'or oregon,pa pennsylvania,ri rhode island,sc south carolina,sd south dakota,tn tennessee,tx texas,ut utah,vt vermont,' +
  'va virginia,wa washington,wv west virginia,wi wisconsin,wy wyoming'
).split(',').map((s) => [s.slice(0, 2), s.slice(3)]);
const US = ['united states', 'united states of america', 'usa', 'us'];
/** The countries a list may write with a short name, and every name each takes. */
const UK = ['uk', 'gb', 'united kingdom', 'great britain'];
const UAE = ['uae', 'united arab emirates'];
const GROUPS = [US, UK, UAE];

/** Case and punctuation aside ("U.S." is "us", "D.C." is "dc"). */
const key = (s: string) => s.toLowerCase().replace(/\./g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The one option that is another name of the country `name` names, or null: an option that is the whole country and nothing more, and exactly one of them. */
export function countryOption(options: string[], name: string): string | null {
  const group = GROUPS.find((g) => g.includes(key(name)));
  if (!group) return null;
  const hits = [...new Set(options.filter((o) => group.includes(key(o))))];
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The one option naming `place`, or null. Tiers, the first with a hit decides: city and region, a US state alone, the
 * US alone for a state. An unknown region counts only with its city. Several options in that tier, or a place with no region, is null.
 */
export function placeOption(options: string[], place: string): string | null {
  const parts = place.split(',').map(key);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !p)) return null;
  const [city, region, country] = parts;
  // ponytail: with no country named, a state's code or name reads as the US state ("Tbilisi, Georgia", "Perth, WA");
  // upgrade path: a city-aware gazetteer, or a country in the profile.
  const state = !country || US.includes(country) ? US_STATES.find((s) => s.includes(region)) : undefined;
  const regions = state ?? [region];
  const countries = state ? US : [];
  const tiers: ((option: string) => boolean)[] = [
    (o) => {
      const [first, ...rest] = o.split(',').map(key);
      return first === city && rest.some((p) => regions.includes(p));
    },
    // A region we don't know is no place by itself: "Python, TypeScript" is not one.
    // Georgia is a country too: a list offering the US means that one for a US city.
    (o) => !!state && regions.includes(key(o)) && !(state[1] === 'georgia' && options.some((x) => US.includes(key(x)))),
    (o) => countries.includes(key(o)),
  ];
  for (const tier of tiers) {
    const hits = [...new Set(options.filter(tier))];
    if (hits.length) return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

/** Whether `place` is a city of the United States: a region that is one of the 50 states or DC, and no other country named. The same reading `placeOption` and `dialOption` make of it. */
export function isUsPlace(place: string): boolean {
  const parts = place.split(',').map(key);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !p)) return false;
  const [, region, country] = parts;
  return (!country || US.includes(country)) && US_STATES.some((s) => s.includes(region));
}

/** A state's name as a page writes it: every word capitalized, "of" left small ("district of columbia" is District of Columbia). */
const title = (s: string) => s.split(' ').map((w, i) => (i && w === 'of' ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

/** The state of a US city by its full name ("Austin, TX" is Texas), or null: the reading `isUsPlace` makes of it. */
export function stateOf(place: string): string | null {
  if (!isUsPlace(place)) return null;
  const region = place.split(',').map(key)[1];
  const s = US_STATES.find((x) => x.includes(region));
  return s === undefined ? null : title(s[1]);
}

/** Tokens that are the country and not the state, and may sit at either end of an option ("US-TX", "TX, USA"). */
const COUNTRY_TOKEN = new Set(['us', 'usa']);

/** The one option that is the state `name`: its name, its two-letter code, or both, a country token at either end aside. Several, or none, is none. */
export function stateOption(options: string[], name: string): string | null {
  const s = US_STATES.find((x) => key(x[1]) === key(name));
  if (!s) return null;
  const [code] = s;
  const words = s[1].split(' ');
  const shapes = [words, [code], [...words, code], [code, ...words]];
  const hits = [...new Set(options.filter((o) => {
    let ws = key(o).split(' ').filter(Boolean);
    while (COUNTRY_TOKEN.has(ws[0] ?? '')) ws = ws.slice(1);
    while (COUNTRY_TOKEN.has(ws[ws.length - 1] ?? '')) ws = ws.slice(0, -1);
    return shapes.some((a) => a.length === ws.length && a.every((w, i) => w === ws[i]));
  }))];
  return hits.length === 1 ? hits[0] : null;
}

/** The one option of a phone's country list ("United States +1") for the country of `place`, or null. Only when every option ends in a dial code; a `phone` written with its own code must agree. */
export function dialOption(options: string[], place: string, phone: string): string | null {
  const parts = place.split(',').map(key);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !p)) return null;
  const [, region, country] = parts;
  const names = country ? (US.includes(country) ? US : [country]) : US_STATES.some((s) => s.includes(region)) ? US : [];
  const coded = options.map((o) => ({ o, m: /^(.*\S)\s*\+(\d[\d\s-]*)$/.exec(o.trim()) }));
  if (!coded.length || coded.some((c) => !c.m)) return null;
  const own = phone.trim().startsWith('+') ? phone.replace(/\D/g, '') : null;
  const hits = coded.filter(({ m }) => names.includes(key(m![1])) && (own === null || own.startsWith(m![2].replace(/\D/g, ''))));
  return hits.length === 1 ? hits[0].o : null;
}
