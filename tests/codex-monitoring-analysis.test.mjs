import {bundle} from './helpers/report-bundle.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CODEX_MONITORING_ANALYSIS_SCHEMA,
  buildCodexMonitoringAnalysisInput,
  buildCodexMonitoringAnalysisRequest,
  codexMonitoringAnalysisState,
  getCodexMonitoringPrompt,
  validateCodexMonitoringAnalysis,
} from "../automation/codex-monitoring-analysis.mjs";
import {
  discoverCodexMonitoringAnalysisDrafts,
  persistCodexMonitoringAnalysis,
  persistCodexMonitoringAnalysisBatch,
} from "../automation/codex-monitoring-analysis-persistence.mjs";
import { refreshProductAnalysis } from "../automation/product-analysis-standard.mjs";

const CURRENT_HASH="a".repeat(64);
const SHOP_HASH="b".repeat(64);

function monitor(){
  return {
    id:"pm_codex_monitoring_test",
    market:"MY",
    scanMarket:"GLOBAL",
    scanPeriod:"recent7",
    productStatus:"monitoring",
    analysisGoals:["竞争变化","价格位置"],
    notes:"仅根据官网导出判断",
    product:{
      name:"双头硅胶面膜刷",
      category:"美妆个护",
      description:"一端涂抹，一端清洁",
      imageUrl:"data:image/png;base64,archive-image",
      plannedPrice:"9.90",
      currency:"MYR",
    },
    sourceMeta:{
      verifiedOfficialProductExport:{
        schemaVersion:"verified-official-product-export.v1",
        status:"verified",
        provider:"zhenghe",
        sourceType:"zhenghe_product_search_workbook",
        collectionMode:"zhenghe_workbook_export",
        fileHash:CURRENT_HASH,
        rowCount:2000,
        productCount:1988,
        collectedAt:"2026-09-02T02:00:00.000Z",
        files:[{fileName:"products.xlsx",fileHash:CURRENT_HASH,rowCount:2000,productCount:1988}],
      },
    },
    monitoredProductIds:["p1"],
    monitoredShopIds:["s1"],
    candidateProducts:[{
      id:"p1",title:"2 in 1 silicone facial brush",market:"马来西亚",shop:"Official Shop",shopId:"s1",
      priceValue:8.9,sales7d:120,gmv7dValue:1068,relatedVideos:12,relatedCreators:4,
    }],
    candidateShops:[{shopId:"s1",name:"Official Shop",market:"马来西亚",shopType:"本土店",logoUrl:"https://example.test/logo.png"}],
    productSnapshots:{
      p1:[
        {productId:"p1",sourceType:"zhenghe_product_detail_snapshot",collectionMode:"zhenghe-product-overview-snapshot",sales7d:999999,capturedAt:"2026-09-01T02:00:00.000Z"},
        {productId:"p1",sourceType:"zhenghe_product_search_workbook",collectionMode:"zhenghe_workbook_export",sourceVersion:"products.xlsx|zhenghe-official-export-v1",sales7d:888888,capturedAt:"2026-08-30T02:00:00.000Z"},
        {productId:"p1",sourceType:"zhenghe_product_search_workbook",collectionMode:"zhenghe_workbook_export",sourceVersion:"2026-08-16|2026-09-01T02:00:00.000Z|zhenghe-monitor-v1",sales7d:777777,capturedAt:"2026-09-01T02:00:00.000Z"},
        {productId:"p1",title:"2 in 1 silicone facial brush",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",sourceVersion:`${CURRENT_HASH}|fastmoss-selected-object-snapshot-v1`,batchId:"batch-current",snapshotPeriod:"recent7",evidence:{snapshotHash:CURRENT_HASH},sales7d:120,gmv7dValue:1068,capturedAt:"2026-09-02T02:00:00.200Z"},
      ],
    },
    shopSnapshots:{
      s1:[
        {shopId:"s1",sourceType:"zhenghe_shop_detail_workbook",collectionMode:"zhenghe-shop-detail-api-pagination",comparisonEligible:false,sales:999999,capturedAt:"2026-09-01T02:00:00.000Z"},
        {shopId:"s1",name:"Official Shop",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",comparisonCurrency:"MYR",snapshotPeriod:"recent7",sales:320,gmvValue:4096,productCount:20,sourceVersion:`${SHOP_HASH}|fastmoss-selected-object-snapshot-v1`,evidence:{snapshotHash:SHOP_HASH},capturedAt:"2026-09-02T02:05:00.000Z"},
      ],
    },
    snapshots:[{id:"snapshot-protected"}],
    events:[{id:"event-protected"}],
    auditLog:[{id:"audit-protected"}],
    jobs:[{id:"job-protected"}],
    collectionTask:{id:"collection-protected"},
    status:"active",
    stage:"monitoring",
    lastCollection:{id:"last-protected"},
    research:{status:"completed"},
  };
}

function baseEnvelope(current,module){
  const request=buildCodexMonitoringAnalysisRequest(current,module);
  return {
    schemaVersion:CODEX_MONITORING_ANALYSIS_SCHEMA,
    status:"completed",
    author:"chatgpt-web",
    module,
    monitorId:current.id,
    promptId:request.promptId,
    promptVersion:request.promptVersion,
    promptHash:request.promptHash,
    inputFingerprint:request.inputFingerprint,
    generatedAt:"2026-09-02T08:00:00.000Z",
    target_product:current.product.name,
    target_market:"马来西亚",
  };
}

function competitorAnalysis(current){
  return {
    ...baseEnvelope(current,"competitor_monitoring"),
    my_price:9.9,
    market_status:{level:"baseline",conclusion:"当前只有首份官方 XLSX 基线，数据不足，暂无法判断市场变化",confidence:"insufficient",evidence:[]},
    competitor_movers:[],
    price_analysis:{conclusion:"可计算当前价格位置，但数据不足以判断价格变化",confidence:"insufficient",evidence:[]},
    content_signal:{status:"baseline",conclusion:"当前只有基线，数据不足以判断内容扩散变化",evidence:[]},
    cross_country_signal:[],
    opportunities:[],
    risks:[],
    data_gaps:["同一竞品缺少两份可比官网 XLSX 批次，当前只能建立基线"],
    actions:[],
  };
}

function shopAnalysis(current){
  return {
    ...baseEnvelope(current,"competitor_shop_monitoring"),
    monitor_status:{is_baseline:true,conclusion:"当前只有首份可比官网店铺 XLSX，数据不足，暂无法判断店铺变化",confidence:"insufficient",evidence:[]},
    market_store_summary:{store_count:1,local_store_count:1,cross_border_store_count:0},
    priority_stores:[],
    growth_signals:[],
    activity_signals:[],
    cross_country_signals:[],
    data_quality_warnings:[],
    data_gaps:["同一店铺缺少两份可比官网 XLSX 批次，当前只能建立基线"],
    actions:[],
  };
}

test("两份用户提示词以独立 ID、版本和固定哈希加载",()=>{
  const competitor=getCodexMonitoringPrompt("competitor_monitoring");
  const shop=getCodexMonitoringPrompt("competitor_shop_monitoring");
  assert.equal(competitor.promptId,"tiktok-shop-competitor-monitoring-ai-analysis");
  assert.equal(competitor.promptVersion,"1.8");
  assert.equal(competitor.sourceHash,"6e2d93dbefee069973ee05d70318ab9f51e7aa6935270cabe36cf9d457c49c12");
  assert.equal(shop.promptId,"tiktok-shop-competitor-shop-monitoring-ai-analysis");
  assert.equal(shop.promptVersion,"1.6");
  assert.equal(shop.sourceHash,"b47d43b3c541066224dd514b37ec638cdf018c6a55034d50809536a4f2c2c268");
  assert.notEqual(competitor.promptHash,shop.promptHash);
  assert.equal(competitor.prompt,competitor.content);
  assert.equal(shop.prompt,shop.content);
  assert.doesNotMatch(competitor.prompt,/系统强制输入与输出约束/);
  assert.doesNotMatch(shop.prompt,/系统强制输入与输出约束/);
});

test("新版两阶段提示词统一联合分析商品与店铺，且重点数量不设固定上限",()=>{
  const screening=getCodexMonitoringPrompt("snapshot_screening"),detail=getCodexMonitoringPrompt("priority_detail_synthesis");
  assert.equal(screening.promptVersion,"3.7");
  assert.equal(detail.promptVersion,"3.0");
  for(const heading of ["市场状态＋当前决策","重点竞品和店铺","重点店铺与详情研究问题","当前机会＆风险","今日行动","证据附录"])assert.ok(screening.content.includes(heading),heading);
  assert.match(screening.content,/不设程序评分、固定名额/);
  assert.match(screening.content,/重点不等于异常/);
  assert.doesNotMatch(screening.prompt,/只返回一个合法 JSON|snake_case|系统强制输入与输出约束/);
  assert.ok(screening.prompt.length>10_000);
  for(const heading of ["综合摘要","市场表现","竞品变化","达人与素材变化","运营建议"])assert.ok(detail.content.includes(heading),heading);
  assert.doesNotMatch(detail.content,/只返回一个合法 JSON|snake_case/);
  const current=monitor(),input=buildCodexMonitoringAnalysisInput(current,"snapshot_screening");
  assert.equal(input.analysisPhase,"snapshot_screening");
  assert.equal(input.competitorProducts.length,1);
  assert.equal(input.competitorShops.length,1);
  assert.equal(input.priorityDetailResearch,null);
  const stageFacts=JSON.stringify(input.stageOneCandidateFacts);
  assert.match(stageFacts,/AI 独立阅读全部已选对象/);
  assert.doesNotMatch(stageFacts,/priorityStores|perMarketTopStores|compositeScore|priorityLevel|eligibleDetailTargets/);
  const analysis={
    ...baseEnvelope(current,"snapshot_screening"),
    product_overview:{target_product:current.product.name,target_market:"马来西亚"},
    competitor_monitoring:competitorAnalysis(current),
    competitor_shop_monitoring:shopAnalysis(current),
    screening_conclusion:{conclusion:"当前只有基线，数据不足，暂不选择重点对象",confidence:"insufficient",evidence:[]},
    market_and_competition:{conclusion:"当前只有基线，数据不足",evidence:[]},
    product_and_shop_joint_signals:[],priority_products:[],priority_shops:[],continue_monitoring:{products:["p1"],shops:["s1"]},
    content_and_creator_signals:{conclusion:"基线，数据不足",evidence:[]},opportunities:[],risks:[],data_gaps:["缺少第二份同口径快照"],actions:[],
  };
  assert.equal(validateCodexMonitoringAnalysis(current,"snapshot_screening",analysis).status,"completed");
});

test("证据包只纳入建档、郑和发现总表与已选 FastMoss 快照，并把同批快照去重为基线",()=>{
  const current=monitor();
  const competitor=buildCodexMonitoringAnalysisInput(current,"competitor_monitoring");
  const shop=buildCodexMonitoringAnalysisInput(current,"competitor_shop_monitoring");
  assert.equal(competitor.competitorProducts[0].officialBatchCount,1);
  assert.equal(competitor.competitorProducts[0].isBaseline,true);
  assert.equal(shop.competitorShops[0].officialBatchCount,1);
  assert.equal(shop.competitorShops[0].isBaseline,true);
  assert.equal(competitor.excludedSourceSummary,undefined);
  assert.equal(shop.excludedSourceSummary,undefined);
  assert.doesNotMatch(JSON.stringify(competitor),/999999/);
  assert.doesNotMatch(JSON.stringify(competitor),/888888|777777/);
  assert.doesNotMatch(JSON.stringify(shop),/999999/);
  assert.ok(competitor.dataGaps.some(value=>value.includes("两份可比快照")));
  assert.ok(shop.dataGaps.some(value=>value.includes("两份可比快照")));
});

test("旧版 FastMoss 宽泛 DOM 误读值保留在历史中但不会进入 Gemini 事实输入",()=>{
  const current=monitor(),snapshot=current.shopSnapshots.s1.find(row=>row.collectionMode==="fastmoss_lightweight_snapshot");
  snapshot.gmvValue=4_700_000;snapshot.productCount=4_700_000;snapshot.relatedLives=24;
  snapshot.evidence.observations=[
    {field:"gmvValue",label:"FastMoss 全球470w+用户 总销售额",value:"470w"},
    {field:"productCount",label:"FastMoss 全球470w+用户 在售商品数",value:"470w"},
    {field:"relatedLives",label:"24h客服 带货直播数",value:"24"},
  ];
  const input=buildCodexMonitoringAnalysisInput(current,"competitor_shop_monitoring"),serialized=JSON.stringify(input);
  assert.doesNotMatch(serialized,/4700000/);
  assert.equal(input.competitorShops[0].current,null);
  assert.equal(input.competitorShops[0].snapshotBatchCount,0);
  assert.ok(input.competitorShops[0].missingFields.includes("fastmoss_current_shop_snapshot"));
  assert.equal(snapshot.gmvValue,4_700_000,"原始历史保留，错误值只从分析输入排除");
});

test("竞品与竞品店的固定输出块均可校验为 Codex completed",()=>{
  const current=monitor();
  const competitor=validateCodexMonitoringAnalysis(current,"competitor_monitoring",competitorAnalysis(current));
  const shop=validateCodexMonitoringAnalysis(current,"competitor_shop_monitoring",shopAnalysis(current));
  assert.equal(competitor.status,"completed");
  assert.equal(competitor.author,"chatgpt-web");
  assert.deepEqual(Object.keys(competitor.analysis).filter(key=>["market_status","competitor_movers","price_analysis","cross_country_signal","actions","content_signal","opportunities","risks","data_gaps"].includes(key)).sort(),["actions","competitor_movers","content_signal","cross_country_signal","data_gaps","market_status","opportunities","price_analysis","risks"]);
  assert.equal(shop.status,"completed");
  assert.equal(shop.author,"chatgpt-web");
  assert.deepEqual(Object.keys(shop.analysis).filter(key=>["monitor_status","priority_stores","activity_signals","cross_country_signals","actions","market_store_summary","growth_signals","data_quality_warnings","data_gaps"].includes(key)).sort(),["actions","activity_signals","cross_country_signals","data_gaps","data_quality_warnings","growth_signals","market_store_summary","monitor_status","priority_stores"]);
});

test("建档或官网数据变化后旧 Codex 分析自动 invalidated",()=>{
  const current=monitor(),analysis=competitorAnalysis(current);
  assert.equal(codexMonitoringAnalysisState(current,"competitor_monitoring").status,"awaiting_ai");
  current.codexModuleAnalyses={competitor_monitoring:analysis};
  assert.equal(codexMonitoringAnalysisState(current,"competitor_monitoring").status,"completed");
  current.product.description="建档信息发生变化";
  const state=codexMonitoringAnalysisState(current,"competitor_monitoring");
  assert.equal(state.status,"invalidated");
  assert.equal(state.author,"chatgpt-web");
  assert.match(state.errors.join("；"),/inputFingerprint 已失效/);
});

test("现有商品分析刷新路径同步刷新监控模块状态，失效结果保留历史但不可采用",()=>{
  const current=monitor(),analysis=competitorAnalysis(current);
  current.codexModuleAnalyses={competitor_monitoring:analysis};
  refreshProductAnalysis(current);
  assert.equal(current.codexModuleAnalysisStates.competitor_monitoring.status,"completed");
  assert.equal(current.codexModuleAnalysisStates.competitor_shop_monitoring.status,"awaiting_ai");
  current.product.description="官方分析输入已经变化";
  refreshProductAnalysis(current,{definitionChanged:true});
  assert.equal(current.codexModuleAnalysisStates.competitor_monitoring.status,"invalidated");
  assert.equal(current.codexModuleAnalysisStates.competitor_monitoring.author,"chatgpt-web");
  assert.equal(current.codexModuleAnalyses.competitor_monitoring,analysis);
  assert.equal(current.codexModuleAnalysisStates.competitor_monitoring.status==="completed"?current.codexModuleAnalyses.competitor_monitoring:null,null);
});

test("未知证据引用、伪造作者和不完整输出不能写回",()=>{
  const current=monitor(),analysis=competitorAnalysis(current);
  analysis.author="rule-engine";
  analysis.market_status={...analysis.market_status,conclusion:"市场正在增长",evidence:["competitor.p1.current.not_a_field"]};
  delete analysis.price_analysis;
  const result=validateCodexMonitoringAnalysis(current,"competitor_monitoring",analysis);
  assert.equal(result.status,"invalidated");
  assert.equal(result.author,null);
  assert.match(result.errors.join("；"),/author 必须为 chatgpt-web/);
  assert.match(result.errors.join("；"),/不存在的证据/);
  assert.match(result.errors.join("；"),/price_analysis/);
});

test("没有真实证据的重点竞品或重点店铺不能回填",()=>{
  const current=monitor(),competitor=competitorAnalysis(current),shop=shopAnalysis(current);
  competitor.competitor_movers=[{conclusion:"数据不足但仍列为重点竞品",evidence:[]}];
  shop.priority_stores=[{conclusion:"数据不足但仍列为重点店铺",evidence:[]}];
  const competitorResult=validateCodexMonitoringAnalysis(current,"competitor_monitoring",competitor);
  const shopResult=validateCodexMonitoringAnalysis(current,"competitor_shop_monitoring",shop);
  assert.equal(competitorResult.status,"invalidated");
  assert.equal(shopResult.status,"invalidated");
  assert.match(competitorResult.errors.join("；"),/不得列为重点/);
  assert.match(shopResult.errors.join("；"),/不得列为重点/);
});

test("安全 apply 追加历史文件；重复结果幂等且不改采集、快照、任务和档案状态",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-analysis-"));
  const current=monitor(),analysis=shopAnalysis(current),storeFile=path.join(directory,"product-monitors.json");
  await writeFile(storeFile,`${JSON.stringify([current],null,2)}\n`,"utf8");
  const protectedBefore=JSON.stringify({productSnapshots:current.productSnapshots,shopSnapshots:current.shopSnapshots,snapshots:current.snapshots,events:current.events,auditLog:current.auditLog,jobs:current.jobs,collectionTask:current.collectionTask,status:current.status,stage:current.stage,lastCollection:current.lastCollection,researchStatus:current.research.status});
  const dryRun=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_shop_monitoring",analysis,dataDirectory:directory,apply:false});
  assert.equal(dryRun.mode,"dry-run");
  assert.equal(dryRun.history[0].disposition,"would_create");
  assert.equal(JSON.parse(await readFile(storeFile,"utf8"))[0].codexModuleAnalyses,undefined);
  const historyFile=path.join(directory,...dryRun.history[0].relativePath.split("/"));
  await assert.rejects(readFile(historyFile,"utf8"),error=>error.code==="ENOENT");
  const applied=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_shop_monitoring",analysis,dataDirectory:directory,apply:true});
  assert.equal(applied.mode,"apply");
  assert.equal(applied.status,"completed");
  assert.equal(applied.author,"chatgpt-web");
  assert.equal(applied.history[0].disposition,"created");
  assert.deepEqual(JSON.parse(await readFile(historyFile,"utf8")),validateCodexMonitoringAnalysis(current,"competitor_shop_monitoring",analysis).analysis);
  const saved=JSON.parse(await readFile(storeFile,"utf8"))[0];
  assert.equal(saved.codexModuleAnalyses.competitor_shop_monitoring.inputFingerprint,analysis.inputFingerprint);
  assert.equal(saved.codexModuleAnalysisStates.competitor_shop_monitoring.status,"completed");
  assert.equal(saved.codexModuleAnalysisHistoryRefs.competitor_shop_monitoring.length,1);
  assert.equal(saved.codexModuleAnalysisHistoryRefs.competitor_shop_monitoring[0].relativePath,dryRun.history[0].relativePath);
  assert.equal(saved.codexModuleAnalysisHistoryRefs.competitor_shop_monitoring[0].analysis,undefined);
  const protectedAfter=JSON.stringify({productSnapshots:saved.productSnapshots,shopSnapshots:saved.shopSnapshots,snapshots:saved.snapshots,events:saved.events,auditLog:saved.auditLog,jobs:saved.jobs,collectionTask:saved.collectionTask,status:saved.status,stage:saved.stage,lastCollection:saved.lastCollection,researchStatus:saved.research.status});
  assert.equal(protectedAfter,protectedBefore);
  const repeated=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_shop_monitoring",analysis,dataDirectory:directory,apply:true});
  assert.equal(repeated.history[0].disposition,"reused");
  assert.equal(repeated.storeDisposition,"unchanged");
  assert.equal(JSON.parse(await readFile(storeFile,"utf8"))[0].codexModuleAnalysisHistoryRefs.competitor_shop_monitoring.length,1);
});

test("同一指纹的不同分析内容拒绝覆盖已追加历史",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-conflict-"));
  const current=monitor(),analysis=competitorAnalysis(current),storeFile=path.join(directory,"product-monitors.json");
  await writeFile(storeFile,`${JSON.stringify([current],null,2)}\n`,"utf8");
  const first=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_monitoring",analysis,dataDirectory:directory,apply:true});
  const historyFile=path.join(directory,...first.history[0].relativePath.split("/")),before=await readFile(historyFile,"utf8");
  const conflicting=structuredClone(analysis);
  conflicting.market_status.conclusion="当前只有首份官方 XLSX 基线，数据不足，这是同指纹下的另一份内容";
  await assert.rejects(
    persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_monitoring",analysis:conflicting,dataDirectory:directory,apply:true}),
    error=>error.code==="analysis_history_conflict",
  );
  assert.equal(await readFile(historyFile,"utf8"),before);
  assert.equal(JSON.parse(await readFile(storeFile,"utf8"))[0].codexModuleAnalyses.competitor_monitoring.market_status.conclusion,analysis.market_status.conclusion);
});

