// Field-by-field comparison of an OCR reading with a stored reading. One FieldDiff per compared field.
import type { RawSummary, RawRank } from '../scoreboardPages';
import { rosterMap, rosterHero, parseClock, normSummary, normRank } from '../scoreboardPages';
import { tilesToRows, parseStatValue, statUnit, normStat } from '../matchHeroStats';
import { foldUp } from './text';
import type { PageKind } from './index';

export interface FieldDiff { field: string; ok: boolean; ocr: unknown; stored: unknown; /** Teams only: the row of the field (not part of the field name) */ row?: number }
const d = (field: string, ocr: unknown, stored: unknown, eq: (a: any, b: any) => boolean = (a, b) => a === b): FieldDiff => ({ field, ok: eq(ocr, stored), ocr, stored });

/**
 * Every field of the stored Summary shape is compared twice, and nothing is skipped:
 *  - "raw:<field>": the stored text and the parsed text, equal after trim only (the exact stored format);
 *  - "<field>": the value the app uses, after its own normaliser (normSummary: map through the roster, result folded,
 *    clock read as seconds, hero names through the roster, date parsed). A raw-only miss is a format difference the app
 *    removes anyway: it is listed under its own field name in the report, never dropped.
 * Heroes are compared by position in the stored order (and by the app view, which sorts by percent).
 */
export function compareSummary(o: RawSummary, s: any): FieldDiff[] {
  const st: RawSummary = s.summary;
  const out: FieldDiff[] = [];
  const t = (v: unknown) => (typeof v === 'string' ? v.trim() : v);
  const rawFields = ['map', 'result', 'score_us', 'score_them', 'game_mode', 'date_text', 'game_length', 'elims', 'assists', 'deaths'] as const;
  for (const f of rawFields) out.push(d(`raw:${f}`, t(o[f]), t((st as any)[f])));
  const mtime = Date.now();
  const a = normSummary(o, mtime), b = normSummary(st, mtime);
  out.push(d('map', a.map ?? foldUp(a.mapRaw), b.map ?? foldUp(b.mapRaw)));
  out.push(d('result', a.result, b.result));
  out.push(d('score_us', a.scoreUs, b.scoreUs));
  out.push(d('score_them', a.scoreThem, b.scoreThem));
  out.push(d('game_mode', foldUp(a.gameMode), foldUp(b.gameMode)));
  out.push(d('date_text', a.endMs, b.endMs));
  out.push(d('game_length', a.lengthSec, b.lengthSec));
  out.push(d('elims', a.elims, b.elims));
  out.push(d('assists', a.assists, b.assists));
  out.push(d('deaths', a.deaths, b.deaths));
  out.push(d('hero_count', o.heroes.length, st.heroes.length));
  for (let i = 0; i < Math.max(o.heroes.length, st.heroes.length); i++) {
    const x = o.heroes[i], y = st.heroes[i];
    out.push(d(`raw:hero${i}`, x ? t(x.hero) : null, y ? t(y.hero) : null));
    out.push(d(`raw:hero${i}_pct`, x?.percent ?? null, y?.percent ?? null));
    out.push(d(`raw:hero${i}_time`, x ? t(x.play_time) : null, y ? t(y.play_time) : null));
  }
  for (let i = 0; i < Math.max(a.heroes.length, b.heroes.length); i++) {
    out.push(d(`hero${i}`, a.heroes[i] ? foldUp(a.heroes[i].hero ?? a.heroes[i].heroRaw) : null, b.heroes[i] ? foldUp(b.heroes[i].hero ?? b.heroes[i].heroRaw) : null));
    out.push(d(`hero${i}_pct`, a.heroes[i]?.percent ?? null, b.heroes[i]?.percent ?? null));
    out.push(d(`hero${i}_time`, a.heroes[i]?.seconds ?? null, b.heroes[i]?.seconds ?? null));
  }
  return out;
}

/**
 * Personal: nothing is skipped (PERCENT PLAYED and PLAY TIME included).
 *  - "raw:tile_label/_value/_per10/_career_best": tile by tile, matched by label (order is not read by anything). per10 is compared after the text
 *    "AVG PER 10 MIN:" is cut off (the stored text sometimes keeps it; the OCR keeps the number only; the app parses the number).
 *  - "row:<stat>": the match_hero_stats row that tilesToRows builds from each side (what the app stores and reads): stat key, label, value, unit, per10, career_best.
 */
