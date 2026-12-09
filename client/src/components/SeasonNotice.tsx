import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApi, revalidateAll } from '../hooks/useApi';
import { applyRosterPayload, SEASONS } from '../lib/roster';
import { seasonLabelFor, seasonProblem, type PendingSeason, type SeasonWatch } from '../lib/seasonNotice';

// New-season notice (2026-12-09, design/2026-12-09-season-detect-notice.md).
// The server checks Blizzard once a day and records a pending season; this chip
// shows it in the header and opens a confirm dialog. Nothing is saved until
// Confirm, which sends the season alone through POST /api/roster/apply.
// The static demo has no server, so it renders nothing.
const MICRO = 'text-[10px] uppercase tracking-wider text-[var(--faint)] mb-1';

export default function SeasonNotice() {
  if (import.meta.env.VITE_DEMO === '1') return null;
  return <SeasonNoticeLive />;
}

function SeasonNoticeLive() {
  const { data } = useApi<SeasonWatch>('/api/roster/season-watch');
  const [snap, setSnap] = useState<PendingSeason | null>(null);   // the season shown in the open dialog
  const chip = useRef<HTMLButtonElement>(null);
  const pending = data?.pending;
  const close = () => { setSnap(null); chip.current?.focus(); };
  return (
    <>
      {pending && !pending.dismissed && !snap && (
        <button
          ref={chip} type="button" onClick={() => setSnap(pending)} data-inspect-id="app-season-chip"
          title={`Blizzard's page names Season ${pending.number}: ${pending.name}. Confirm its start date.`}
          className="shrink-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-0 rounded-md border border-ow-border px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-[var(--ink)] hover:border-ow-accent transition-colors"
        >
          <span aria-hidden="true" className="inline-block w-1.5 h-1.5 rounded-full bg-sky-500" />
          <span className="hidden sm:inline">Season {pending.number} · Confirm</span>
          <span className="sm:hidden">S{pending.number} · Confirm</span>
        </button>
      )}
      {snap && createPortal(<SeasonDialog p={snap} onClose={close} />, document.body)}
    </>
  );
}

function SeasonDialog({ p, onClose }: { p: PendingSeason; onClose: () => void }) {
  const [start, setStart] = useState(p.suggestedStart);
  const [label, setLabel] = useState(p.label);
  const [labelEdited, setLabelEdited] = useState(false);
  const [phase, setPhase] = useState<'edit' | 'saving' | 'saved'>('edit');
  const [error, setError] = useState<string | null>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const busy = phase !== 'edit';
  useEffect(() => { labelRef.current?.focus(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && phase !== 'saving') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [phase, onClose]);
  useEffect(() => {
    if (phase !== 'saved') return;
    const t = setTimeout(onClose, 1500);
    return () => clearTimeout(t);
  }, [phase, onClose]);

  const changeStart = (v: string) => { setStart(v); if (!labelEdited) setLabel(seasonLabelFor(v, p.number)); };
  const problem = seasonProblem(label, start, SEASONS);

  const confirm = async () => {
    setPhase('saving'); setError(null);
    try {
      const res = await fetch('/api/roster/apply', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ season: { label: label.trim(), start } }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      applyRosterPayload({ ...body, images: body.imageInfo });   // the table first, then every view re-reads it
      revalidateAll();
      setPhase('saved');
    } catch (e) { setError((e as Error).message); setPhase('edit'); }
  };
  const dismiss = async () => {
    try { await fetch('/api/roster/season-watch/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number: p.number }) }); } catch { /* the chip stays until the next check */ }
    revalidateAll();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="season-confirm-title" data-inspect-id="season-confirm-dialog" className="card w-full max-w-sm mx-4 text-left">
        <div className="flex items-center justify-between gap-3 mb-1">
          <div className="min-w-0 flex items-baseline gap-2">
            <h2 id="season-confirm-title" className="text-sm card-title">New season</h2>
            <span className="text-xs text-[var(--faint)] truncate">from Blizzard's page</span>
          </div>
          <button type="button" onClick={dismiss} disabled={busy} data-inspect-id="season-confirm-dismiss" className="shrink-0 field px-3 py-1.5 text-xs font-bold hover:text-ow-accent disabled:opacity-50">Not now</button>
        </div>
        <div className="text-sm text-[var(--ink)] mb-3">Season {p.number}: {p.name}</div>
        <div className="grid grid-cols-2 gap-2">
          <div className="min-w-0">
            <div className={MICRO}>Label</div>
            <input ref={labelRef} value={label} disabled={busy} onChange={e => { setLabel(e.target.value); setLabelEdited(true); }} aria-label="Season label" className="field w-full px-2 py-1.5 text-sm" />
          </div>
          <div className="min-w-0">
            <div className={MICRO}>Starts</div>
            <input type="date" value={start} disabled={busy} onChange={e => changeStart(e.target.value)} aria-label="Season start date" className="field w-full px-2 py-1.5 text-sm" />
          </div>
        </div>
        <p className="text-xs text-[var(--faint)] mt-3 min-h-[2.25rem]">
          First seen {p.suggestedStart}. Last check that still showed {p.previousLabel ? `Season ${/S(\d+)$/.exec(p.previousLabel)?.[1] ?? '?'}` : 'the old season'}: {p.lastSeenPrevious ?? 'none'}.
        </p>
        <button type="button" onClick={phase === 'saved' ? onClose : confirm} disabled={phase === 'saving' || (phase === 'edit' && !!problem)} data-inspect-id="season-confirm-submit" className="btn-primary w-full py-2 text-sm mt-2">
          {phase === 'saving' ? 'Saving…' : phase === 'saved' ? 'Done' : `Confirm ${label.trim() || 'season'}`}
        </button>
        <p className="text-xs mt-2 min-h-[1rem] flex items-center gap-1.5" aria-live="polite" data-inspect-id="season-confirm-status">
          {phase === 'saved' ? (<><span aria-hidden="true" className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500" /><span className="text-[var(--ink)]">Saved. {label.trim()} starts {start}.</span></>)
            : error ? <span className="text-red-500">Not saved: {error}</span>
            : problem ? <span className="text-[var(--faint)]">{problem}</span> : null}
        </p>
      </div>
    </div>
  );
}
