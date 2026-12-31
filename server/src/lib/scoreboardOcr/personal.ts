// Personal page parser: the stat tiles of one hero (or ALL HEROES).
import type { RawPersonal } from '../scoreboardPages';
import { HEROES_BY_ROLE } from '../roster';
import type { OcrItem, OcrRun } from './engine';
import { foldUp, snap, cy, unLookalike } from './text';
import { type Parsed, ok, decline } from './types';
import { KNOWN_TILE_LABELS } from './tileLabels';

const COL0 = 528, COL_PITCH = 648;
const HEROES = () => Object.values(HEROES_BY_ROLE).flat();
/** Tiles whose average is not value x 600 / play time (a ratio stat, or a value shown rounded from a fraction). */
const NOT_PER_TIME = new Set(['TRANSCENDENCE EFFICIENCY', 'ANNIHILATION EFFICIENCY', 'HEALING AMPLIFIED']);
/**
 * Percent tiles the game draws WITHOUT an AVG PER 10 MIN line (seen on the images: AIRTIME PERCENTAGE and DIRECT HIT ACCURACY on Pharah, the
 * helix rocket, binding chain and sleep dart accuracies; CRITICAL HIT ACCURACY has the line for some heroes only). No average can prove such a
 * value, so it is read twice (two scales) and must be a percent between 0 and 100. Every other tile with no average line declines.
 */
const NO_AVG_BY_DESIGN = new Set(['AIRTIME PERCENTAGE', 'DIRECT HIT ACCURACY', 'HELIX ROCKET ACCURACY', 'BINDING CHAIN ACCURACY', 'SLEEP DART ACCURACY', 'CRITICAL HIT ACCURACY']);
/**
 * CRITICAL HIT ACCURACY has no average line for four heroes only (stored readings: Cassidy 25 of 25, Reaper 13 of 13, Soldier: 76 49 of 49, Ashe 1 of 1)
 * and always has one for Kiriko (27), Shion (29), Sombra (77) and Tracer (25). For any other hero, and on the ALL HEROES page, a missing line declines.
 */
const CRIT_NO_AVG_HEROES = new Set(['CASSIDY', 'REAPER', 'SOLDIER: 76', 'ASHE']);
const FLOAT_LABEL = /DAMAGE|HEALING|MITIGATED|AMPLIFIED|PROVIDED|PREVENTED|CAPPED|GRANTED|UPTIME|SELF HEAL/;
const NUM = /^\d[\d,]*(?:\.\d+)?%?$/;
const CLOCK = /^\d{1,2}:\d{2}$/;

interface Tile { label: string; value: string; per10: string; career_best: boolean; x: number; y: number; col: number }

/** Digits only where a number is expected: O->0, trailing letter after digits -> %. */
function cleanNumber(raw: string): string {
  let t = unLookalike(raw).trim().replace(/[‚„،٫]/g, ',').replace(/\s+/g, '').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
  t = t.replace(/(\d)[а%оa](?=$)/i, '$1%');
  return t;
}

interface Draft { label: string; value: string | null; per10: string | null; career_best: boolean; x: number; y: number; col: number }

/** The game shows the singular words when the value is 1 (ELIMINATION 1, ASSISTS 0). Both forms map to one key. */
const FLIP: Record<string, string> = { KILLS: 'KILL', BLOWS: 'BLOW', ASSISTS: 'ASSIST', ELIMINATIONS: 'ELIMINATION', PLAYERS: 'PLAYER', ENEMIES: 'ENEMY', EFFECTS: 'EFFECT', ULTIMATES: 'ULTIMATE', PACKS: 'PACK' };
const SING = new Set(Object.values(FLIP));
const PLUR: Record<string, string> = Object.fromEntries(Object.entries(FLIP).map(([p, s]) => [s, p]));
// DEATH is a flip word only as a whole label (DEATH BLOSSOM KILLS keeps its name).
const labelKey = (l: string) => { const u = foldUp(l); return u === 'DEATHS' ? 'DEATH' : u.split(' ').map(w => FLIP[w] ?? w).join(' '); };
const LABEL_KEYS = [...new Set(KNOWN_TILE_LABELS.map(labelKey))];
function withNumber(key: string, value: string): string {
  const one = value.replace(/,/g, '') === '1';
  if (key === 'DEATH') return one ? 'DEATH' : 'DEATHS';
  return key.split(' ').map(w => (SING.has(w) && !one ? PLUR[w] : w)).join(' ');
}