export function comparePersonal(o: { hero: string; tiles: { label: string; value: string; per10: string; career_best: boolean }[] }, s: any): FieldDiff[] {
  const st = s.personal as typeof o;
  const out: FieldDiff[] = [];
  const t = (v: unknown) => String(v ?? '').trim();
  out.push(d('raw:hero', t(o.hero), t(st.hero)));
  const hk = (h: string) => foldUp(rosterHero(h) ?? h);
  out.push(d('hero', hk(o.hero), hk(st.hero)));
  const cut = (v: unknown) => t(v).replace(/^AVG PER 10 MIN:\s*/i, '');
  // Tiles are matched by label, not by position: nothing reads their order (syncMatchHeroStats keys by stat).
  const key = (l: string) => foldUp(l);
  const oBy = new Map(o.tiles.map(x => [key(x.label), x])), sBy = new Map(st.tiles.map(x => [key(x.label), x]));
  out.push(d('tile_count', o.tiles.length, st.tiles.length));
  for (const k of new Set([...oBy.keys(), ...sBy.keys()])) {
    const x = oBy.get(k), y = sBy.get(k);
    out.push(d(/^(PLAY TIME|PERCENT PLAYED)$/.test(k) ? `tile_present:${k}` : 'tile_present', !!x, !!y));
    if (!x || !y) continue;
    out.push(d('raw:tile_value', t(x.value), t(y.value)));
    out.push(d('raw:tile_per10', cut(x.per10), cut(y.per10)));
    out.push(d('raw:tile_career_best', !!x.career_best, !!y.career_best));
    out.push(d('raw:tile_label', t(x.label), t(y.label)));
  }
  const ra = new Map(tilesToRows(o.tiles).map(r => [r.stat, r])), rb = new Map(tilesToRows(st.tiles).map(r => [r.stat, r]));
  for (const stat of new Set([...ra.keys(), ...rb.keys()])) {
    const x = ra.get(stat), y = rb.get(stat);
    out.push(d('row_present', !!x, !!y));
    if (x && y) {
      for (const k of ['label', 'value', 'unit', 'per10', 'career_best'] as const) {
        // An older stored per10 keeps the words ("AVG PER 10 MIN: 36%"): the app's number parser returns null for it, so that row has no per10.
        // Such a row is compared on the number after the colon instead (own field name, never skipped).
        if (k === 'per10' && y.per10 == null) {
          const raw = st.tiles.find(tt => { const lab = String(tt.label ?? '').trim(); return normStat(lab, statUnit(lab, tt.value)) === stat; });
          out.push(d('row_per10_stored_has_prefix', x.per10, parseStatValue(cut(raw?.per10))));
        } else out.push(d(`row_${k}`, x[k], y[k]));
      }
    }
  }
  return out;
}

/**
 * Teams, row by row in the on-screen order (us, then them): team, role, is_self, the own row's name, and the six numbers.
 * Other players' names are NOT compared: the parser does not read or return them (Sean, 2026-12-31: no need for them), so the stored
 * names of other players are not a reference for anything. The own name and is_self stay compared (a row that is own on either side is compared).
 */
export function compareTeams(o: any[], s: any): FieldDiff[] {
  const out: FieldDiff[] = [];
  const so = [...(s.rows ?? [])];
  out.push(d('row_count', o.length, so.length));
  for (let i = 0; i < Math.min(o.length, so.length); i++) {
    const a = o[i], b = so[i];
    out.push(d('team', a.team, b.team));
    if (b.is_self || a.is_self) out.push({ ...d('name_self', foldUp(a.player_name), foldUp(b.player_name)), row: i });
    out.push(d('role', a.role, b.role));
    out.push(d('is_self', !!a.is_self, !!b.is_self));
    for (const k of ['e', 'a', 'd', 'dmg', 'h', 'mit']) out.push(d(k, a[k], b[k]));
  }
  return out;
}

/** Rank pages are compared the way the app uses them: through normRank (what storeRank writes), plus the raw modifier chips. */
export function compareRank(o: RawRank, s: any): FieldDiff[] {
  const st: RawRank = s.rank;
  const a = normRank(o), b = normRank(st);
  const out: FieldDiff[] = [];
  for (const k of ['rankInt', 'progressPct', 'deltaPct', 'result', 'percentile', 'cpTotal', 'cpDelta', 'rewardProgress', 'rewardTotal'] as const) out.push(d(k, a[k], b[k]));
  const t = (v: unknown) => String(v ?? '').trim();
  // raw: the exact stored text (trimmed), nothing normalised except folding case and spaces of the chip names (their order on screen is not read by anything)
  for (const f of ['result', 'rank_text', 'progress_text', 'change_text', 'percentile_text', 'points_total', 'points_change', 'reward_progress'] as const) out.push(d(`raw:${f}`, foldUp(t(o[f])), foldUp(t(st[f]))));
  for (let i = 0; i < Math.max(o.heroes.length, st.heroes.length); i++) {
    const x = o.heroes[i], y = st.heroes[i];
    out.push(d('raw:hero_name', x ? foldUp(t(x.name)) : null, y ? foldUp(t(y.name)) : null));
    out.push(d('raw:hero_sr', x ? t(x.sr) : null, y ? t(y.sr) : null));
    out.push(d('raw:hero_change', x ? t(x.change) : null, y ? t(y.change) : null));
  }
  const mods = (m: string[]) => m.map(foldUp).sort().join('|');
  out.push(d('modifiers', mods(o.modifiers ?? []), mods(st.modifiers ?? [])));
  out.push(d('hero_count', a.heroes.length, b.heroes.length));
  for (let i = 0; i < Math.max(a.heroes.length, b.heroes.length); i++) {
    out.push(d(`hero${i}`, a.heroes[i] ? foldUp(a.heroes[i].hero ?? a.heroes[i].rawName) : null, b.heroes[i] ? foldUp(b.heroes[i].hero ?? b.heroes[i].rawName) : null));
    out.push(d(`hero${i}_sr`, a.heroes[i]?.sr ?? null, b.heroes[i]?.sr ?? null));
    out.push(d(`hero${i}_delta`, a.heroes[i]?.srDelta ?? null, b.heroes[i]?.srDelta ?? null));
  }
  return out;
}

export const COMPARERS: Record<PageKind, (o: any, s: any) => FieldDiff[]> = {
  summary: compareSummary,
  personal: comparePersonal,
  teams: compareTeams,
  rank: compareRank,
};
