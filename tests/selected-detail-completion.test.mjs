import test from 'node:test';
import assert from 'node:assert/strict';
import {productMonitorResearchCoverage,productMonitorResearchQuality} from '../automation/product-monitor-store.mjs';
import {requiresHumanAction} from '../automation/durable-analysis-targets.mjs';
test('one selected shop completes without requiring the other monitored objects',()=>{
  const monitor={monitoredProductIds:['p1','p2'],monitoredShopIds:['A','B'],detailCollectionSelection:{productIds:[],shopIds:['A']}};
  const shops=[{shopId:'123',name:'A',status:'completed'}];
  assert.deepEqual(productMonitorResearchCoverage(monitor,[],shops).missingShopIds,[]);
  assert.equal(productMonitorResearchQuality(monitor,[],shops).status,'completed');
});
test('history conflicts stop automatic retries',()=>{
  assert.equal(requiresHumanAction(new Error('同一输入指纹的历史引用不一致')),true);
});
