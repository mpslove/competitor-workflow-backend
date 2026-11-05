import test from 'node:test';
import assert from 'node:assert/strict';
import {getCodexMonitoringPrompt} from '../automation/codex-monitoring-analysis.mjs';
import {buildOperatorReportPresentation} from '../automation/operator-report-presentation.mjs';

// These fixtures use the current prompt's exact field names, rather than a
// second hand-written JSON contract that could silently diverge from the AI.
const input={
  monitorId:'m1',archive:{targetMarket:'US',product:{name:'Our bracelet'}},
  competitorProducts:[{productId:'p1',identity:{title:'Known bracelet',market:'US',shopId:'s1'},current:{market:'US',snapshotPeriod:'current_total',priceValue:12,comparisonCurrency:'USD',totalSales:20,relatedVideos:12}}],
  competitorShops:[{shopId:'s1',identity:{name:'Known shop',market:'US'},current:{market:'US',snapshotPeriod:'current_total',sales:120,productCount:8,relatedVideos:14}}],
  evidenceIndex:Object.fromEntries([
    'competitor.p1.previous.priceValue','competitor.p1.current.priceValue',
    'competitor.p1.previous.relatedVideos','competitor.p1.current.relatedVideos',
    'shop.s1.previous.relatedVideos','shop.s1.current.relatedVideos',
  ].map(ref=>[ref,{ref}])),
};
const header=columns=>`| ${columns.join(' | ')} |`;
const table=(module,columns,rows=[])=>{
  assert.ok(getCodexMonitoringPrompt(module).prompt.includes(header(columns)),`Current ${module} prompt must declare this exact table`);
  return [columns,columns.map(()=> '---'),...rows].map(header).join('\n');
};
function project(module,raw){
  const prompt=getCodexMonitoringPrompt(module);
  const analysis={module,promptId:prompt.promptId,promptVersion:prompt.promptVersion,promptHash:prompt.promptHash,generatedAt:'2026-09-09T05:00:00.000Z',raw_report:raw};
  const before=JSON.stringify({analysis,input});
  const result=buildOperatorReportPresentation({analysis,input,displayEligible:true,current:true,promptCurrent:true});
  assert.equal(JSON.stringify({analysis,input}),before,'Projection must not mutate the original report or input');
  return result;
}
const cards=p=>p.sections.flatMap(section=>section.cards);
const find=(p,title)=>{const card=cards(p).find(item=>item.title===title);assert.ok(card,`Expected projected card: ${title}`);return card;};

test('snapshot 3.6 summary reads market status/current decision and preserves the immediate next step',()=>{
  const module='snapshot_screening';assert.equal(getCodexMonitoringPrompt(module).promptVersion,'3.7');
  const p=project(module,'## 1｜市场状态＋当前决策\n\n市场状态：海外已验证，本地待验证\n结论：先核实本地可比规格，再判断价格。\n当前决策：测试准备\n先做什么：确认销售规格\n\n## 5｜跨国领先市场\n\n'+table(module,['国家','短标题','参考价值','核心数据','已核实规格','已核实风格','关联商品ID','结论','借鉴点','限制','来源'],[['US','海外参照','待评估','同类商品有销售记录','待确认','待确认','p1','作为规格研究参照','核对套装件数','不是本地验证','competitor.p1.current.priceValue']]));
  assert.equal(p.summary.status,'海外已验证，本地待验证');
  assert.equal(p.summary.title,'测试准备');
  assert.equal(p.summary.conclusion,'先核实本地可比规格，再判断价格。');
  assert.match(p.summary.details,/先做什么：确认销售规格/);
  const market=find(p,'海外参照');
  assert.equal(market.type,'market');assert.equal(market.evidence,'同类商品有销售记录');
  assert.equal(market.conclusion,'作为规格研究参照');
  assert.match(market.details,/借鉴点：核对套装件数/);assert.match(market.details,/限制：不是本地验证/);
  assert.ok(market.sources.some(source=>source.kind==='market'&&source.id==='US'));
});

