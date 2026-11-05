import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGeminiBusinessAnalysisPrompt,
  compactGeminiBusinessAnalysisRequest,
  downgradeUnsupportedMonitoringEvidence,
  geminiBusinessAnalysisRetryDelay,
  generateGeminiBusinessAnalysis,
  normalizeCombinedSnapshotAnalysisShapes,
  repairGeminiBusinessAnalysis,
  sanitizeGeminiProductOverviewAnalysis,
  sanitizeGeminiBusinessAnalysisError,
} from "../automation/gemini-business-analysis.mjs";

const request={
  monitorId:"pm_test",
  module:"competitor_monitoring",
  promptId:"test-prompt",
  promptVersion:"1.1",
  promptHash:"a".repeat(64),
  inputFingerprint:"b".repeat(64),
  prompt:"只根据真实输入返回 JSON。",
  input:{monitorId:"pm_test",facts:[{sales:12}]},
  outputContract:{market_status:{}},
};

test("Gemini 经营分析只提交既有提示词和输入，并由服务端固定身份",async()=>{
  let captured;
  const result=await generateGeminiBusinessAnalysis(request,{
    kind:"monitoring",apiKey:"secret-test-key",model:"gemini-test",attempts:1,
    fetchImpl:async(url,options)=>{
      captured={url,options};
      return {ok:true,status:200,json:async()=>({modelVersion:"gemini-test-v1",candidates:[{content:{parts:[{text:JSON.stringify({status:"spoofed",author:"spoofed",market_status:{conclusion:"测试结论"}})}]}}]})};
    },
  });
  assert.match(captured.url,/gemini-test:generateContent$/);
  assert.equal(captured.options.headers["x-goog-api-key"],"secret-test-key");
  assert.equal(JSON.parse(captured.options.body).generationConfig.responseMimeType,"application/json");
  assert.equal(result.status,"completed");
  assert.equal(result.author,"chatgpt-web");
  assert.equal(result.monitorId,"pm_test");
  assert.equal(result.inputFingerprint,"b".repeat(64));
  assert.equal(result.analysisProvider,"gemini-api");
  assert.equal(result.modelLabel,"gemini-test-v1");
});

test("Gemini 主模型高负载时切换到已配置备用模型",async()=>{
  const urls=[];
  const result=await generateGeminiBusinessAnalysis(request,{kind:"monitoring",apiKey:"test",model:"gemini-primary",fallbackModels:["gemini-fallback"],attempts:2,fetchImpl:async url=>{
    urls.push(url);
    if(url.includes("gemini-primary"))return {ok:false,status:503,json:async()=>({error:{message:"high demand"}})};
    return {ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:"{}"}]}}]})};
  }});
  assert.match(urls[0],/gemini-primary/);
  assert.match(urls[1],/gemini-fallback/);
  assert.equal(result.modelLabel,"gemini-fallback");
});

test("Gemini 在首个完整 JSON 后附加多余内容时仍只解析首个对象",async()=>{
  const result=await generateGeminiBusinessAnalysis(request,{kind:"monitoring",apiKey:"test",model:"gemini-test",attempts:1,fetchImpl:async()=>({ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:'{"market_status":{"conclusion":"基线"}}\n{"extra":true}'}]}}]})})});
  assert.equal(result.market_status.conclusion,"基线");
  assert.equal(result.extra,undefined);
});

test("Gemini 提示词要求只输出结果 JSON，错误信息会脱敏",()=>{
  const prompt=buildGeminiBusinessAnalysisPrompt(request,"monitoring");
  assert.match(prompt,/不要解释分析过程，不要输出 Markdown/);
  assert.match(prompt,/唯一允许使用的 input/);
  assert.doesNotMatch(sanitizeGeminiBusinessAnalysisError(new Error("failed key=secret-test-key"),"secret-test-key"),/secret-test-key/);
});

test("Gemini 临时高负载采用短退避，配置错误采用长退避",()=>{
  assert.equal(geminiBusinessAnalysisRetryDelay({status:503}),60_000);
  assert.equal(geminiBusinessAnalysisRetryDelay({status:429}),60_000);
  assert.equal(geminiBusinessAnalysisRetryDelay({status:400}),10*60_000);
});

