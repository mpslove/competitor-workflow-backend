import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import * as XLSX from "xlsx";
import { renderDetailedProductAnalysisMarkdown } from "./product-analysis-detailed-result.mjs";

const number = value => value === null || value === undefined || value === "" ? null : Number(value);
const text = value => String(value ?? "").trim();
const byId = rows => new Map((rows || []).map(row => [text(row.id), row]));
const metric = value => number(value) ?? 0;
const collected = (...values) => values.find(value => value !== null && value !== undefined && value !== "");
const officialWorkbookModule=value=>Boolean(value?.file)&&/xlsx|workbook|official_export/i.test(text(value?.sourceType)||text(value?.file));
const reportModuleStatus=value=>officialWorkbookModule(value)&&["completed","capped"].includes(text(value?.status))?"completed":text(value?.status);
const reportModuleError=value=>reportModuleStatus(value)==="completed"&&/2,?000|触及.*上限|达到.*上限|平台上限|不能视为完整全集/.test(text(value?.error))?"":text(value?.error);
const reportEntityStatus=entity=>{
  const modules=Object.values(entity?.moduleStatuses||entity?.exports||{});
  return modules.length&&modules.every(value=>reportModuleStatus(value)==="completed")?"completed":text(entity?.status);
};

function evidenceMarkedDefinitionValue(value, evidence = null) {
  const raw=Array.isArray(value)?value.map(text).filter(Boolean).join("、"):text(value);
  if(!raw)return "未采集";
  const label=text(evidence?.evidenceLabel);
  if(!label||label==="数据事实")return raw;
  const support=evidence.supportCount&&evidence.eligibleCount?`；支持 ${evidence.supportCount}/${evidence.eligibleCount}`:"";
  const category=evidence.categoryPath?`；类目 ${evidence.categoryPath}`:"";
  const rule=evidence.ruleId?`；规则 ${evidence.ruleId}`:"";
  return `【${label}】${raw}（来源：${evidence.sourceField||evidence.sourceType||"未采集"}${category}${support}${rule}）`;
}

function definitionBasisLabel(value) {
  return ({
    current_image_description_and_keywords:"当前图片描述和关键词",
    reviewed_current_image_definition_override:"人工复核的当前图片定义",
    archive_fields_and_image_search_export:"当前建档字段与官方识图商品表",
    archive_semantic_rules_and_image_search_export:"当前建档字段、受控语义规则与官方识图商品表",
    archive_fields:"当前档案字段",
  })[text(value)]||"当前档案字段";
}

function reportProducts(source) {
  const selected = source?.selectedProducts || [];
  return selected.length ? selected : (source?.periods?.recent30 || source?.periods?.recent7 || []);
}

function analysisUniverseProducts(source) {
  const explicit=source?.analysisProducts||[];
  if(explicit.length)return explicit;
  const periods=source?.periods||{},rows=periods.recent7||periods.recent30||periods.recent90||[];
  return rows.length?rows:reportProducts(source);
}

function previousProducts(previous) {
  return byId(reportProducts(previous));
}

async function findPreviousSource(outputFile, reportDate) {
  const monitorRoot = path.dirname(path.dirname(outputFile));
  const dates = (await readdir(monitorRoot, { withFileTypes:true }).catch(() => []))
    .filter(item => item.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(item.name) && item.name < reportDate)
    .map(item => item.name).sort().reverse();
  for (const date of dates) {
    try { return JSON.parse(await readFile(path.join(monitorRoot, date, "source.json"), "utf8")); }
    catch { /* continue to the next historical report */ }
  }
  return null;
}

function productOverview(source) {
  const periods = Object.fromEntries(Object.entries(source.periods || {}).map(([key, rows]) => [key, byId(rows)]));
  return reportProducts(source).map((product,index) => {
    const productId=text(product.id||product.productId),detail = (source.details || []).find(item => text(item.productId) === productId) || {};
    const overview = detail.overview || {};
    const seven=periods.recent7?.get(productId),thirty=periods.recent30?.get(productId),ninety=periods.recent90?.get(productId);
    return {
      商品ID:productId, 商品名称:product.title, 目标市场:product.market, 类目:overview.category || product.category || "未采集",
      店铺:product.shop, 店铺类型:overview.shopType || product.shopType, 上架时间:overview.listedAt || product.listedAt,
      当前排名:collected(product.rank,"未采集"), 当前销量:collected(product.sales7d,product.sales,thirty?.sales,"未采集"), 当前GMV:collected(product.gmv7dRaw,product.gmvRaw,thirty?.gmvRaw,"未采集"), 当前价格:collected(product.priceRaw,thirty?.priceRaw,"未采集"),
      "7天销量":collected(seven?.sales,product.sales7d,product.sales,"未采集"), "7天GMV":collected(seven?.gmvRaw,product.gmv7dRaw,product.gmvRaw,"未采集"),
      "30天销量":collected(thirty?.sales,"未采集"), "30天GMV":collected(thirty?.gmvRaw,"未采集"),
      "90天销量":collected(ninety?.sales,"未采集"), "90天GMV":collected(ninety?.gmvRaw,"未采集"),
      曝光量:overview.exposure || product.exposureRaw, 转化率:overview.conversionRate || product.conversionRate,
      关联达人:overview.creatorsTotal || product.relatedCreators, 关联视频:overview.videosTotal || product.relatedVideos,
      关联直播:overview.livesTotal || product.relatedLives, 采集状态:detail.status || "仅榜单", 数据源:source.source,
    };
  });
}

function dailyRows(source) {
  return reportProducts(source).map((product,index) => ({
    日期:source.reportDate, 商品ID:text(product.id||product.productId), 商品名称:product.title, 国家:product.market, 店铺:product.shop,
    排名:collected(product.rank,"未采集"), 价格:collected(product.priceRaw,"未采集"), 销量:collected(product.sales7d,product.sales,"未采集"), GMV:collected(product.gmv7dRaw,product.gmvRaw,"未采集"), 曝光量:collected(product.exposureRaw,product.exposure,"未采集"),
    转化率:product.conversionRate, 视频数:product.relatedVideos, 达人数:product.relatedCreators, 直播数:product.relatedLives,
    采集时间:product.capturedAt||source.capturedAt,
  }));
}

function changeRows(source, previous) {
  if (!previous) return [];
  const old = previousProducts(previous);
  return reportProducts(source).flatMap(product => {
    const productId=text(product.id||product.productId),before = old.get(productId);
    if (!before) return [{ 日期:source.reportDate, 商品ID:productId, 商品名称:product.title, 变化类型:"新增监控商品", 变化前:"未监控", 变化后:`排名 #${product.rank||"未采集"}`, 变化量:"—", 证据:`${previous.reportDate} → ${source.reportDate}` }];
    const definitions = [
      ["价格",item=>item.priceRaw],
      ["销量",item=>collected(item.sales7d,item.sales)],
      ["GMV",item=>collected(item.gmv7dRaw,item.gmvRaw)],
      ["排名",item=>item.rank],
      ["关联视频",item=>item.relatedVideos],
      ["关联达人",item=>item.relatedCreators],
    ];
    return definitions.flatMap(([label,getValue]) => {
      const beforeValue=getValue(before),afterValue=getValue(product);
      if (text(beforeValue) === text(afterValue) || (beforeValue == null && afterValue == null)) return [];
      const delta=Number.isFinite(Number(afterValue))&&Number.isFinite(Number(beforeValue)) ? Number(afterValue)-Number(beforeValue) : "—";
      return [{ 日期:source.reportDate, 商品ID:productId, 商品名称:product.title, 变化类型:label, 变化前:beforeValue ?? "未采集", 变化后:afterValue ?? "未采集", 变化量:delta, 证据:`${previous.reportDate} → ${source.reportDate}` }];
    });
  });
}

function videoRows(source) {
  return (source.details || []).flatMap(detail => (detail.videos || []).map(video => ({
    商品ID:video.productId, 商品名称:video.productTitle, 视频ID:video.videoId, 视频链接:video.videoUrl,
    达人:video.creator, 国家:video.country, 发布时间:video.publishedAt, 播放量:video.views,
    销量:video.sales, GMV:video.gmvRaw, 互动率:video.engagementRateRaw, 点赞:video.likes, 评论:video.comments, 分享:video.shares,
    内容标签:"未采集", 脚本结构:"未采集", 数据源链接:video.sourceUrl,
  })));
}

function creatorRows(source) {
  return (source.details || []).flatMap(detail => (detail.creators || []).map(creator => ({
    商品ID:creator.productId, 商品名称:creator.productTitle, 达人昵称:creator.nickname, 达人ID:creator.creatorId,
    国家:creator.country, 主页:creator.profileUrl, 粉丝数:creator.followers, 累计视频:creator.videos,
    累计直播:creator.lives, 累计销量:creator.sales, 累计GMV:creator.gmvRaw,
    爆款数:"未采集", 首次带货:"未采集", 最近带货:"未采集",
  })));
}