for(const module of ['snapshot_screening','priority_detail_synthesis']){
  test(`${module} fixed finding table preserves risk/opportunity type and literal evidence`,()=>{
    const section=module==='snapshot_screening'?'6｜当前机会＆风险':'7｜异常与机会发现';
    const first=module==='snapshot_screening'?'1｜市场状态＋当前决策':'1｜综合摘要';
    const p=project(module,`## ${first}\n\n结论：先核验决定当前经营的必要条件。\n\n## ${section}\n\n`+table(module,['类型','短标题','结论','证据','核验点','来源'],[
      ['风险','规格待确认','现在不能比较高低价','相同件数证据未取得','核对SKU件数','competitor.p1.current.priceValue'],
      ['机会','内容研究线索','值得核对关联内容','视频关联数发生变化','识别变化涉及的内容','competitor.p1.current.relatedVideos'],
    ]));
    assert.equal(find(p,'规格待确认').type,'risk');assert.equal(find(p,'内容研究线索').type,'opportunity');
    assert.equal(find(p,'规格待确认').evidence,'相同件数证据未取得');
    assert.equal(find(p,'内容研究线索').evidence,'视频关联数发生变化');
    assert.equal(find(p,'规格待确认').action,'核对SKU件数');
    assert.match(find(p,'规格待确认').details,/来源：competitor\.p1\.current\.priceValue/);
  });
}

test('synthesis 2.9 action destinations keep own product, shop and content identities separate',()=>{
  const module='priority_detail_synthesis';assert.equal(getCodexMonitoringPrompt(module).promptVersion,'3.0');
  const p=project(module,'## 8｜运营建议\n\n'+table(module,['优先级','关联对象','类型','对象ID','具体动作','具体做法','依据／来源','完成标准'],[
    ['P1','Our bracelet','product','m1','补齐自家规格','填写真实销售件数','当前件数未明确','档案有明确件数'],
    ['P1','Known shop','shop','s1','核对店铺内容','查看关联变化对应的商品','shop.s1.current.relatedVideos','形成关联商品清单'],
    ['P1','Known bracelet','content','p1','核查关联视频','比较该商品前后关联内容','competitor.p1.current.relatedVideos','识别实际变化视频'],
  ]));
  const own=find(p,'补齐自家规格'),shop=find(p,'核对店铺内容'),content=find(p,'核查关联视频');
  assert.equal(own.type,'action');assert.equal(own.sources[0]?.kind,'product');assert.equal(own.sources[0]?.id,'m1');
  assert.equal(own.action,'填写真实销售件数');assert.equal(own.evidence,'当前件数未明确');assert.equal(own.completion,'档案有明确件数');
  assert.match(own.details,/关联对象：Our bracelet/);assert.match(own.details,/类型：product\n对象ID：m1/);
  assert.equal(shop.sources[0]?.kind,'shop');assert.equal(shop.sources[0]?.id,'s1');
  assert.equal(content.sources[0]?.kind,'content','Primary CTA must open the requested content, not the competitor panel');
  assert.equal(content.sources[0]?.id,'p1');assert.equal(content.sources[0]?.label,'Known bracelet');
  assert.match(content.details,/依据／来源：competitor\.p1\.current\.relatedVideos/);
});

