import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
test('completed and queued start requests do not recover data, reset failures or dispatch twice',async()=>{
 const source=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
 const start=source.indexOf('  if(request.method==="POST"&&url.pathname==="/api/chatgpt-web-business-analysis/run")');
 const end=source.indexOf('  const codexProductAnalysisMatch',start);
 const counts={recover:0,resume:0,start:0};
 const c={request:{method:'POST'},url:{pathname:'/api/chatgpt-web-business-analysis/run'},response:{},body:async()=>({monitorId:'m',module:'priority_detail_synthesis'}),text:x=>String(x||''),ACTIVE_ANALYSIS_MODULES:new Set(['priority_detail_synthesis']),readProductMonitor:()=>({codexModuleAnalyses:{}}),validateCodexMonitoringAnalysis:()=>({status:'completed'}),webGptBusinessAnalysisTargetKey:(id,mod)=>id+':'+mod,webGptBusinessAnalysisTargets:{has:()=>true,blocked:{},resume:()=>counts.resume++},recoverStoredPriorityDetails:async()=>counts.recover++,startWebGptBusinessAnalysisWorker:()=>counts.start++,webGptBusinessAnalysisRunning:true,json:(_,status,result)=>({status,...result})};
 c.currentAnalysisCompleted=()=>c.validateCodexMonitoringAnalysis().status==='completed';
 vm.createContext(c);vm.runInContext('async function handle(){'+source.slice(start,end)+'}',c);
 for(let i=0;i<3;i++)assert.equal((await c.handle()).alreadyCompleted,true);
 c.validateCodexMonitoringAnalysis=()=>({status:'invalidated'});
 for(let i=0;i<3;i++)assert.equal((await c.handle()).alreadyQueued,true);
 assert.deepEqual(counts,{recover:0,resume:0,start:0});
});
test('valid historical analysis cannot short-circuit a new input version',async()=>{
 const source=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
 const c={buildCodexMonitoringAnalysisRequest:()=>({inputFingerprint:'new'}),validateCodexMonitoringAnalysis:()=>({status:'completed'})};
 vm.createContext(c);vm.runInContext(source.slice(source.indexOf('function currentAnalysisCompleted('),source.indexOf('function codexAnalysisRequestIndex()')),c);
 assert.equal(c.currentAnalysisCompleted({codexModuleAnalyses:{m:{inputFingerprint:'old'}}},'m'),false);
 assert.equal(c.currentAnalysisCompleted({codexModuleAnalyses:{m:{inputFingerprint:'new'}}},'m'),true);
});
