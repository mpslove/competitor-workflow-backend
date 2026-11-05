import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { waitForProductSearchResults } from '../automation/zhenghe-script-runner.mjs';

test('image search applies filters before requiring nonempty results', () => {
  const source = readFileSync(new URL('../automation/zhenghe-script-runner.mjs', import.meta.url), 'utf8');
  const imageFlow = source.split('async function applyProductImageSearchFilters')[1].split('async function applyProductSearchFilters')[0];
  assert.ok(imageFlow.includes('applyProductCategoryFilter'));
  assert.ok(!imageFlow.includes('waitForProductSearchResults'));
  assert.ok(!imageFlow.includes('ant-table-row'));
});

test('image search allows slow results and selects visible rows', async () => {
  let selector, options;
  const page = { locator(value) { selector = value; return { first() { return { async waitFor(value) { options = value; } }; } }; } };
  await waitForProductSearchResults(page);
  assert.match(selector, /:visible$/);
  assert.equal(options.timeout, 120000);
});

test('empty results fail explicitly, never treated as successful collection', async () => {
  const page = { locator() { return { first() { return { async waitFor() { throw new Error('timeout'); }, async isVisible() { return true; } }; } }; } };
  await assert.rejects(waitForProductSearchResults(page, 20), /页面显示空结果.*未执行导出/);
});