test("输入变化后的新分析追加第二份历史，旧分析文件保持不变",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-next-input-"));
  const current=monitor(),firstAnalysis=competitorAnalysis(current),storeFile=path.join(directory,"product-monitors.json");
  await writeFile(storeFile,`${JSON.stringify([current],null,2)}\n`,"utf8");
  const first=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_monitoring",analysis:firstAnalysis,dataDirectory:directory,apply:true});
  const firstFile=path.join(directory,...first.history[0].relativePath.split("/")),firstBody=await readFile(firstFile,"utf8");
  const changed=JSON.parse(await readFile(storeFile,"utf8"))[0];
  changed.product.description="建档经过人工确认后的新描述";
  await writeFile(storeFile,`${JSON.stringify([changed],null,2)}\n`,"utf8");
  const secondAnalysis=competitorAnalysis(changed);
  secondAnalysis.generatedAt="2026-09-03T08:00:00.000Z";
  const second=await persistCodexMonitoringAnalysis({monitorId:changed.id,module:"competitor_monitoring",analysis:secondAnalysis,dataDirectory:directory,apply:true});
  assert.deepEqual(second.history.map(item=>item.disposition),["reused","created"]);
  assert.equal(await readFile(firstFile,"utf8"),firstBody);
  const saved=JSON.parse(await readFile(storeFile,"utf8"))[0],refs=saved.codexModuleAnalysisHistoryRefs.competitor_monitoring;
  assert.equal(refs.length,2);
  assert.equal(new Set(refs.map(item=>item.inputFingerprint)).size,2);
  assert.equal(saved.codexModuleAnalyses.competitor_monitoring.inputFingerprint,secondAnalysis.inputFingerprint);
  assert.equal(saved.codexModuleAnalyses.competitor_monitoring.generatedAt,"2026-09-03T08:00:00.000Z");
});