function shopRows(source) {
  const collectedShops=(source.shops||[]).filter(Boolean);
  if(collectedShops.length) return collectedShops.map(shop=>{
    const overview=shop.overview||{},exports=shop.exports||{};
    const labels={products:"商品",creators:"达人",videos:"视频",lives:"直播"},moduleKeys=Object.keys(labels);
    const limitKeys=moduleKeys.filter(key=>exports[key]?.limitReached===true);
    const incompleteKeys=[...new Set([
      ...(shop.missingFields||[]),
      ...moduleKeys.filter(key=>["missing","failed","partial"].includes(reportModuleStatus(exports[key]))),
    ])].filter(key=>reportModuleStatus(exports[key])!=="completed");
    const moduleCount=key=>{
      const item=exports[key]||{},count=item.rowCount;
      const status=reportModuleStatus(item);
      if(["missing","failed"].includes(status))return "未采集";
      if(status==="partial")return count===null||count===undefined?"部分采集":`${count}（部分采集）`;
      return count??"未采集";
    };
    const effectiveShopStatus=reportEntityStatus(shop);
    const statusLabel=({completed:"完成",partial:"部分完成",failed:"失败"})[effectiveShopStatus]||effectiveShopStatus||"未采集";
    const incompleteLabel=incompleteKeys.map(key=>labels[key]||key).join("、")||"无";
    const limitLabel=limitKeys.map(key=>`${labels[key]||key}${exports[key]?.rowCount!=null?`（${exports[key].rowCount} 行）`:""}`).join("、")||"无";
    const completeness=[statusLabel,incompleteKeys.length?`缺失：${incompleteLabel}`:"",limitKeys.length?`官网本次返回：${limitLabel}`:""].filter(Boolean).join("；");
    return {
      店铺ID:shop.shopId||overview.shopId||"未采集",店铺:shop.name||overview.name||"未采集",店铺头像:shop.logoUrl||overview.logoUrl||"未采集",店铺链接:shop.detailUrl||shop.sourceUrl||"未采集",
      国家:overview.market||"未采集",主营类目:overview.category||"未采集",店铺类型:overview.shopType||"未采集",
      "近30天销量":overview.periodSalesRaw||"未采集","近30天GMV":overview.periodRevenueRaw||"未采集",平均售价:overview.averagePriceRaw||"未采集",
      商品数:overview.productCount??exports.products?.rowCount??"未采集",动销商品数:overview.activeProductCount??"未采集",
      新增达人:overview.creatorsNew??"未采集",关联达人总数:overview.creatorsTotal??"未采集",
      新增视频:overview.videosNew??"未采集",关联视频总数:overview.videosTotal??"未采集",
      新增直播:overview.livesNew??"未采集",关联直播总数:overview.livesTotal??"未采集",
      店铺商品明细:moduleCount("products"),达人明细:moduleCount("creators"),视频明细:moduleCount("videos"),直播明细:moduleCount("lives"),
      采集状态:statusLabel,缺失模块:incompleteLabel,"官方返回2000行模块":limitLabel,完整性说明:completeness,
      更新时间:overview.sourceUpdatedAt||shop.capturedAt||"未采集",采集模式:shop.collectionMode||"未采集",
    };
  });
  const shops = new Map();
  for (const product of reportProducts(source)) {
    const key=text(product.shop)||"未知店铺", saved=shops.get(key)||{店铺:key,国家:product.market,店铺类型:product.shopType||"未采集",商品数:0,销量值:[],GMV值:[],视频值:[],达人值:[],起量商品:[]};
    saved.商品数+=1;[product.sales7d??product.sales].filter(value=>number(value)!==null).forEach(value=>saved.销量值.push(number(value)));[product.gmv7dUsd??product.gmvUsd??product.gmv].filter(value=>number(value)!==null).forEach(value=>saved.GMV值.push(number(value)));[product.relatedVideos].filter(value=>number(value)!==null).forEach(value=>saved.视频值.push(number(value)));[product.relatedCreators].filter(value=>number(value)!==null).forEach(value=>saved.达人值.push(number(value)));
    if(metric(product.growthRate)>=20)saved.起量商品.push(product.title);shops.set(key,saved);
  }
  const total=values=>values.length?values.reduce((sum,value)=>sum+value,0):"未采集";
  return [...shops.values()].map(shop=>({店铺:shop.店铺,国家:shop.国家,店铺类型:shop.店铺类型,商品数:shop.商品数,销量:total(shop.销量值),"GMV（USD）":total(shop.GMV值),GMV口径:"郑和换算字段",视频数:total(shop.视频值),达人数:total(shop.达人值),新增商品:"未采集",起量商品:shop.起量商品.join("；")||"未采集",视频变化:"未采集",达人变化:"未采集"}));
}

function qualityRows(source) {
  const rows=[];
  for(const detail of source.details||[]){
    const modules=detail.moduleStatuses||detail.exports||{};
    for(const [module,value] of Object.entries(modules))rows.push({对象类型:"竞品商品",对象ID:detail.productId,对象名称:(source.selectedProducts||[]).find(item=>text(item.id||item.productId)===text(detail.productId))?.title||"未采集",模块:module,状态:reportModuleStatus(value)||"未采集",来源类型:value?.sourceType||"未采集",返回行数:value?.rowCount??value?.rows?.length??"未采集",官方返回达到2000行:value?.limitReached?"是":"否",证据文件:value?.file||"未采集",错误原因:reportModuleError(value)});
  }
  for(const shop of source.shops||[]){
    const modules=shop.moduleStatuses||shop.exports||{};
    for(const [module,value] of Object.entries(modules))rows.push({对象类型:"竞品店铺",对象ID:shop.shopId,对象名称:shop.name||"未采集",模块:module,状态:reportModuleStatus(value)||"未采集",来源类型:value?.sourceType||"未采集",返回行数:value?.rowCount??"未采集",官方返回达到2000行:value?.limitReached?"是":"否",证据文件:value?.file||"未采集",错误原因:reportModuleError(value)});
  }
  return rows;
}

function addSheet(workbook, name, rows, {headers=[],emptyMessage="本次没有采集到记录"}={}) {
  const safeRows=rows.length?rows:[];
  const resolvedHeaders=safeRows.length?Object.keys(safeRows[0]):headers.length?headers:["状态"];
  const sheet=XLSX.utils.json_to_sheet(safeRows,{header:resolvedHeaders});
  if(!safeRows.length)XLSX.utils.sheet_add_aoa(sheet,[[emptyMessage]],{origin:"A2"});
  sheet["!freeze"]={xSplit:0,ySplit:1};
  sheet["!cols"]=resolvedHeaders.map(key=>({wch:Math.min(45,Math.max(12,key.length+4,...safeRows.slice(0,50).map(row=>text(row[key]).length+2)))}));
  XLSX.utils.book_append_sheet(workbook,sheet,name);
}

function analysisProducts(source) {
  const products=analysisUniverseProducts(source),summary=source.analysisSummary;
  if(!summary)return products;
  const coreIds=new Set((summary.coreProductIds||[]).map(String));
  return products.filter(product=>coreIds.has(text(product.id||product.productId)));
}

function classificationMap(source) {
  return new Map((source.analysisSummary?.classifications||[]).map(item=>[text(item.productId),item]));
}

function standardProductRows(source, products=analysisProducts(source)) {
  const classes=classificationMap(source);
  return products.map(product=>{
    const productId=text(product.id||product.productId),classification=classes.get(productId)||{};
    return {
      商品ID:productId,口径分类:classification.classification||"未分类",是否进入正式分析:classification.includedInCore?"是":"否",分类原因:classification.reason||"未采集",
      国家:product.market||"未采集",商品名称:product.title||"未采集",店铺:product.shop||"未采集",产品结构:product.category||"未采集",
      售价:collected(product.priceRaw,product.priceUsd,"未采集"),周期销量:collected(product.sales7d,product.sales,"未采集"),GMV:collected(product.gmv7dRaw,product.gmvRaw,"未采集"),
      关联达人:collected(product.relatedCreators,"未采集"),关联视频:collected(product.relatedVideos,"未采集"),关联直播:collected(product.relatedLives,"未采集"),上架时间:product.listedAt||"未采集",商品链接:product.productUrl||"未采集",
    };
  });
}

