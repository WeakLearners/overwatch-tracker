// OW-0019: four queue modes. The client helpers must agree with the server's (server/src/lib/queueMode.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQP, isComp, isOpenQueue, QUEUE_MODES, MODE_TAG, MODE_COMPACT } from '../types';
import { isStudyQueueMode, sensChangesNeeded } from './blind';

test('every mode is exactly one of QP or comp, and has its labels', () => {
  assert.deepEqual(QUEUE_MODES.map(m => m.value), ['qp_role', 'qp_open', 'comp_role', 'comp_role_6v6', 'comp_open']);
  assert.deepEqual(QUEUE_MODES.map(m => MODE_TAG[m.value]), ['QP', 'QO', 'R5', 'R6', 'O6']);
  assert.equal(isComp('comp_role_6v6'), true);
  assert.equal(isOpenQueue('comp_role_6v6'), false);
  for (const { value } of QUEUE_MODES) {
    assert.notEqual(isQP(value), isComp(value), value);
    assert.ok(MODE_TAG[value] && MODE_COMPACT[value], value);
  }
  assert.equal(isOpenQueue('qp_open'), true);
  assert.equal(isOpenQueue('comp_role'), false);
});

test('Quickplay Open earns no study credit and shows no sens-change prompt', () => {
  assert.equal(isStudyQueueMode('qp_open'), false);
  assert.equal(isStudyQueueMode('comp_open'), true);
  assert.deepEqual(sensChangesNeeded(['Ashe'], [{ hero: 'Ashe', sens: 3 }], 'qp_open'), []);
});
