import type { QueueMode, PlayRole } from '../types';

// 'Open' is the one combined ladder per account in Competitive Open (6v6): it has no
// roles, so it is its own slot beside the role ones. Quickplay Open keeps one slot per role.
export type RankRole = 'Tank' | 'DPS' | 'Support' | 'Open';
// Quickplay has no ladder; the role slot it returns is only a placeholder that nothing reads (the rank drum hides on QP).
export const ladderFor = (q: QueueMode, r: PlayRole): RankRole => (q === 'comp_open' ? 'Open' : r);
