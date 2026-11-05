import {bundle} from './helpers/report-bundle.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DurableAnalysisTargets,requiresHumanAction} from '../automation/durable-analysis-targets.mjs';
import {buildCodexMonitoringAnalysisRequest,validateCodexMonitoringAnalysis} from '../automation/codex-monitoring-analysis.mjs';

test('explicit analysis requests survive restart and completion removes only its target',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'analysis-targets-'));
  try{
    const file=path.join(directory,'targets.json');
    const first=new DurableAnalysisTargets(file);first.add('a:snapshot_screening');first.add('b:priority_detail_synthesis');
    const resumed=new DurableAnalysisTargets(file);assert.equal(resumed.size,2);
    resumed.delete('a:snapshot_screening');
    assert.deepEqual([...new DurableAnalysisTargets(file)],['b:priority_detail_synthesis']);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('second-stage Markdown is preserved while wrong archive identity is rejected',()=>{
  const monitor={id:'report-test',market:'MY',product:{name:'Brush'}};
  const request=buildCodexMonitoringAnalysisRequest(monitor,'priority_detail_synthesis');
  assert.doesNotMatch(request.prompt,/只返回一个合法 JSON/);
  const report={...request,schemaVersion:'codex-monitoring-analysis.v1',author:'chatgpt-web',status:'completed',generatedAt:new Date().toISOString(),raw_report:bundle('## 综合结论\n本次详情显示一个值得研究的商品。')};
  const result=validateCodexMonitoringAnalysis(monitor,request.module,report);
  assert.equal(result.status,'completed',result.errors.join(';'));
  assert.equal(result.analysis.raw_report,report.raw_report);
  assert.equal(validateCodexMonitoringAnalysis(monitor,request.module,{...report,monitorId:'wrong'}).status,'invalidated');
});

test('human-action pause persists across restarts until explicit resume',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'analysis-pause-'));
  try{
    const file=path.join(dir,'queue.json'),first=new DurableAnalysisTargets(file);
    first.add('a:snapshot_screening');first.block('a:snapshot_screening','验证码');first.retry('a:snapshot_screening',1);
    const restarted=new DurableAnalysisTargets(file);
    assert.equal(restarted.blocked['a:snapshot_screening'].message,'验证码');
    assert.equal([...restarted].filter(key=>!restarted.blocked[key]).length,0);
    restarted.resume('a:snapshot_screening');
    assert.equal(Object.keys(new DurableAnalysisTargets(file).blocked).length,0);
    restarted.delete('a:snapshot_screening');assert.equal(new DurableAnalysisTargets(file).size,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('auth and quota require human action, ordinary timeouts do not',()=>{
  for(const message of ['请登录','验证码','套餐额度不足','quota exceeded','access denied'])assert.equal(requiresHumanAction({message}),true);
  assert.equal(requiresHumanAction({message:'navigation timeout'}),false);
});

test('identity lookup requires manual detail request; paused work cannot be forced by timer',async()=>{
  const source=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/shopIdentityTargets.add\(indexed.monitorId\)/);
  assert.match(source,/!webGptBusinessAnalysisTargets.blocked\[webGptBusinessAnalysisTargetKey/);
  assert.doesNotMatch(source,/await drainShopIdentityTargets\(\)/);
  assert.match(source,/await resolvePriorityShopSources\(id,\[\.\.\.new Set\(selected\)\]\)/);
  assert.match(source,/shopIdentityTargets.blocked\[id\]/);
});

test('interrupted browser work waits for delivered data and refuses ambiguous resend',async()=>{
  const runner=await readFile(new URL('../automation/chatgpt-web-worker-task-runner.mjs',import.meta.url),'utf8');
  assert.match(runner,/previous.analysisInputSent&&!deliveredAlready\)throw new Error/);
  assert.match(runner,/if\(deliveredAlready\)reply=await waitForCompletedResponse/);
  const service=await readFile(new URL('../automation/chatgpt-web-business-analysis.mjs',import.meta.url),'utf8');
  assert.ok(service.indexOf('if(existing?.response)')<service.indexOf('const runner=path.join'));
  assert.match(service,/if\(existing\?\.response\)[\s\S]*?return existing;/);
});