test("Gemini 传输会移除图片 base64 和重复证据元数据，但保留原始证据 ref",()=>{
  const source={input:{officialProductFacts:[{productId:"p1",title:"商品",sales7d:10,imageUrl:"https://example.test/a.jpg",unused:"drop"}],productImageEvidence:{imageUrl:"data:image/png;base64,SECRET_IMAGE",recognition:{productType:"刷子"}},evidenceIndex:{"officialProduct.p1.productId":{ref:"officialProduct.p1.productId",value:"p1",sourceType:"xlsx",fileHash:"a".repeat(64)},"officialProduct.p1.unused":{ref:"officialProduct.p1.unused",value:"drop"},"productImage.imageUrl":{ref:"productImage.imageUrl",value:"data:image/png;base64,SECRET_IMAGE"}}},outputSeed:{competitor_cleaning:[{product_id:"p1",reason:"pending"}]}};
  const compact=compactGeminiBusinessAnalysisRequest(source),serialized=JSON.stringify(compact);
  assert.equal(compact.input.officialProductFacts[0].unused,undefined);
  assert.equal(compact.input.evidenceIndex["officialProduct.p1.productId"],"p1");
  assert.equal(compact.input.evidenceIndex["officialProduct.p1.unused"],undefined);
  assert.deepEqual(compact.outputSeed.competitor_cleaning_requirement.mustCoverEveryProductId,["p1"]);
  assert.doesNotMatch(serialized,/SECRET_IMAGE|fileHash/);
});

test("Gemini 快照初筛只传必要指标，不重复发送完整快照证据和阶段对象",()=>{
  const noisySnapshot={
    productId:"p1",title:"商品",market:"US",priceValue:12,totalSales:300,relatedVideos:8,reviewCount:4,
    evidence:{observations:Array.from({length:100},(_,index)=>({field:"totalSales",visibleText:`冗余页面证据 ${index}`}))},
    sourceVersion:"x".repeat(4000),productUrl:"https://example.test/product",imageUrl:"https://example.test/image.jpg",
  };
  const source={module:"snapshot_screening",input:{
    archive:{product:{name:"目标商品",imageUrl:"data:image/png;base64,SECRET_IMAGE"}},
    competitorProducts:[{productId:"p1",identity:{productId:"p1",title:"商品",market:"US",imageUrl:"https://example.test/image.jpg"},snapshotBatchCount:2,officialBatchCount:2,isBaseline:false,previous:noisySnapshot,current:noisySnapshot,changes:[{field:"totalSales",before:200,after:300,delta:100,rate:.5,evidenceRefs:["competitor.p1.current.totalSales"],unused:"drop"}],missingFields:[]}],
    competitorShops:[],
    stageOneCandidateFacts:{status:"ready",products:[{productId:"p1",title:"商品",market:"US",current:noisySnapshot,comparison:{state:"comparable",changes:[{field:"totalSales",before:200,after:300,delta:100,rate:.5}],huge:"y".repeat(4000)},signals:[{field:"totalSales",direction:"up"}],detailQualifications:Array.from({length:50},()=>noisySnapshot)}],shops:[],detailQualifications:Array.from({length:50},()=>noisySnapshot)},
    evidenceIndex:{"competitor.p1.current.totalSales":{value:300,sourceType:"fastmoss_selected_object_snapshot",metadata:"z".repeat(4000)}},
  }};
  const compact=compactGeminiBusinessAnalysisRequest(source),serialized=JSON.stringify(compact);
  assert.equal(compact.input.competitorProducts[0].current.totalSales,300);
  assert.equal(compact.input.competitorProducts[0].current.evidence,undefined);
  assert.equal(compact.input.competitorProducts[0].identity.imageUrl,undefined);
  assert.equal(compact.input.stageOneCandidateFacts.detailQualifications,undefined);
  assert.equal(compact.input.stageOneCandidateFacts.products[0].comparison.huge,undefined);
  assert.equal(compact.input.evidenceIndex["competitor.p1.current.totalSales"],300);
  assert.doesNotMatch(serialized,/SECRET_IMAGE|冗余页面证据|sourceVersion/);
  assert.ok(Buffer.byteLength(serialized)<10_000);
});