test("已有同指纹历史文件内容不一致时拒绝覆盖原文件",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-existing-"));
  const current=monitor(),analysis=shopAnalysis(current),storeFile=path.join(directory,"product-monitors.json");
  await writeFile(storeFile,`${JSON.stringify([current],null,2)}\n`,"utf8");
  const dryRun=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_shop_monitoring",analysis,dataDirectory:directory,apply:false});
  const historyFile=path.join(directory,...dryRun.history[0].relativePath.split("/")),sentinel=`${JSON.stringify({oldFile:true,keep:"不可覆盖"},null,2)}\n`;
  await mkdir(path.dirname(historyFile),{recursive:true});
  await writeFile(historyFile,sentinel,"utf8");
  await assert.rejects(
    persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_shop_monitoring",analysis,dataDirectory:directory,apply:true}),
    error=>error.code==="analysis_history_conflict",
  );
  assert.equal(await readFile(historyFile,"utf8"),sentinel);
  assert.equal(JSON.parse(await readFile(storeFile,"utf8"))[0].codexModuleAnalyses,undefined);
});

test("历史目录包含符号链接时拒绝逃逸数据目录",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-symlink-")),outside=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-outside-"));
  const current=monitor(),analysis=competitorAnalysis(current),storeFile=path.join(directory,"product-monitors.json");
  await writeFile(storeFile,`${JSON.stringify([current],null,2)}\n`,"utf8");
  await symlink(outside,path.join(directory,"product-monitor-analysis"),"dir");
  await assert.rejects(
    persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_monitoring",analysis,dataDirectory:directory,apply:true}),
    error=>error.code==="unsafe_write_path",
  );
  const escaped=path.join(outside,current.id,"competitor_monitoring",`${analysis.inputFingerprint}.json`);
  await assert.rejects(readFile(escaped,"utf8"),error=>error.code==="ENOENT");
});

