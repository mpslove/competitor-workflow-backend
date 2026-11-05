import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOperatorReportPresentation} from '../automation/operator-report-presentation.mjs';
test('generic market cards retain complete text independently of legacy short previews',()=>{
 const full='当前样本已有本地需求证据，但不足以验证目标结构。'.repeat(12)+'必须保留这个结尾。';
 const raw='## 2｜市场表现\n\n'+full;
 const p=buildOperatorReportPresentation({analysis:{module:'priority_detail_synthesis',raw_report:raw},displayEligible:true});
 assert.equal(p.sections[0].cards[0].fullConclusion,full);assert.equal(raw,'## 2｜市场表现\n\n'+full);
});
test('summary preserves a long conclusion rather than copying its truncated card preview',()=>{
 const full='已有相关销售，但缺少同规格验证。'.repeat(12)+'最终限制不能丢失。';
 const p=buildOperatorReportPresentation({analysis:{module:'snapshot_screening',raw_report:'## 1｜市场状态＋当前决策\n\n结论：'+full},displayEligible:true});
 assert.equal(p.summary.completeConclusion,full);
});
