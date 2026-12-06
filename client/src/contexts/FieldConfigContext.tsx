import { createContext, useContext, useCallback, useState, useEffect, ReactNode } from 'react';
import type { QueueMode, PlayRole } from '../types';

// Field registry Phase 1 (see projects/overwatch-analysis/modular-tracking-
// roadmap.md in the vault). This context never imports the server's
// registry — GET /config already denormalizes everything a settings page
// or a gated card needs (per-field `enabled`, per-category `locked`
// reasons) into its response, so the client has no registry logic of its
// own to keep in sync. The server is the enforcer; this context only
// displays what it says and calls PUT /config to request a change.

export interface CategoryMeta {
  id: string;
  label: string;
  description: string;
  alwaysOn?: boolean;
  hardDependsOn: string[];
}

export type FieldControl =
  | { kind: 'death-logger' }
  | { kind: 'star-rating'; max: number }
  | { kind: 'number'; min?: number; max?: number }
  | { kind: 'slider'; min: number; max: number }
  | { kind: 'select'; options: string[] }
  | { kind: 'toggle-pair'; options: string[] }
  | { kind: 'segmented'; options: { label: string; value: number }[] }
  | { kind: 'rank-outcome' }
  | { kind: 'text' };

// Mirrors server/src/lib/fieldRegistry.ts's `appliesTo` — mode/role tags
// added at Phase 2 kickoff (2026-09-24). Denormalized straight through by
// GET /api/config (buildConfigPayload spreads the whole FieldEntry), so
// this client type just needs to carry the shape; nothing reads it yet —
// the filter-settings screen that will is a later phase.
export interface FieldAppliesTo {
  modes?: QueueMode[];
  roles?: PlayRole[];
}

export interface FieldMeta {
  id: string;
  label: string;
  category: string;
  control: FieldControl;
  enabled: boolean;
  // OW-0014: true when Settings shows this field as its own checkbox under its category.
  subItem?: boolean;
  appliesTo?: FieldAppliesTo;
}

export interface LockedCategory {
  id: string;
  reason: string;
}

export interface PresetMeta {
  id: string;
  label: string;
  description: string;
  categories: string[];
}

interface ConfigPayload {
  needsPreset?: boolean;
  presets?: PresetMeta[];
  enabledCategories: string[];
  disabledFields?: string[];
  // OW-0019: the modes and roles the player plays, in fixed display order. Pages show only these; history keeps every match.
  playModes?: QueueMode[];
  playRoles?: PlayRole[];
  lockedCategories: LockedCategory[];
  categories: CategoryMeta[];
  fields: FieldMeta[];
}

interface FieldConfigCtx {
  loading: boolean;
  error: string | null;
  categories: CategoryMeta[];
  fields: FieldMeta[];
  enabledCategories: string[];
  // OW-0019: chosen modes and roles (fixed order). Before the config loads they read as the app owner's defaults.
  playModes: QueueMode[];
  playRoles: PlayRole[];
  // Saves one list. The box moves at once and moves back, with the server's message thrown, if the PUT fails.
  setPlayChoice: (kind: 'modes' | 'roles', values: string[]) => Promise<void>;
  lockedCategories: LockedCategory[];
  // True while the owner has no saved setup: the first-run preset screen shows.
  needsPreset: boolean;
  presets: PresetMeta[];
  // First-run only. The server refuses it once a setup is saved.
  choosePreset: (id: string) => Promise<void>;
  isCategoryEnabled: (id: string) => boolean;
  isCategoryLocked: (id: string) => LockedCategory | undefined;
  isFieldEnabled: (id: string) => boolean;
  // Sends the full desired non-core set. Throws with the server's message
  // on a 400/409 refusal so the settings page can show it inline.
  setCategoryEnabled: (id: string, on: boolean) => Promise<void>;
  // OW-0014: switch one sub-item on or off inside an enabled category.
  setFieldEnabled: (id: string, on: boolean) => Promise<void>;
  // This context is a plain fetch, so revalidateAll() never reaches it. Anything
  // that opens or closes a sens-study set changes lockedCategories and must call this.
  refetch: () => Promise<void>;
}

export const DEFAULT_PLAY_MODES: QueueMode[] = ['qp_role', 'comp_role', 'comp_open'];
export const DEFAULT_PLAY_ROLES: PlayRole[] = ['DPS', 'Support'];
const EMPTY: ConfigPayload = { enabledCategories: ['core'], lockedCategories: [], categories: [], fields: [] };

const FieldConfigContext = createContext<FieldConfigCtx>({
  loading: true,
  error: null,
  categories: [],
  fields: [],
  enabledCategories: ['core'],
  playModes: DEFAULT_PLAY_MODES,
  playRoles: DEFAULT_PLAY_ROLES,
  setPlayChoice: async () => {},
  lockedCategories: [],
  needsPreset: false,
  presets: [],
  choosePreset: async () => {},
  isCategoryEnabled: () => false,
  isCategoryLocked: () => undefined,
  isFieldEnabled: () => false,
  setCategoryEnabled: async () => {},
  setFieldEnabled: async () => {},
  refetch: async () => {},
});

export function FieldConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<ConfigPayload>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(() => {
    setLoading(true);
    setError(null);
    return fetch('/api/config')
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((data: ConfigPayload) => setConfig(data))
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refetch(); }, [refetch]);

  const setCategoryEnabled = useCallback(async (id: string, on: boolean) => {
    const next = new Set(config.enabledCategories.filter(c => c !== 'core'));
    if (on) next.add(id); else next.delete(id);
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabledCategories: [...next] }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    setConfig(body);
  }, [config.enabledCategories]);

  const setFieldEnabled = useCallback(async (id: string, on: boolean) => {
    const off = new Set(config.disabledFields ?? []);
    if (on) off.delete(id); else off.add(id);
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabledCategories: config.enabledCategories.filter(c => c !== 'core'),
        disabledFields: [...off],
      }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    setConfig(body);
  }, [config.enabledCategories, config.disabledFields]);

  const setPlayChoice = useCallback(async (kind: 'modes' | 'roles', values: string[]) => {
    const prev = config;
    const key = kind === 'modes' ? 'playModes' : 'playRoles';
    setConfig({ ...config, [key]: values } as ConfigPayload);
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabledCategories: config.enabledCategories.filter(c => c !== 'core'), [key]: values }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setConfig(body);
    } catch (e) {
      setConfig(prev);
      throw e;
    }
  }, [config]);

  const choosePreset = useCallback(async (id: string) => {
    const res = await fetch('/api/config/preset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preset: id }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    setConfig(body);
  }, []);

  const value: FieldConfigCtx = {
    loading,
    error,
    categories: config.categories,
    fields: config.fields,
    enabledCategories: config.enabledCategories,
    playModes: config.playModes ?? DEFAULT_PLAY_MODES,
    playRoles: config.playRoles ?? DEFAULT_PLAY_ROLES,
    setPlayChoice,
    lockedCategories: config.lockedCategories,
    needsPreset: config.needsPreset ?? false,
    presets: config.presets ?? [],
    choosePreset,
    isCategoryEnabled: (id) => config.enabledCategories.includes(id),
    isCategoryLocked: (id) => config.lockedCategories.find(l => l.id === id),
    isFieldEnabled: (id) => config.fields.find(f => f.id === id)?.enabled ?? false,
    setCategoryEnabled,
    setFieldEnabled,
    refetch,
  };

  return <FieldConfigContext.Provider value={value}>{children}</FieldConfigContext.Provider>;
}

export const useFieldConfig = () => useContext(FieldConfigContext);
