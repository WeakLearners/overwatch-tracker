import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ladderFor, ladderSlotOf } from './ladder';

// A role switch must reload rank/lobby/placement exactly when the ladder slot changes.
test('role switch changes the slot in Quickplay Open and every role queue, not in Competitive Open', () => {
  assert.notEqual(ladderFor('qp_open', 'Tank'), ladderFor('qp_open', 'DPS'));
  assert.notEqual(ladderFor('comp_role', 'Tank'), ladderFor('comp_role', 'DPS'));
  assert.equal(ladderFor('comp_open', 'Tank'), ladderFor('comp_open', 'DPS'));
});

test('Competitive Role 6v6 has its own slot per role, apart from Competitive Role and from Open', () => {
  for (const r of ['Tank', 'DPS', 'Support'] as const) {
    assert.notEqual(ladderFor('comp_role_6v6', r), ladderFor('comp_role', r));
    assert.notEqual(ladderFor('comp_role_6v6', r), ladderFor('comp_open', r));
    assert.equal(ladderSlotOf('comp_role_6v6', r), ladderFor('comp_role_6v6', r));
  }
  assert.notEqual(ladderFor('comp_role_6v6', 'Tank'), ladderFor('comp_role_6v6', 'DPS'));
});
