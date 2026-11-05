import {bundle} from './helpers/report-bundle.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {shopSnapshotsComparable,normalizeResearchShops} from '../automation/product-monitor-store.mjs';
import {anchorScreeningAnalysisInput,buildCodexMonitoringAnalysisRequest,codexMonitoringAnalysisState} from '../automation/codex-monitoring-analysis.mjs';

test('shop detail and cumulative snapshots never generate cross-source changes',()=>{
 const hash='a'.repeat(64);
 const light={sourceType:'fastmoss_selected_object_snapshot',sourceVersion:hash+'|fastmoss-selected-object-snapshot-v1',collectionMode:'fastmoss_lightweight_snapshot',evidence:{snapshotHash:hash},market:'US',snapshotPeriod:'current_total',comparisonCurrency:'USD'};
 const detail={sourceType:'zhenghe_shop_detail_workbook',sourceVersion:'zhenghe-shop-official-export-v2|'+hash,market:'US',comparisonCurrency:'CNY'};
 assert.equal(shopSnapshotsComparable(light,detail),false);
 assert.equal(shopSnapshotsComparable(light,{...light}),true);
 assert.equal(shopSnapshotsComparable(light,{...light,snapshotPeriod:'recent30'}),false);
 assert.equal(shopSnapshotsComparable(light,{...light,comparisonCurrency:'CNY'}),false);
 const request=buildCodexMonitoringAnalysisRequest({id:'pm-detail-only',monitoredShopIds:['s'],candidateShops:[{id:'s'}],shopSnapshots:{s:[{...detail,shopId:'s',sales:100}]}},'snapshot_screening');
 assert.equal(request.input.competitorShops[0].current,null,'郑和详情不会进入 FastMoss 对比输入');
 assert.deepEqual(request.input.competitorShops[0].changes,[]);
});

test('download timeout is retryable, not source-unavailable',async()=>{
 const [shop]=normalizeResearchShops([{shopId:'s',exports:{videos:{status:'unavailable',terminal:true,error:'videos 未触发 XLSX 下载'}}}]);
 assert.equal(shop.exports.videos.status,'failed');
 assert.notEqual(shop.exports.videos.terminal,true);
 const code=await readFile(new URL('../automation/run-product-browser-report.mjs',import.meta.url),'utf8');
 assert.ok(!code.includes('noOfficialFile?"unavailable"'));
});

test('comparison payload retains currency and period and excludes mismatched deltas',()=>{
 const row=(hash,at,extra={})=>({productId:'p',sourceType:'fastmoss_selected_object_snapshot',collectionMode:'fastmoss_lightweight_snapshot',sourceVersion:hash+'|fastmoss-selected-object-snapshot-v1',evidence:{snapshotHash:hash},capturedAt:at,market:'US',snapshotPeriod:'current_total',comparisonCurrency:'USD',priceValue:10,...extra});
 const previous=row('a'.repeat(64),'2026-09-08T01:00:00Z');
 const current=row('b'.repeat(64),'2026-09-08T02:00:00Z',{priceValue:20,comparisonCurrency:'CNY'});
 const m={id:'pm-period',monitoredProductIds:['p'],candidateProducts:[{id:'p'}],productSnapshots:{p:[previous,current]}};
 const payload=buildCodexMonitoringAnalysisRequest(m,'competitor_monitoring').input;
 assert.equal(payload.competitorProducts[0].current.comparisonCurrency,'CNY');
 assert.equal(payload.competitorProducts[0].current.snapshotPeriod,'current_total');
 assert.ok(!payload.competitorProducts[0].changes.some(c=>c.field==='priceValue'));
 current.comparisonCurrency='USD';current.snapshotPeriod='recent30';
 assert.deepEqual(buildCodexMonitoringAnalysisRequest(m,'competitor_monitoring').input.competitorProducts[0].changes,[]);
});

test('saved overview validates against original input; archive edits still invalidate it',()=>{
 const monitor={id:'pm-isolation',market:'US',product:{name:'Bracelet'},monitoredProductIds:[],monitoredShopIds:[],candidateProducts:[],candidateShops:[]};
 const request=buildCodexMonitoringAnalysisRequest(monitor,'snapshot_screening');
 const analysis={schemaVersion:'codex-monitoring-analysis.v1',status:'completed',author:'chatgpt-web',module:request.module,monitorId:monitor.id,promptId:request.promptId,promptVersion:request.promptVersion,promptHash:request.promptHash,inputFingerprint:request.inputFingerprint,generatedAt:'2026-09-08T10:00:00Z',raw_report:bundle('市场状态：数据不足'),projectionVersion:1};
 monitor.codexModuleAnalyses={snapshot_screening:analysis};
 anchorScreeningAnalysisInput(monitor,analysis,request.input);
 monitor.research={status:'completed',shops:[{shopId:'details-only'}]};
 monitor.fastmossTwoStage={stageOne:{newDetailFields:'do not invalidate overview'}};
 assert.equal(codexMonitoringAnalysisState(monitor,'snapshot_screening').status,'completed');
 monitor.product.name='Different product';
 assert.equal(codexMonitoringAnalysisState(monitor,'snapshot_screening').status,'invalidated');
});
