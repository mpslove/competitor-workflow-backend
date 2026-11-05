import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { selectedSnapshots } from "./chatgpt-web-evidence.mjs";
import { reportEvidenceLinkage } from "./report-evidence-linkage.mjs";
import {
  chatGptWebAnalysisJobsDir,
  chatGptWebBusinessAnalysisConfigured,
  chatGptWebWorkerBasePort,
  chatGptWebWorkerCount,
  contentCenterRoot,
} from "./config.mjs";
import {
  compactGeminiBusinessAnalysisRequest,
  downgradeUnsupportedMonitoringEvidence,
  normalizeCombinedSnapshotAnalysisShapes,
  sanitizeGeminiProductOverviewAnalysis,
} from "./gemini-business-analysis.mjs";
import { CODEX_MONITORING_ANALYSIS_SCHEMA, MONITORING_ANALYSIS_AI_AUTHOR } from "./codex-monitoring-analysis.mjs";
import { CODEX_PRODUCT_ANALYSIS_SCHEMA, PRODUCT_ANALYSIS_AI_AUTHOR } from "./codex-product-analysis.mjs";

const execFileAsync=promisify(execFile);
const text=value=>String(value??"").trim();
const sha256=value=>createHash("sha256").update(String(value)).digest("hex");
const WEB_TASK_PROTOCOL_VERSION="module-markdown-batched-files-v6";

function webIdentity(request={},kind="product_overview"){
  const monitoring=kind==="monitoring";
  return {
    schemaVersion:monitoring?CODEX_MONITORING_ANALYSIS_SCHEMA:CODEX_PRODUCT_ANALYSIS_SCHEMA,
    status:"completed",
    author:monitoring?MONITORING_ANALYSIS_AI_AUTHOR:PRODUCT_ANALYSIS_AI_AUTHOR,
    ...(monitoring?{module:text(request.module)}:{}),
    monitorId:text(request.monitorId||request.input?.monitorId),
    promptId:text(request.promptId),
    promptVersion:text(request.promptVersion),
    promptHash:text(request.promptHash),
    inputFingerprint:text(request.inputFingerprint),
    generatedAt:new Date().toISOString(),
    analysisProvider:"chatgpt-web",
    modelLabel:"ChatGPT Web",
  };
}

export function buildChatGptWebBusinessAnalysisInput(request={},kind="product_overview"){
  const input=request.input||{};
  if(["competitor_monitoring","competitor_shop_monitoring"].includes(request.module))return [
    request.module==="competitor_shop_monitoring"?"【竞品店铺轻量快照对比与商品联动】":"【竞品轻量快照对比】",
    `商品：${text(input.archive?.product?.name)||"未填写"}；目标市场：${text(input.archive?.targetMarket)||"未填写"}`,
    "仅使用附件 snapshot-comparison.json：简要建档、已选商品与店铺身份、上次与本次快照、变化数据及证据索引。",
    request.module==="competitor_shop_monitoring"?"按竞品店动作简报提示词输出五章：店铺动作摘要、哪家店在行动、商品与店铺联动、运营行动、详细解释。汇总快照仅提供动作线索；销量和GMV是经营结果，不能当作已确认动作。":"按竞品对比提示词输出；仅一份快照时说明基线，累计字段差值不解释为周期销量，关联变化不解释为因果。",
    "不引用其他会话、商品总表、店铺详情或其他阶段报告。结果按本次模块的提示词回填。",
    `本次数据版本：${text(request.inputFingerprint)}`,
  ].join("\n");
  const archive=structuredClone(input.archive||{}),product=archive.product||{},verified=input.verifiedZhengheDiscoveryExport||input.verifiedOfficialXlsx||{};
  delete product.imageUrl;
  const snapshots=selectedSnapshots(input),productSnapshots=snapshots.products||{},shopSnapshots=snapshots.shops||{};
  const productSnapshotCount=Object.values(productSnapshots).reduce((sum,rows)=>sum+(Array.isArray(rows)?rows.length:0),0);
  const shopSnapshotCount=Object.values(shopSnapshots).reduce((sum,rows)=>sum+(Array.isArray(rows)?rows.length:0),0);
  const archiveLines=[
    `商品名称：${text(product.name)||"未填写"}`,
    `目标市场：${text(archive.targetMarket)||text(archive.market)||text(archive.scanMarket)||"未填写"}`,
    `扫描市场：${text(archive.scanMarket)||"未填写"}`,
    `类目：${text(product.category)||"未填写"}`,
    `品牌：${text(product.brand)||"未填写"}`,
    `当前/计划售价：${text(product.currentPrice||product.plannedPrice)||"未填写"} ${text(product.currency)}`.trim(),
    `商品描述：${text(product.description)||"未填写"}`,
    `关键词：${Array.isArray(product.keywords)?product.keywords.join("、"):text(product.keywords)||"未填写"}`,
    `分析目标：${Array.isArray(archive.analysisGoals)?archive.analysisGoals.join("、"):"未填写"}`,
    `备注：${text(archive.notes)||"未填写"}`,
  ];
  const sourceNames=(request.sourceFiles||[]).map(file=>String(file).split(/[\\/]/).at(-1));
  return [
    "【商品建档信息】",
    ...archiveLines,
    "",
    "【采集数据摘要】",
    `郑和商品总表：${verified.status==="verified"?"已校验":"未校验"}；${verified.rowCount??0} 行；${verified.productCount??0} 个商品`,
    `已选监控对象：${input.monitoredObjects?.productIds?.length||0} 个商品，${input.monitoredObjects?.shopIds?.length||0} 个店铺`,
    `FastMoss 快照：${productSnapshotCount} 条商品快照，${shopSnapshotCount} 条店铺快照`,
    `分析阶段：${text(input.analysisPhase)||"snapshot_screening"}`,
    ...(request.module==="priority_detail_synthesis"?["【本次重点店铺详情】",...(input.priorityDetailResearch?.officialDetails||[]).map(detail=>`${detail.objectId}：${Object.entries(detail.moduleStatuses||{}).map(([name,value])=>`${name} ${value.rowCount??"未采集"} 行${value.file?`（附件 ${path.basename(value.file)}）`:""}`).join("；")}`)]:[]),
    `数据缺口：${Array.isArray(input.dataGaps)&&input.dataGaps.length?input.dataGaps.join("；"):"无"}`,
    "",
    "【随消息上传的原始资料】",
    `商品原图：${input.productImageEvidence?.imageUrl||input.archive?.product?.imageUrl?"随附件提供":"未提供"}`,
    `郑和官方 XLSX：${sourceNames.length?sourceNames.join("、"):"未提供"}`,
    `FastMoss 快照数据：${productSnapshotCount+shopSnapshotCount?"已附 JSON 文件":"尚无可上传快照"}`,
    "完整建档、采集事实及详情数据：analysis-evidence.json",
    `本次数据版本：${text(request.inputFingerprint)}`,
  ].join("\n");
}