test("联合分析按三个模板隔离同名异形字段并移除空数组项",()=>{
  const result=normalizeCombinedSnapshotAnalysisShapes({
    product_overview:{cross_country_signal:[{leading_market:"美国",conclusion:"海外样本",limitations:[],what_to_learn:[],evidence:[]}]},
    competitor_monitoring:{market_status:null,price_analysis:null,content_signal:null,cross_country_signal:{conclusion:"跨国基线",evidence:[]},competitor_movers:[],actions:[]},
    competitor_shop_monitoring:{monitor_status:null,market_store_summary:null,priority_stores:[],growth_signals:[],activity_signals:[null,{conclusion:"店铺基线",evidence:[]}],cross_country_signals:[null],actions:[]},
  },{input:{archive:{product:{name:"目标商品"},market:"马来西亚"}}});
  assert.equal(Array.isArray(result.product_overview.cross_country_signal),false);
  assert.equal(result.product_overview.cross_country_signal.leading_market,"美国");
  assert.ok(Array.isArray(result.competitor_monitoring.cross_country_signal));
  assert.equal(result.competitor_monitoring.cross_country_signal[0].conclusion,"跨国基线");
  assert.match(result.competitor_monitoring.market_status.conclusion,/数据不足/);
  assert.equal(result.competitor_shop_monitoring.activity_signals.length,1);
  assert.deepEqual(result.competitor_shop_monitoring.cross_country_signals,[]);
  assert.equal(result.competitor_shop_monitoring.target_product,"目标商品");
});

test("商品原图 data URL 通过 Gemini inlineData 发送，不混进文本提示词",async()=>{
  let body;
  await generateGeminiBusinessAnalysis({...request,input:{...request.input,productImageEvidence:{imageUrl:"data:image/png;base64,aW1hZ2U="}}},{kind:"monitoring",apiKey:"test",model:"gemini-test",attempts:1,fetchImpl:async(_url,options)=>{body=JSON.parse(options.body);return {ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:"{}"}]}}]})};}});
  const parts=body.contents[0].parts;
  assert.equal(parts[1].inlineData.mimeType,"image/png");
  assert.equal(parts[1].inlineData.data,"aW1hZ2U=");
  assert.doesNotMatch(parts[0].text,/aW1hZ2U=/);
});

test("Gemini 返回无效证据引用时降级为数据不足，不把无证据判断写回",()=>{
  const result=downgradeUnsupportedMonitoringEvidence({
    market_status:{conclusion:"市场正在增长",confidence:"中",evidence:["missing.ref"]},
    price_analysis:{conclusion:"价格稳定",confidence:"中",evidence:["snapshot.valid"]},
    content_signal:{conclusion:"基线",evidence:[]},competitor_movers:[],cross_country_signal:[],opportunities:[],risks:[],
    actions:[{priority:"P1",action:"加大测试",reason:"销量增长",evidence:[]}],data_gaps:[],
  },{module:"competitor_monitoring",input:{evidenceIndex:{"snapshot.valid":{value:1}}}});
  assert.match(result.market_status.conclusion,/^数据不足/);
  assert.deepEqual(result.market_status.evidence,[]);
  assert.deepEqual(result.price_analysis.evidence,["snapshot.valid"]);
  assert.match(result.actions[0].reason,/^数据不足/);
  assert.equal(result.data_gaps.length,1);
});

test("Gemini 快照初筛漏写 evidence 时按重点对象补入真实快照引用",()=>{
  const result=downgradeUnsupportedMonitoringEvidence({
    priority_products:[{product_id:"p/1",name:"重点商品",conclusion:"销量上升",why_priority:"近期起量",evidence:[]}],
    priority_shops:[{shop_id:"s1",name:"重点店铺",related_product_ids:["p/1"],conclusion:"店内商品同步变化",why_priority:"联合信号",evidence:[]}],
    data_gaps:[],
  },{module:"snapshot_screening",input:{
    competitorProducts:[{productId:"p/1",identity:{productId:"p/1",title:"重点商品"}}],
    competitorShops:[{shopId:"s1",identity:{shopId:"s1",name:"重点店铺"}}],
    evidenceIndex:{
      "competitor.p%2F1.current.totalSales":{value:320},
      "competitor.p%2F1.previous.totalSales":{value:200},
      "shop.s1.current.gmvValue":{value:1200},
      "shop.s1.identity.name":{value:"重点店铺"},
    },
  }});
  assert.deepEqual(result.priority_products[0].evidence,[
    "competitor.p%2F1.current.totalSales",
    "competitor.p%2F1.previous.totalSales",
  ]);
  assert.deepEqual(result.priority_shops[0].evidence,[
    "shop.s1.current.gmvValue",
    "shop.s1.identity.name",
    "competitor.p%2F1.current.totalSales",
    "competitor.p%2F1.previous.totalSales",
  ]);
  assert.doesNotMatch(result.priority_products[0].conclusion,/^数据不足/);
  assert.match(result.data_gaps.join("；"),/未返回辅助板块/);
});