test("同一报告的展示适配升级追加历史，不覆盖原文或要求重新分析",async()=>{
  const current=monitor(),previous={...competitorAnalysis(current),raw_report:bundle("【竞品监控】\n实际报告保持原文。")};
  current.codexModuleAnalyses={competitor_monitoring:previous};
  const directory=await mkdtemp(path.join(os.tmpdir(),"projection-upgrade-"));
  await writeFile(path.join(directory,"product-monitors.json"),JSON.stringify([current]));
  const result=await persistCodexMonitoringAnalysis({monitorId:current.id,module:"competitor_monitoring",analysis:{...previous,projectionVersion:1},dataDirectory:directory,apply:true});
  assert.equal(result.status,"completed");
  assert.equal(result.history.length,2);
  assert.notEqual(result.history[0].relativePath,result.history[1].relativePath);
  const stored=JSON.parse(await readFile(path.join(directory,"product-monitors.json"),"utf8"))[0];
  assert.equal(stored.codexModuleAnalyses.competitor_monitoring.raw_report,previous.raw_report);
  assert.equal(stored.codexModuleAnalysisHistoryRefs.competitor_monitoring.length,2);
});

function batchFixture(count=10){
  const monitors=Array.from({length:count},(_,index)=>{
    const current=monitor();
    current.id=`pm_batch_${String(index+1).padStart(2,"0")}`;
    current.product.name=`批量测试商品 ${index+1}`;
    return current;
  });
  const drafts=monitors.flatMap(current=>[
    {monitorId:current.id,module:"competitor_monitoring",analysis:competitorAnalysis(current)},
    {monitorId:current.id,module:"competitor_shop_monitoring",analysis:shopAnalysis(current)},
  ]);
  return {monitors,drafts};
}