function extractJson(value){
  const source=text(value).replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/i,"");
  try{return JSON.parse(source);}
  catch{
    const start=source.indexOf("{");
    if(start>=0){
      let depth=0,inString=false,escaped=false;
      for(let index=start;index<source.length;index+=1){
        const char=source[index];
        if(inString){if(escaped)escaped=false;else if(char==="\\")escaped=true;else if(char==='"')inString=false;continue;}
        if(char==='"'){inString=true;continue;}
        if(char==="{")depth+=1;
        else if(char==="}"&&--depth===0)return JSON.parse(source.slice(start,index+1));
      }
    }
    throw Object.assign(new Error("网页 GPT 没有返回可解析的 JSON"),{code:"chatgpt_web_invalid_json"});
  }
}

const cleanBlock=value=>text(value).replace(/\n{3,}/g,"\n\n");
function narrativeBlock(source,start,end=[]){
  const begin=source.search(start);if(begin<0)return "";
  const tail=source.slice(begin).replace(start,"").trim();
  const positions=end.map(pattern=>tail.search(pattern)).filter(index=>index>=0);
  return cleanBlock(positions.length?tail.slice(0,Math.min(...positions)):tail);
}
function firstLineValue(source,label){return text(source.match(new RegExp(`(?:^|\\n)${label}：([^\\n]+)`,"m"))?.[1]);}
const listFromBlock=value=>cleanBlock(value).split(/\n\s*\n/).map(text).filter(Boolean).slice(0,3);
const checks=value=>text(value).split(/[、，；,]/).map(text).filter(Boolean);

/** Convert the prompt's human-readable report into the existing workbench
 * fields. This is a transport adapter only: every displayed conclusion remains
 * verbatim from the single ChatGPT reply and no second AI turn is introduced. */
