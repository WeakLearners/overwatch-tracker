// "Check for game updates": read Blizzard's public pages and diff them against
// server/data/roster.json and seasons.json. Two callers: the Settings button
// (routes/roster.ts) and the daily season check (lib/seasonWatch.ts, which
// reads the one home page for the season number only). This file never
// writes; applying a diff is a separate, confirmed request.
import { Roster, RosterHero, RosterMap, MAP_MODES } from './roster';
import { Season } from './seasons';

export const BLIZZARD_URLS = {
  heroes: 'https://overwatch.blizzard.com/en-us/heroes/',
  rates: 'https://overwatch.blizzard.com/en-us/rates/',
  maps: 'https://overwatch.blizzard.com/en-us/maps/',
};

export class LayoutChangedError extends Error {
  constructor(public page: string, detail: string) {
    super(`Blizzard page layout changed — no updates read (${page}: ${detail})`);
  }
}

const decode = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

// Compare names ignoring case, accents and punctuation ("Esperança" = "Esperanca").
export const nameKey = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

const ROLE_FROM_PAGE: Record<string, string> = { damage: 'DPS', tank: 'Tank', support: 'Support' };

export interface ParsedHero { name: string; role: string | null }
export interface ParsedMap { name: string; mode: string | null }

// Hero cards: <a class="hero-card" data-role="damage" ...> ... <h2 slot="heading">Name</h2>
export function parseHeroes(html: string): ParsedHero[] {
  const out: ParsedHero[] = [];
  const re = /<a\s[^>]*class="hero-card"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[0].slice(0, m[0].indexOf('>') + 1);
    const name = /<h2[^>]*slot="heading"[^>]*>([^<]+)<\/h2>/.exec(m[1])?.[1];
    if (!name) continue;
    const role = /data-role="([^"]+)"/.exec(tag)?.[1] ?? '';
    out.push({ name: decode(name).trim(), role: ROLE_FROM_PAGE[role] ?? null });
  }
  if (out.length < 20) throw new LayoutChangedError('heroes', `found ${out.length} hero cards`);
  return out;
}

// Portrait URL for each hero card (the card's <blz-image class="heroCardPortrait" src=...>).
// Decoration images on the page (role icons, card backgrounds) are never read.
export function parsePortraits(html: string): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = [];
  const re = /<a\s[^>]*class="hero-card"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const name = /<h2[^>]*slot="heading"[^>]*>([^<]+)<\/h2>/.exec(m[1])?.[1];
    const url = /class="heroCardPortrait"[^>]*\ssrc="([^"]+)"/.exec(m[1])?.[1];
    if (name && url) out.push({ name: decode(name).trim(), url: decode(url) });
  }
  return out;
}

// Rates page: <select id="filter-map-select"> with an <optgroup label="Mode"> per mode.
export function parseMaps(html: string): ParsedMap[] {
  const sel = /id="filter-map-select"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1];
  if (!sel) throw new LayoutChangedError('rates', 'no map select');
  const out: ParsedMap[] = [];
  const groupRe = /<optgroup[^>]*label="([^"]+)"[^>]*>([\s\S]*?)<\/optgroup>/g;
  let g: RegExpExecArray | null;
  while ((g = groupRe.exec(sel))) {
    const mode = decode(g[1]);
    const optRe = /<option[^>]*data-title="([^"]+)"[^>]*>/g;
    let o: RegExpExecArray | null;
    while ((o = optRe.exec(g[2]))) out.push({ name: decode(o[1]), mode: MAP_MODES.includes(mode) ? mode : null });
  }
  if (out.length < 10) throw new LayoutChangedError('rates', `found ${out.length} maps`);
  return out;
}

