import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('analysis status polling reuses requests until a store revision changes',async()=>{
 const source=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('function currentAnalysisCompleted('),source.indexOf('function requestedCodexAnalysisRequestIndex('));
 let revision='1',reads=0,builds=0;
 const monitor={id:'test',monitoringProvider:'fastmoss',monitoredShopIds:[],fastmossTwoStage:{stageOne:{hasHistory:true}}};
 const index=new Function('productMonitorRevision','listProductMonitors','verifiedZhengheDiscoveryReady','text','buildCodexMonitoringAnalysisRequest','validateCodexMonitoringAnalysis','CODEX_MONITORING_STAGE_MODULES',code+';return codexAnalysisRequestIndex;')(
 ()=>revision,()=>{reads++;return [monitor];},()=>true,String,()=>{builds++;return {input:{analysisPhase:'test'},inputFingerprint:revision};},()=>({status:'awaiting_ai'}),{snapshot_screening:'snapshot_screening'});
 const first=index();assert.equal(reads,1);assert.equal(builds,2);
 for(let i=0;i<20;i++)assert.strictEqual(index(),first);
 assert.equal(reads,1);assert.equal(builds,2);
 revision='2';assert.notStrictEqual(index(),first);assert.equal(reads,2);assert.equal(builds,4);
 assert.ok(index().every(item=>item.inputFingerprint==='2'));
});
