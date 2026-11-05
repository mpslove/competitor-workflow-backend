import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCodexMonitoringAnalysisRequest} from '../automation/codex-monitoring-analysis.mjs';
test('synthesis provides summary-first contract and bounded source navigation',()=>{
 const monitor={id:'archive',market:'US',product:{name:'Bracelet'},monitoredProductIds:['p'],monitoredShopIds:['shop'],candidateProducts:[{id:'p',title:'Beads',market:'US'}],candidateShops:[{id:'shop',name:'Store',market:'US'}]};
 const req=buildCodexMonitoringAnalysisRequest(monitor,'priority_detail_synthesis');
 assert.equal(req.promptVersion,'3.0');
 for(const term of ['综合摘要','关键判断','重要发现','先做什么','国家市场对比','竞品店变化','真实评论文本','趋势待验证','具体做法','证据附录'])assert.ok(req.prompt.includes(term),term);
 assert.ok(req.input.navigationSources.some(r=>r.href==='#report-source/product/archive'));
 assert.ok(req.input.navigationSources.some(r=>r.href==='#report-source/competitor/p'));
 assert.ok(req.input.navigationSources.some(r=>r.href==='#report-source/content/p'));
 assert.ok(req.input.navigationSources.every(r=>r.href.startsWith('#report-source/')));
 const screening=buildCodexMonitoringAnalysisRequest(monitor,'snapshot_screening');
 assert.equal(screening.promptVersion,'3.7');assert.equal(screening.input.navigationSources,undefined);
});