test("空快照字段不能被 Gemini 当作真实 evidence，店铺可回退到关联商品证据",()=>{
  const result=downgradeUnsupportedMonitoringEvidence({
    priority_shops:[{shop_id:"s1",related_product_ids:["p1"],conclusion:"店内已选商品出现变化",why_priority:"商品代理信号",evidence:["shop.s1.current.gmvValue"]}],
    data_gaps:[],
  },{module:"snapshot_screening",input:{evidenceIndex:{
    "shop.s1.current.gmvValue":{value:null},
    "shop.s1.identity.name":{value:"店铺一"},
    "competitor.p1.current.totalSales":{value:120},
  }}});
  assert.doesNotMatch(result.priority_shops[0].evidence.join(" "),/gmvValue/);
  assert.ok(result.priority_shops[0].evidence.includes("competitor.p1.current.totalSales"));
});

test("Gemini 漏返快照初筛辅助板块时保留核心结果并显式补数据缺口",()=>{
  const result=downgradeUnsupportedMonitoringEvidence({
    screening_conclusion:{conclusion:"基线",evidence:[]},priority_products:[],priority_shops:[],actions:[],data_gaps:[],
  },{module:"snapshot_screening",input:{evidenceIndex:{}}});
  assert.match(result.market_and_competition.conclusion,/数据不足/);
  assert.deepEqual(result.product_and_shop_joint_signals,[]);
  assert.deepEqual(result.continue_monitoring,{products:[],shops:[]});
  assert.match(result.content_and_creator_signals.conclusion,/数据不足/);
  assert.match(result.data_gaps.join("；"),/未返回辅助板块/);
});

test("商品总览始终保留服务端官方 XLSX 全量清洗行",async()=>{
  const cleaning=[{product_id:"p1",product:"商品",store:"店铺",market:"MY",relevance:"pending",reason:"待分析",evidence:["officialProduct.p1.productId"]}];
  const result=await generateGeminiBusinessAnalysis({...request,outputSeed:{competitor_cleaning:cleaning}},{kind:"product_overview",apiKey:"test",model:"gemini-test",attempts:1,fetchImpl:async()=>({ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({competitor_cleaning:[]})}]}}]})})});
  assert.deepEqual(result.competitor_cleaning,cleaning);
});