export function parseChatGptWebNarrativeProductAnalysis(value,request={}){
  const source=String(value||"").trim(),archive=request.input?.archive||{},product=archive.product||{},recognition=request.input?.productImageEvidence?.recognition||{};
  const marketBlock=narrativeBlock(source,/【市场状态】[^\n]*\n?/,[/【当前决策】/]);
  const decisionBlock=narrativeBlock(source,/【当前决策】[^\n]*\n?/,[/\n重点竞品\n/,/【价格分析】/]);
  const priceBlock=narrativeBlock(source,/【价格分析】[^\n]*\n?/,[/【跨国验证】/]);
  const crossBlock=narrativeBlock(source,/【跨国验证】[^\n]*\n?/,[/\n机会\n/]);
  const opportunityBlock=narrativeBlock(source,/\n机会\n/,[/\n风险\n/]);
  const riskBlock=narrativeBlock(source,/\n风险\n/,[/【当前处理】/]);
  const currentBlock=narrativeBlock(source,/【当前处理】[^\n]*\n?/,[/【P0｜经营动作】/]);
  const p0=narrativeBlock(source,/【P0｜经营动作】[^\n]*\n?/,[/【P1｜关键情报动作】/]);
  const p1=narrativeBlock(source,/【P1｜关键情报动作】[^\n]*\n?/,[/【P2｜关键情报动作】/,/【进入下一阶段的条件】/]);
  const p2=narrativeBlock(source,/【P2｜关键情报动作】[^\n]*\n?/,[/【进入下一阶段的条件】/]);
  const status=text(source.match(/【市场状态】\s*([^\n]+)/)?.[1])||"⚪ 数据不足";
  const decision=text(source.match(/【当前决策】\s*([^\n]+)/)?.[1])||"⚪ 先补数据";
  const stage=firstLineValue(currentBlock,"阶段")||(/先补数据|待补数据/.test(decisionBlock)?"待补数据":"待评估");
  const nextStage=/小规模测试|测试准备/.test(`${decisionBlock}${p0}`)?"测试准备":"待评估";
  const prioritySource=narrativeBlock(source,/\n重点竞品\n/,[/运营需要进一步拆解的问题：/,/【价格分析】/]);
  const priority=[];const pattern=/(?:^|\n)([^\n｜]+)｜([^\n｜]+)｜([^\n]+)\n+为什么看：([^\n]+)\n+重点看：([^\n]+)/g;let match;
  while((match=pattern.exec(prioritySource))&&priority.length<3)priority.push({product_id:"",product:text(match[1]),market:text(match[2]),store:text(match[3]),relevance:"pending",core_metrics:{},reason_to_watch:text(match[4]),what_to_check:checks(match[5]),evidence:[]});
  const facts=Array.isArray(request.input?.officialProductFacts)?request.input.officialProductFacts:[];
  for(const row of priority){
    const wantedTitle=row.product.normalize("NFKC").toLowerCase(),wantedStore=row.store.normalize("NFKC").toLowerCase();
    const matches=facts.filter(fact=>{const title=text(fact.title||fact.name).normalize("NFKC").toLowerCase(),store=text(fact.shop||fact.shopName).normalize("NFKC").toLowerCase();return (title===wantedTitle||title.startsWith(wantedTitle)||wantedTitle.startsWith(title))&&store===wantedStore;});
    if(matches.length===1){row.product_id=text(matches[0].productId);row.market=text(matches[0].market||matches[0].marketCode)||row.market;}
  }
  const question=text(source.match(/(?:【)?运营需要进一步拆解的问题(?:】)?[：:]?\s*\n?([^\n]+)/)?.[1]);
  const dimensions=checks(source.match(/重点比较：\s*([^\n]+)/)?.[1]);
  const leadingMarket=firstLineValue(crossBlock,"暂定领先市场")||firstLineValue(crossBlock,"领先市场")||"未采集";
  const conditions=narrativeBlock(source,/【进入下一阶段的条件】[^\n]*\n?/,[]).split(/\n/).map(text).filter(Boolean);
  const action=(block,priorityLabel)=>({
    priority:priorityLabel,action:text(block.split(/\n/).find(line=>new RegExp(`^${priorityLabel}｜`).test(line))?.replace(new RegExp(`^${priorityLabel}｜`),""))||"补齐当前分析所需信息",
    target:firstLineValue(block,"重点看")||firstLineValue(source,"商品")||text(product.name)||"当前商品",
    reason:firstLineValue(block,"为什么")||firstLineValue(block,"现在做")||cleanBlock(block),
    check:checks(firstLineValue(block,"重点看")||firstLineValue(block,"进入下一阶段前需要确认")),
    expected_output:firstLineValue(block,"完成后")||"更新工作台判断",
    next_decision:firstLineValue(block,"完成后")||`进入${nextStage}`,
    evidence:[],
  });
  const rawProducts=Number(source.match(/搜索原始商品：\s*([\d,]+)/)?.[1]?.replace(/,/g,""))||request.input?.verifiedOfficialXlsx?.productCount||null;
  const direct=Number(source.match(/确认直接同款：\s*([\d,]+)/)?.[1]?.replace(/,/g,""))||null;
  const overviewConclusion=marketBlock||"数据不足，暂无法判断";
  return {
    target_product:(firstLineValue(source,"商品").split("｜")[0]||text(product.name)||"未采集"),target_market:firstLineValue(source,"市场")||text(archive.market)||"未采集",my_price:firstLineValue(source,"我的售价")||product.currentPrice||product.plannedPrice||null,
    product_identification:{structure:text(recognition.productForm||recognition.description)||"商品结构待确认",core_function:text(recognition.coreFunction)||text(product.coreFunction)||"待确认",usage_scenario:Array.isArray(recognition.usageScenarios)?recognition.usageScenarios.join("、"):text(recognition.usageScenarios||product.usageScenarios)||"待确认",uncertainty:source.split(/\n\n/).find(row=>/冲突|待确认/.test(row))||"以商品建档与原图为准",evidence:[]},
    market_status:{status,conclusion:overviewConclusion,confidence:/数据不足|待确认|冲突/.test(`${status}${marketBlock}`)?"insufficient":"medium",evidence:[]},
    current_decision:{status:decision,reason:decisionBlock||"按网页 GPT 当前结论执行",confidence:/先补数据|暂不/.test(decision)?"insufficient":"medium",evidence:[]},
    operation_stage:{current_stage:stage,next_stage:nextStage,stage_reason:currentBlock||decisionBlock,entry_requirements:conditions.length?conditions:checks(firstLineValue(p0,"进入下一阶段前需要确认")),evidence:[]},
    market_overview:{raw_products:rawProducts,direct_competitors:direct,similar_competitors:null,valid_competitors:null,valid_stores:null,sales:null,top1_share:null,top3_share:null,decision_metrics:[]},
    priority_competitors:priority,difference_question:{question,products_to_compare:priority.map(row=>row.product),dimensions_to_check:dimensions,evidence:[]},
    price_analysis:{status:text(source.match(/【价格分析】\s*([^\n]+)/)?.[1])||"⚪ 数据不足，暂无法判断",my_price:firstLineValue(source,"我的售价")||null,direct_competitor_count:direct,price_min:null,price_median:null,price_max:null,main_price_band:null,price_position:priceBlock||"数据不足，暂无法判断",confidence:/数据不足|暂无法/.test(priceBlock)?"insufficient":"medium",conclusion:priceBlock||"数据不足，暂无法判断",evidence:[]},
    content_signal:{status:"以网页 GPT 报告为准",conclusion:source.split(/\n\n/).find(row=>/FastMoss|视频|达人/.test(row))||"数据不足，暂无法判断",evidence:[]},
    cross_country_signal:{leading_market:leadingMarket,direct_competitors:null,stores:null,sales:null,top1_share:null,top3_share:null,creators:null,videos:null,lives:null,conclusion:crossBlock||"数据不足，暂无法判断",limitations:listFromBlock(crossBlock).filter(row=>/限制|集中|不能/.test(row)),what_to_learn:listFromBlock(crossBlock).filter(row=>/学|研究|重点/.test(row)),evidence:[]},
    opportunities:listFromBlock(opportunityBlock).map(conclusion=>({conclusion,evidence:[]})),risks:listFromBlock(riskBlock).map(conclusion=>({conclusion,evidence:[]})),
    data_gaps:(request.input?.dataGaps||[]).map(missing_data=>({missing_data,impact:"影响当前判断置信度",next_action:"按网页 GPT 报告补齐对应信息"})),data_quality_warning:source.split(/\n\n/).filter(row=>/冲突|失真|不可直接|不能直接/.test(row)).slice(0,5),
    business_action:{priority:"P0",action:text(p0.split(/\n/).find(line=>/^P0｜/.test(line))?.replace(/^P0｜/,""))||"执行网页 GPT 的当前处理",current_stage:stage,next_stage:nextStage,reason:firstLineValue(p0,"现在做")||p0||currentBlock,required_inputs:checks(firstLineValue(p0,"进入下一阶段前需要确认")),entry_requirements:conditions.length?conditions:checks(firstLineValue(p0,"进入下一阶段前需要确认")),handoff_module:"商品总览",evidence:[]},
    intelligence_actions:[p1&&action(p1,"P1"),p2&&action(p2,"P2")].filter(Boolean),raw_report:source,
  };
}

