import {test} from 'node:test';
import assert from 'node:assert/strict';
import {availableDetailAnalysis} from '../automation/fastmoss-two-stage-monitoring-decision.mjs';
test('partial historic modules enter analysis with identity and failure boundaries intact',()=>{
 const m={id:'m',market:'US',monitoringProvider:'fastmoss',detailProvider:'zhenghe',monitoredShopIds:['s'],monitoredProductIds:[],candidateShops:[{id:'s',name:'Shop',market:'US'}],zhengheSourceMappings:{shops:[{objectId:'s',sourceId:'123',market:'US',source:'zhenghe_product_shop_navigation',verifiedAt:'2026-09-01'}]},codexModuleAnalyses:{snapshot_screening:{priority_shops:[{shop_id:'s'}]}},research:{shops:[{objectType:'shop',objectId:'s',sourceId:'123',market:'US',idempotencyKey:'older',capturedAt:'2026-09-01',products:[{title:'real'}],videos:[{title:'must not enter'}],exports:{products:{status:'completed',sourceType:'zhenghe_shop_xlsx_official_export',file:'/tmp/real.xlsx',rowCount:1},videos:{status:'failed',error:'export.status-2'}}}]}};
 const before=JSON.stringify(m),r=availableDetailAnalysis(m);
 assert.equal(r.officialDetails.length,1);assert.equal(r.officialDetails[0].historicalBatch,true);
 assert.equal(r.officialDetails[0].moduleStatuses.videos.status,'failed');
 assert.doesNotMatch(JSON.stringify(r),/must not enter/);assert.equal(JSON.stringify(m),before);
 m.research.shops[0].objectId='other';assert.equal(availableDetailAnalysis(m).officialDetails.length,0);
});