function standardAnalysisSheets(source, videos, creators, shops) {
  const summary=source.analysisSummary||{},profile=source.analysisProfile||{},definition=summary.productDefinition||profile.definition||{},classes=summary.classCounts||{},products=analysisProducts(source),allRows=standardProductRows(source,analysisUniverseProducts(source)),coreRows=standardProductRows(source,products);
  const poolIds=new Set((summary.analysisPoolProductIds||analysisUniverseProducts(source).map(item=>text(item.id||item.productId))).map(String)),poolRows=allRows.filter(row=>poolIds.has(String(row.商品ID))),classRows=label=>poolRows.filter(row=>row.口径分类===label);
  const marketRows=(summary.markets||[]).map(row=>({国家:row.market,核心商品:row.productCount,核心店铺:row.shopCount,周期销量:row.periodSales??"未采集",累计销量:row.cumulativeSales??"未采集",已采集销量商品:row.salesCollectedCount??"未采集",动销商品:row.activeProductCount??"未采集",动销率:row.activeProductRate??"未采集",单商品效率:row.productEfficiency??"未采集",单店效率:row.shopEfficiency??"未采集",TOP1商品集中度:row.top1ProductConcentration??"未采集",TOP3商品集中度:row.top3ProductConcentration??"未采集",TOP5商品集中度:row.top5ProductConcentration??"未采集",TOP1店铺集中度:row.top1ShopConcentration??"未采集",TOP3店铺集中度:row.top3ShopConcentration??"未采集",TOP5店铺集中度:row.top5ShopConcentration??"未采集",达人覆盖率:row.creatorCoverage??"未采集",视频覆盖率:row.videoCoverage??"未采集",直播覆盖率:row.liveCoverage??"未采集",主导结构:(row.dominantStructures||[]).join("、")||"未采集",验证标签:row.validationLabel||"证据不足",币种:(row.currencies||[]).join("、")||"未采集"}));
  const priceRows=(summary.priceBands||[]).flatMap(group=>(group.bands||[]).map(band=>({国家:group.market,币种:group.currency,生成方法:group.method,样本量:group.sampleSize,价格区间:band.label,区间范围:band.range,商品数:band.productCount,周期销量:band.sales,销量占比:band.salesShare??"未采集",商品ID:(band.productIds||[]).join("、")})));
  const structureRows=[...new Map(products.map(product=>[text(product.category)||"未采集",[]])).keys()].map(structure=>{const rows=products.filter(product=>(text(product.category)||"未采集")===structure),sales=rows.map(item=>number(item.sales7d??item.sales)).filter(value=>value!==null);return {产品结构:structure,商品数:rows.length,店铺数:new Set(rows.map(item=>text(item.shop)).filter(Boolean)).size,周期销量:sales.length?sales.reduce((sum,value)=>sum+value,0):"未采集"};});
  const shopStructure=[...new Set(products.map(item=>text(item.shop)).filter(Boolean))].map(shop=>{const rows=products.filter(item=>text(item.shop)===shop),sales=rows.map(item=>number(item.sales7d??item.sales)).filter(value=>value!==null);return {店铺:shop,国家:rows[0]?.market||"未采集",核心商品数:rows.length,周期销量:sales.length?sales.reduce((sum,value)=>sum+value,0):"未采集",主要结构:[...new Set(rows.map(item=>text(item.category)).filter(Boolean))].join("、")||"未采集"};});
  const contentRows=products.map(product=>({商品ID:text(product.id||product.productId),商品名称:product.title||"未采集",国家:product.market||"未采集",周期销量:collected(product.sales7d,product.sales,"未采集"),达人:collected(product.relatedCreators,"未采集"),视频:collected(product.relatedVideos,"未采集"),直播:collected(product.relatedLives,"未采集"),证据标签:"数据事实",内容驱动结论:"需要视频/达人明细与销量时间窗重合后判断"}));
  const liveRows=(source.details||[]).flatMap(detail=>(detail.lives||[]).map(item=>({商品ID:detail.productId,商品名称:detail.productTitle||"未采集",直播ID:item.liveId||"未采集",达人:item.creator||item.nickname||"未采集",销量:collected(item.sales,item.salesRaw,"未采集"),GMV:collected(item.gmvRaw,item.gmv,"未采集"),观看:item.views||item.viewers||"未采集",直播时间:item.startedAt||item.liveTime||"未采集",来源:item.sourceUrl||detail.sourceUrl||"未采集"})));
  const definitionRows=[["产品类型",evidenceMarkedDefinitionValue(definition.productType,definition.fieldEvidence?.productType)],["档案名称",definition.archiveName],["定义依据",definitionBasisLabel(definition.definitionBasis)],["定义提醒",(summary.definitionWarnings||definition.warnings||[]).join("；")],["核心功能",evidenceMarkedDefinitionValue(definition.coreFunction,definition.fieldEvidence?.coreFunction)],["产品形态",evidenceMarkedDefinitionValue(definition.productForm,definition.fieldEvidence?.productForm)],["使用场景",evidenceMarkedDefinitionValue(definition.usageScenarios,definition.fieldEvidence?.usageScenarios)],["规格/容量/尺寸",evidenceMarkedDefinitionValue(definition.specifications,definition.fieldEvidence?.specifications)],["材质/成分/技术",evidenceMarkedDefinitionValue(definition.materials,definition.fieldEvidence?.materials)],["目标用户",evidenceMarkedDefinitionValue(definition.targetUsers,definition.fieldEvidence?.targetUsers)],["解决问题",evidenceMarkedDefinitionValue(definition.problemsSolved,definition.fieldEvidence?.problemsSolved)],["替代品",evidenceMarkedDefinitionValue(definition.substitutes,definition.fieldEvidence?.substitutes)],["易误匹配词",evidenceMarkedDefinitionValue(definition.misleadingKeywords,definition.fieldEvidence?.misleadingKeywords)],["关键特征",(definition.essentialFeatures||[]).join("、")],["明确排除",(definition.excludedProducts||[]).join("、")],["目标市场",definition.targetMarket],["商品阶段",definition.productStatus],["数据周期",definition.dataPeriod],["计划售价",definition.plannedPrice],["当前售价",definition.currentPrice],["币种",definition.currency],["本轮分析目的",definition.analysisGoal]].map(([字段,值])=>({字段,值:值||"未采集",定义ID:summary.definitionId||profile.definitionId||"未采集",定义版本:summary.definitionVersion||profile.definitionVersion||"未采集"}));
  const instructionRows=[
    ["统一口径",summary.standardName||profile.standardName||"未接入"],["口径版本",summary.standardVersion||profile.standardVersion||"未接入"],["源交接文档",profile.sourceDocument||"TikTok Shop 全球商品分析工作台｜迁移交接说明"],["正式样本","完整官方 XLSX 去重候选中的A+B"],["非核心参考","完整官方 XLSX 中的C/D/E，只用于替代关系、误匹配与测试假设"],["识图候选",summary.metrics?.rawProductCount??analysisUniverseProducts(source).length],["去重分析全集",summary.metrics?.analysisPoolCount??poolRows.length],["已选监控对象",summary.metrics?.selectedProductCount??source.selectedProductIds?.length??"未采集"],["监控对象本批返回",summary.metrics?.returnedSelectedProductCount??reportProducts(source).length],["监控对象本批未返回",summary.metrics?.missingSelectedProductCount??summary.missingSelectedProductIds?.length??0],["正式核心商品",summary.metrics?.coreProductCount??products.length],["正式分析排除",summary.metrics?.excludedProductCount??"未采集"],["结论标签",(summary.conclusionLabels||[]).join("、")||"数据事实、高相关、AI推断、测试建议"],["快照规则",summary.snapshotQuality?.rule||"首份快照不计变化；单快照不输出趋势"],["币种规则",summary.crossMarketPolicy?.rule||"不同币种不直接汇总或比较金额"],["缺失规则","未采集不填0；监控选择不限制完整官方XLSX的市场分析全集"],
  ].map(([项目,说明])=>({项目,说明}));
  const analysisSummaryRows=[...instructionRows,...definitionRows.map(row=>({项目:`产品定义｜${row.字段}`,说明:row.值})),...[['跨市场验证',summary.validationSummary?.label],['Go/No-Go',summary.stageDiagnosis?.goNoGo],['P0缺口',(summary.dataGaps||[]).filter(item=>item.priority==='P0').length],['P1缺口',(summary.dataGaps||[]).filter(item=>item.priority==='P1').length],['P2缺口',(summary.dataGaps||[]).filter(item=>item.priority==='P2').length],['P3缺口',(summary.dataGaps||[]).filter(item=>item.priority==='P3').length]].map(([项目,说明])=>({项目,说明:说明??'未采集'}))];
  const targetMarket=text(definition.targetMarket||source.market),targetCoreRows=targetMarket&&targetMarket!=="GLOBAL"?coreRows.filter(row=>text(row.国家)===targetMarket):coreRows;
  const priceStructureRows=(summary.countryPriceStructures||[]).map(row=>({国家:row.market,价格带:row.priceBand,价格范围:row.priceRange,币种:row.currency,产品结构:row.structure,商品数:row.productCount,店铺数:row.shopCount,周期销量:row.periodSales,商品ID:(row.productIds||[]).join("、")}));
  const referenceDate=new Date(source.capturedAt||Date.now()),ageGroups=new Map();for(const row of coreRows){const listed=new Date(row.上架时间),days=Number.isNaN(listed.getTime())?null:Math.max(0,Math.floor((referenceDate-listed)/86400000)),group=days===null?"未采集":days<=30?"0–30天":days<=90?"31–90天":days<=180?"91–180天":days<=365?"181–365天":"365天+",saved=ageGroups.get(group)||{年龄组:group,商品数:0,店铺:new Set(),周期销量:0,代表商品:[],结构:new Set()};saved.商品数+=1;if(row.店铺&&row.店铺!=="未采集")saved.店铺.add(row.店铺);saved.周期销量+=metric(row.周期销量);saved.代表商品.push(row.商品名称);if(row.产品结构&&row.产品结构!=="未采集")saved.结构.add(row.产品结构);ageGroups.set(group,saved);}const ageRows=[...ageGroups.values()].map(row=>({年龄组:row.年龄组,商品数:row.商品数,店铺数:row.店铺.size,周期销量:row.周期销量,单商品平均周期销量:row.商品数?row.周期销量/row.商品数:"未采集",主结构:[...row.结构].join("、")||"未采集",代表商品:row.代表商品.slice(0,3).join("；")||"未采集"}));
  const competitorRows=[...coreRows].sort((a,b)=>metric(b.周期销量)-metric(a.周期销量)).map((row,index)=>({排名:index+1,...row,竞争判断:index<3?"当前A+B销量头部":"当前A+B核心样本",证据标签:"数据事实"}));
  const anomalyRows=(summary.anomalies||[]).map(row=>({国家:row.market,商品ID:row.productId,商品名称:row.title,店铺:row.shop,售价:row.price??"未采集",周期销量:row.periodSales??"未采集",异常事实:(row.reasons||[]).join("；"),证据标签:row.evidenceLabel||"数据事实"}));
  const countryStructureRows=(summary.countryStructures||[]).map(row=>({国家:row.market,产品结构:row.structure,商品数:row.productCount,店铺数:row.shopCount,周期销量:row.periodSales,国家内销量占比:row.salesShare??"未采集",价格中位数:row.medianPrice??"未采集",币种:(row.currencies||[]).join("、")||"未采集",达人覆盖率:row.creatorCoverage??"未采集",视频覆盖率:row.videoCoverage??"未采集",商品ID:(row.productIds||[]).join("、")}));
  const sameCaseRows=(summary.globalSameCases||[]).map(row=>({产品结构:row.structure,覆盖国家:(row.markets||[]).join("、"),国家数:row.marketCount,商品数:row.productCount,店铺数:row.shopCount,周期销量:row.periodSales,验证标签:row.validationLabel,证据标签:row.evidenceLabel||"数据事实"}));
  const knownById=new Map(allRows.map(row=>[String(row.商品ID),row])),excludedRows=(summary.excludedProducts||[]).map(item=>({...(knownById.get(String(item.productId))||{商品ID:item.productId,国家:"未采集",商品名称:"未采集",店铺:"未采集",产品结构:"未采集",售价:"未采集",周期销量:"未采集",GMV:"未采集",商品链接:"未采集"}),口径分类:item.classification,是否运营已选:item.operatorSelected?"是":"否",排除原因:item.exclusionReason||item.reason,置信度:item.confidence,命中特征:(item.matchedFeatures||[]).join("、")||"未采集"}));
  const validity=summary.dataValidity||{},dataQualityRows=[...qualityRows(source),{对象类型:"本次分析",对象ID:source.taskId||"未采集",对象名称:source.query||"未采集",模块:"数据有效性",状态:validity.snapshotType||"未采集",来源类型:validity.source||source.source||"未采集",返回行数:validity.deduplicatedProductCount??"未采集",官方返回达到2000行:"否",证据文件:"analysis_summary.json",错误原因:(validity.duplicateProductIds||[]).length?`发现并去重 ${(validity.duplicateProductIds||[]).length} 个重复商品ID`:""}];
  const stageRows=(summary.stageDiagnosis?.roadmap||[]).map(row=>({商品阶段:summary.stageDiagnosis?.productStatus||"未采集",GoNoGo:summary.stageDiagnosis?.goNoGo||"未采集",优先级:row.priority,顺序:row.sequence,分析重点:row.focus,执行动作:row.action,所需证据:row.evidenceRequired,结论标签:"测试建议"}));
  const gapRows=(summary.dataGaps||[]).map(item=>({字段:item.field,状态:item.status||"未采集",业务影响:item.impact,优先级:item.priority,补采方式:item.method,频率:item.frequency}));
  const costFields=["实际成交价","产品成本","包装成本","仓储履约","物流费用","平台费用","达人佣金","广告费用","优惠成本","税费","预估退款损耗","单笔贡献利润"],costModel=source.costModel||{};const costRows=costFields.map(field=>({项目:field,数值:costModel[field]??"未采集",币种:definition.currency||"未采集",计算规则:field==="单笔贡献利润"?"实际成交价－产品－包装－履约－物流－平台－达人佣金－广告－优惠－税费－退款损耗":"运营输入",状态:costModel[field]===undefined?"待补数据":"已采集",优先级:"P0"}));
  const creatorTestRows=creators.length?creators.map(row=>({商品ID:row.商品ID,达人ID:row.达人ID,达人昵称:row.达人昵称,国家:row.国家,寄样:"未采集",签收:"未采集",发布:row.累计视频??"未采集",播放:"未采集",商品点击:"未采集",订单:row.累计销量??"未采集",GMV:row.累计GMV??"未采集",佣金:"未采集",ROI:"未采集",素材复用价值:"未采集"})):[{商品ID:"未采集",达人ID:"未采集",达人昵称:"未采集",国家:"未采集",寄样:"未采集",签收:"未采集",发布:"未采集",播放:"未采集",商品点击:"未采集",订单:"未采集",GMV:"未采集",佣金:"未采集",ROI:"未采集",素材复用价值:"未采集"}];
  const adRows=[{商品ID:"未采集",国家:"未采集",广告计划:"未采集",素材ID:"未采集",消耗:"未采集",曝光:"未采集",点击:"未采集",加购:"未采集",订单:"未采集",GMV:"未采集",CPA:"未采集",ROAS:"未采集",统计周期:"未采集",结论标签:"当前数据不足"}];
  const supplyRows=[["MOQ","P1"],["交期","P1"],["当前库存","P1"],["补货周期","P1"],["日产能","P2"],["包材供应","P2"],["断货风险","P1"],["合规资料","P0"]].map(([风险项,优先级])=>({风险项,当前值:"未采集",风险判断:"当前数据不足",影响:"未采集","验证/补采方式":"运营或供应商补充",优先级}));
  const reviews=(source.details||[]).flatMap(detail=>(detail.reviews||[]).map(review=>({商品ID:detail.productId,商品名称:detail.productTitle||"未采集",评分:review.rating??review.score??"未采集",评论内容:review.content||review.comment||review.text||"未采集",评论时间:review.createdAt||review.reviewedAt||"未采集",问题分类:"待归因","退款/退货":"未采集",原因证据:review.sourceUrl||detail.sourceUrl||"未采集",建议动作:"需要按真实评论内容归因"})));const afterSalesRows=reviews.length?reviews:[{商品ID:"未采集",商品名称:"未采集",评分:"未采集",评论内容:"未采集",评论时间:"未采集",问题分类:"待补数据","退款/退货":"未采集",原因证据:"未采集",建议动作:"接入退款、退货、取消和客服问题"}];
  const marketAnalysis=summary.marketAnalysis||{},cleaning=marketAnalysis.cleaning||{},targetCore=marketAnalysis.targetCore||{},priceAnalysis=marketAnalysis.priceAnalysis||{};
  const marketCleaningRows=["A","B","C","D","E"].map(label=>({分类:label,含义:{A:"直接同款",B:"高度相似",C:"替代品",D:"同类非核心",E:"无关"}[label],全球导出数量:cleaning.classCounts?.[label]??"未采集",目标市场数量:cleaning.targetClassCounts?.[label]??"未采集",判定规则:cleaning.classificationPolicy?.[label]||"未采集",是否进入正式分析:["A","B"].includes(label)?"是":"否"}));
  const targetCoreAnalysisRows=[["目标市场",marketAnalysis.targetMarket],["A/B商品",targetCore.productCount],["去重店铺",targetCore.shopCount],["周期销量",targetCore.periodSales],["累计销量",targetCore.cumulativeSales],["活跃商品率",targetCore.activeProductRate],["单商品效率",targetCore.productEfficiency],["单店效率",targetCore.shopEfficiency],["TOP1商品集中度",targetCore.top1ProductConcentration],["TOP1店铺集中度",targetCore.top1ShopConcentration],["关联达人",targetCore.relatedCreators],["关联视频",targetCore.relatedVideos],["关联直播",targetCore.relatedLives],["验证结论",targetCore.validation?.label],["结论说明",targetCore.validation?.summary]].map(([指标,数值])=>({指标,数值:数值??"未采集",证据标签:指标.startsWith("验证")||指标==="结论说明"?(targetCore.validation?.evidenceLabel||"数据事实"):"数据事实"}));
  const productStructureAnalysisRows=(marketAnalysis.structures||[]).map(row=>({产品结构:row.structure,A_B关系:row.relationship,商品数:row.productCount,店铺数:row.shopCount,覆盖市场:(row.markets||[]).join("、")||"未采集",目标市场商品:row.targetProductCount,目标市场周期销量:row.targetPeriodSales??"未采集",参考市场商品:row.referenceProductCount,参考市场周期销量:row.referencePeriodSales??"未采集",商品ID:(row.productIds||[]).join("、")||"未采集"}));
  const crossMarketAnalysisRows=(marketAnalysis.crossMarket?.formalMarkets||[]).map(row=>({市场:row.market,是否目标市场:row.market===marketAnalysis.targetMarket?"是":"否",A_B商品:row.productCount,店铺:row.shopCount,周期销量:row.periodSales??"未采集",累计销量:row.cumulativeSales??"未采集",商品效率:row.productEfficiency??"未采集",店铺效率:row.shopEfficiency??"未采集",TOP1商品集中度:row.top1ProductConcentration??"未采集",TOP1店铺集中度:row.top1ShopConcentration??"未采集",价格样本:(row.prices||[]).map(price=>`${price.currency} ${price.min}/${price.median}/${price.max}（${price.sampleSize}）`).join("；")||"未采集",验证标签:row.validationLabel||"证据不足"}));
  const officialPriceAnalysisRows=[...(priceAnalysis.targetPrices||[]).map(row=>({市场:marketAnalysis.targetMarket||"未采集",市场角色:"目标市场",币种:row.currency,样本量:row.sampleSize,最低价:row.min,中位价:row.median,最高价:row.max,Q25:row.q25,Q75:row.q75,结论:priceAnalysis.conclusion||"未采集",证据标签:priceAnalysis.evidenceLabel||"数据事实"})),...(priceAnalysis.referencePrices||[]).map(row=>({市场:priceAnalysis.referenceMarket||"未采集",市场角色:"参考市场",币种:row.currency,样本量:row.sampleSize,最低价:row.min,中位价:row.median,最高价:row.max,Q25:row.q25,Q75:row.q75,结论:"不同币种不与目标市场直接比较金额",证据标签:"数据事实"}))];
  const skuRecommendationRows=(marketAnalysis.skuRecommendations||[]).map(row=>({建议SKU:row.sku,产品结构:row.structure,测试价格:typeof row.testPrice==="object"?`${row.testPrice.currency} ${row.testPrice.min}–${row.testPrice.max}`:row.testPrice||"未采集",SKU角色:row.role,生成依据:row.basis,证据标签:row.evidenceLabel||"测试建议",置信度:row.confidence||"低",是否值得做:marketAnalysis.judgment?.worthDoing||"证据不足"}));
  return [
    ["01_分析摘要",analysisSummaryRows],["02_目标国家核心商品",targetCoreRows],["03_数据清洗",marketCleaningRows],["04_目标市场核心盘",targetCoreAnalysisRows],["05_产品结构分析",productStructureAnalysisRows],["06_跨国市场比较",crossMarketAnalysisRows],["07_价格分析",officialPriceAnalysisRows],["08_SKU与测试价格",skuRecommendationRows],["09_全球市场概览",marketRows],["10_国家×产品结构",countryStructureRows],["11_全球同款案例",sameCaseRows],["12_官方分析全集",poolRows],["13_排除商品及原因",excludedRows],["14_数据质量检查",dataQualityRows],["15_国家×价格×结构",priceStructureRows],["16_数据缺口清单",gapRows],["17_阶段执行路线图",stageRows],["18_成本与利润模型",costRows],["19_达人测试记录",creatorTestRows],["20_投放测试记录",adRows],["21_供应链风险",supplyRows],["22_售后问题归因",afterSalesRows],
  ];
}

