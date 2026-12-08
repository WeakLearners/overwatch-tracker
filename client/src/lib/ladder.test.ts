import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ladderFor } from './ladder';

// A role switch must reload rank/lobby/placement exactly when the ladder slot changes.
test('role switch changes the slot in Quickplay Open and every role queue, not in Competitive Open', () => {
  assert.notEqual(ladderFor('qp_open', 'Tank'), ladderFor('qp_open', 'DPS'));
  assert.notEqual(ladderFor('comp_role', 'Tank'), ladderFor('comp_role', 'DPS'));
  assert.equal(ladderFor('comp_open', 'Tank'), ladderFor('comp_open', 'DPS'));
});
