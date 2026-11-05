import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {getCodexMonitoringPrompt} from '../automation/codex-monitoring-analysis.mjs';

const contracts=[
  {module:'snapshot_screening',version:'3.7',chapters:8,file:'monitoring-snapshot-screening',previous:'3.4',oldHash:'bcad2819a749ab08e10ec01628b8bd667eb03e8582707413baf1a08ffea0a4aa',action:'| 优先级 | 类型 | 对象ID | 做什么 | 具体做法 | 为什么 | 完成标准 | 来源 |'},
  {module:'priority_detail_synthesis',version:'3.0',chapters:9,file:'priority-detail-synthesis',previous:'2.7',oldHash:'3642950ef0eaaa50f1f5309e4191be33604d1549325d051d81f6f3da5fc06bc2',action:'| 优先级 | 关联对象 | 类型 | 对象ID | 具体动作 | 具体做法 | 依据／来源 | 完成标准 |'},
  {module:'competitor_monitoring',version:'1.8',chapters:6,file:'competitor-monitoring',previous:'1.6',oldHash:'f43d5405d574831541abb1c24b75d5b06a8a223980a8e18f732ccce24929bd20',action:'| 优先级 | 动作 | 具体做法 | 类型 | 对象ID或国家 | 依据 | 完成标准 | 证据 |'},
  {module:'competitor_shop_monitoring',version:'1.6',chapters:5,file:'competitor-shop-monitoring',previous:'1.4',oldHash:'15a98f115cfcd6c9df244bc47a0bddbb3eff9235d401d997dd5afbfd36f70b15',action:'| 优先级 | 店铺ID | 动作 | 具体做法 | 依据 | 完成标准 | 类型 | 对象ID | 证据 |'},
];
const sha=value=>createHash('sha256').update(value.trimEnd()).digest('hex');

for(const contract of contracts){
  test(`${contract.module} uses short cards, bounded actionable instructions and evidence appendix`,()=>{
    const current=getCodexMonitoringPrompt(contract.module),prompt=current.prompt.split('## 工作台简报字段契约')[1].split('## 最终验收')[0];
    assert.equal(current.promptVersion,contract.version);
    assert.equal([...prompt.matchAll(/^## \d+｜/gm)].length,contract.chapters);
    assert.match(prompt,/短标题≤18字/);
    assert.match(prompt,/≤60字/);assert.match(prompt,/≤80字/);assert.match(prompt,/≤24字/);
    assert.ok(prompt.includes(contract.action));
    assert.match(prompt,/一(?:项)?事实只(?:在一张卡片完整)?出现一次|一事实只在一张卡片完整出现一次/);
    assert.match(prompt,/真实名称|名称、ID/);assert.match(prompt,/不得截断|不可截断|保持完整/);
    assert.match(prompt,/证据附录/);assert.match(prompt,/不凑|不足不凑数/);
    assert.match(prompt,/具体做法/);assert.match(current.outputContract.instruction,/固定中文字段/);
    assert.match(prompt,/缺失不是0/);assert.match(prompt,/不是7D/);
    assert.match(prompt,/SKU|规格/);assert.match(prompt,/币种/);
    assert.match(prompt,/不(?:编造|宣称).*已完成|不.*阶段.*完成/);
    assert.ok(prompt.length<5000,`brief contract is compact: ${prompt.length}`);assert.ok(current.prompt.includes('<business_spec>'));
  });
  test(`${contract.module} preserves the prior prompt file and hashes the current source`,async()=>{
    const previous=await readFile(new URL(`../automation/prompts/${contract.file}.v${contract.previous}.md`,import.meta.url),'utf8');
    assert.equal(sha(previous),contract.oldHash);
    const current=getCodexMonitoringPrompt(contract.module);
    assert.equal(sha(current.prompt),current.promptHash);
    assert.notEqual(current.promptHash,contract.oldHash);
  });
}

test('screening cards keep real source reading and manually selected detail targets',()=>{
  const {prompt}=getCodexMonitoringPrompt('snapshot_screening');
  assert.match(prompt,/先实际读取上传的原图与原始表/);
  assert.match(prompt,/摘要和索引不是原表的替代/);
  assert.match(prompt,/采集清单只含人工已选对象/);
  assert.match(prompt,/详情仍须人工勾选/);
  assert.ok(prompt.includes('| 店铺ID | 店铺 | 市场 | 优先级 | 短标题 | 已有发现 | 为什么重点 | 验证问题 | 必要详情 | 关联商品ID | 来源 |'));
});

test('synthesis keeps complete original files, real comments and content evidence',()=>{
  const {prompt}=getCodexMonitoringPrompt('priority_detail_synthesis');
  for(const rule of ['不能替代完整明细','不因摘要截断忽略原文件','只有真实评论文本','不声称看过视频','不能把视频ID当商品ID','navigationSources'])assert.ok(prompt.includes(rule),rule);
});

test('daily briefs do not request collection or fabricate actions from snapshot clues',()=>{
  const daily=getCodexMonitoringPrompt('competitor_monitoring').prompt;
  assert.match(daily,/不重新采集/);assert.match(daily,/至少3个可比报价/);
  assert.match(daily,/缺少逐条达人\/视频跨期明细就不生成其异动排行/);
  const shop=getCodexMonitoringPrompt('competitor_shop_monitoring').prompt;
  for(const rule of ['不是大店排名','汇总快照只能提供动作线索','报价字段待核实','没有动作不编补价格','无异动不要求定时重采/分析'])assert.ok(shop.includes(rule),rule);
});
