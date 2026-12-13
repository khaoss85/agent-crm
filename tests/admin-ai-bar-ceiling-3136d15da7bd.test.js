// @ts-check

/**
 * Backlog 3136d15da7bd: the top AI bar says «spenta» also when the owner
 * ceiling turns the space AI off (CEILING_OFF), not only when the stored
 * master switch is off. Red before the cure (the bar read only the stored
 * overrides), green after. The saved-name criterion is proved by the test
 * of delivery e633e98a46a1 (PR #1121).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spaceAiOff } from '../apps/admin/public/admin-spazi-accessi.js';

const SPACE = 'space-1';

test('3136d15da7bd: override acceso ma tetto CEILING_OFF → AI spenta', () => {
  const on = [{ spaceId: SPACE, permission: 'ai-enabled', enabled: true }];
  assert.equal(spaceAiOff(SPACE, { overrides: on, aiGate: { enabled: false, code: 'CEILING_OFF' } }), true);
  assert.equal(spaceAiOff(SPACE, { overrides: on, aiEnabled: false }), true);
});

test('3136d15da7bd: tetto acceso o assente non spegne la barra', () => {
  assert.equal(spaceAiOff(SPACE, { overrides: [], aiEnabled: true, aiGate: { enabled: true, code: null } }), false);
  assert.equal(spaceAiOff(SPACE, { overrides: [] }), false);
  assert.equal(spaceAiOff(SPACE, null), false);
});

test('3136d15da7bd: interruttore spento resta spenta', () => {
  const off = [{ spaceId: SPACE, permission: 'ai-enabled', enabled: false }];
  assert.equal(spaceAiOff(SPACE, { overrides: off }), true);
});
