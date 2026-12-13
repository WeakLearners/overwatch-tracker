import { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { useTodayMapCounts, withMapCount } from '../hooks/useMapCounts';
import { useTodayHeroCounts } from '../hooks/useHeroCounts';
import { Overview, Streaks, TrendPoint, ModeComparison } from '../types';
import PageHeader from '../components/PageHeader';
import SegmentedPills from '../components/SegmentedPills';
import AppTools, { TOOL, useDarkTheme } from '../components/AppTools';
import { peerUrl, withTheme } from '../lib/hostLinks';
import type { Finding } from '../components/FindingChip';
import Prematch from './Prematch';
import LogMatch from './LogMatch';
import KillerFrequencyCard from '../components/KillerFrequencyCard';
import CareerStrip from '../components/dashboard/CareerStrip';
import TrendsSection from '../components/dashboard/TrendsSection';
import ModeComparisonCard from '../components/dashboard/ModeComparisonCard';
import RecentMatchesCard from '../components/dashboard/RecentMatchesCard';
import HeroFocusCard from '../components/dashboard/HeroFocusCard';
import { useFieldConfig } from '../contexts/FieldConfigContext';
import { useMatch } from '../contexts/MatchContext';
import { sectionFor, SECTION_PATHS } from '../lib/dashSections';
import { SEASONS, seasonOf, seasonDay, localToday } from '../lib/roster';

export default function Dashboard() {
  const { isFieldEnabled, playModes } = useFieldConfig();
  const { account } = useMatch();
  // The lab is a second app on its own port (lab layout spec sections 2.3 and 7.1).
  const dark = useDarkTheme();
  const labHref = withTheme(peerUrl(3003, import.meta.env.VITE_LAB_URL, window.location), dark ? 'dark' : 'light');
  // Season filter (dashboard only): '' = all seasons. It narrows the Form &
  // Rank chart, the mode cards, the career strip, the session-window grid and
  // the killer card. The Match section, advisor and the Trends factoids
  // (career-wide splits computed in the lab) are not filtered.
  const [season, setSeason] = useState('');
  const sq = season ? `season=${encodeURIComponent(season)}` : '';
  const { data: overview } = useApi<Overview>(`/api/stats/overview${sq ? `?${sq}` : ''}`);
  const { data: streaks } = useApi<Streaks>(`/api/stats/streaks${sq ? `?${sq}` : ''}`);
  const { data: trends } = useApi<TrendPoint[]>(`/api/stats/trends?window=20${sq ? `&${sq}` : ''}`);
  const { data: modeComparison } = useApi<ModeComparison[]>(`/api/stats/mode-comparison${sq ? `?${sq}` : ''}`);
  const today = localToday();
  const current = seasonOf(today);
  const mapCounts = useTodayMapCounts();
  const heroCounts = useTodayHeroCounts();
  // Session tilt is map-independent, so a no-arg prematch fetch gives it to us.
  const { data: prematch } = useApi<{ session: { on_tilt: boolean; loss_streak: number; tilt_win_rate: number | null; tilt_games: number; tilt_finding?: Finding | null; other_win_rate?: number | null } | null }>('/api/stats/prematch');
  const tilt = prematch?.session;

  // The candle/volume/rank-strip derivation and its JSX now live entirely
  // inside RecentMatchesCard (components/dashboard/RecentMatchesCard.tsx,
  // memo-wrapped, fed only `trends` and `tilt`) — Dashboard itself no
  // longer needs any of computeTrendsDerived's output, so it isn't called
  // here at all.

  // OW-0019: one chosen mode leaves nothing to choose, so the Mode card and its nav link are not mounted.
  const sections = [
    { id: 'sec-form', label: 'Form' },
    ...(playModes.length > 1 ? [{ id: 'sec-mode', label: 'Mode' }] : []),
    { id: 'sec-match', label: 'Match' },
    { id: 'sec-trends', label: 'Trends' },
    { id: 'sec-career', label: 'Career' },
  ];

  // Tracks which section is currently in view so the quick-nav pill can get
  // the same solid-fill active treatment SensNav already uses, instead of
  // every pill sitting at the same neutral gray forever. The negative
  // top margin clears both sticky bars (header + this nav) before a section
  // counts as "current".
  const [activeSection, setActiveSection] = useState(sections[0].id);

  // A link may name a section in the URL (SensNav's "← Match Tracker" asks for
  // /match; an old #sec-match hash still works). The browser cannot honour that on its own here: this is a
  // single-page app, so arriving is a re-render, not a page load, and the
  // section is still empty at that moment. Wait for the panels above it to
  // have their data — otherwise the scroll aims at a target that the arriving
  // chart immediately pushes further down the page. Fires once; a later
  // refetch must not yank the page back.
  const { pathname, hash } = useLocation();
  const target = sectionFor(pathname, hash);
  const landed = useRef(false);
  const aboveLoaded = Boolean(overview && trends && modeComparison);
  useEffect(() => {
    if (!target || landed.current || !aboveLoaded) return;
    const el = document.getElementById(target);
    if (!el) return;
    landed.current = true;
    // One frame, so the just-rendered panels are laid out before measuring.
    requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }));
  }, [target, aboveLoaded]);
  // A clicked pill lights at once and holds while the smooth scroll passes
  // the sections in between (they would otherwise flicker through).
  const pinnedUntil = useRef(0);
  const jumpTo = (id: string) => {
    setActiveSection(id);
    pinnedUntil.current = Date.now() + 1200;
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
    history.replaceState(null, '', SECTION_PATHS[id] ?? '/');
    if (id === 'sec-match') (document.getElementById('map-search') as HTMLInputElement | null)?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const observer = new IntersectionObserver(
      entries => {
        if (Date.now() < pinnedUntil.current) return;
        const visible = entries.find(e => e.isIntersecting);
        if (visible) setActiveSection(visible.target.id);
      },
      { rootMargin: '-140px 0px -70% 0px', threshold: 0 },
    );
    sections.forEach(s => {
      const el = document.getElementById(s.id);
      if (el) observer.observe(el);
    });
    // The last sections are too short to ever reach the band above, so at
    // the bottom of the page the last one is current (2026-09-26: Career
    // never lit).
    const onScroll = () => {
      if (Date.now() < pinnedUntil.current) return;
      const el = document.documentElement;
      if (el.scrollTop + window.innerHeight >= el.scrollHeight - 4) setActiveSection(sections[sections.length - 1].id);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer.disconnect(); window.removeEventListener('scroll', onScroll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      {/* Wayfinding rail: the page is one long scroll of readout panels, so a
          sticky jump-strip stands in for the section tabs a multi-page app
          would use. Styled as the "Playing as" strip (2026-09-26): same thin
          card, same sliding lit pill row (SegmentedPills), and the app tools
          (inspector / settings / theme) moved in from the header on the right.
          The label and the tools both take flex-1 basis-0, so the section
          pills sit on the strip's true centre, as the identity pills do. */}
      <nav
        data-inspect-id="dash-section-nav"
        aria-label="Jump to section"
        className="card !py-0 sticky top-16 z-20 mb-6 flex items-stretch gap-2.5 min-h-[42px]"
      >
        <div className="hidden sm:flex items-center gap-2 shrink-0 flex-1 basis-0 min-w-0 self-center">
          {current && (
            <span data-inspect-id="dash-season-badge" className="text-sm card-title whitespace-nowrap" title={`Started ${current.start}`}>
              {current.label} · day {seasonDay(today)}
            </span>
          )}
          <select
            value={season} onChange={e => setSeason(e.target.value)}
            data-inspect-id="dash-season-filter"
            aria-label="Season filter"
            title="Narrow the dashboard stats to one season"
            className="field px-1.5 py-0.5 text-xs min-w-0 max-w-[7rem]"
          >
            <option value="">All seasons</option>
            {[...SEASONS].reverse().map(s => <option key={s.label} value={s.label}>{s.label}</option>)}
          </select>
        </div>
        <SegmentedPills
          options={sections.map(s => s.id)}
          value={activeSection}
          onPick={jumpTo}
          labelFor={id => sections.find(s => s.id === id)!.label}
          size="lg"
          strong
          inspectId="dash-section-nav-pills"
          idFor={id => `dash-section-nav-${id.replace('sec-', '')}`}
          titleFor={id => `Jump to ${sections.find(s => s.id === id)!.label}`}
        />
        <div className="flex-1 basis-0 min-w-0 flex justify-end items-stretch gap-2.5">
          {/* Link to the sensitivity-study pages (design-lead, OW-0006: a page
              link belongs in the nav). Opens a new tab so the dashboard stays
              put while stats are logged. */}
          <a
            href="/sens" target="_blank" rel="noreferrer"
            data-inspect-id="dash-nav-sens-study-link"
            title="Open the sensitivity study in a new tab"
            className={`${TOOL} hidden sm:flex my-[3px] shrink-0 whitespace-nowrap`}
          >
            Sens Study
          </a>
          <a
            href={labHref} target="_blank" rel="noreferrer"
            data-inspect-id="dash-nav-lab-link"
            title="Open the lab in a new tab"
            className={`${TOOL} hidden sm:flex my-[3px] shrink-0 whitespace-nowrap`}
          >
            Lab ↗
          </a>
          {/* Below sm the section pills fill the strip, so both links move into the fold-out. */}
          <AppTools trayRows={<>
            <a
              href="/sens" target="_blank" rel="noreferrer"
              data-inspect-id="app-tools-sens-study-link"
              title="Open the sensitivity study in a new tab"
              className={`${TOOL} sm:hidden`}
            >
              Sens Study
            </a>
            <a
              href={labHref} target="_blank" rel="noreferrer"
              data-inspect-id="app-tools-lab-link"
              title="Open the lab in a new tab"
              className={`${TOOL} sm:hidden`}
            >
              Lab ↗
            </a>
          </>} />
        </div>
      </nav>

      {/* Form & Rank leads the page (Sean, 2026-09-30): the long view of how
          play is going comes first. Its own jump target, first in the nav;
          "Mode" still lands on the tiles below it. */}
      <div id="sec-form" className="mb-6 scroll-mt-32"><RecentMatchesCard trends={trends} tilt={tilt} account={account} /></div>

      <div id="sec-mode" className="scroll-mt-32">
        {modeComparison && playModes.length > 1 && (
          <div className="reveal mb-6" style={{ '--reveal-delay': '0ms' } as React.CSSProperties}>
            <ModeComparisonCard data={modeComparison} />
          </div>
        )}
      </div>

      <div id="sec-match" className="mt-8 border-t border-ow-border pt-6 reveal scroll-mt-32" style={{ '--reveal-delay': '120ms' } as React.CSSProperties}>
        <PageHeader dataInspectId="dash-match-section-header" title="Match" sub="Prep with the advisor, then log the result." />
        <div id="sec-hero-focus" className="mb-4 scroll-mt-32" data-inspect-id="dash-hero-focus-section"><HeroFocusCard /></div>
        <div className="contents" data-inspect-id="dash-prematch-section"><Prematch /></div>
        <div className="contents" data-inspect-id="dash-logmatch-section"><LogMatch /></div>
      </div>

      <TrendsSection season={season} />

      {isFieldEnabled('deaths') && (
      <div id="sec-killer-frequency" className="mt-8 border-t border-ow-border pt-6 reveal scroll-mt-32" data-inspect-id="dash-killer-frequency-section" style={{ '--reveal-delay': '200ms' } as React.CSSProperties}>
        <KillerFrequencyCard season={season} />
      </div>
      )}

      <CareerStrip overview={overview} streaks={streaks} />
    </div>
  );
}