function narrativeSection(source,title,nextTitles=[]){
  const escaped=String(title).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),next=nextTitles.map(item=>String(item).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
  return narrativeBlock(String(source||""),new RegExp(`【${escaped}】[^\\n]*\\n?`),next.map(item=>new RegExp(`【${item}】`)));
}
function labeledNarrative(source,label,nextLabels=[]){
  const escaped=String(label).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),next=nextLabels.map(item=>String(item).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
  return narrativeBlock(String(source||""),new RegExp(`(?:^|\\n)(?:#{1,4}\\s*)?${escaped}[：:]?\\s*\\n?`,"m"),next.map(item=>new RegExp(`(?:^|\\n)(?:#{1,4}\\s*)?${item}[：:]?`,"m")));
}
function resolveNarrativeEntityId(request,type,name,id){
  const cleaned=text(id).replace(/[`*]/g,"").replace(/^(?:商品|店铺)\s*ID\s*[:：]?\s*/i,"");
  // 报告使用平台 ID，监控对象可能以店名作为内部 ID；先映射到当前对象。
  // 只接受唯一的精确店名，不用模糊匹配把推荐绑定到另一个店铺。
  if(type==="shop"){
    const normalize=value=>text(value).normalize("NFKC").replace(/\s+/g," ").toLowerCase();
    const candidates=request.input?.competitorShops||[];
    const matches=candidates.filter(row=>normalize(row.identity?.name||row.name)===normalize(name)&&normalize(name));
    if(matches.length===1)return text(matches[0].shopId||matches[0].identity?.shopId||matches[0].identity?.id);
    const byId=candidates.filter(row=>text(row.shopId||row.identity?.shopId||row.identity?.id)===cleaned);
    if(byId.length===1)return cleaned;
    return "";
  }
  if(cleaned&& !/^未/.test(cleaned)&&!/^店铺\s/.test(cleaned))return cleaned;
  if(/^店铺\s/.test(cleaned))name=cleaned.replace(/^店铺\s+/,"");
  const wanted=text(name).normalize("NFKC").toLowerCase();if(!wanted)return "";
  const rows=type==="product"?(request.input?.competitorProducts||[]):(request.input?.competitorShops||[]);
  const matches=rows.filter(row=>{const identity=row?.identity||{},candidate=text(identity.name||identity.title||row?.name||row?.title).normalize("NFKC").toLowerCase();return candidate&&(candidate===wanted||candidate.startsWith(wanted)||wanted.startsWith(candidate));});
  if(matches.length!==1)return "";
  const row=matches[0],identity=row?.identity||{};
  return text(type==="product"?(row.productId||identity.productId||identity.id):(row.shopId||identity.shopId||identity.sourceShopId||identity.id));
}
export function narrativeRelatedProductIds(value,request={}){
  const known=(request.input?.competitorProducts||[]).map(row=>text(row.productId||row.identity?.productId||row.identity?.id)).filter(Boolean);
  const tokens=new Set(String(value||'').match(/[\p{L}\p{N}_-]+/gu)||[]);
  return [...new Set(known.filter(id=>tokens.has(id)))];
}
function parsePriorityNarrative(block,type,request){
  const rows=[],parts=String(block||"").split(/\n(?=[^\n：:]{1,160}[｜|][^\n]+[｜|](?:P[0-2]|[^\n]+[｜|]P[0-2]))/);
  for(const part of parts){
    const lines=part.split(/\n/).map(text).filter(Boolean),header=lines[0]||"",cells=header.split(/[｜|]/).map(text);
    const priorityIndex=cells.findIndex(cell=>/^P[0-2](?:$|[（(])/.test(cell));if(priorityIndex<0)continue;
    cells[priorityIndex]=cells[priorityIndex].slice(0,2);
    const field=label=>text(lines.find(line=>new RegExp(`^${label}[：:]`).test(line))?.replace(new RegExp(`^${label}[：:]`),""));
    if(type==="shop"){
      const name=cells[0],shopId=resolveNarrativeEntityId(request,"shop",name,cells[1]);if(!shopId)continue;
      rows.push({shop_id:shopId,name,priority:cells[priorityIndex],related_product_ids:narrativeRelatedProductIds(field("关联商品 ID")||field("关联商品ID"),request),conclusion:field("本周期事实")||field("为什么重点")||"数据不足，暂无法判断",why_priority:field("为什么重点")||"数据不足，暂无法判断",detail_focus:checks(field("重点采集")),validation_question:field("验证问题")||"待详情验证",confidence:"medium",evidence:[]});
    }else{
      const name=cells[0],productId=resolveNarrativeEntityId(request,"product",name,cells[1]),shopId=resolveNarrativeEntityId(request,"shop","",cells[2]);if(!productId)continue;
      rows.push({product_id:productId,name,shop_id:shopId,priority:cells[priorityIndex],conclusion:field("发生了什么")||field("为什么重要")||"数据不足，暂无法判断",why_priority:field("为什么重要")||"数据不足，暂无法判断",detail_focus:checks(field("详情重点")),validation_question:field("验证问题")||"待详情验证",confidence:"medium",evidence:[]});
    }
  }
  return rows;
}

/** Adapt the prompt's Chinese, operator-facing joint report to the existing
 * persistence records. The original prose is retained in raw_report fields;
 * this adapter does not ask ChatGPT for a second response or impose JSON. */
export function parseUnifiedPriorityShops(source,request={}){
  const section=String(source).match(/^(?:#{2,3}\s+)?(?:(?:三|七)、|4[｜|])?重点店铺与详情研究问题\s*\n([\s\S]*?)(?=^(?:##\s+)?(?:[45][｜|]价格判断|四、风险与缺口|八、)|$(?![\s\S]))/m)?.[1]||"";
  const active=section.split(/^(?:#{2,6}\s*)?暂不深挖/m)[0];
  // v3.5 is a fixed card table; keep the old narrative adapter below for
  // reading saved v3.4 reports without inventing or renaming selected targets.
  const cardHeaders=['店铺ID','店铺','市场','优先级','短标题','已有发现','为什么重点','验证问题','必要详情','关联商品ID','来源'];
  const cardCells=line=>line.trim().replace(/^\|/,'').replace(/\|$/,'').split(/(?<!\\)\|/).map(value=>text(value.replace(/\*\*|`/g,'')));
  const cardLines=active.split('\n'),cardHeader=cardLines.findIndex(line=>{
    if(!line.trim().startsWith('|'))return false;
    const cells=cardCells(line);return cells.length===cardHeaders.length&&cells.every((cell,index)=>cell===cardHeaders[index]);
  });
  if(cardHeader>=0){
    const candidates=request.input?.competitorShops||[],products=request.input?.competitorProducts||[],rows=[],seen=new Set();
    const normalize=value=>text(value).normalize('NFKC').toLowerCase();
    const separator=cardCells(cardLines[cardHeader+1]||'');
    if(separator.length!==cardHeaders.length||!separator.every(cell=>/^:?-{3,}:?$/.test(cell)))return [];
    for(const line of cardLines.slice(cardHeader+2)){
      if(!line.trim().startsWith('|'))break;
      const cells=cardCells(line);if(cells.length!==cardHeaders.length)continue;
      const row=Object.fromEntries(cardHeaders.map((header,index)=>[header,cells[index]])),id=row['店铺ID'],name=row['店铺'];
      const candidate=candidates.find(item=>text(item.shopId||item.identity?.shopId||item.identity?.id)===id&&normalize(item.identity?.name||item.name)===normalize(name));
      if(!candidate||seen.has(id)||!/^P[0-2]$/.test(row['优先级'])||!row['已有发现']||!row['为什么重点']||!row['验证问题']||!row['必要详情'])continue;
      seen.add(id);
      const related=narrativeRelatedProductIds(row['关联商品ID'],request).filter(productId=>{
        const product=products.find(item=>text(item.productId||item.identity?.productId||item.identity?.id)===productId),identity=product?.identity||{};
        const explicit=[...new Set([identity.shopId,product?.current?.shopId].map(text).filter(Boolean))];
        if(explicit.length)return explicit.length===1&&explicit[0]===id;
        const shopNames=[identity.shop,product?.current?.shop].map(normalize).filter(Boolean);
        return shopNames.length>0&&shopNames.every(value=>value===normalize(name))&&candidates.filter(item=>normalize(item.identity?.name||item.name)===normalize(name)).length===1;
      });
      rows.push({shop_id:id,name,priority:row['优先级'],short_title:row['短标题'],related_product_ids:related,conclusion:row['已有发现'],why_priority:row['为什么重点'],detail_focus:row['必要详情'].split(/[、，；,;]+/).map(text).filter(Boolean),validation_question:row['验证问题'],confidence:'medium',evidence:[]});
    }
    return rows;
  }
  const normalized=active.split('\n').map(line=>{
    const plain=line.replace(/^#{1,6}\s*/,"").replace(/\*\*/g,"").trim();
    const cells=plain.split(/[｜|]/).map(text);
    if(cells.length===4&&/^P[0-2]$/.test(cells[3]))return `${cells[0]}｜${cells[2]}｜${cells[3]}`;
    return plain.replace(/^已有发现[：:]/,'本周期事实：').replace(/^必要详情[：:]/,'重点采集：').replace(/^关联商品[：:]/,'关联商品 ID：');
  }).join('\n');
  const seen=new Set();
  return parsePriorityNarrative(normalized,'shop',request).filter(shop=>{
    const candidates=request.input?.competitorShops||[];
    const valid=candidates.some(row=>String(row.shopId||row.identity?.shopId||row.identity?.id||'')===shop.shop_id&&text(row.identity?.name||row.name).normalize('NFKC').toLowerCase()===shop.name.normalize('NFKC').toLowerCase());
    if(!valid||seen.has(shop.shop_id))return false;seen.add(shop.shop_id);return true;
  });
}

