import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildChatGptWebBusinessAnalysisInput, parseChatGptWebNarrativeProductAnalysis, parseChatGptWebNarrativeSnapshotAnalysis } from "../automation/chatgpt-web-business-analysis.mjs";

test("网页 GPT 第二条消息只包含建档信息和采集数据",()=>{
  const request={
    module:"snapshot_screening",monitorId:"pm_web_2",prompt:"商品总览模板\n竞品监控模板\n竞品店监控模板",promptId:"snapshot",promptVersion:"1",promptHash:"c".repeat(64),inputFingerprint:"d".repeat(64),
    sourceFiles:["/tmp/products.xlsx"],
    input:{archive:{market:"MY",product:{name:"Face Brush",imageUrl:"data:image/png;base64,SECRET_IMAGE"}},productImageEvidence:{imageUrl:"data:image/png;base64,SECRET_IMAGE",imageFingerprint:"image-1"},verifiedOfficialXlsx:{status:"verified",rowCount:20,productCount:20},monitoredObjects:{productIds:["p1"],shopIds:["s1"]},selectedFastMossSnapshots:{products:{p1:[{sales:10}]},shops:{s1:[{sales:20}]}},evidenceIndex:{"archive.market":{value:"MY"}}},
  };
  const input=buildChatGptWebBusinessAnalysisInput(request,"monitoring");
  assert.doesNotMatch(input,/商品总览模板|竞品监控模板|竞品店监控模板/);
  assert.match(input,/【商品建档信息】/);
  assert.match(input,/【采集数据摘要】/);
  assert.match(input,/Face Brush/);
  assert.match(input,/products\.xlsx/);
  assert.match(input,/1 条商品快照，1 条店铺快照/);
  assert.doesNotMatch(input,/SECRET_IMAGE|data:image/);
  assert.doesNotMatch(input,/"archive"|"evidenceIndex"/);
  assert.doesNotMatch(input,/唯一允许使用|最终分析 JSON|顶层身份字段|输出结构约束|输出种子|只返回/);
});

test("网页 GPT 自然语言结果可直接映射到工作台字段而无需要求重答 JSON",()=>{
  const response=`商品：Face Brush｜商品结构待确认\n市场：MY\n我的售价：15 MYR\n\n【市场状态】⚪ 数据不足\n当前样本不足。\n\n【当前决策】⚪ 先补数据\n先确认商品。\n\n重点竞品\n\nDirect Brush｜马来西亚｜Shop A\n为什么看：结构接近。\n重点看：SKU、售价。\n\n【价格分析】⚪ 数据不足，暂无法判断\n价格样本不足。\n\n【跨国验证】\n领先市场：马来西亚\n数据不足。\n\n机会\n\n存在一个直接样本。\n\n风险\n\n样本不足。\n\n【当前处理】\n阶段：待补数据\n先补数据。\n\n【P0｜经营动作】\nP0｜确认商品\n现在做：确认结构。\n\n【P1｜关键情报动作】\nP1｜核实SKU\n为什么：需要确认。\n重点看：SKU、价格。\n完成后：更新判断。\n\n【进入下一阶段的条件】\n确认商品结构。`;
  const request={monitorId:"pm1",input:{archive:{market:"MY",product:{name:"Face Brush"}},officialProductFacts:[{productId:"p1",title:"Direct Brush",shop:"Shop A",market:"MY"}],verifiedOfficialXlsx:{productCount:1},dataGaps:["缺少SKU"]}};
  const parsed=parseChatGptWebNarrativeProductAnalysis(response,request);
  assert.equal(parsed.current_decision.status,"⚪ 先补数据");
  assert.equal(parsed.operation_stage.current_stage,"待补数据");
  assert.equal(parsed.priority_competitors[0].product_id,"p1");
  assert.equal(parsed.raw_report,response);
});