// The home page (the maps URL redirects there) names the live season in its
// news cards and season banner: "Season 5: A Grim Doctrine". Highest number wins.
export function parseSeason(html: string): { number: number; name: string } | null {
  let best: { number: number; name: string } | null = null;
  const re = /Season (\d{1,2}): ([^<"]{2,60})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const number = parseInt(m[1], 10);
    if (!best || number > best.number) best = { number, name: decode(m[2]).trim() };
  }
  return best;
}

// Every distinct season number the home page names, with its name. A news card
// for an old season can sit beside the live one, so the caller decides which is new.
export function parseSeasons(html: string): { number: number; name: string }[] {
  const seen = new Map<number, string>();
  const re = /Season (\d{1,2}): ([^<"]{2,60})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const number = parseInt(m[1], 10);
    if (!seen.has(number)) seen.set(number, decode(m[2]).trim());
  }
  return [...seen.entries()].map(([number, name]) => ({ number, name }));
}

// Numbering restarts at Season 1 each year, so the label year comes from the
// start date, never from "now" at confirm time.
export const seasonLabelFor = (start: string, number: number) => `${start.slice(0, 4)} S${number}`;

const parseLabel = (label: string) => { const m = /^(\d{4}) S(\d+)$/.exec(label); return m ? { year: +m[1], n: +m[2] } : null; };

// The season on the page that comes after the open one, or null. Only two
// numbers can be the next season: the open number + 1 (same arc year), or
// Season 1 once the calendar year is past the open season's year (numbering
// restarts each year). Anything else on the page is an old news card or a
// far-future teaser: Season 6 beside an open 2027 S1, or Season 5 in January
// beside an open 2026 S6, must not raise a notice. The daily check keeps the
// table from falling more than one season behind.
export function detectNewSeason(
  seasons: Season[], onPage: { number: number; name: string }[], today: string,
): { number: number; name: string; label: string; start: string } | null {
  const open = parseLabel((seasons.find(s => s.end === null) ?? seasons[seasons.length - 1])?.label ?? '');
  const year = +today.slice(0, 4);
  const p = onPage
    .filter(c => !open || c.number === open.n + 1 || (c.number === 1 && year > open.year))
    .filter(c => !seasons.some(s => s.label === seasonLabelFor(today, c.number)))
    .sort((x, y) => x.number - y.number)[0];
  return p ? { number: p.number, name: p.name, label: seasonLabelFor(today, p.number), start: today } : null;
}

export interface UpdateDiff {
  checkedAt: string;
  counts: { heroesOnPage: number; mapsOnPage: number; heroesKnown: number; mapsKnown: number };
  newHeroes: { name: string; role: string | null }[];   // role from the page's data-role; null if unreadable
  /** Roster heroes whose role on Blizzard's page differs from roster.json. */
  roleChanges: { name: string; from: string; to: string }[];
  newMaps: { name: string; mode: string | null }[];
  absentMaps: string[];                                 // in roster.json (not retired), not in Blizzard's rates list
  newSeason: { number: number; label: string; name: string; start: string } | null;
  season: { onPage: string | null; known: string | null };
  /** Roster heroes with no cached portrait; null when Blizzard images are off. */
  imagesMissing: number | null;
}

// A hero already in the roster whose page role is readable and differs (Sombra DPS -> Support).
function roleChanges(roster: Roster, heroes: ParsedHero[]): UpdateDiff['roleChanges'] {
  const pageRole = new Map(heroes.map(h => [nameKey(h.name), h.role]));
  const out: UpdateDiff['roleChanges'] = [];
  for (const h of roster.heroes) {
    const to = pageRole.get(nameKey(h.name));
    if (to && to !== h.role) out.push({ name: h.name, from: h.role, to });
  }
  return out;
}

export function buildDiff(
  roster: Roster, seasons: Season[],
  page: { heroes: ParsedHero[]; maps: ParsedMap[]; season: { number: number; name: string } | null; seasons?: { number: number; name: string }[] },
  today: string,
  imagesMissing: number | null = null,
): UpdateDiff {
  const knownHeroes = new Set(roster.heroes.map(h => nameKey(h.name)));
  const knownMaps = new Set(roster.maps.map(m => nameKey(m.name)));
  const mapsOnPage = new Set(page.maps.map(m => nameKey(m.name)));

  const latest = seasons[seasons.length - 1];
  const newSeason = detectNewSeason(seasons, page.seasons ?? (page.season ? [page.season] : []), today);
  return {
    checkedAt: new Date().toISOString(),
    counts: { heroesOnPage: page.heroes.length, mapsOnPage: page.maps.length, heroesKnown: roster.heroes.length, mapsKnown: roster.maps.length },
    newHeroes: page.heroes.filter(h => !knownHeroes.has(nameKey(h.name))),
    roleChanges: roleChanges(roster, page.heroes),
    newMaps: page.maps.filter(m => !knownMaps.has(nameKey(m.name))),
    absentMaps: roster.maps.filter(m => !m.retired && !mapsOnPage.has(nameKey(m.name))).map(m => m.name),
    newSeason,
    imagesMissing,
    season: { onPage: page.season ? `Season ${page.season.number}: ${page.season.name}` : null, known: latest?.label ?? null },
  };
}

export type Fetcher = (url: string) => Promise<string>;

export const defaultFetcher: Fetcher = async url => {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (overwatch-tracker roster check)' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  return res.text();
};

// Reads all three pages before returning anything; any parse failure throws
// and the caller reports it — a partial result is never produced.
export async function checkForUpdates(roster: Roster, seasons: Season[], today: string, fetcher: Fetcher = defaultFetcher, imagesMissing: number | null = null): Promise<UpdateDiff> {
  const [heroesHtml, ratesHtml, mapsHtml] = await Promise.all([
    fetcher(BLIZZARD_URLS.heroes), fetcher(BLIZZARD_URLS.rates), fetcher(BLIZZARD_URLS.maps),
  ]);
  return buildDiff(roster, seasons, { heroes: parseHeroes(heroesHtml), maps: parseMaps(ratesHtml), season: parseSeason(mapsHtml), seasons: parseSeasons(mapsHtml) }, today, imagesMissing);
}

export type { RosterHero, RosterMap };
