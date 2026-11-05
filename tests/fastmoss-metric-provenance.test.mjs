import test from 'node:test';
import assert from 'node:assert/strict';
import {excludeInheritedFastMossMetrics} from '../automation/fastmoss-metric-provenance.mjs';
import {buildCodexMonitoringAnalysisRequest} from '../automation/codex-monitoring-analysis.mjs';
import {reconcileLatestProductSearchExport} from '../automation/product-monitor-store.mjs';
const provenance={sourceType:'fastmoss_selected_object_snapshot',collectionMode:'fastmoss_lightweight_snapshot'};
test('startup discovery workbook repair does not overwrite a later FastMoss snapshot',()=>{
 const snapshot={...provenance,productId:'p',priceValue:13,priceRaw:'$13.00',sales:null,gmvRaw:'$580.37',rank:null};
 const before=structuredClone(snapshot),monitor={candidateProducts:[{id:'p'}],productSnapshots:{p:[snapshot]}};
 reconcileLatestProductSearchExport(monitor,[{id:'p',price:12.99,priceRaw:'$12.99',gmv:0,gmvRaw:'$0.00',sales:2,rank:1}]);
 assert.deepEqual(snapshot,before);assert.equal(monitor.candidateProducts[0].priceUsd,12.99);
});
test('historical display text and inferred pool ranks cannot contradict page evidence',()=>{
 const old={...provenance,priceRaw:'$12.99',gmvRaw:'$0.00',priceValue:13,gmvValue:580.37,rank:4,categoryRank:4,rankMetric:'sales7d',rankScope:'pool',evidence:{observations:[{field:'priceValue',value:'$13.00'},{field:'gmvValue',value:'$580.37'}]}};
 const clean=excludeInheritedFastMossMetrics(old);
 assert.equal(clean.priceRaw,'$13.00');assert.equal(clean.gmvRaw,'$580.37');
 assert.equal(clean.rank,null);assert.equal(clean.categoryRank,null);assert.equal(clean.rankType,'unavailable');assert.equal(clean.rankScope,undefined);
 assert.equal(old.priceRaw,'$12.99');assert.equal(old.rank,4);
 assert.equal(excludeInheritedFastMossMetrics({...provenance,gmvRaw:'$99'}).gmvRaw,'');
 const observed=excludeInheritedFastMossMetrics({...old,evidence:{observations:[{field:'categoryRank',value:'4'}]}});
 assert.equal(observed.categoryRank,4);
});
test('lightweight facts cannot inherit discovery prices, sales or shop aggregates',()=>{
 const old={...provenance,priceValue:13,priceUsd:12.99,gmvValue:580.37,gmvUsd:0,sales:50,totalSales:42,shopTotalSales:900};
 const clean=excludeInheritedFastMossMetrics(old);
 assert.equal(clean.priceValue,13);assert.equal(clean.totalSales,42);assert.equal(clean.gmvValue,580.37);
 for(const key of ['priceUsd','gmvUsd','sales','shopTotalSales'])assert.equal(clean[key],null);
 assert.equal(old.sales,50);
 const shop=excludeInheritedFastMossMetrics({...provenance,sales:25100,gmvValue:32000,gmvUsd:99,productCount:57,productIds:['sample'],averagePriceValue:13,productDetailCount:277,officialExportCompleteness:'complete'},'shop');
 assert.equal(shop.sales,25100);assert.equal(shop.productCount,57);
 assert.equal(shop.productDetailCount,undefined);assert.equal(shop.officialExportCompleteness,undefined);
 for(const key of ['gmvUsd','productIds','averagePriceValue'])assert.equal(shop[key],null);
 const official={sourceType:'zhenghe_product_search_workbook',sales:50};assert.strictEqual(excludeInheritedFastMossMetrics(official),official);
});
test('saved contaminated rows are cleaned before building snapshot comparison evidence',()=>{
 const row=(hash,sales)=>({...provenance,productId:'p',market:'US',snapshotPeriod:'current_total',capturedAt:`2026-09-0${sales===12?1:2}T00:00:00Z`,sourceVersion:hash.repeat(64)+'|fastmoss-selected-object-snapshot-v1',evidence:{snapshotHash:hash.repeat(64)},priceValue:13,priceUsd:sales,gmvUsd:sales,sales,totalSales:42});
 const req=buildCodexMonitoringAnalysisRequest({id:'test',market:'US',product:{name:'Bracelet'},monitoredProductIds:['p'],candidateProducts:[{id:'p'}],productSnapshots:{p:[row('a',12),row('b',14)]}},'competitor_monitoring');
 const product=req.input.competitorProducts[0];
 assert.equal(product.current.priceUsd,null);assert.equal(product.previous.sales,null);
 assert.ok(!product.changes.some(c=>['priceUsd','gmvUsd','sales'].includes(c.field)));
 assert.equal(product.changes.find(c=>c.field==='totalSales').delta,0);
});
