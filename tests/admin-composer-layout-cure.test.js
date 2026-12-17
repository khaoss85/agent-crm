/**
 * backlog:4e61f589ae1a — the composer layout cure must be observable in the
 * repo, not only in the delivery body: the file under cure names the PR
 * that introduced the flaky case and the bisect proof that exonerates the
 * other candidates. This test reproduces the AC-3 failure (a delivery whose
 * body said «no guilty PR named»): red before the cure header exists, green
 * after it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CURED = fileURLToPath(new URL('./admin-composer-layout-browser.test.js', import.meta.url));

test('backlog:4e61f589ae1a: the composer layout test names the culprit PR and the bisect proof', () => {
  const source = readFileSync(CURED, 'utf8');
  const end = source.indexOf("import test from 'node:test'");
  assert.ok(end > 0, 'the cured test file must keep its node:test import');
  const header = source.slice(0, end);
  assert.match(header, /backlog:4e61f589ae1a/, 'the cure header must carry the backlog item');
  assert.match(header, /#880/, 'the cure header must name the culprit PR');
  assert.match(header, /bf31a38513b0a2faaa03e9853460dc6366c92ecf/, 'the cure header must name the culprit commit');
  for (const sha of ['f4a38413', 'cd881ec1', 'd90cf75e']) {
    assert.ok(header.includes(sha), `the cure header must name the bisect commit ${sha}`);
  }
  assert.match(header, /flakiness|instabil/i, 'the cure header must state the flakiness diagnosis');
});