function standardMarkdown(source) {
  const summary=source.analysisSummary||{},profile=source.analysisProfile||{},definition=summary.productDefinition||profile.definition||{},classes=summary.classCounts||{},products=analysisProducts(source);
  const marketLines=(summary.markets||[]).map(row=>`- ${row.market}：A+B ${row.productCount} 个，周期销量 ${row.periodSales??"未采集"}，累计销量 ${row.cumulativeSales??"未采集"}，动销率 ${row.activeProductRate==null?"未采集":`${(row.activeProductRate*100).toFixed(1)}%`}，验证标签 ${row.validationLabel||"证据不足"}`).join("\n")||"- 未采集";
  const priceLines=(summary.priceBands||[]).flatMap(group=>(group.bands||[]).map(band=>`- ${group.market}｜${band.label}｜${band.range}｜${band.productCount} 个｜销量 ${band.sales}｜占比 ${band.salesShare==null?"未采集":`${(band.salesShare*100).toFixed(1)}%`}`)).join("\n")||"- 价格字段不足，未生成动态价格带";
  const structureLines=(summary.countryPriceStructures||[]).slice(0,30).map(row=>`- ${row.market}｜${row.priceBand}（${row.priceRange}）｜${row.structure}｜${row.productCount} 个｜${row.shopCount} 家店｜销量 ${row.periodSales??"未采集"}`).join("\n")||"- 当前A+B样本不足，未生成国家×价格×结构交叉表";
  const top=[...products].sort((a,b)=>metric(b.sales7d??b.sales)-metric(a.sales7d??a.sales)).slice(0,10).map((item,index)=>`${index+1}. ${item.title||"未采集"}｜${item.market||"未采集"}｜${item.shop||"未采集"}｜销量 ${collected(item.sales7d,item.sales,"未采集")}｜售价 ${collected(item.priceRaw,item.priceUsd,"未采集")}`).join("\n")||"- 当前商品定义下没有A+B核心商品";
  const gaps=(summary.dataGaps||[]).map(item=>`- ${item.priority}｜${item.field}｜${item.impact}｜${item.method}`).join("\n")||"- 未声明额外数据缺口";
  const roadmap=(summary.stageDiagnosis?.roadmap||[]).sort((a,b)=>Number(a.sequence||0)-Number(b.sequence||0)).map(row=>`${row.sequence}. ${row.priority}｜${row.focus}：${row.action}；需要证据：${row.evidenceRequired}`).join("\n")||"- 商品阶段或执行证据未采集";
  const marketAnalysis=summary.marketAnalysis||{},marketCleaning=marketAnalysis.cleaning||{},targetCore=marketAnalysis.targetCore||{};
  const cleaningLines=["A","B","C","D","E"].map(label=>`- ${label}：全球导出 ${marketCleaning.classCounts?.[label]??"未采集"}，目标市场 ${marketCleaning.targetClassCounts?.[label]??"未采集"}；${marketCleaning.classificationPolicy?.[label]||"判定规则未采集"}`).join("\n");
  const targetLines=`- 目标市场：${marketAnalysis.targetMarket||"未采集"}\n- A/B商品 / 店铺：${targetCore.productCount??"未采集"} / ${targetCore.shopCount??"未采集"}\n- 周期销量 / 累计销量：${targetCore.periodSales??"未采集"} / ${targetCore.cumulativeSales??"未采集"}\n- 活跃率 / 商品效率：${targetCore.activeProductRate==null?"未采集":`${(targetCore.activeProductRate*100).toFixed(1)}%`} / ${targetCore.productEfficiency??"未采集"}\n- 集中度（TOP1商品 / 店铺）：${targetCore.top1ProductConcentration==null?"未采集":`${(targetCore.top1ProductConcentration*100).toFixed(1)}%`} / ${targetCore.top1ShopConcentration==null?"未采集":`${(targetCore.top1ShopConcentration*100).toFixed(1)}%`}\n- 【${targetCore.validation?.evidenceLabel||"数据事实"}】${targetCore.validation?.label||"证据不足"}：${targetCore.validation?.summary||"未采集"}`;
  const productStructureLines=(marketAnalysis.structures||[]).map(row=>`- ${row.structure}｜${row.relationship}｜${row.productCount} 个、${row.shopCount} 家店｜目标市场 ${row.targetProductCount}/${row.targetPeriodSales}｜参考市场 ${row.referenceProductCount}/${row.referencePeriodSales}`).join("\n")||"- A/B产品结构样本未采集";
  const crossMarketLines=(marketAnalysis.crossMarket?.formalMarkets||[]).map(row=>`- ${row.market}｜A/B ${row.productCount}｜店铺 ${row.shopCount}｜周期销量 ${row.periodSales??"未采集"}｜商品效率 ${row.productEfficiency??"未采集"}｜TOP1集中度 ${row.top1ProductConcentration==null?"未采集":`${(row.top1ProductConcentration*100).toFixed(1)}%`}`).join("\n")||"- 可比较国家/地区样本未采集";
  const officialPriceLines=[...(marketAnalysis.priceAnalysis?.targetPrices||[]).map(row=>`- 目标市场 ${marketAnalysis.targetMarket}｜${row.currency}｜${row.sampleSize} 个｜最低/中位/最高 ${row.min}/${row.median}/${row.max}`),...(marketAnalysis.priceAnalysis?.referencePrices||[]).map(row=>`- 参考市场 ${marketAnalysis.priceAnalysis?.referenceMarket}｜${row.currency}｜${row.sampleSize} 个｜最低/中位/最高 ${row.min}/${row.median}/${row.max}`)].join("\n")||"- 目标市场A/B价格未采集";
  const skuLines=(marketAnalysis.skuRecommendations||[]).map(row=>`- 【${row.evidenceLabel||"测试建议"}】${row.sku}｜${row.structure}｜${typeof row.testPrice==="object"?`${row.testPrice.currency} ${row.testPrice.min}–${row.testPrice.max}`:row.testPrice||"未采集"}｜${row.role}｜置信度 ${row.confidence||"低"}`).join("\n")||"- 目标市场价格证据不足，暂未生成SKU测试价格";
  return `# ${source.query||"商品"}｜统一口径分析报告\n\n- 生成时间：${new Date().toISOString()}\n- 统一口径：${summary.standardName||profile.standardName||"未接入"}\n- 口径版本：${summary.standardVersion||profile.standardVersion||"未接入"}\n- 产品定义 ID：${summary.definitionId||profile.definitionId||"未采集"}\n- 产品定义版本：v${summary.definitionVersion||profile.definitionVersion||0}\n- 数据源：${source.source||"未采集"}\n- 数据批次：${source.batchId||"未采集"}\n\n## 产品定义\n\n- 产品类型：${definition.productType||"未采集"}\n- 档案名称：${definition.archiveName||source.query||"未采集"}\n- 定义依据：${definition.definitionBasis==="current_image_description_and_keywords"?"当前图片描述和关键词":"当前档案字段"}\n- 定义提醒：${(summary.definitionWarnings||definition.warnings||[]).join("；")||"无"}\n- 核心功能：${definition.coreFunction||"未采集"}\n- 产品形态：${(definition.productForm||[]).join("、")||"未采集"}\n- 使用场景：${(definition.usageScenarios||[]).join("、")||"未采集"}\n- 规格/容量/尺寸：${(definition.specifications||[]).join("、")||"未采集"}\n- 材质/成分/技术：${(definition.materials||[]).join("、")||"未采集"}\n- 目标用户：${(definition.targetUsers||[]).join("、")||"未采集"}\n- 解决问题：${(definition.problemsSolved||[]).join("、")||"未采集"}\n- 替代品：${(definition.substitutes||[]).join("、")||"未采集"}\n- 易误匹配词：${(definition.misleadingKeywords||[]).join("、")||"未采集"}\n- 关键特征：${(definition.essentialFeatures||[]).join("、")||"未采集"}\n- 明确排除：${(definition.excludedProducts||[]).join("、")||"未采集"}\n- 目标市场：${definition.targetMarket||source.market||"未采集"}\n- 商品阶段：${definition.productStatus||summary.stageDiagnosis?.productStatus||"未采集"}\n- 数据周期：${definition.dataPeriod||"未采集"}\n\n## A–E 商品清洗\n\n- 识图候选：${summary.metrics?.rawProductCount??analysisUniverseProducts(source).length}\n- 去重后候选：${summary.metrics?.deduplicatedProductCount??"未采集"}\n- 分析全集：${summary.metrics?.analysisPoolCount??analysisUniverseProducts(source).length}\n- 已选监控对象：${summary.metrics?.selectedProductCount??source.selectedProductIds?.length??"未采集"}\n- 监控对象本批返回：${summary.metrics?.returnedSelectedProductCount??reportProducts(source).length}\n- 监控对象本批未返回：${summary.metrics?.missingSelectedProductCount??summary.missingSelectedProductIds?.length??0}\n- A 直接同款：${classes.A??"未采集"}\n- B 高度相似：${classes.B??"未采集"}\n- C 替代品：${classes.C??"未采集"}\n- D 同类非核心：${classes.D??"未采集"}\n- E 无关：${classes.E??"未采集"}\n- 正式分析排除：${summary.metrics?.excludedProductCount??"未采集"}\n- 正式分析使用完整官方 XLSX 去重候选中的 A+B：${summary.metrics?.coreProductCount??products.length}\n\n## 市场结构\n\n${marketLines}\n\n- 跨市场验证：${summary.validationSummary?.label||"证据不足"}\n- 验证说明：${summary.validationSummary?.reason||summary.validationSummary?.summary||"未采集"}\n\n## 动态价格带\n\n${priceLines}\n\n## 国家×价格×产品结构\n\n${structureLines}\n\n## A+B 核心商品 TOP10\n\n${top}\n\n## 阶段诊断与执行路线图\n\n- Go/No-Go：${summary.stageDiagnosis?.goNoGo||"未采集"}\n${roadmap}\n\n## 数据质量与边界\n\n- 【数据事实】${summary.snapshotQuality?.rule||"首份快照不计变化；单快照不输出趋势。"}\n- 原始候选 / 去重后：${summary.dataValidity?.rawProductCount??"未采集"} / ${summary.dataValidity?.deduplicatedProductCount??"未采集"}\n- 跨市场金额：${summary.crossMarketPolicy?.rule||"不同币种不直接汇总或比较金额。"}\n- 缺失字段显示“未采集”，不使用0、随机数或其他商品数据补位。\n- 监控对象只用于竞品、店铺和历史快照；不限制完整官方 XLSX 的市场、价格带和结构分析。\n- 同一商品最近两份统计周期一致且事实不同的真实快照，才允许描述变化。\n\n## 数据缺口（P0–P3）\n\n${gaps}\n\n## 结论标签\n\n- 【数据事实】：可由当前数据直接计算或观察。\n- 【高相关】：与当前商品定义高度相关，但仍需补充验证。\n- 【AI推断】：证据不足以证明因果。\n- 【测试建议】：需要运营实验或下一批数据验证。\n`;
}

