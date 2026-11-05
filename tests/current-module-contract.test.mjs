import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {getCodexMonitoringPrompt,buildCodexMonitoringAnalysisInput} from '../automation/codex-monitoring-analysis.mjs';
import {parseCurrentModuleReport} from '../automation/chatgpt-web-business-analysis.mjs';
test('current modules use Markdown without legacy JSON or count contracts',()=>{
 for(const module of ['snapshot_screening','priority_detail_synthesis','competitor_monitoring','competitor_shop_monitoring']){
  const spec=getCodexMonitoringPrompt(module);
  assert.doesNotMatch(spec.outputContract.instruction,/最终 JSON|最多 5|必须完整包含/);
  assert.equal(spec.outputContract.finalBlocks,undefined);
  assert.throws(()=>parseCurrentModuleReport('{"competitor_monitoring":{}}',{module}),/旧 JSON/);
 }
 const prompt=getCodexMonitoringPrompt('competitor_monitoring');
 assert.equal(prompt.promptVersion,'1.8');assert.match(prompt.prompt,/原文示例中的国家、商品、店铺、价格、销量等不是本轮事实/);
});
test('synthesis includes available discovery facts and rejects unbound detail inputs',()=>{
 const input=buildCodexMonitoringAnalysisInput({id:'test',product:{name:'Product'},fastmossTwoStage:{stageTwo:{analysisInput:{officialDetails:[{shopId:'s',moduleStatuses:{products:{status:'completed',file:'/tmp/products.xlsx'}}}]}}}},'priority_detail_synthesis');
 assert.equal(input.stageOneCandidateFacts,null);assert.ok(Array.isArray(input.officialProductFacts));
 assert.equal(input.priorityDetailResearch,null);
});
test('runtime persistence no longer derives comparison modules from screening',async()=>{
 const s=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
 const block=s.slice(s.indexOf('async function persistWebGptBusinessAnalysis'),s.indexOf('async function drainWebGptBusinessAnalyses'));
 assert.doesNotMatch(block,/competitorAlreadyCompleted|const envelope|sanitizeGemini/);
 assert.match(block,/旧联合 JSON 不再派生/);
});
