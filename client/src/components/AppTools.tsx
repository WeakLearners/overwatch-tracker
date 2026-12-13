import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { NOTCH, ACCENT_SEL } from './SegmentedPills';
import { themeFromAddress, type Theme } from '../lib/hostLinks';

// Inspector / settings / theme — the three app tools. On the Dashboard they
// sit in the section nav strip (Sean, 2026-09-26); on every other page they
// stay in the header, since those pages have no nav strip to hold them.

const ThemeContext = createContext<{ dark: boolean; toggle: () => void }>({ dark: false, toggle: () => {} });

/** True while the dark theme is on. A link to the lab carries it. */
export function useDarkTheme() { return useContext(ThemeContext).dark; }

// Theme on first load. A link from the lab carries ?theme=dark or ?theme=light. It is read once,
// saved as this origin's theme and removed from the address bar. With no value the stored theme wins.
function initialTheme(): Theme {
  let stored: string | null = null;
  try { stored = localStorage.getItem('ow-theme'); } catch { /* storage blocked */ }
  const { theme, cleanUrl } = themeFromAddress(window.location.href, stored);
  if (cleanUrl) {
    // Save before the address changes: StrictMode calls this twice, and the second call has no link.
    try { localStorage.setItem('ow-theme', theme); } catch { /* storage blocked */ }
    // history.state stays, because the router keeps its position there.
    window.history.replaceState(window.history.state, '', cleanUrl);
  }
  return theme;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, setDark] = useState(() => initialTheme() === 'dark');
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('ow-theme', dark ? 'dark' : 'light'); } catch { /* storage blocked: still works this visit */ }
  }, [dark]);
  return <ThemeContext.Provider value={{ dark, toggle: () => setDark(d => !d) }}>{children}</ThemeContext.Provider>;
}

// The inspector button (debug/InspectorToggleButton.tsx) portals into
// #header-inspector-slot. That slot now moves between the header and the
// Dashboard nav as routes change, so announce each mount/unmount and the
// button re-finds it.
export const INSPECTOR_SLOT_EVENT = 'inspector-slot-changed';

const TOOLS_OPEN_KEY = 'ow-app-tools-open';

export const TOOL = 'relative z-10 px-3 flex items-center justify-center text-xs font-medium leading-none whitespace-nowrap text-[var(--faint)] hover:text-[var(--ink)] transition-colors';

// Same shell as SegmentedPills (the "Playing as" strip): a gapless row of
// equal-width cells inset 3px from the strip. Nothing is ever "selected"
// here except the inspector while it is on, which lights itself.
// home: a Home link back to the Dashboard, for pages that aren't it (the
// header wordmark also goes home, but reads as a logo, not a button).
// trayRows: more rows at the top of the fold-out. The Dashboard puts its page
// links here for phone width. Pass them as direct children (no wrapper).
export default function AppTools({ home = false, trayRows }: { home?: boolean; trayRows?: ReactNode }) {
  const { dark, toggle } = useContext(ThemeContext);
  // The three tools tuck behind one trigger at the right edge (Sean,
  // 2026-10-02). Remembered per browser; closed unless it was left open.
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(TOOLS_OPEN_KEY) === '1'; } catch { return false; }
  });
  const store = (v: boolean) => {
    try { localStorage.setItem(TOOLS_OPEN_KEY, v ? '1' : '0'); } catch { /* storage blocked: still works this visit */ }
  };
  const flip = () => setOpen(o => { store(!o); return !o; });
  const btnRef = useRef<HTMLButtonElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  // The tray is portaled to <body> and pinned with `fixed`: every parent of
  // AppTools is a .card, and .card's clip-path clips all descendants, which
  // hid the open tray. Right edge = button right edge, top = button bottom + 4px.
  const [pos, setPos] = useState({ top: 0, right: 0 });
  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    setPos({ top: b.bottom + 4, right: document.documentElement.clientWidth - b.right });
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const close = () => { store(false); setOpen(false); };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (trayRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  useEffect(() => {
    window.dispatchEvent(new Event(INSPECTOR_SLOT_EVENT));
    return () => { window.dispatchEvent(new Event(INSPECTOR_SLOT_EVENT)); };
  }, []);
  return (
    // Deliberately NO data-inspect-id on this wrapper: the dev inspector
    // button portals in here, and a labelled ancestor makes inspect mode
    // swallow clicks on that button, so it can't be switched off (hit
    // 2026-09-26 when this wrapper briefly carried "app-tools").
    <div className="relative flex my-[3px] shrink-0">
      {home && <Link to="/" aria-label="Home" title="Back to the Dashboard" data-inspect-id="app-home-link" className={TOOL}>Home</Link>}
      {/* Drops down under the Tools button as a vertical list (OW-0012). Portaled
          to <body> so no clipped .card ancestor contains it. Closed, the
          tools are invisible (so Tab skips them) but stay mounted, because
          the inspector button portals into the slot below. */}
      {createPortal(
        <div
          id="app-tools-tray"
          ref={trayRef}
          style={{ top: pos.top, right: pos.right }}
          className={`fixed z-50 min-w-[8rem] bg-ow-card border border-ow-border shadow-[var(--card-shadow)] transition-[opacity,visibility] duration-200 ease-out ${
            open ? 'opacity-100 visible' : 'opacity-0 invisible'
          }`}
        >
          <div className="flex flex-col min-w-0 py-1 [&>*]:py-2 [&>*]:justify-start [&>span>*]:py-2 [&>span>*]:justify-start">
            {trayRows}
            <span id="header-inspector-slot" className="contents" />
            <Link to="/settings" aria-label="Settings" title="Settings" data-inspect-id="app-settings-link" className={TOOL}>Settings</Link>
            <button type="button" onClick={toggle} aria-label="Toggle theme" title={dark ? 'Switch to light theme' : 'Switch to dark theme'} data-inspect-id="app-theme-toggle" className={TOOL}>
              {dark ? 'Light' : 'Dark'}
            </button>
          </div>
        </div>,
        document.body,
      )}
      <button
        type="button"
        ref={btnRef}
        onClick={flip}
        aria-expanded={open}
        aria-controls="app-tools-tray"
        aria-label={open ? 'Hide tools' : 'Show tools'}
        title="Tools"
        data-inspect-id="app-tools-toggle"
        className={`${TOOL}${open ? ' !text-[var(--ink)]' : ''}`}
      >
        Tools
      </button>
    </div>
  );
}

// Lit block for a tool that is "on" — the same indicator SegmentedPills
// slides, pinned to one cell.
export function ToolLit() {
  return (
    <span
      aria-hidden="true"
      className="is-selected mode-fill absolute -inset-y-[3px] inset-x-0 border-2 pointer-events-none"
      style={{ clipPath: NOTCH, '--sel': ACCENT_SEL } as React.CSSProperties}
    />
  );
}
