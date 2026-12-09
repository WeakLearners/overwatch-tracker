import { useEffect } from 'react';
import { BrowserRouter, HashRouter, Routes, Route, useLocation, Link } from 'react-router-dom';
import AppTools, { ThemeProvider } from './components/AppTools';
import Dashboard from './pages/Dashboard';
import SensLog from './pages/SensLog';
import SensAnalysis from './pages/SensAnalysis';
import Settings from './pages/Settings';
import { FieldConfigProvider } from './contexts/FieldConfigContext';
import PlayChoiceSync from './components/PlayChoiceSync';
import { MapDrawerProvider } from './contexts/MapDrawerContext';
import MapDrawer from './components/MapDrawer';
import { HeroDrawerProvider } from './contexts/HeroDrawerContext';
import HeroDrawer from './components/HeroDrawer';
import { MatchProvider } from './contexts/MatchContext';
import { AdvisorProvider } from './contexts/AdvisorContext';
import { DeathBufferProvider } from './contexts/DeathBufferContext';
import { MatchEditDrawerProvider } from './contexts/MatchEditDrawerContext';
import MatchEditDrawer from './components/MatchEditDrawer';
import InspectorOverlay from './debug/InspectorOverlay';
import DevWatermark from './components/DevWatermark';
import SensChangeModal from './components/SensChangeModal';
import DemoBanner from './demo/DemoBanner';
import { DASHBOARD_PATHS } from './lib/dashSections';
import FirstRunPreset from './components/FirstRunPreset';
import ControlArmChip from './components/ControlArmChip';
import SeasonNotice from './components/SeasonNotice';

// The static demo has no server to rewrite deep links, so it routes on the hash.
const Router = import.meta.env.VITE_DEMO === '1' ? HashRouter : BrowserRouter;

/**
 * Root application component. Sets up context providers (hero/map drawers),
 * client-side routing, and renders the single-page Dashboard.
 */
// Dashboard routes carry the tools in their section nav strip instead.
function HeaderTools() {
  const { pathname } = useLocation();
  // The sens pages carry the tools in their own SensNav strip (one inspector slot per page).
  if (DASHBOARD_PATHS.includes(pathname) || pathname === '/sens' || pathname === '/sens/analysis') return null;
  return (
    <div className="card !py-0 !px-0 flex items-stretch min-h-[40px] shrink-0">
      <AppTools home />
    </div>
  );
}

export default function App() {
  // Dev-only tab-title tell (2026-09-26): the same import.meta.env.DEV switch
  // DevWatermark uses, so the two always agree — one flag, two signals (the
  // page and the tab) that this is the editing server, not the one to use.
  useEffect(() => {
    if (import.meta.env.DEV && !document.title.startsWith('DEV · ')) document.title = `DEV · ${document.title}`;
  }, []);
  return (
    <ThemeProvider>
    <HeroDrawerProvider>
    <MapDrawerProvider>
    <MatchProvider>
    <AdvisorProvider>
    <DeathBufferProvider>
    <MatchEditDrawerProvider>
    <FieldConfigProvider>
    <Router>
      <PlayChoiceSync />
      <DevWatermark />
      <SensChangeModal />
      <DemoBanner />
      <div className="min-h-screen">
        {/* HUD top bar: sticky, chamfered wordmark tile with the orange/cyan
            split-tone underglow — the header's own signature slash instead of
            a full-bleed hero graphic. */}
        <header className="sticky top-0 z-30 border-b border-ow-border" style={{ backgroundColor: 'var(--surface)' }}>
          <div
            className="absolute inset-0 pointer-events-none"
            style={{ background: 'linear-gradient(90deg, var(--hud-glow-1), transparent 40%, transparent 60%, var(--hud-glow-2))' }}
            aria-hidden="true"
          />
          <div className="relative max-w-[79.2rem] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
            {/* The wordmark is the home button (2026-09-26): Settings and the
                Sens pages had no way back to the Dashboard. */}
            <Link to="/" aria-label="Overwatch Match Tracker — home" data-inspect-id="app-home-wordmark" className="flex items-center gap-2 sm:gap-3 min-w-0">
              {/* Diagonal slash: the orange/cyan split repeated in miniature as
                  a mark, echoing the game's own team-color divide. */}
              <span
                aria-hidden="true"
                className="inline-block w-2.5 h-8 shrink-0 bg-gradient-to-br from-ow-accent from-48% to-ow-blue to-52%"
                style={{ clipPath: 'polygon(35% 0, 100% 0, 65% 100%, 0 100%)' }}
              />
              <div className="leading-none min-w-0">
                {/* Sized down before sm — "Overwatch" is one unbreakable word,
                    so on phone widths it must shrink rather than wrap, or it
                    pushes the theme toggle off the edge of the viewport. */}
                <div className="font-display font-black uppercase text-lg sm:text-2xl md:text-3xl tracking-[0.02em] text-[var(--ink)] whitespace-nowrap">
                  Overwatch
                </div>
                <div className="text-[10px] uppercase tracking-[0.2em] sm:tracking-[0.4em] text-[var(--muted)] mt-0.5 whitespace-nowrap">
                  Match Tracker
                </div>
              </div>
            </Link>
            {/* One right-side group: the season chip sits left of the control-arm chip, which keeps its place. */}
            <div className="min-w-0 flex items-center justify-end gap-3">
              <SeasonNotice />
              <ControlArmChip />
            </div>
            <HeaderTools />
          </div>
        </header>
        <main className="relative z-10 max-w-[79.2rem] mx-auto px-4 sm:px-6 pt-6 pb-10">
          <FirstRunPreset />
          <Routes>
            <Route path="/" element={<Dashboard />} />
            {/* Aliases: Pre-Match, Log Match and Trends now live as sections on
                the Dashboard. These keep any internal links resolving to the
                same single page. */}
            {DASHBOARD_PATHS.filter(p => p !== '/').map(p => <Route key={p} path={p} element={<Dashboard />} />)}
            {/* Sensitivity study — a separate, intentionally unlinked page that
                shares the same backend/DB. Not woven into the Dashboard. */}
            <Route path="/sens" element={<SensLog />} />
            <Route path="/sens/analysis" element={<SensAnalysis />} />
            <Route path="/settings" element={<Settings />} />
          </Routes>
        </main>
      </div>
    </Router>
    <MapDrawer />
    <HeroDrawer />
    <MatchEditDrawer />
    {import.meta.env.DEV && <InspectorOverlay />}
    </FieldConfigProvider>
    </MatchEditDrawerProvider>
    </DeathBufferProvider>
    </AdvisorProvider>
    </MatchProvider>
    </MapDrawerProvider>
    </HeroDrawerProvider>
    </ThemeProvider>
  );
}
