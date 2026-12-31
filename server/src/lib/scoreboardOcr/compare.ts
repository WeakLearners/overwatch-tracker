// Field-by-field comparison of an OCR reading with a stored reading. One FieldDiff per compared field.
import type { RawSummary } from '../scoreboardPages';
import { rosterMap, rosterHero, parseClock } from '../scoreboardPages';
import { foldUp } from './text';
import type { PageKind } from './index';

export interface FieldDiff { field: string; ok: boolean; ocr: unknown; stored: unknown }
const d = (field: string, ocr: unknown, stored: unknown, eq: (a: any, b: any) => boolean = (a, b) => a === b): FieldDiff => ({ field, ok: eq(ocr, stored), ocr, stored });

export function compareSummary(o: RawSummary, s: any): FieldDiff[] {
  const st: RawSummary = s.summary;
  const out: FieldDiff[] = [];
  const mapKey = (m: string) => foldUp(rosterMap(m) ?? m);
  out.push(d('map', mapKey(o.map), mapKey(st.map)));
  out.push(d('result', o.result, (st.result ?? '').toLowerCase()));
  out.push(d('score_us', o.score_us, st.score_us));
  out.push(d('score_them', o.score_them, st.score_them));
  out.push(d('game_mode', foldUp(o.game_mode), foldUp(st.game_mode)));
  const dt = (t: string) => t.replace(/\s+/g, '').replace(/[–—]/g, '-');
  out.push(d('date_text', dt(o.date_text), dt(st.date_text ?? '')));
  out.push(d('game_length', parseClock(o.game_length), parseClock(st.game_length ?? '')));
  out.push(d('elims', o.elims, st.elims));
  out.push(d('assists', o.assists, st.assists));
  out.push(d('deaths', o.deaths, st.deaths));
  out.push(d('hero_count', o.heroes.length, st.heroes.length));
  const sh = [...st.heroes].sort((a, b) => b.percent - a.percent);
  const oh = [...o.heroes].sort((a, b) => b.percent - a.percent);
  for (let i = 0; i < Math.max(oh.length, sh.length); i++) {
    out.push(d(`hero${i}`, oh[i] ? foldUp(rosterHero(oh[i].hero) ?? oh[i].hero) : null, sh[i] ? foldUp(rosterHero(sh[i].hero) ?? sh[i].hero) : null));
    out.push(d(`hero${i}_pct`, oh[i]?.percent ?? null, sh[i]?.percent ?? null));
    out.push(d(`hero${i}_time`, oh[i] ? parseClock(oh[i].play_time) : null, sh[i] ? parseClock(sh[i].play_time) : null));
  }
  return out;
}

export function comparePersonal(o: { hero: string; tiles: { label: string; value: string; per10: string; career_best: boolean }[] }, s: any): FieldDiff[] {
  const st = s.personal as typeof o;
  const out: FieldDiff[] = [];
  const hk = (h: string) => foldUp(rosterHero(h) ?? h);
  out.push(d('hero', hk(o.hero), hk(st.hero)));
  const skip = (l: string) => /^(PERCENT PLAYED|PLAY TIME)$/.test(foldUp(l));
  const lk = (l: string) => foldUp(l).replace(/\s+/g, ' ');
  const sTiles = st.tiles.filter(t => !skip(t.label)), oTiles = o.tiles;
  // numeric compare: the stored text sometimes keeps the 'AVG PER 10 MIN:' prefix or writes 0 for 0.00
  const norm = (v: string) => { const t = (v ?? '').replace(/^.*:/, '').replace(/[\s,]/g, ''); const n = Number(t.replace('%', '')); return t === '' ? '' : Number.isFinite(n) ? `${n}${t.endsWith('%') ? '%' : ''}` : t; };
  for (const s1 of sTiles) {
    const o1 = oTiles.find(t => lk(t.label) === lk(s1.label));
    out.push(d(`tile_present:${lk(s1.label)}`, !!o1, true));
    if (!o1) continue;
    out.push(d('tile_value', norm(o1.value), norm(s1.value)));
    out.push(d('tile_per10', norm(o1.per10), norm(s1.per10)));
    out.push(d('tile_career_best', o1.career_best, !!s1.career_best));
  }
  for (const o1 of oTiles) if (!sTiles.some(t => lk(t.label) === lk(o1.label))) out.push(d(`tile_extra:${lk(o1.label)}`, true, false));
  return out;
}

export function compareTeams(o: any[], s: any): FieldDiff[] {
  const out: FieldDiff[] = [];
  const key = (r: any) => (r.team === 'us' ? 0 : 1);
  const so = [...(s.rows ?? [])]; // stored order: us then them, on-screen order
  out.push(d('row_count', o.length, so.length));
  for (let i = 0; i < Math.min(o.length, so.length); i++) {
    const a = o[i], b = so[i];
    out.push(d('team', a.team, b.team));
    out.push(d('name', foldUp(a.player_name), foldUp(b.player_name)));
    out.push(d('role', a.role, b.role));
    for (const k of ['e', 'a', 'd', 'dmg', 'h', 'mit']) out.push(d(k, a[k], b[k]));
  }
  void key;
  return out;
}

export const COMPARERS: Record<PageKind, (o: any, s: any) => FieldDiff[]> = {
  summary: compareSummary,
  personal: comparePersonal,
  teams: compareTeams,
  rank: () => { throw new Error('not built'); },
};