test("20个草稿默认dry-run只读一次批次结果且零写入",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-batch-dry-")),storeFile=path.join(directory,"product-monitors.json");
  const {monitors,drafts}=batchFixture();
  await writeFile(storeFile,`${JSON.stringify(monitors,null,2)}\n`,"utf8");
  const before=await readFile(storeFile,"utf8");
  const result=await persistCodexMonitoringAnalysisBatch({drafts,dataDirectory:directory});
  assert.equal(result.mode,"dry-run");
  assert.equal(result.draftCount,20);
  assert.equal(result.monitorCount,10);
  assert.equal(result.storeDisposition,"would_update");
  assert.equal(result.storeWriteCount,0);
  assert.equal(result.results.every(item=>item.status==="completed"&&item.history.every(history=>history.disposition==="would_create")),true);
  assert.equal(await readFile(storeFile,"utf8"),before);
  await assert.rejects(readFile(path.join(directory,"product-monitor-analysis",monitors[0].id,"competitor_monitoring",`${drafts[0].analysis.inputFingerprint}.json`),"utf8"),error=>error.code==="ENOENT");
});

test("20个草稿apply只原子提交store一次，历史追加且重复批次幂等",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-batch-apply-")),storeFile=path.join(directory,"product-monitors.json");
  const {monitors,drafts}=batchFixture();
  await writeFile(storeFile,`${JSON.stringify(monitors,null,2)}\n`,"utf8");
  const applied=await persistCodexMonitoringAnalysisBatch({drafts,dataDirectory:directory,apply:true});
  assert.equal(applied.mode,"apply");
  assert.equal(applied.storeDisposition,"updated");
  assert.equal(applied.storeWriteCount,1);
  assert.equal(applied.historyCreatedCount,20);
  assert.equal(applied.results.length,20);
  const saved=JSON.parse(await readFile(storeFile,"utf8"));
  assert.equal(saved.length,10);
  for(const [index,current] of saved.entries()){
    assert.equal(current.codexModuleAnalyses.competitor_monitoring.author,"chatgpt-web");
    assert.equal(current.codexModuleAnalyses.competitor_shop_monitoring.author,"chatgpt-web");
    assert.equal(current.codexModuleAnalysisHistoryRefs.competitor_monitoring.length,1);
    assert.equal(current.codexModuleAnalysisHistoryRefs.competitor_shop_monitoring.length,1);
    assert.deepEqual(current.productSnapshots,monitors[index].productSnapshots);
    assert.deepEqual(current.shopSnapshots,monitors[index].shopSnapshots);
    assert.deepEqual(current.events,monitors[index].events);
    assert.equal(current.status,monitors[index].status);
  }
  const repeated=await persistCodexMonitoringAnalysisBatch({drafts,dataDirectory:directory,apply:true});
  assert.equal(repeated.storeDisposition,"unchanged");
  assert.equal(repeated.storeWriteCount,0);
  assert.equal(repeated.historyCreatedCount,0);
  assert.equal(repeated.historyReusedCount,20);
  assert.equal(repeated.results.every(item=>item.history.every(history=>history.disposition==="reused")),true);
});

