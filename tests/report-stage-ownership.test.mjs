import {bundle} from './helpers/report-bundle.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCodexMonitoringAnalysisRequest,getCodexMonitoringPrompt} from '../automation/codex-monitoring-analysis.mjs';
import {applyCodexMonitoringAnalysisToMonitor} from '../automation/codex-monitoring-analysis-persistence.mjs';
const make=(monitor,module)=>({...buildCodexMonitoringAnalysisRequest(monitor,module),schemaVersion:'codex-monitoring-analysis.v1',author:'chatgpt-web',status:'completed',projectionVersion:1,generatedAt:'2026-09-09T08:00:00Z',raw_report:bundle('## 1｜综合判断\n仅有当前样本，继续核对规格。')});
test('stage backfill preserves the other saved report and its receipt',()=>{
 let monitor={id:'ownership',market:'US',product:{name:'Bracelet'}};
 for(const module of ['snapshot_screening','priority_detail_synthesis','snapshot_screening']){
  const before=structuredClone(monitor),other=module==='snapshot_screening'?'priority_detail_synthesis':'snapshot_screening';
  monitor=applyCodexMonitoringAnalysisToMonitor(monitor,module,make(monitor,module));
  assert.deepEqual(monitor.codexModuleAnalyses?.[other],before.codexModuleAnalyses?.[other]);
  assert.deepEqual(monitor.codexModuleAnalysisInputs?.[other],before.codexModuleAnalysisInputs?.[other]);
  assert.equal(monitor.codexModuleAnalyses[module].module,module);
 }
 assert.match(getCodexMonitoringPrompt('snapshot_screening').outputContract.instruction,/不跨模块回填/);
 assert.match(getCodexMonitoringPrompt('priority_detail_synthesis').outputContract.instruction,/不跨模块回填/);
});
test('backend refuses a synthesis report submitted into screening',()=>{
 const monitor={id:'ownership',market:'US',product:{name:'Bracelet'}};
 assert.throws(()=>applyCodexMonitoringAnalysisToMonitor(monitor,'snapshot_screening',make(monitor,'priority_detail_synthesis')),/module 与目标模块不一致/);
 assert.equal(monitor.codexModuleAnalyses,undefined);
});
