import { useState } from 'react';
import { useFieldConfig } from '../contexts/FieldConfigContext';
import { QUEUE_MODES, ALL_ROLES, isQP } from '../types';
import PageHeader from '../components/PageHeader';
import GameUpdateCheck from '../components/GameUpdateCheck';
import ScoreboardInbox from '../components/ScoreboardInbox';

// Field registry Phase 1's settings page — one toggle per category (not per
// field; Sean's 2026-09-23 decision is that a category is the toggle unit).
// Deliberately plain: a checkbox list, no onboarding-preset polish — that's
// Phase 3. The server is the enforcer (dependency auto-enable, refused
// disable, the sens-study lock); this page only renders what GET /config
// says and reports back whatever PUT /config refuses with.
export default function Settings() {
  const { loading, error, categories, fields, enabledCategories, lockedCategories, setCategoryEnabled, setFieldEnabled, playModes, playRoles, setPlayChoice } = useFieldConfig();
  const [playError, setPlayError] = useState<string | null>(null);

  if (loading) return <div className="max-w-2xl mx-auto px-4 pt-6" data-inspect-id="settings-loading">Loading…</div>;

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-6 pb-10" data-inspect-id="settings-page">
      <PageHeader dataInspectId="settings-header" title="Settings" sub="Turn tracking categories on or off, then pick the items to track in each." />
      {(error || playError) && (
        <p className="text-xs text-red-500 mb-3" data-inspect-id="settings-refusal-message">{playError ?? error}</p>
      )}
      <WhatYouPlay
        modes={playModes}
        roles={playRoles}
        onChange={async (kind, values) => {
          setPlayError(null);
          try { await setPlayChoice(kind, values); } catch (e) { setPlayError(e instanceof Error ? e.message : 'Could not save'); }
        }}
      />
      <div className="space-y-2" data-inspect-id="settings-category-list">
        {categories.map(cat => {
          const enabled = enabledCategories.includes(cat.id);
          const locked = lockedCategories.find(l => l.id === cat.id);
          const disabled = cat.alwaysOn || !!locked;
          const subItems = fields.filter(f => f.category === cat.id && f.subItem);
          return (
            <div
              key={cat.id}
              data-inspect-id="settings-category-row"
              className="card grid grid-cols-[16px_1fr] items-start gap-x-3 py-3 px-3"
            >
              <input
                id={`settings-cat-${cat.id}`}
                type="checkbox"
                className="mt-0.5"
                checked={enabled}
                disabled={disabled}
                data-inspect-id="settings-category-checkbox"
                onChange={async (e) => {
                  try {
                    await setCategoryEnabled(cat.id, e.target.checked);
                  } catch {
                    // useFieldConfig already surfaced `error` from the failed
                    // PUT; nothing else to do here — the checkbox just stays
                    // at its last known-good state on the next render.
                  }
                }}
              />
              <label htmlFor={`settings-cat-${cat.id}`} className="min-w-0 cursor-pointer">
                <div className="text-sm text-[var(--ink)] font-bold">{cat.label}</div>
                <div className="text-xs text-[var(--faint)]">{cat.description}</div>
                {cat.alwaysOn && (
                  <div className="text-xs text-[var(--faint-2)] mt-0.5" data-inspect-id="settings-always-on-note">Always on</div>
                )}
                {locked && (
                  <div className="text-xs text-ow-accent mt-0.5" data-inspect-id="settings-locked-reason">{locked.reason}</div>
                )}
              </label>
              {enabled && subItems.length > 0 && (
                <ul
                  className="col-start-2 mt-2 pt-2 border-t border-ow-border space-y-1"
                  data-inspect-id="settings-subitem-list"
                >
                  {subItems.map(f => (
                    <li key={f.id}>
                      <label className="flex items-center gap-2 text-xs text-[var(--ink)] cursor-pointer" data-inspect-id="settings-subitem-row">
                        <input
                          type="checkbox"
                          checked={f.enabled}
                          data-inspect-id="settings-subitem-checkbox"
                          onChange={async (e) => {
                            try {
                              await setFieldEnabled(f.id, e.target.checked);
                            } catch {
                              // The context already surfaced `error`; the box
                              // keeps its last known-good state.
                            }
                          }}
                        />
                        {f.label}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      <GameUpdateCheck />
      <ScoreboardInbox />
    </div>
  );
}

// OW-0019: which modes and roles the player plays. Pages show only these; every match stays in history.
// The one checked box in a group is disabled, so a group never goes empty (the server refuses an empty list too).
function WhatYouPlay({ modes, roles, onChange }: {
  modes: string[];
  roles: string[];
  onChange: (kind: 'modes' | 'roles', values: string[]) => void;
}) {
  const box = (kind: 'modes' | 'roles', chosen: string[], all: readonly string[], value: string, label: string, idKey: string) => {
    const on = chosen.includes(value);
    const last = on && chosen.length === 1;
    return (
      <label
        key={value}
        data-inspect-id={`settings-play-${kind === 'modes' ? 'mode' : 'role'}-${idKey}`}
        className={`flex items-center gap-2 text-sm min-h-11 sm:min-h-0 ${last ? 'text-[var(--faint-2)] cursor-not-allowed' : 'text-[var(--ink)] cursor-pointer'}`}
      >
        <input
          type="checkbox"
          checked={on}
          disabled={last}
          onChange={e => onChange(kind, all.filter(x => (x === value ? e.target.checked : chosen.includes(x))))}
        />
        {label}
      </label>
    );
  };
  const modeValues = QUEUE_MODES.map(m => m.value as string);
  return (
    <div className="card p-5 mb-3" data-inspect-id="settings-play-card">
      <div className="flex flex-wrap items-baseline gap-x-2 mb-3">
        <h2 className="text-sm card-title">What you play</h2>
        <span className="text-xs text-[var(--faint-2)]">pages show only these · history keeps every match</span>
      </div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--muted)] mb-2">Modes</div>
      {/* Two fixed columns, so all five always show in the same place: Quickplay (2), Competitive (3). */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2" data-inspect-id="settings-play-modes">
        <div className="flex flex-col gap-y-2">
          {QUEUE_MODES.filter(m => isQP(m.value)).map(m => box('modes', modes, modeValues, m.value, m.label, m.value))}
        </div>
        <div className="flex flex-col gap-y-2">
          {QUEUE_MODES.filter(m => !isQP(m.value)).map(m => box('modes', modes, modeValues, m.value, m.label, m.value))}
        </div>
      </div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--muted)] mb-2 mt-4">Roles</div>
      <div className="flex gap-6" data-inspect-id="settings-play-roles">
        {ALL_ROLES.map(r => box('roles', roles, ALL_ROLES, r, r, r.toLowerCase()))}
      </div>
      <div className="min-h-4 mt-2 text-xs text-[var(--faint-2)]" data-inspect-id="settings-play-min-note">
        {(modes.length === 1 || roles.length === 1) && 'Keep at least one.'}
      </div>
    </div>
  );
}