function officialMarketAnalysisMarkdown(source) {
  const summary=source.analysisSummary||{},analysis=summary.marketAnalysis;
  if(!analysis)return standardMarkdown(source);
  const detailed=summary.templateAnalysis||{};
  if(Array.isArray(detailed.sections)&&detailed.sections.length===13){
    return renderDetailedProductAnalysisMarkdown({
      ...detailed,
      generatedAt:summary.generatedAt,
      productType:summary.productDefinition?.productType||source.query||"当前商品",
      targetMarket:analysis.targetMarket||source.market||"未采集",
    },{source:analysis.source||source.source||"官方XLSX",batchId:analysis.batchId||source.batchId||"未采集"});
  }
  if(detailed.status==="awaiting_ai"){
    return `# ${source.query||"商品"}｜等待网页 GPT 最终分析

- 当前状态：awaiting_ai
- 数据源：${analysis.source||source.source||"官方导出"}
- 数据批次：${analysis.batchId||source.batchId||"未采集"}
- 目标市场：${analysis.targetMarket||"未采集"}
- 输入指纹：${detailed.expectedInputFingerprint||"未生成"}

规则引擎已完成数据清洗、统计与相关性计算，但这些内容只保存在 \`templateAnalysis.evidenceDraft\` 作为证据草稿，不能冒充完整最终分析。待网页 GPT 结合当前商品原图、建档信息、已验证官方 XLSX 和监控对象形成正式分析后，本报告才标记为完成。

${(detailed.validationErrors||[]).length?`## 等待原因\n\n${detailed.validationErrors.map(value=>`- ${value}`).join("\n")}`:""}
`;
  }
  const cleaning=analysis.cleaning||{},target=analysis.targetCore||{},price=analysis.priceAnalysis||{},judgment=analysis.judgment||{},definition=summary.productDefinition||{},nonCoreReference=analysis.nonCoreReference||{};
  const competitiveness=analysis.competitiveness||{},content=analysis.contentDirections||{},validation=analysis.validationPlan||{};
  const classLines=["A","B","C","D","E"].map(label=>`- ${label}：全球导出 ${cleaning.classCounts?.[label]??"未采集"}，目标市场 ${cleaning.targetClassCounts?.[label]??"未采集"}；${cleaning.classificationPolicy?.[label]||"规则未采集"}`).join("\n");
  const structureLines=(analysis.structures||[]).map(row=>`- ${row.structure||"未采集"}｜${row.relationship||"未采集"}｜${row.productCount??"未采集"} 个商品、${row.shopCount??"未采集"} 家店｜目标市场 ${row.targetProductCount??"未采集"}/${row.targetPeriodSales??"未采集"}｜参考市场 ${row.referenceProductCount??"未采集"}/${row.referencePeriodSales??"未采集"}`).join("\n")||"- 未采集";
  const marketLines=(analysis.crossMarket?.formalMarkets||[]).map(row=>`- ${row.market||"未采集"}｜A/B ${row.productCount??"未采集"}｜店铺 ${row.shopCount??"未采集"}｜周期销量 ${row.periodSales??"未采集"}｜累计销量 ${row.cumulativeSales??"未采集"}｜商品效率 ${row.productEfficiency??"未采集"}｜TOP1集中度 ${row.top1ProductConcentration==null?"未采集":`${(row.top1ProductConcentration*100).toFixed(1)}%`}`).join("\n")||"- 未采集";
  const priceLines=[...(price.targetPrices||[]).map(row=>`- 目标市场 ${analysis.targetMarket||"未采集"}｜${row.currency||"当地币"}｜${row.sampleSize??"未采集"} 个｜最低/中位/最高 ${row.min??"未采集"}/${row.median??"未采集"}/${row.max??"未采集"}`),...(price.referencePrices||[]).map(row=>`- 参考市场 ${price.referenceMarket||"未采集"}｜${row.currency||"当地币"}｜${row.sampleSize??"未采集"} 个｜最低/中位/最高 ${row.min??"未采集"}/${row.median??"未采集"}/${row.max??"未采集"}`)].join("\n")||"- 未采集";
  const skuLines=(analysis.skuRecommendations||[]).map(row=>`- 【${row.evidenceLabel||"测试建议"}】${row.sku||"未命名SKU"}｜${row.structure||"未采集"}｜${typeof row.testPrice==="object"?`${row.testPrice.currency||"当地币"} ${row.testPrice.min}–${row.testPrice.max}`:row.testPrice||"未采集"}｜${row.role||"未采集"}｜置信度 ${row.confidence||"低"}｜依据：${row.basis||"未采集"}`).join("\n")||"- 未生成";
  const designLines=[...(competitiveness.productSuggestions||[]).map(row=>({...row,layer:"产品"})),...(competitiveness.packagingSuggestions||[]).map(row=>({...row,layer:"包装"})),...(competitiveness.scenarioSuggestions||[]).map(row=>({...row,layer:"场景"}))].map(row=>`- 【${row.evidenceLabel||"测试建议"}】${row.layer}｜${row.direction||"未采集"}：${row.suggestion||"未采集"}`).join("\n")||"- 未生成";
  const contentLines=(content.directions||[]).map(row=>`- 【${row.evidenceLabel||"测试建议"}】${row.name||"未命名方向"}｜${row.coreMessage||"未采集"}｜镜头：${(row.shots||[]).join(" → ")||"未采集"}｜验证：${(row.validationMetrics||[]).join("、")||"未采集"}`).join("\n")||"- 未生成";
  const validationLines=(validation.hypotheses||[]).map((row,index)=>`${index+1}. 【${row.evidenceLabel||"测试建议"}】${row.name||"未命名假设"}｜测试：${(row.test||[]).join("；")||"未采集"}｜观察：${(row.observe||[]).join("、")||"未采集"}｜判断：${row.decisionRule||"未采集"}`).join("\n")||"- 未生成";
  const nonCoreReferenceLines=(nonCoreReference.products||[]).map(row=>`- ${row.classification||"C/D/E"}｜${row.title||"未命名商品"}｜${row.market||"未采集"}｜${row.shop||"未采集"}｜周期销量 ${row.periodSales??"未采集"}｜${row.reason||"非核心参考"}`).join("\n")||"- 本批没有非核心参考商品";
  const gapLines=(summary.dataGaps||[]).map(row=>`- ${row.priority||"P3"}｜${row.field||"未采集"}：${row.impact||"未采集"}；补充：${row.method||"未采集"}；频率：${row.frequency||"未采集"}`).join("\n")||"- 当前规则未发现新增缺口";
  return `# ${source.query||"商品"}｜官方 XLSX 市场分析

- 生成时间：${new Date().toISOString()}
- 数据源：${analysis.source||source.source||"官方导出"}
- 数据批次：${analysis.batchId||source.batchId||"未采集"}
- 目标市场：${analysis.targetMarket||"未采集"}
- 规则：只使用当前商品档案、当前官方 XLSX 和档案目标市场，不沿用其他商品结论。

## 1 本次商品识别

- 分析对象：${evidenceMarkedDefinitionValue(definition.productType||source.query,definition.fieldEvidence?.productType)}
- 产品结构：${evidenceMarkedDefinitionValue(definition.productForm,definition.fieldEvidence?.productForm)}
- 核心功能：${evidenceMarkedDefinitionValue(definition.coreFunction,definition.fieldEvidence?.coreFunction)}
- 主要场景：${evidenceMarkedDefinitionValue(definition.usageScenarios,definition.fieldEvidence?.usageScenarios)}

## 2 结论先行

- 【${target.validation?.evidenceLabel||"数据事实"}】${target.validation?.label||"证据不足"}：${target.validation?.summary||"未采集"}
- 【综合判断】机会：${(judgment.opportunities||[]).join("；")||"未形成"}
- 【综合判断】风险：${(judgment.risks||[]).join("；")||"未形成"}
- 最终判断：${judgment.worthDoing||"证据不足"}

## 3 数据清洗

${classLines}

- ${cleaning.coreRule||"A/B进入正式分析，C/D/E仅保留为清洗证据。"}

### 3.1 非核心参考

${nonCoreReferenceLines}

- 使用边界：${nonCoreReference.scope||"C/D/E不进入A/B销量、价格、结构、市场排名或Go/No-Go结论。"}

## 4 目标市场核心盘

- A/B商品 / 店铺：${target.productCount??"未采集"} / ${target.shopCount??"未采集"}
- 周期销量 / 累计销量：${target.periodSales??"未采集"} / ${target.cumulativeSales??"未采集"}
- 活跃商品率：${target.activeProductRate==null?"未采集":`${(target.activeProductRate*100).toFixed(1)}%`}
- 商品效率 / 店铺效率：${target.productEfficiency??"未采集"} / ${target.shopEfficiency??"未采集"}
- TOP1商品 / 店铺集中度：${target.top1ProductConcentration==null?"未采集":`${(target.top1ProductConcentration*100).toFixed(1)}%`} / ${target.top1ShopConcentration==null?"未采集":`${(target.top1ShopConcentration*100).toFixed(1)}%`}
- 关联达人 / 视频 / 直播：${target.relatedCreators??"未采集"} / ${target.relatedVideos??"未采集"} / ${target.relatedLives??"未采集"}

## 5 产品结构分析

${structureLines}

## 6 跨国市场比较

${marketLines}

- 最强参考市场：${analysis.crossMarket?.strongestReferenceMarket?.market||"未采集"}
- 规则：${analysis.crossMarket?.rule||"不同币种不直接比较金额"}

## 7 价格分析

${priceLines}

- 【${price.evidenceLabel||"数据事实"}】${price.conclusion||"未采集"}

## 8 建议 SKU 与测试价格

${skuLines}

## 9 产品竞争力设计

- 【${competitiveness.evidenceLabel||"测试建议"}】${competitiveness.summary||"未采集"}
${designLines}

## 10 内容方向

- 数据边界：${content.evidenceBoundary||"未采集"}
${contentLines}
- 禁止无证据宣称：${(content.prohibitedClaims||[]).join("；")||"未采集"}

## 11 是否值得做

- 值得继续验证：${(judgment.opportunities||[]).join("；")||"未形成"}
- 不适合重仓：${(judgment.risks||[]).join("；")||"未形成"}
- 最终判断：${judgment.worthDoing||"证据不足"}

## 12 本轮最重要的验证假设

${validationLines}

## 13 当前缺失的数据与下一步

${gapLines}

- 下一轮官方导出搜索词：${(validation.searchKeywords||[]).join("、")||"未生成"}
- 关键词边界：${validation.keywordBoundary||"未采集"}
- 测试价格不是已确认售价；不同币种不直接比较；缺失字段显示“未采集”。
- 本报告不调用 Gemini，商品判断由官方导出事实与固定规则生成。
`;
}

function markdown(source, changes, videos, creators, shops, previous) {
  const products=reportProducts(source),baseline=!previous,quality=qualityRows(source),partial=quality.filter(item=>item.状态!=="completed"),limited=quality.filter(item=>item.官方返回达到2000行==="是");
  const top=[...products].sort((a,b)=>metric(b.sales7d??b.sales)-metric(a.sales7d??a.sales)).slice(0,5);
  const changeLines=(labels,emptyText)=>{
    const rows=changes.filter(item=>labels.includes(item.变化类型));
    return rows.length?rows.slice(0,20).map(item=>`- **${item.商品名称}**：${item.变化类型} ${item.变化前} → ${item.变化后}`).join("\n"):`- ${emptyText}`;
  };
  const evidence=products.slice(0,10).map(item=>text(item.id||item.productId)).filter(Boolean).join("、")||"未采集";
  const baselineText="首次基线只记录当前值，不计算变化或异常；需等待下一次真实快照后比较。";
  return `# ${source.reportDate} 商品监控变化摘要\n\n`+
    `- 本次采集时间：${source.capturedAt||"未采集"}\n- 任务 ID：${source.taskId||"未采集"}\n- 批次 ID：${source.batchId||"未采集"}\n- 研究商品：${source.query}\n- 目标市场：${source.market}\n- 竞品商品：${products.length} 个\n- 深度详情：${(source.details||[]).filter(item=>reportEntityStatus(item)==="completed").length} 个\n- 视频明细：${videos.length} 条\n- 达人明细：${creators.length} 条\n- 关联店铺：${shops.length} 家\n- 对比基准：${previous?.reportDate||"首次运行，暂无上一批次"}\n\n`+
    `## 本次变化结论\n\n- ${baseline?baselineText:(changes.length?`共记录 ${changes.length} 项真实快照变化。`:"与上一批次相比暂无可验证变化。")}\n\n`+
    `## 价格变化\n\n${changeLines(["价格"],baseline?baselineText:"本次未发现价格变化。")}\n\n`+
    `## 销量 / GMV 变化\n\n${changeLines(["销量","GMV"],baseline?baselineText:"本次未发现销量或 GMV 变化。")}\n\n`+
    `## 排名变化\n\n${changeLines(["排名"],baseline?baselineText:"本次未发现排名变化。")}\n\n`+
    `## 新增视频\n\n${changeLines(["关联视频"],baseline?"尚无上一批次，新增视频未采集。":"本次未发现关联视频数量变化。")}\n\n`+
    `## 新增达人\n\n${changeLines(["关联达人"],baseline?"尚无上一批次，新增达人未采集。":"本次未发现关联达人数量变化。")}\n\n`+
    `## 店铺动作\n\n- ${baseline?`首次建立 ${shops.length} 家去重店铺基线；新增商品、调价和内容扩散需下一批次比较。`:changes.some(item=>["价格","关联视频","关联达人"].includes(item.变化类型))?"已在上述变化中记录可验证店铺相关动作。":"本次未发现可验证店铺动作。"}\n\n`+
    `## 机会\n\n- ${baseline?"尚未形成多日变化型机会结论。当前仅记录销量靠前样本，不能据此判断刚起量或持续增长。":changes.length?"优先复核销量、GMV 与内容扩散同时增长的竞品。":"本次没有新增变化型机会信号。"}\n- 当前销量靠前样本：${top.map(item=>`${item.title}（近7日销量 ${collected(item.sales7d,item.sales,"未采集")}）`).join("；")||"未采集"}\n\n`+
    `## 风险\n\n- ${baseline?"目前只有单批次基线，无法判断价格下探、销量突增/骤降或排名剧烈变化。":"变化项需结合后续批次继续验证，避免用单次波动直接下结论。"}\n\n`+
    `## 建议动作\n\n1. 按档案监控频率执行下一次真实采集，形成可比较的第二批快照。\n2. 优先核验销量靠前竞品的售价、履约成本与差评证据。\n3. 仅在视频和达人明细存在真实增长证据时，进入起量素材拆解。\n\n`+
    `## 数据证据引用\n\n- 数据源：${source.source||"郑和数据"}\n- 原始数据包：source.json\n- 商品 ID：${evidence}\n- 详情采集模式：${source.collectionMode||"未采集"}\n\n`+
    `## 未采集字段\n\n- ${baseline?"昨日 / 3 日 / 7 日快照差值、新增视频、新增达人。":"未在郑和当前批次返回的字段。"}\n- 商品重量、尺寸和物流属性。\n- 视频内容标签与脚本结构（由独立视频解析工作流处理，不参与商品监控规则结论）。\n\n`+
    `## 数据质量\n\n- 仅输出郑和官网导出文件及由这些文件生成的历史批次字段；空字段统一标记“未采集”。\n- 模块级完成度：${quality.length-partial.length}/${quality.length} 个模块已取得官方文件；${partial.length} 个模块缺少官方导出或官网未返回。\n- 官方返回行数：${limited.length} 个模块本次返回 2,000 行，按官网实际导出结果接收为完成，不重复导出。\n- 首次导入只建立基线，价格、销量、GMV、排名、视频和达人变化从第二个官方导出批次开始产生。\n- 商品监控结论由固定规则与相邻导出批次差值生成，不调用 Gemini。\n`;
}

export async function buildProductMonitorReportPackage(source, outputFile) {
  const reportDate=source.reportDate||new Date().toISOString().slice(0,10);
  const previous=await findPreviousSource(outputFile,reportDate);
  const overview=productOverview(source),daily=dailyRows(source),changes=changeRows(source,previous),videos=videoRows(source),creators=creatorRows(source),shops=shopRows(source),quality=qualityRows(source);
  const workbook=XLSX.utils.book_new();
  addSheet(workbook,"01_商品总览",overview);addSheet(workbook,"02_竞品每日数据",daily);addSheet(workbook,"03_竞品变化记录",changes,{headers:["日期","商品ID","商品名称","变化类型","变化前","变化后","变化量","证据"],emptyMessage:previous?"本次没有可验证变化":"首次基线：不计算变化或异常"});addSheet(workbook,"04_视频数据",videos);addSheet(workbook,"05_达人数据",creators);addSheet(workbook,"06_竞品店铺数据",shops);addSheet(workbook,"07_采集质量",quality,{headers:["对象类型","对象ID","对象名称","模块","状态","来源类型","返回行数","官方返回达到2000行","证据文件","错误原因"]});
  const analysisWorkbook=XLSX.utils.book_new();
  for(const [name,rows] of standardAnalysisSheets(source,videos,creators,shops))addSheet(analysisWorkbook,name,rows,{emptyMessage:"当前商品定义和本次数据下未采集到该模块记录"});
  const monitoringWorkbook=XLSX.utils.book_new();
  addSheet(monitoringWorkbook,"01_监控对象",overview);addSheet(monitoringWorkbook,"02_每日快照",daily);addSheet(monitoringWorkbook,"03_变化记录",changes,{headers:["日期","商品ID","商品名称","变化类型","变化前","变化后","变化量","证据"],emptyMessage:previous?"本次没有可验证变化":"首次基线：不计算变化或异常"});addSheet(monitoringWorkbook,"04_店铺监控",shops);addSheet(monitoringWorkbook,"05_数据质量",quality);addSheet(monitoringWorkbook,"06_口径说明",[{规则:"正式商品分析只使用A+B；监控对象仍保留原始ID和历史快照"},{规则:"首份快照不计算变化，重复相同快照不输出趋势"},{规则:"缺失字段显示未采集，不填0；不同币种金额不直接汇总"}]);
  const outputDir=path.dirname(outputFile),workbookFile=path.join(outputDir,"AI分析数据包.xlsx"),summaryFile=path.join(outputDir,"今日变化摘要.md"),analysisWorkbookFile=path.join(outputDir,"analysis_detail.xlsx"),monitoringWorkbookFile=path.join(outputDir,"monitoring_list.xlsx"),analysisReportFile=path.join(outputDir,"analysis_report.md"),analysisSummaryFile=path.join(outputDir,"analysis_summary.json");await mkdir(outputDir,{recursive:true});
  XLSX.writeFile(workbook,workbookFile);XLSX.writeFile(analysisWorkbook,analysisWorkbookFile);XLSX.writeFile(monitoringWorkbook,monitoringWorkbookFile);
  await Promise.all([
    writeFile(summaryFile,markdown(source,changes,videos,creators,shops,previous)),
    writeFile(analysisReportFile,officialMarketAnalysisMarkdown(source)),
    writeFile(analysisSummaryFile,JSON.stringify({schemaVersion:"product-analysis-export.v1",generatedAt:new Date().toISOString(),taskId:source.taskId||null,batchId:source.batchId||null,source:source.source||null,analysisProfile:source.analysisProfile||null,analysisSummary:source.analysisSummary||null},null,2)),
  ]);
  return {workbookFile,summaryFile,analysisWorkbookFile,monitoringWorkbookFile,analysisReportFile,analysisSummaryFile,sourceFile:outputFile,previousReportDate:previous?.reportDate||null,counts:{products:overview.length,analysisProducts:analysisProducts(source).length,changes:changes.length,videos:videos.length,creators:creators.length,shops:shops.length,qualityModules:quality.length,partialModules:quality.filter(item=>item.状态!=="completed").length,detailsCompleted:(source.details||[]).filter(item=>reportEntityStatus(item)==="completed").length}};
}