test("联合快照中文报告按提示词标题和对象 ID 回填三个模块",()=>{
  const response=`【商品总览】\n商品：Face Brush\n市场：MY\n我的售价：15 MYR\n【市场状态】🟠 单品验证\n当前有一个有效样本。\n【当前决策】🟡 小规模测试\n先进入测试准备。\n【当前处理】\n阶段：测试准备\n【P0｜经营动作】\nP0｜建立测试任务\n现在做：准备测试。\n【进入下一阶段的条件】\n补齐成本。\n\n【竞品监控】\n市场变化：当前为首份基线。\n重点变化商品\nDirect Brush｜p1｜s1｜P1\n发生了什么：当前规模值得研究。\n为什么重要：可作为本地结构参照。\n详情重点：SKU、价格\n验证问题：结构差异是什么？\n价格变化：仅有基线。\n内容变化：视频覆盖值得检查。\n\n【竞品店监控】\n店铺总体变化：当前为首份基线。\n重点店铺\nShop A｜s1｜P1\n本周期事实：店内已选商品具有当前规模。\n为什么重点：详情可验证商品结构。\n重点采集：商品、SKU、视频\n验证问题：哪些商品正在贡献表现？\n关联商品 ID：p1\n\n【联合筛选结论】\nShop A 值得进入详情研究。\n\n【数据缺口】\n缺少第二期快照。\n\n【下一步行动】\nP1 下载 Shop A 详情。`;
  const request={input:{archive:{market:"MY",product:{name:"Face Brush"}},competitorProducts:[{productId:"p1",identity:{productId:"p1",title:"Direct Brush"}}],competitorShops:[{shopId:"s1",identity:{shopId:"s1",name:"Shop A"}}],dataGaps:[]}};
  const parsed=parseChatGptWebNarrativeSnapshotAnalysis(response,request);
  assert.equal(parsed.product_overview.target_product,"Face Brush");
  assert.equal(parsed.priority_products[0].product_id,"p1");
  assert.equal(parsed.priority_shops[0].shop_id,"s1");
  assert.match(parsed.competitor_monitoring.raw_report,/Direct Brush/);
  assert.match(parsed.competitor_shop_monitoring.raw_report,/Shop A/);
  assert.equal(parsed.raw_report,response);
});

test("共享 Worker 执行器遵守内容中心锁协议且每个商品复用一个浏览器会话",async()=>{
  const source=await readFile(new URL("../automation/chatgpt-web-worker-task-runner.mjs",import.meta.url),"utf8");
  const orchestration=await readFile(new URL("../automation/chatgpt-web-business-analysis.mjs",import.meta.url),"utf8");
  const paste=await readFile(new URL("../automation/chatgpt-web-paste-message.mjs",import.meta.url),"utf8");
  assert.match(source,/worker-runner-locks/);
  assert.match(source,/WORKER_BUSY/);
  assert.match(source,/process\.exit\(75\)/);
  assert.match(source,/project:"tiktok-shop"/);
  assert.match(source,/https:\/\/chatgpt\.com\//);
  assert.match(source,/master-prompt\.txt/);
  assert.match(source,/masterPrompt=preparationMessage\(payload\.masterPrompt,taskId\)/);
  assert.match(source,/sendMessage\(masterPath,masterAttachments,pageUrl\)/);
  assert.match(source,/writeFile\(fullPromptPath,masterPrompt,'utf8'\)/);
  assert.match(source,/Buffer.byteLength\(masterPrompt,'utf8'\)>24000/);
  assert.match(source,/sendMessage\(promptPath,unique.length>10\?\[\]:unique,pageUrl\)/);
  assert.match(source,/fastmoss-selected-snapshots\.json/);
  assert.match(source,/chatgpt-web-paste-message\.mjs/);
  assert.match(source,/dataMessage\(payload\.analysisInput,taskId\)/);
  assert.doesNotMatch(source,/master-command\.txt|analysis-command\.txt|json-correction\.txt|只返回一个合法 JSON/);
  assert.match(source,/analysis-input\.txt/);
  assert.match(source,/deliveredAlready/);
  assert.match(source,/finally\{await release\(\);\}/);
  assert.match(orchestration,/round-sessions/);
  assert.match(orchestration,/analysisRoundKey/);
  assert.match(orchestration,/protocolVersion:WEB_TASK_PROTOCOL_VERSION,request/);
  assert.match(orchestration,/resumeConversationUrl:text\(productSession\?\.conversationUrl\)/);
  assert.match(orchestration,/preferredWorkerId:text\(productSession\?\.workerId\)/);
  assert.doesNotMatch(orchestration,/repairMessage|outputContract|buildChatGptWebBusinessAnalysisPrompt/);
  assert.match(orchestration,/candidates=\[preferredNumber\]/);
  assert.match(orchestration,/page-state failure belongs to the leased worker/);
  assert.match(paste,/await box\.fill\(message/);
  assert.match(paste,/insert-text-fallback/);
  assert.match(paste,/sameDeliveredMessage as sameMessage/);
  assert.doesNotMatch(paste,/left\.slice\(0,384\)/);
  assert.ok(source.indexOf('else await browser("goto",[pageUrl])')<source.indexOf('const existing=pageUrl?await responseStatus(pageUrl,masterPath)'),"restore the bound conversation before inspecting its last turn");
  assert.doesNotMatch(paste,/navigator\.clipboard|clipboard\.writeText/);
});

test("经营分析服务只暴露网页 GPT 接口，不保留废弃 Gemini 经营分析别名",async()=>{
  const source=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");
  assert.match(source,/generateChatGptWebBusinessAnalysis/);
  assert.match(source,/provider:"chatgpt-web"/);
  assert.match(source,/\/api\/chatgpt-web-business-analysis/);
  assert.doesNotMatch(source,/\/api\/gemini-business-analysis/);
  assert.doesNotMatch(source,/const geminiBusinessAnalysisRecoveryTimer/);
});
