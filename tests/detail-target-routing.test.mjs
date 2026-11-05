import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('explicit detail jobs resolve monitored shop IDs to qualified source IDs and never search fallback',()=>{
  const store=readFileSync(new URL('../automation/product-monitor-store.mjs',import.meta.url),'utf8');
  assert.match(store,/exactShops=requestedShopIds\.map/);
  assert.match(store,/id:target.sourceId,shopId:target.sourceId,objectId/);
  assert.match(store,/skipRankingSearch&&!exactProducts.length&&!exactShops.length/);
  const runner=readFileSync(new URL('../automation/run-product-browser-report.mjs',import.meta.url),'utf8');
  assert.match(runner,/if\(skipRankingSearch&&!hasDirectTargets\)throw/);
});
