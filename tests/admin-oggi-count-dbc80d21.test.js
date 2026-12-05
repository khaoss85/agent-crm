import test from 'node:test';
import assert from 'node:assert/strict';
import { localInboxAsCount, buildTodayRecap } from '../apps/admin/public/admin-oggi.js';

// backlog:dbc80d21175d: without the server view the count reads the latest
// 100 messages only; a capped read must say «almeno», never a lower exact number.

test('dbc80d21175d: a capped local read is a floor, a whole one stays exact', () => {
  const capped = localInboxAsCount({ available: true, partial: true, total: 25, rows: [] });
  assert.equal(capped.totalIsExact, false);
  assert.equal(capped.total, 25);
  const whole = localInboxAsCount({ available: true, partial: false, total: 25, rows: [] });
  assert.notEqual(whole.totalIsExact, false);
  assert.equal(localInboxAsCount(null), null);
  const off = localInboxAsCount({ available: false, total: 0, rows: [] });
  assert.notEqual(off.totalIsExact, false);
});

test('dbc80d21175d: the recap of a floor count says «almeno N»', () => {
  const capped = localInboxAsCount({ available: true, partial: true, total: 25, rows: [] });
  const recap = buildTodayRecap({ waiting: capped.total, waitingExact: capped.totalIsExact !== false });
  assert.match(recap, /almeno 25 messaggi da rispondere/);
  const exact = buildTodayRecap({ waiting: 25, waitingExact: true });
  assert.doesNotMatch(exact, /almeno/);
});