test("任一草稿校验失败时整批不写store且不创建任何历史",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-batch-invalid-")),storeFile=path.join(directory,"product-monitors.json");
  const {monitors,drafts}=batchFixture(2);
  drafts.at(-1).analysis.author="rule-engine";
  await writeFile(storeFile,`${JSON.stringify(monitors,null,2)}\n`,"utf8");
  const before=await readFile(storeFile,"utf8");
  await assert.rejects(
    persistCodexMonitoringAnalysisBatch({drafts,dataDirectory:directory,apply:true}),
    error=>error.code==="invalid_codex_monitoring_analysis",
  );
  assert.equal(await readFile(storeFile,"utf8"),before);
  await assert.rejects(readFile(path.join(directory,"product-monitor-analysis",monitors[0].id,"competitor_monitoring",`${drafts[0].analysis.inputFingerprint}.json`),"utf8"),error=>error.code==="ENOENT");
});

test("全批历史冲突先预检，不会给其他有效草稿留下部分历史",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-batch-conflict-")),storeFile=path.join(directory,"product-monitors.json");
  const {monitors,drafts}=batchFixture(2);
  await writeFile(storeFile,`${JSON.stringify(monitors,null,2)}\n`,"utf8");
  const preview=await persistCodexMonitoringAnalysisBatch({drafts,dataDirectory:directory});
  const firstHistory=preview.results[0].history[0],conflictHistory=preview.results.at(-1).history[0];
  const firstFile=path.join(directory,...firstHistory.relativePath.split("/")),conflictFile=path.join(directory,...conflictHistory.relativePath.split("/"));
  await mkdir(path.dirname(conflictFile),{recursive:true});
  const sentinel=`${JSON.stringify({doNotOverwrite:true},null,2)}\n`;
  await writeFile(conflictFile,sentinel,"utf8");
  await assert.rejects(
    persistCodexMonitoringAnalysisBatch({drafts,dataDirectory:directory,apply:true}),
    error=>error.code==="analysis_history_conflict",
  );
  await assert.rejects(readFile(firstFile,"utf8"),error=>error.code==="ENOENT");
  assert.equal(await readFile(conflictFile,"utf8"),sentinel);
  assert.deepEqual(JSON.parse(await readFile(storeFile,"utf8")),monitors);
});