/** PERCENT PLAYED ("94%") and PLAY TIME ("03:32"): the two values above the label lines of the hero tile, in the stored format. */
function heroValues(items: OcrItem[]): { percent: string | null; clock: string | null } {
  const t = items.map(i => cleanNumber(i.t));
  return { percent: t.filter(x => PERCENT.test(x)).pop() ?? null, clock: t.filter(x => CLOCK.test(x)).pop() ?? null };
}
const PERCENT = /^(100|[1-9]?\d)%$/;
const CLOCK_STRICT = /^\d{2}:[0-5]\d$/;

export async function parsePersonal(run: OcrRun): Promise<Parsed<RawPersonal>> {
  const cols = [0, 1, 2].map(k => ({ x: COL0 + COL_PITCH * k + 90, y: 235, w: 560, h: 1060, scale: 2 }));
  const res = await run(cols);
  const drafts: Draft[] = [];
  let heroName: string | null = null, hasHeroTile = false, heroTime: number | null = null;
  let heroClock: string | null = null, heroPercent: string | null = null;

  for (let k = 0; k < 3; k++) {
    let items = [...res.jobs[k].items].sort((a, b) => cy(a) - cy(b));
    if (k === 0) {
      const pp = items.findIndex(i => foldUp(i.t) === 'PERCENT PLAYED');
      const pt = items.findIndex(i => foldUp(i.t) === 'PLAY TIME');
      if (pp >= 0 && pt >= 0) {
        hasHeroTile = true;
        heroName = items.find(i => /[A-Z]{3}/.test(foldUp(i.t)) && foldUp(i.t) !== 'PERCENT PLAYED')?.t.trim() ?? null;
        const hv = heroValues(items.slice(0, pt));
        heroClock = hv.clock; heroPercent = hv.percent;
        if (heroClock) { const [m, s] = heroClock.split(':').map(Number); heroTime = m * 60 + s; }
        items = items.slice(pt + 1);
      }
    }
    let pending: string | null = null, cur: Draft | null = null;
    for (const it of items) {
      const raw = it.t.trim(), up = foldUp(raw);
      if (/NEW\s*CAREER|CAREER\s*BEST/.test(up)) { if (cur) cur.career_best = true; continue; }
      if (/AVG|PER\s*10|10\s*MIN/.test(up)) {
        if (!cur) return decline(`average line without a tile: "${raw}"`);
        const v = cleanNumber(raw.replace(/^.*?:\s*/, ''));
        if (!NUM.test(v) && !CLOCK.test(v)) return decline(`average not a number: "${raw}"`);
        cur.per10 = v; continue;
      }
      const num = cleanNumber(raw);
      if ((NUM.test(num) || CLOCK.test(num)) && /\d/.test(num)) { if (pending != null) return decline('two values in a row'); pending = num; continue; }
      if (!/[A-Z]{3}/.test(up)) { if (/\d/.test(raw)) return decline(`unreadable value "${raw}"`); continue; }
      cur = { label: raw, value: pending, per10: null, career_best: false, x: it.x, y: it.y, col: k };
      pending = null; drafts.push(cur);
    }
    if (pending != null) return decline('value without a label');
  }
  if (!drafts.length && !hasHeroTile) return decline('no tiles read');

  // Recover what the first pass dropped: a zero (Vision skips lone 0), a value or an average line.
  const redo: { d: Draft; what: 'value' | 'avg' }[] = [];
  for (const d of drafts) {
    if (d.value == null) {
      if (d.per10 != null && /^0(\.0+)?%?$/.test(d.per10)) d.value = d.per10.endsWith('%') ? '0%' : '0';
      else redo.push({ d, what: 'value' });
    }
    if (d.per10 == null) redo.push({ d, what: 'avg' });
  }
  if (redo.length) {
    const r = await run(redo.map(({ d, what }) => what === 'value' ? { x: d.x - 25, y: d.y - 105, w: 480, h: 150, scale: 4 } : { x: d.x - 25, y: d.y + 22, w: 480, h: 60, scale: 4 }));
    redo.forEach(({ d, what }, j) => {
      const its = r.jobs[j].items;
      if (what === 'value') { const v = its.map(i => cleanNumber(i.t)).find(t => NUM.test(t)); if (v) d.value = v; }
      else { const m = its.find(i => /AVG|PER|MIN/.test(foldUp(i.t))); if (m) { const v = cleanNumber(m.t.replace(/^.*?:\s*/, '')); if (NUM.test(v) || CLOCK.test(v)) d.per10 = v; } }
    });
  }
  // A value Vision never read can be derived from its average and the shared play time, when exactly one whole number fits.
  if (drafts.some(d => d.value == null)) {
    let lo = heroTime ? heroTime - 2 : 0, hi = heroTime ? heroTime + 3.5 : Infinity;
    for (const d of drafts) {
      const lab = foldUp(d.label);
      if (d.value == null || NOT_PER_TIME.has(lab) || d.value.endsWith('%') || !d.per10 || !/^[\d,]+(\.\d+)?$/.test(d.per10)) continue;
      const v = Number(d.value.replace(/,/g, '')), a = Number(d.per10.replace(/,/g, ''));
      if (v === 0 || a <= 0) continue;
      const tol = d.per10.includes('.') ? 0.0051 : 0.51, vr = FLOAT_LABEL.test(lab) ? 0.5 : 0;
      lo = Math.max(lo, Math.max(0, v - vr) * 600 / (a + tol)); hi = Math.min(hi, (v + vr) * 600 / Math.max(1e-9, a - tol));
    }
    for (const d of drafts) {
      if (d.value != null) continue;
      const lab = foldUp(d.label);
      if (!d.per10 || d.per10.endsWith('%') || FLOAT_LABEL.test(lab) || !Number.isFinite(hi) || hi - lo > 8) continue;
      const a = Number(d.per10.replace(/,/g, '')), tol = d.per10.includes('.') ? 0.0051 : 0.51;
      const cands: number[] = [];
      for (let v = Math.ceil((a - tol) * lo / 600 - 1e-9); v <= (a + tol) * hi / 600 + 1e-9; v++) cands.push(v);
      if (cands.length === 1) d.value = String(cands[0]);
    }
  }
  const tiles: Tile[] = [];
  for (const d of drafts) {
    if (d.value == null) return decline(`${d.label}: value not read`);
    // A time tile (value mm:ss) has a time average. A number cut out of "00:01" (read as "01") is not accepted.
    if (CLOCK.test(d.value) && d.per10 != null && !CLOCK.test(d.per10)) return decline(`${d.label}: time tile whose average is not a time`);
    // Every tile except the ratio tiles has an average line, and that line is what proves the value. No average read: the plan reader reads the page.
    if (d.per10 == null && !NOT_PER_TIME.has(foldUp(d.label)) && !NO_AVG_BY_DESIGN.has(foldUp(d.label))) return decline(`${d.label}: average line not read`);
    tiles.push({ label: d.label, value: d.value, per10: d.per10 ?? '', career_best: d.career_best, x: d.x, y: d.y, col: d.col });
  }
  if (!tiles.length && !hasHeroTile) return decline('no tiles read');

  // labels: snap to the known list
  const stat: Tile[] = [];
  for (const t of tiles) {
    const up = foldUp(t.label);
    if (up === 'PERCENT PLAYED' || up === 'PLAY TIME') continue;
    const key = snap(labelKey(t.label), LABEL_KEYS, l => (l >= 12 ? 2 : 1));
    if (!key) return decline(`unknown tile label: "${t.label}"`);
    stat.push({ ...t, label: withNumber(key, t.value) });
  }
  if (new Set(stat.map(t => t.label)).size !== stat.length) return decline('duplicate tile label');

  // hero
  let hero = 'ALL HEROES';
  if (hasHeroTile) {
    let h = heroName ? snap(heroName, HEROES(), l => Math.max(2, Math.floor(l / 2))) : null;
    if (!h) {
      const r2 = await run([{ x: COL0 + 90, y: 235, w: 560, h: 180, scale: 4 }]);
      const names = r2.jobs[0].items.map(i => snap(i.t, HEROES(), l => Math.max(2, Math.floor(l / 2)))).filter(Boolean);
      h = names[0] ?? null;
    }
    if (!h) return decline(`hero name not in the roster: "${heroName}"`);
    hero = h.toUpperCase();
    const crit = stat.find(t => foldUp(t.label) === 'CRITICAL HIT ACCURACY' && !t.per10);
    if (crit && !CRIT_NO_AVG_HEROES.has(hero)) return decline(`CRITICAL HIT ACCURACY: average line not read (${hero} always has one)`);
    // PLAY TIME and PERCENT PLAYED have no average line. Both must be read twice (this pass and a larger crop of the hero tile) with the same result,
    // in a strict format (PERCENT 0 to 100, PLAY TIME mm:ss up to 99:59, at least 1 s).
    const r3 = await run([{ x: COL0 + 90, y: 235, w: 560, h: 330, scale: 4 }]);
    const again = heroValues([...r3.jobs[0].items].sort((a, b) => cy(a) - cy(b)).filter(i => !/PERCENT PLAYED|PLAY TIME/.test(foldUp(i.t))));
    if (!heroPercent || !heroClock || !CLOCK_STRICT.test(heroClock) || !heroTime || heroTime < 1) return decline('hero PERCENT PLAYED or PLAY TIME not read in the strict format');
    if (again.percent !== heroPercent || again.clock !== heroClock) return decline('hero PERCENT PLAYED or PLAY TIME: the two reads disagree');
  }

  // A tile with no average line by design is proven by a second read of its value (a larger crop) and a 0 to 100 percent range.
  const noAvg = stat.filter(t => !t.per10 && NO_AVG_BY_DESIGN.has(foldUp(t.label.replace(/^(.*)$/, '$1'))));
  if (noAvg.length) {
    const r4 = await run(noAvg.map(t => ({ x: t.x - 25, y: t.y - 105, w: 480, h: 150, scale: 5 })));
    for (let i = 0; i < noAvg.length; i++) {
      const t = noAvg[i];
      const vals = r4.jobs[i].items.map(it => cleanNumber(it.t)).filter(n => /^(100|[1-9]?\d)%$/.test(n));
      if (!/^(100|[1-9]?\d)%$/.test(t.value) || vals.length !== 1 || vals[0] !== t.value) return decline(`${t.label}: no average line and the two reads of the value do not agree`);
    }
  }

  if (!hasHeroTile && stat.some(t => foldUp(t.label) === 'CRITICAL HIT ACCURACY' && !t.per10)) return decline('CRITICAL HIT ACCURACY: average line not read (ALL HEROES page)');

  // PLAY TIME is also checked against the count tiles: every value x 600 / average must allow it (consistent() below starts from heroTime).

  // value vs average: for a count tile, average = value x 600 / play time. Every count tile of one page
  // shares one play time, so the intervals they allow must overlap (and hold the hero time when it is shown).
  const consistent = (): string | null => {
    let lo = heroTime ? heroTime - 2 : 0, hi = heroTime ? heroTime + 3.5 : Infinity;
    for (const t of stat) {
      if (NOT_PER_TIME.has(t.label)) continue;
      if (t.value.endsWith('%')) { if (t.per10 && t.per10 !== t.value) return `${t.label}: value ${t.value} differs from average ${t.per10}`; continue; }
      const v = Number(t.value.replace(/,/g, '')), a = Number((t.per10 || 'x').replace(/,/g, ''));
      if (!Number.isFinite(v) || !Number.isFinite(a)) continue;
      if (v === 0) { if (a !== 0) return `${t.label}: value 0 with average ${t.per10}`; continue; }
      if (a <= 0) return `${t.label}: value ${t.value} with average ${t.per10}`;
      const tol = t.per10.includes('.') ? 0.0051 : 0.51;
      const vr = FLOAT_LABEL.test(t.label) ? 0.5 : 0; // damage and healing are fractions shown rounded; counts are whole
      lo = Math.max(lo, Math.max(0, v - vr) * 600 / (a + tol)); hi = Math.min(hi, (v + vr) * 600 / Math.max(1e-9, a - tol));
    }
    return lo > hi + 0.002 * hi ? 'values and averages do not share one play time' : null;
  };
  let bad = consistent();
  // A value Vision misreads (9 read as 6) breaks the shared play time. Read every value again, larger, and check again.
  for (const scale of bad ? [5, 3.2] : []) {
    if (!bad) break;
    const r = await run(stat.map(t => ({ x: t.x - 25, y: t.y - 105, w: 480, h: 150, scale })));
    stat.forEach((t, i) => {
      const above = r.jobs[i].items.map(it => ({ it, n: cleanNumber(it.t) })).filter(o => NUM.test(o.n) && !o.n.includes('%') === !t.value.includes('%'));
      if (above.length === 1) t.value = above[0].n;
    });
    bad = consistent();
  }
  if (bad) return decline(bad);

  // career best: the left bar of a tile is green when set. It must agree with the badge text.
  if (stat.length) {
    const rects = stat.map(t => ({ x: COL0 + COL_PITCH * t.col + 42, y: t.y - 80, w: 18, h: 50 }));
    const colors = (await run([], rects)).colors;
    for (let i = 0; i < stat.length; i++) {
      const [r, g] = colors[i];
      const green = g > r + 30;
      if (green !== stat[i].career_best) return decline(`${stat[i].label}: career best badge and bar colour disagree`);
    }
  }
  const out = stat.map(({ label, value, per10, career_best }) => ({ label, value, per10, career_best }));
  // The hero tile comes first, as the stored readings have it: PERCENT PLAYED, then PLAY TIME, in the stored format.
  if (hasHeroTile) out.unshift({ label: 'PERCENT PLAYED', value: heroPercent!, per10: '', career_best: false }, { label: 'PLAY TIME', value: heroClock!, per10: '', career_best: false });
  return ok({ hero, tiles: out });
}
