import type { RankTier } from '../types';

// Short tier names for tight places: the log-page rank badge (opt-in via
// `abbreviate`) and the lobby slider's tier row below the `sm` width.
export const TIER_ABBR: Record<RankTier, string> = {
  Bronze: 'Brnz', Silver: 'Silv', Gold: 'Gold', Platinum: 'Plat', Emerald: 'Emld',
  Diamond: 'Dmnd', Master: 'Mast', Grandmaster: 'GM', Champion: 'Chmp',
};