test("草稿目录按monitorId/module.json发现并拒绝身份不一致",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"codex-monitoring-drafts-")),{monitors}=batchFixture(2);
  for(const current of monitors){
    const directory=path.join(root,current.id);
    await mkdir(directory,{recursive:true});
    await writeFile(path.join(directory,"competitor_monitoring.json"),`${JSON.stringify(competitorAnalysis(current),null,2)}\n`,"utf8");
    await writeFile(path.join(directory,"competitor_shop_monitoring.json"),`${JSON.stringify(shopAnalysis(current),null,2)}\n`,"utf8");
  }
  const discovered=await discoverCodexMonitoringAnalysisDrafts(root);
  assert.equal(discovered.length,4);
  assert.deepEqual(discovered.map(item=>`${item.monitorId}/${item.module}`),[
    "pm_batch_01/competitor_monitoring","pm_batch_01/competitor_shop_monitoring",
    "pm_batch_02/competitor_monitoring","pm_batch_02/competitor_shop_monitoring",
  ]);
  const mismatched=path.join(root,monitors[0].id,"competitor_monitoring.json"),body=JSON.parse(await readFile(mismatched,"utf8"));
  body.monitorId=monitors[1].id;
  await writeFile(mismatched,`${JSON.stringify(body,null,2)}\n`,"utf8");
  await assert.rejects(discoverCodexMonitoringAnalysisDrafts(root),error=>error.code==="analysis_draft_identity_mismatch");
});
