import test from 'node:test';
import assert from 'node:assert/strict';
import {reportEvidenceLinkage} from '../automation/report-evidence-linkage.mjs';
import {requiresAnalysisReview} from '../automation/durable-analysis-targets.mjs';
import {buildReportRepair,reportRepairTaskId} from '../automation/chatgpt-web-business-analysis.mjs';
test('repair preserves source identity and requires full analysis with exact evidence',()=>{
 const a=buildReportRepair('original reply','missing reference'),b=buildReportRepair('original reply','other error');
 assert.equal(a.sourceHash,b.sourceHash);
 assert.notEqual(a.sourceHash,buildReportRepair('changed reply','missing reference').sourceHash);
 assert.match(a.instructions,/同.*|本次附件/);
 assert.match(a.instructions,/完整分析深度/);
 assert.match(a.instructions,/禁止.*编造证据/);
 assert.match(a.instructions,/missing reference/);
 const id=reportRepairTaskId('webgpt_abcdef',a.sourceHash);
 assert.match(id,/^webgpt_[a-f\d]+$/i);
 assert.equal(id,reportRepairTaskId('webgpt_abcdef',a.sourceHash));
 assert.notEqual(id,reportRepairTaskId('webgpt_abcdef',b.sourceHash+'changed'));
});
test('archive context is accepted only from verified nonempty user input',()=>{
 const parts={bundled:true,full:'当前为验证阶段，不执行经营操作。',brief:'archive.notes archive.productStatus'};
 const index=Object.fromEntries(['archive.notes','archive.productStatus'].map(ref=>[ref,{ref,sourceType:'user_archive_input',value:'流程验证'}]));
 assert.deepEqual(reportEvidenceLinkage(parts,index).errors,[]);
 for(const patch of [{value:''},{sourceType:'generated'},{ref:'wrong'}]){
  assert.equal(reportEvidenceLinkage(parts,{'archive.notes':{...index['archive.notes'],...patch}}).errors.length,1);
 }
});
test('market evidence still requires a full-report reference',()=>{
 const p={bundled:true,full:'研究',brief:'products.sales'};
 assert.equal(reportEvidenceLinkage(p,{'products.sales':{value:100}}).errors.length,1);
 assert.equal(reportEvidenceLinkage({...p,full:'products.sales'},{'products.sales':{value:100}}).errors.length,0);
});
test('deterministic rejected results pause while transient failures can retry',()=>{
 assert.equal(requiresAnalysisReview({code:'invalid_codex_monitoring_analysis'}),true);
 assert.equal(requiresAnalysisReview({code:'ETIMEDOUT'}),false);
});