export function parseChatGptWebNarrativeSnapshotAnalysis(value,request={}){
  const source=String(value||"").trim(),productBlock=narrativeSection(source,"商品总览",["竞品监控","竞品店监控","联合筛选结论","数据缺口","下一步行动"]),competitorBlock=narrativeSection(source,"竞品监控",["竞品店监控","联合筛选结论","数据缺口","下一步行动"]),shopBlock=narrativeSection(source,"竞品店监控",["联合筛选结论","数据缺口","下一步行动"]),jointBlock=narrativeSection(source,"联合筛选结论",["数据缺口","下一步行动"]),gapBlock=narrativeSection(source,"数据缺口",["下一步行动"]),actionBlock=narrativeSection(source,"下一步行动",[]);
  const archive=request.input?.archive||{},targetProduct=text(archive.product?.name)||"未采集",targetMarket=text(archive.market||archive.targetMarket||archive.scanMarket)||"未采集",productOverview=parseChatGptWebNarrativeProductAnalysis(productBlock||source,request);
  const productArea=labeledNarrative(competitorBlock,"重点变化商品",["价格变化","内容变化","跨国信号","暂时继续监控的商品","结论与行动"]),shopArea=labeledNarrative(shopBlock,"重点店铺",["暂时继续监控的店铺","店铺总体变化","跨国店铺观察"]),priorityProducts=parsePriorityNarrative(productArea||competitorBlock,"product",request),priorityShops=parsePriorityNarrative(shopArea||shopBlock,"shop",request);
  if(/^(?:#{2,3}\s+)?(?:(?:三|七)、|4[｜|])?重点店铺与详情研究问题/m.test(source))priorityShops.splice(0,priorityShops.length,...parseUnifiedPriorityShops(source,request));
  const competitorMarket=labeledNarrative(competitorBlock,"市场变化",["重点变化商品","价格变化","内容变化","跨国信号"]),competitorPrice=labeledNarrative(competitorBlock,"价格变化",["内容变化","跨国信号","暂时继续监控的商品"]),competitorContent=labeledNarrative(competitorBlock,"内容变化",["跨国信号","暂时继续监控的商品"]),competitorCross=labeledNarrative(competitorBlock,"跨国信号",["暂时继续监控的商品","结论与行动"]);
  const shopStatus=labeledNarrative(shopBlock,"店铺总体变化",["规模与增长","经营动作","商品—店铺—内容联合信号","跨国店铺观察","重点店铺"]),shopGrowth=labeledNarrative(shopBlock,"规模与增长",["经营动作","商品—店铺—内容联合信号","跨国店铺观察","重点店铺"]),shopActivity=labeledNarrative(shopBlock,"经营动作",["商品—店铺—内容联合信号","跨国店铺观察","重点店铺"]),shopCross=labeledNarrative(shopBlock,"跨国店铺观察",["重点店铺","暂时继续监控的店铺"]);
  const gaps=[...String(gapBlock||"").split(/\n/).map(line=>text(line.replace(/^[-*•\d.、\s]+/,""))).filter(Boolean),...(request.input?.dataGaps||[])].map(missing_data=>({missing_data,impact:"影响当前判断置信度",next_action:"按分析结果补齐对应信息"}));
  const opportunityRows=productOverview.opportunities||[],riskRows=productOverview.risks||[],marketConclusion=competitorMarket||productOverview.market_status?.conclusion||"数据不足，暂无法判断",shopConclusion=shopStatus||"数据不足，暂无法判断";
  return {
    target_product:targetProduct,target_market:targetMarket,
    product_overview:{...productOverview,raw_report:productBlock||source},
    competitor_monitoring:{target_product:targetProduct,target_market:targetMarket,my_price:productOverview.my_price??null,market_status:{conclusion:marketConclusion,confidence:/数据不足|基线/.test(marketConclusion)?"insufficient":"medium",evidence:[]},competitor_movers:priorityProducts,price_analysis:{conclusion:competitorPrice||"数据不足，暂无法判断",confidence:/数据不足|基线/.test(competitorPrice)?"insufficient":"medium",evidence:[]},content_signal:{conclusion:competitorContent||"数据不足，暂无法判断",evidence:[]},cross_country_signal:competitorCross?[{conclusion:competitorCross,evidence:[]}]:[],opportunities:opportunityRows,risks:riskRows,data_gaps:gaps,actions:[],raw_report:competitorBlock},
    competitor_shop_monitoring:{target_product:targetProduct,target_market:targetMarket,monitor_status:{is_baseline:/基线/.test(shopConclusion),conclusion:shopConclusion,confidence:/数据不足|基线/.test(shopConclusion)?"insufficient":"medium",evidence:[]},market_store_summary:{summary:shopGrowth||shopConclusion},priority_stores:priorityShops,growth_signals:shopGrowth?[{conclusion:shopGrowth,evidence:[]}]:[],activity_signals:shopActivity?[{conclusion:shopActivity,evidence:[]}]:[],cross_country_signals:shopCross?[{conclusion:shopCross,evidence:[]}]:[],data_quality_warnings:[],data_gaps:gaps,actions:[],raw_report:shopBlock},
    screening_conclusion:{conclusion:jointBlock||"数据不足，暂无法判断",priority_count_reason:jointBlock||"由网页 GPT 根据当前资料判断",confidence:/数据不足|基线/.test(jointBlock)?"insufficient":"medium",evidence:[]},
    market_and_competition:{sample_scope:"当前建档、郑和商品总表与已选 FastMoss 快照",market_position:marketConclusion,conclusion:marketConclusion,limitations:gaps.map(row=>row.missing_data),confidence:/数据不足|基线/.test(marketConclusion)?"insufficient":"medium",evidence:[]},
    product_and_shop_joint_signals:[],priority_products:priorityProducts,priority_shops:priorityShops,continue_monitoring:{products:[],shops:[]},content_and_creator_signals:{video_signal:competitorContent||"未采集",creator_signal:competitorContent||"未采集",live_signal:competitorContent||"未采集",conclusion:competitorContent||"数据不足，暂无法判断",limitations:[],evidence:[]},opportunities:opportunityRows,risks:riskRows,data_gaps:gaps,actions:[],raw_report:source,action_report:actionBlock,
  };
}

function normalizeResult(request={},raw={},kind="product_overview"){
  const parsed=raw?.analysis&&typeof raw.analysis==="object"?raw.analysis:raw;
  if(kind==="monitoring"&&text(parsed.raw_report)){
    for(const key of ['competitor_monitoring','competitor_shop_monitoring'])if(parsed[key]?.raw_report)parsed[key].projectionVersion=1;
    return {...parsed,projectionVersion:1,...webIdentity(request,kind)};
  }
  const shaped=kind==="monitoring"&&text(request.module)==="snapshot_screening"?normalizeCombinedSnapshotAnalysisShapes(parsed,request):parsed;
  const analysis=kind==="monitoring"?downgradeUnsupportedMonitoringEvidence(shaped,request):sanitizeGeminiProductOverviewAnalysis(shaped,request);
  if(kind==="monitoring"&&text(request.module)==="snapshot_screening"&&analysis?.product_overview){
    analysis.product_overview=sanitizeGeminiProductOverviewAnalysis(analysis.product_overview,request);
  }
  const archiveProduct=request.input?.archive?.product||{};
  const cleaning=kind==="product_overview"&&Array.isArray(request.outputSeed?.competitor_cleaning)
    ?request.outputSeed.competitor_cleaning
    :analysis?.competitor_cleaning;
  return {...analysis,...webIdentity(request,kind),target_product:text(analysis?.target_product||archiveProduct.name)||"未采集",target_market:text(analysis?.target_market||request.input?.archive?.market||request.input?.archive?.targetMarket)||"未采集",...(kind==="product_overview"?{competitor_cleaning:cleaning}:{})};
}

async function writeJsonAtomic(file,value){
  await mkdir(path.dirname(file),{recursive:true});
  const temporary=`${file}.${process.pid}.tmp`;
  await writeFile(temporary,`${JSON.stringify(value,null,2)}\n`,"utf8");
  await rename(temporary,file);
}

function taskIdentity(request={},kind="product_overview"){
  return `webgpt_${sha256(JSON.stringify({protocol:WEB_TASK_PROTOCOL_VERSION,monitorId:request.monitorId,module:request.module,kind,inputFingerprint:request.inputFingerprint,promptHash:request.promptHash})).slice(0,32)}`;
}

export function analysisRoundKey(request={}){
  const stageOne=request.module==="priority_detail_synthesis"?request.input?.stageOneGeminiResult:null;
  const anchor=stageOne?.inputFingerprint&&stageOne?.promptHash?stageOne:request;
  return sha256(JSON.stringify({monitorId:text(request.monitorId||request.input?.monitorId),inputFingerprint:text(anchor.inputFingerprint),promptHash:text(anchor.promptHash)}));
}

function productSessionPath(request={}){
  return path.join(chatGptWebAnalysisJobsDir,"round-sessions",analysisRoundKey(request)+".json");
}

async function readProductSession(request={}){
  const saved=await readFile(productSessionPath(request),"utf8").then(JSON.parse).catch(()=>null);
  if(saved?.roundKey===analysisRoundKey(request)&&saved?.conversationUrl&&saved?.workerId)return saved;
  return null;
}

async function runWebTask(request,kind,repair=null){
  if(!chatGptWebBusinessAnalysisConfigured)throw Object.assign(new Error("网页 GPT 经营分析未启用"),{status:503,code:"chatgpt_web_not_configured"});
  const baseTaskId=taskIdentity(request,kind),taskId=repair?reportRepairTaskId(baseTaskId,repair.sourceHash):baseTaskId,jobDir=path.join(chatGptWebAnalysisJobsDir,taskId),resultPath=path.join(jobDir,"result.json");
  const existing=await readFile(resultPath,"utf8").then(JSON.parse).catch(()=>null);
  if(existing?.response){
    if(existing.conversationUrl&&existing.workerId)await writeJsonAtomic(productSessionPath(request),{schemaVersion:"chatgpt-round-session.v1",roundKey:analysisRoundKey(request),protocolVersion:WEB_TASK_PROTOCOL_VERSION,monitorId:text(request.monitorId||request.input?.monitorId),workerId:text(existing.workerId),conversationUrl:text(existing.conversationUrl),promptHash:text(request.promptHash),updatedAt:text(existing.completedAt)||new Date().toISOString()});
    return existing;
  }
  await mkdir(jobDir,{recursive:true});
  const productSession=await readProductSession(request);
  await writeJsonAtomic(path.join(jobDir,"request.json"),{
    taskId,kind,protocolVersion:WEB_TASK_PROTOCOL_VERSION,request,
    masterPrompt:text(request.prompt)+(repair?'\n\n'+repair.instructions:''),
    ...(repair?{repairOf:repair.sourceHash,repairErrors:repair.errors}:{}),
    analysisInput:buildChatGptWebBusinessAnalysisInput(request,kind),
    // Reuse only this analysis round. Retries retain their task progress;
    // changed evidence or screening prompt gets a fresh idle worker session.
    resumeConversationUrl:text(productSession?.conversationUrl),
    preferredWorkerId:text(productSession?.workerId),
    createdAt:new Date().toISOString(),
  });
  const runner=path.join(path.dirname(fileURLToPath(import.meta.url)),"chatgpt-web-worker-task-runner.mjs");
  let candidates=(await Promise.all(Array.from({length:chatGptWebWorkerCount},async(_,index)=>{
    const number=index+1,endpoint=`http://127.0.0.1:${chatGptWebWorkerBasePort+index}`;
    try{const response=await fetch(`${endpoint}/json/version`,{signal:AbortSignal.timeout(1200)});return response.ok?number:null;}catch{return null;}
  }))).filter(Boolean);
  if(!candidates.length)throw Object.assign(new Error("商品内容生产中心的共享 Worker 浏览器均未启动"),{status:503,code:"chatgpt_web_workers_offline"});
  const taskProgress=await readFile(path.join(jobDir,"progress.json"),"utf8").then(JSON.parse).catch(()=>null);
  const boundWorkerId=text(productSession?.workerId||taskProgress?.workerId);
  const preferredNumber=Number.parseInt(boundWorkerId.replace(/^worker-/,""),10);
  if(Number.isInteger(preferredNumber)){
    if(!candidates.includes(preferredNumber))throw Object.assign(new Error(`该商品绑定的 worker-${preferredNumber} 浏览器当前未启动，已保留原会话等待恢复`),{status:503,code:"chatgpt_web_product_worker_offline"});
    candidates=[preferredNumber];
  }
  let lastError=null,busy=0;
  for(const number of candidates){
    const workerId=`worker-${number}`;
    try{
      await execFileAsync(process.execPath,[runner,"--task",taskId,"--worker",workerId,"--job-dir",jobDir,"--content-center-root",contentCenterRoot],{timeout:20*60_000,maxBuffer:4*1024*1024});
      const result=await readFile(resultPath,"utf8").then(JSON.parse);
      if(!result?.response)throw new Error(`${workerId} 未写入网页 GPT 回复`);
      await writeJsonAtomic(productSessionPath(request),{schemaVersion:"chatgpt-round-session.v1",roundKey:analysisRoundKey(request),protocolVersion:WEB_TASK_PROTOCOL_VERSION,monitorId:text(request.monitorId||request.input?.monitorId),workerId,conversationUrl:text(result.conversationUrl),promptHash:text(request.promptHash),updatedAt:new Date().toISOString()});
      return result;
    }catch(error){
      if(Number(error?.code)===75||/WORKER_BUSY/.test(`${error?.stderr||""}${error?.message||""}`)){busy+=1;continue;}
      lastError=error;
      // A task delivery or page-state failure belongs to the leased worker and
      // must not make the UI jump through every other browser. Preserve the
      // task for retry after the underlying state is fixed.
      break;
    }
  }
  if(busy===candidates.length)throw Object.assign(new Error("商品内容生产中心的网页 GPT Worker 当前全部忙碌，任务已保留等待重试"),{status:503,code:"chatgpt_web_workers_busy"});
  throw Object.assign(new Error(text(lastError?.stderr||lastError?.message)||"没有可用的网页 GPT Worker"),{status:503,code:"chatgpt_web_worker_failed"});
}

export async function generateChatGptWebBusinessAnalysis(request={},options={}){
  if(!["snapshot_screening","competitor_monitoring","competitor_shop_monitoring","priority_detail_synthesis"].includes(request.module))throw Object.assign(new Error("旧分析提示词已停用，请指定当前模块提示词"),{status:410});
  const kind="monitoring";
  let result=await runWebTask(request,kind),parsed;
  const checked=response=>{
    const value=parseCurrentModuleReport(response,request);
    const errors=reportEvidenceLinkage(validateAnalysisReportBundle(response),request.input?.evidenceIndex).errors;
    if(errors.length)throw Object.assign(new Error(errors.join('；')),{code:'invalid_codex_monitoring_analysis'});
    return value;
  };
  try{parsed=checked(result.response);}
  catch(error){
    if(error.code!=='invalid_codex_monitoring_analysis')throw error;
    // One durable correction per original reply. Never overwrite the rejected
    // response or loop indefinitely on a deterministic invalid cached result.
    result=await runWebTask(request,kind,buildReportRepair(result.response,error.message));
    parsed=checked(result.response);
  }
  const normalized=normalizeResult(request,parsed,kind);
  if(result.completedAt && Number.isFinite(Date.parse(result.completedAt)))normalized.generatedAt=result.completedAt;
  return normalized;
}

export function buildReportRepair(response,error){
  return {sourceHash:sha256(response),errors:String(error),instructions:[
    '【一次性报告校正】上一份结果未通过回填校验，请依据本次附件和以上完整提示词重新输出当前模块的完整报告及工作台简报。不得沿用其他模块的报告。',
    '保持完整分析深度；简报只摘取完整报告已支持的判断。简报引用的每个 evidence ref 必须在完整报告相应依据处原样列出，不能仅写通配符、字段简称或自然语言。',
    '引用必须来自本次输入 evidenceIndex，保留对象、前后周期和字段身份；无法支持的结论应删除或说明数据不足，禁止为了通过校验编造证据。',
    '保留【完整报告开始】【完整报告结束】【工作台简报开始】【工作台简报结束】四个标记和约定章节；不要只回复修正说明。',
    '校验问题：'+String(error)
  ].join('\n')};
}
export function reportRepairTaskId(baseTaskId,sourceHash){return `webgpt_${sha256(baseTaskId+sourceHash).slice(0,32)}`;}

import { validateAnalysisReportBundle } from "./analysis-report-bundle.mjs";
export function parseCurrentModuleReport(response,request={}){
  const report=String(response||'').trim();
  if(!report)throw new Error('网页 GPT 返回空报告');
  if(/^(?:\{|\[|```(?:json)?\s*[\[{])/i.test(report))throw Object.assign(new Error('收到旧 JSON 格式，未跨模块回填；请按当前模块 Markdown 规范重新分析'),{code:'invalid_codex_monitoring_analysis'});
  let parts;
  try { parts=validateAnalysisReportBundle(report,({snapshot_screening:'3.7',competitor_monitoring:'1.8',competitor_shop_monitoring:'1.6',priority_detail_synthesis:'3.0'})[request.module]===request.promptVersion); }
  catch(error){throw Object.assign(error,{code:'invalid_codex_monitoring_analysis'});}
  if(request.module==='snapshot_screening')return {...parseChatGptWebNarrativeSnapshotAnalysis(parts.brief,request),raw_report:report,...(parts.bundled?{reportBundleVersion:'full-and-brief.v1'}:{})};
  return {raw_report:report,projectionVersion:1,target_product:text(request.input?.archive?.product?.name),target_market:text(request.input?.archive?.targetMarket||request.input?.archive?.market)};
}

export function chatGptWebBusinessAnalysisRetryDelay(error={}){
  return error?.code==="chatgpt_web_workers_busy"?15_000:/登录|验证码|可疑活动|限流/.test(text(error?.message))?10*60_000:60_000;
}

export function sanitizeChatGptWebBusinessAnalysisError(error={}){
  return text(error?.stderr||error?.message||error||"网页 GPT 分析失败").replace(/\s+/g," ").slice(0,2000);
}