test('daily 1.7 fixed tables retain short labels, per-country evidence and complete action fields',()=>{
  const module='competitor_monitoring';assert.equal(getCodexMonitoringPrompt(module).promptVersion,'1.8');
  const p=project(module,[
    '## 1｜市场热度\n\n状态：数据不足\n判断：趋势暂待验证。\n证据：仅有累计快照。',
    '## 2｜谁在变化\n\n'+table(module,['类型','对象ID','名称','短标题','事实','判断','建议','证据'],[['商品','p1','Known bracelet','报价待核对','报价字段有变化','规格待确认','核实同一SKU','competitor.p1.previous.priceValue;competitor.p1.current.priceValue']]),
    '## 4｜跨国异动\n\n'+table(module,['国家','短标题','销量变化','视频关联变化','达人关联变化','判断','证据'],[['US','内容关联有变化','不可比','+2','未取得','需核实具体内容','competitor.p1.current.relatedVideos']]),
    '## 5｜今日行动\n\n'+table(module,['优先级','动作','具体做法','类型','对象ID或国家','依据','完成标准','证据'],[['P1','核查商品报价','比较同SKU价格条件','product','p1','报价字段变化','明确可比报价','competitor.p1.previous.priceValue;competitor.p1.current.priceValue']]),
  ].join('\n\n'));
  assert.equal(find(p,'报价待核对').evidence,'报价字段有变化');
  assert.match(find(p,'报价待核对').details,/证据：competitor\.p1\.previous\.priceValue;competitor\.p1\.current\.priceValue/);
  const nation=find(p,'内容关联有变化');assert.equal(nation.type,'market');assert.equal(nation.evidence,'competitor.p1.current.relatedVideos');
  assert.deepEqual(nation.metrics.map(metric=>[metric.label,metric.value]),[['销量变化','不可比'],['视频关联变化','+2'],['达人关联变化','未取得']]);
  const action=find(p,'核查商品报价');assert.equal(action.action,'比较同SKU价格条件');assert.equal(action.evidence,'报价字段变化');assert.equal(action.completion,'明确可比报价');
  assert.equal(action.sources[0]?.id,'p1');
});

test('shop 1.5 fixed tables preserve short titles, action reason and object-bound evidence',()=>{
  const module='competitor_shop_monitoring';assert.equal(getCodexMonitoringPrompt(module).promptVersion,'1.6');
  const p=project(module,[
    '## 1｜店铺动作摘要\n\n状态：发现动作线索\n判断：核查内容关联对应的实际变化。',
    '## 2｜哪家店在行动\n\n'+table(module,['店铺ID','店铺','市场','短标题','动作类型','事实','判断','建议','证据'],[['s1','Known shop','US','内容变化线索','内容','视频关联12→14','新发布尚未确认','核对相关内容','shop.s1.previous.relatedVideos;shop.s1.current.relatedVideos']]),
    '## 3｜商品与店铺联动\n\n'+table(module,['店铺ID','商品ID','短标题','商品变化','店铺变化','判断','证据'],[['s1','p1','关联同向','商品视频关联+1','店铺视频关联+2','同期变化不能归因','shop.s1.current.relatedVideos;competitor.p1.current.relatedVideos']]),
    '## 4｜运营行动\n\n'+table(module,['优先级','店铺ID','动作','具体做法','依据','完成标准','类型','对象ID','证据'],[['P1','s1','核查关联内容','打开该商品核对变化视频','内容关联出现变化','明确具体变化对象','content','p1','shop.s1.current.relatedVideos;competitor.p1.current.relatedVideos']]),
    '## 5｜详细解释\n\n前后值为同口径累计快照。',
  ].join('\n\n'));
  const shop=find(p,'内容变化线索'),joint=find(p,'关联同向'),action=find(p,'核查关联内容');
  assert.equal(shop.type,'shop');assert.equal(shop.evidence,'视频关联12→14');
  assert.match(shop.details,/动作类型：内容/);assert.match(shop.details,/证据：shop\.s1\.previous\.relatedVideos;shop\.s1\.current\.relatedVideos/);
  assert.equal(joint.evidence,'商品视频关联+1');assert.match(joint.details,/店铺变化：店铺视频关联\+2/);
  assert.equal(action.action,'打开该商品核对变化视频');assert.equal(action.evidence,'内容关联出现变化');assert.equal(action.completion,'明确具体变化对象');
  assert.equal(action.sources[0]?.kind,'content');assert.equal(action.sources[0]?.id,'p1');
  assert.match(action.details,/证据：shop\.s1\.current\.relatedVideos;competitor\.p1\.current\.relatedVideos/);
});