test("商品总览把 Gemini 自造证据、中文置信度和无 ID 竞品对齐到真实输入",()=>{
  const product={productId:"p1",title:"真实商品标题",shop:"真实店铺",market:"美国",sales7d:12};
  const input={officialProductFacts:[product],evidenceIndex:{
    "archive.product.name":{value:"目标商品"},
    "program.analysisInsights.concentration.target.totalSales":{value:12},
    "program.analysisInsights.coreCoverage.sales.rate":{value:1},
    "officialProduct.p1.productId":{value:"p1"},
    "officialProduct.p1.title":{value:"真实商品标题"},
    "officialProduct.p1.shop":{value:"真实店铺"},
    "officialProduct.p1.market":{value:"美国"},
    "officialProduct.p1.sales7d":{value:12},
    "program.analysisInsights.findings.0.id":{value:"market-proof"},
    "program.analysisInsights.findings.0.fact":{value:"目标市场已有成交"},
    "program.analysisInsights.findings.0.status":{value:"limited"},
  },programCalculations:{analysisInsights:{concentration:{target:{productCount:1,totalSales:12,activeIndependentShopCount:1,top1Share:1,top3Share:1}}}}};
  const result=sanitizeGeminiProductOverviewAnalysis({
    market_status:{status:"🟡 海外已验证，本地待验证",conclusion:"目标市场已有成交",confidence:"🟡 有一定依据",evidence:["market-proof"]},
    current_decision:{status:"🟠 继续观察",reason:"继续观察",confidence:"中",evidence:["invented-decision-ref"]},
    operation_stage:{current_stage:"待评估",next_stage:"测试准备",stage_reason:"等待验证",entry_requirements:[],evidence:["invented-stage-ref"]},
    market_overview:{decision_metrics:["销量 12",{label:"销量",value:12,scope:"近7天",evidence:["officialProduct.p1.sales7d"]}]},
    priority_competitors:[{product_id:"",product:"真实商品标题",store:"真实店铺",market:"美国",relevance:"A",core_metrics:{sales7d:12},reason_to_watch:"销量较高",what_to_check:["销量"],evidence:["invented-product-ref"]}],
    difference_question:{question:"为什么增长",products_to_compare:["p1"],dimensions_to_check:["销量"],evidence:["invented-question-ref"]},
    price_analysis:{status:"未知",confidence:"⚪ 数据不足",conclusion:"价格未知",price_position:"未知",evidence:["invented-price-ref"]},
    content_signal:{status:"待验证",conclusion:"待验证",evidence:["archive.product.name"]},
    cross_country_signal:{leading_market:"美国",conclusion:"待验证",limitations:[],what_to_learn:[],evidence:["archive.product.name"]},
    opportunities:["增长机会"],risks:["竞争风险"],data_gaps:["缺价格"],
    business_action:{priority:"P0",action:"补数据",current_stage:"错误",next_stage:"错误",reason:"补数据",required_inputs:[],entry_requirements:[],handoff_module:"商品总览",evidence:["archive.product.name"]},
    intelligence_actions:[],
  },{input});
  assert.equal(result.market_status.confidence,"medium");
  assert.equal(result.market_status.conclusion,"目标市场已有成交");
  assert.ok(result.market_status.evidence.includes("program.analysisInsights.findings.0.fact"));
  assert.equal(result.current_decision.reason,"继续观察");
  assert.equal(result.current_decision.confidence,"medium");
  assert.doesNotMatch(result.current_decision.reason,/^数据不足/);
  assert.ok(result.current_decision.evidence.length>0);
  assert.deepEqual(result.market_overview.decision_metrics.map(item=>item.label),["销量"]);
  assert.equal(result.priority_competitors[0].product_id,"p1");
  assert.equal(result.priority_competitors[0].product,"真实商品标题");
  assert.ok(result.priority_competitors[0].evidence.includes("officialProduct.p1.productId"));
  assert.equal(result.price_analysis.status,"⚪ 数据不足，暂无法判断");
  assert.equal(result.price_analysis.confidence,"insufficient");
  assert.equal(result.business_action.current_stage,result.operation_stage.current_stage);
  assert.equal(result.data_gaps[0].missing_data,"缺价格");
});

test("回填门禁失败后纠错请求携带错误原因并只重试一次",async()=>{
  let prompt="";
  const original={market_and_competition:{conclusion:"首次分析结论",evidence:["snapshot.valid"]},priority_products:[]};
  const result=await repairGeminiBusinessAnalysis({...request,input:{...request.input,evidenceIndex:{"snapshot.valid":{value:1}}},outputSeed:{competitor_cleaning:[]}},original,new Error("字段缺失"),{kind:"monitoring",apiKey:"test",model:"gemini-test",fetchImpl:async(_url,options)=>{prompt=JSON.parse(options.body).contents[0].parts[0].text;return {ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({priority_products:[{product_id:"p1",conclusion:"数据不足，暂无法判断",why_priority:"待补数据",evidence:[]}]})}]}}]})};}});
  assert.match(prompt,/上次结果纠错/);
  assert.match(prompt,/字段缺失/);
  assert.equal(result.author,"chatgpt-web");
  assert.equal(result.market_and_competition.conclusion,"首次分析结论");
  assert.equal(result.priority_products[0].product_id,"p1");
});
