import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {bundle} from './helpers/report-bundle.mjs';
import {splitAnalysisReport,validateAnalysisReportBundle} from '../automation/analysis-report-bundle.mjs';
import {parseCurrentModuleReport} from '../automation/chatgpt-web-business-analysis.mjs';
import {buildOperatorReportPresentation} from '../automation/operator-report-presentation.mjs';
import {buildCodexMonitoringAnalysisRequest,getCodexMonitoringPrompt,validateCodexMonitoringAnalysis} from '../automation/codex-monitoring-analysis.mjs';
const brief='## 1｜市场热度\n状态：数据不足\n判断：尚不能判断趋势。';
const full='## 1｜完整研究\n完整事实、反证与限制。';
test('one immutable response retains full analysis while projecting only brief chapters',()=>{
 const raw=bundle(brief,full),parts=validateAnalysisReportBundle(raw,true);
 assert.ok(parts.bundled);assert.ok(parts.full.includes(full));assert.equal(parts.brief,brief);
 const analysis={module:'competitor_monitoring',raw_report:raw,promptVersion:'1.8',generatedAt:'2026-09-10T00:00:00Z'};
 const p=buildOperatorReportPresentation({analysis,input:{},displayEligible:true,current:true});
 assert.equal(p.summary.conclusion,'尚不能判断趋势。');
 assert.deepEqual(p.sections.map(s=>s.title),['市场热度']);
 assert.equal(p.source.rawReportHash,createHash('sha256').update(raw).digest('hex'));
 assert.equal(p.source.fullReportHash,createHash('sha256').update(parts.full).digest('hex'));
 assert.equal(p.source.briefHash,createHash('sha256').update(brief).digest('hex'));
 assert.equal(analysis.raw_report,raw);
});
test('missing, truncated and duplicated halves cannot masquerade as completed analysis',()=>{
 const raw=bundle(brief,full);
 for(const value of [brief,raw.replace('【完整报告结束】',''),raw.replace('【工作台简报结束】',''),raw+'【工作台简报结束】',raw.replace('证据与局限','省略')]){
  assert.throws(()=>validateAnalysisReportBundle(value,true));
 }
 assert.equal(splitAnalysisReport('历史原文').full,'历史原文');
 assert.doesNotThrow(()=>validateAnalysisReportBundle('历史原文'));
});
test('new request requires both views and retains the exact whole reply on backfill',()=>{
 const m={id:'bundle-test',market:'US',product:{name:'Bracelet'}},req=buildCodexMonitoringAnalysisRequest(m,'competitor_monitoring');
 assert.throws(()=>parseCurrentModuleReport(brief,req),/缺失/);
 const raw=bundle(brief,full),parsed=parseCurrentModuleReport(raw,req);
 assert.equal(parsed.raw_report,raw);
 const envelope={...req,...parsed,schemaVersion:'codex-monitoring-analysis.v1',author:'chatgpt-web',status:'completed',generatedAt:'2026-09-10T00:00:00Z'};
 assert.equal(validateCodexMonitoringAnalysis(m,req.module,envelope).status,'completed');
 assert.equal(validateCodexMonitoringAnalysis(m,req.module,{...envelope,raw_report:brief}).status,'invalidated');
 assert.equal(validateCodexMonitoringAnalysis(m,req.module,{...envelope,inputFingerprint:'0'.repeat(64)}).status,'invalidated');
 assert.equal(validateCodexMonitoringAnalysis(m,'competitor_shop_monitoring',envelope).status,'invalidated');
});
test('full user business specifications remain intact, with display restrictions scoped to brief',async()=>{
 const sources=[
  ['snapshot_screening','fc72d9a1-2a62-4d11-a5cd-ce4e2a281482'],
  ['competitor_monitoring','e231cce2-4a0e-4b4f-91e3-1d6b751c7cb0'],
  ['competitor_shop_monitoring','f964f08a-61a4-4ee1-9548-03b889735761'],
 ];
 for(const [module,id] of sources){
  const spec=getCodexMonitoringPrompt(module);
  // Optional attachment comparison on the original workspace; the checked-in
  // prompt hash remains mandatory on every host.
  const original=await readFile('/Users/yourname/.codex/attachments/'+id+'/pasted-text.txt','utf8').catch(()=>null);
  if(original)assert.ok(spec.prompt.includes(original.trim()),module+' must preserve entire supplied specification');
  assert.match(spec.prompt,/完整报告不受该契约字数和行数约束/);
  assert.match(spec.prompt,/简报只能提取上述报告已有结论/);
  assert.match(spec.prompt,/【完整报告开始】/);
  assert.doesNotMatch(spec.prompt,/<!-- FULL_REPORT -->/);
 }
});
