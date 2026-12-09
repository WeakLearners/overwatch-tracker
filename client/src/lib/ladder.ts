import type { QueueMode, PlayRole } from '../types';

// 'Open' is the one combined ladder per account in Competitive Open 6v6: it has no
// roles, so it is its own slot beside the role ones. Competitive Role 6v6 has its own rank per role,
// keyed role + '6' ('Tank6'), apart from Competitive Role's slots. Quickplay has no ladder.
// Mirrors ladderSlot in server/src/lib/ladderRank.ts.
export type RankRole = 'Tank' | 'DPS' | 'Support' | 'Open' | 'Tank6' | 'DPS6' | 'Support6';
// Quickplay has no ladder; the role slot it returns is only a placeholder that nothing reads (the rank drum hides on QP).
export const ladderFor = (q: QueueMode, r: PlayRole): RankRole =>
  q === 'comp_open' ? 'Open' : q === 'comp_role_6v6' ? (`${r}6` as RankRole) : r;
/** Ladder slot of a trend/match row: same key as ladderFor, from raw strings. */
export const ladderSlotOf = (queueMode: string | null | undefined, role: string): string =>
  queueMode === 'comp_open' ? 'Open' : queueMode === 'comp_role_6v6' ? `${role}6` : role;
