import { createHash } from "node:crypto";
import { splitAnalysisReport } from "./analysis-report-bundle.mjs";

export const OPERATOR_REPORT_PRESENTATION_SCHEMA="operator-report-presentation.v1";
const text=value=>String(value??"").trim();
const plain=value=>text(value).replace(/<br\s*\/?\s*>/gi,"\n").replace(/\[([^\]]+)\]\([^)]*\)/g,"$1").replace(/\*\*|__|`/g,"").replace(/^\s*[-*+]\s+/gm,"").trim();
const preview=(value,limit)=>{const source=Array.from(plain(value));return source.length<=limit?source.join(""):source.slice(0,limit-1).join("").trimEnd()+"…";};
const hash=value=>createHash("sha256").update(String(value)).digest("hex");
const MODULE_TITLES={snapshot_screening:"商品初筛",priority_detail_synthesis:"综合分析",competitor_monitoring:"每日市场简报",competitor_shop_monitoring:"竞品店动作简报"};
const countryCodes={美国:"US",英国:"UK",菲律宾:"PH",马来西亚:"MY",印度尼西亚:"ID",泰国:"TH",越南:"VN",新加坡:"SG",加拿大:"CA",澳大利亚:"AU",日本:"JP",墨西哥:"MX",德国:"DE",法国:"FR",西班牙:"ES",意大利:"IT"};
const market=value=>countryCodes[text(value)]||(/^[A-Z]{2}$/.test(text(value))?text(value):"");

function cells(line){
  if(!text(line).startsWith("|"))return null;
  return text(line).replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/).map(cell=>cell.replace(/\\\|/g,"|").trim());
}
function numberedHeading(line){
  const match=line.match(/^\s*(?:#{1,6}\s+)?(\d+)\s*[｜|]\s*(.+?)\s*#*\s*$/)||line.match(/^\s*#{1,2}\s+(\d+)\s*[.．、:：-]\s*(.+?)\s*#*\s*$/);
  return match?{number:Number(match[1]),title:plain(match[2])}:null;
}
function reportSections(raw){
  const lines=String(raw).split(/\r?\n/),sections=[];let current=null;
  for(const line of lines){
    const heading=numberedHeading(line);
    if(heading){current={id:`section-${heading.number-1}`,originalIndex:heading.number-1,title:heading.title,lines:[]};sections.push(current);}
    else if(current)current.lines.push(line);
  }
  return sections.length?sections:[{id:"section-0",originalIndex:0,title:"分析详情",lines}];
}
function paragraphs(lines){
  const blocks=[];let buffer=[],heading="",group="",objectGroup=false;
  const flush=()=>{if(buffer.some(line=>text(line)))blocks.push({heading,group,raw:buffer.join("\n").trim()});buffer=[];};
  for(let index=0;index<lines.length;index++){
    const line=lines[index],header=cells(line),separator=cells(lines[index+1]||"");
    const tabHeader=line.includes("\t")?line.split("\t").map(plain):null;
    if(tabHeader?.length>=2&&/^(?:指标|优先级|类型|商品ID|店铺ID|国家)$/.test(tabHeader[0])){
      flush();objectGroup=false;const rows=[];let end=index+1;
      for(;end<lines.length;end++){
        const next=lines[end];
        if(next.includes("\t")){const row=next.split("\t").map(text);if(row.length!==tabHeader.length)break;rows.push(row);continue;}
        if(!text(next)||/^(?:analysis-evidence|fastmoss-selected-snapshots|\+\d+|[()（）]+$)/i.test(text(next)))continue;
        break;
      }
      blocks.push({heading,group,table:{columns:tabHeader,rows},raw:lines.slice(index,end).join("\n")});index=end-1;continue;
    }
    if(header&&separator?.length===header.length&&separator.every(cell=>/^:?-{3,}:?$/.test(cell))){
      flush();objectGroup=false;
      const rows=[];let end=index+2;
      for(;end<lines.length;end++){const row=cells(lines[end]);if(!row)break;if(row.length===header.length)rows.push(row);}
      blocks.push({heading,group,table:{columns:header.map(plain),rows},raw:lines.slice(index,end).join("\n")});index=end-1;continue;
    }
    const legacyHeading=/^(?:市场状态|当前决策|重点竞品|重点店铺与详情研究问题|机会|风险|当前处理|进入下一阶段的条件|行动清单)$/.test(text(line));
    const legacyObject=!line.startsWith("|")&&/[｜|]\s*[A-Z]{2}\s*[｜|]\s*(?:[ABCDE]|P\d)\s*$/.test(line);
    const sub=line.match(/^\s*(#{3,6})\s+(.+?)\s*#*\s*$/)||(legacyHeading?[line,"###",text(line)]:null),bold=line.match(/^\s*\*\*(.+?)\*\*\s*$/)||(legacyObject?[line,text(line)]:null);
    if(sub||bold){
      flush();heading=plain(sub?.[2]||bold?.[1]);
      const category=/^(?:重点竞品|重点店铺.*|机会|风险|行动清单|关键判断|重要发现|当前优先行动|来源异常|已验证机会|待验证假设|资料说明)$/.test(heading);
      objectGroup=Boolean(bold||!category);if(sub)group=heading;continue;
    }
    if(/^\s*[-*+]\s+/.test(line)&&!objectGroup){flush();buffer.push(line);continue;}
    if(/^\s*\*\*[^*]+[：:]\*\*/.test(line)&&!objectGroup){flush();buffer.push(line);continue;}
    if(!text(line)&&!objectGroup){buffer.push("");continue;}
    buffer.push(line);
  }
  flush();return blocks;
}

function sourceRegistry(input={}){
  const registry=[];
  const add=(kind,id,label,names=[])=>{if(!text(id))return;registry.push({kind,id:text(id),label:plain(label)||text(id),names:names.map(plain).filter(Boolean)});};
  add("product",input.monitorId,input.archive?.product?.name);
  for(const row of input.competitorProducts||[])add("competitor",row.productId,row.identity?.title||row.identity?.name,[row.identity?.title,row.identity?.name]);
  for(const row of input.competitorShops||[])add("shop",row.shopId,row.identity?.name,[row.identity?.name]);
  for(const code of new Set([input.archive?.targetMarket,...(input.competitorProducts||[]).map(row=>row.current?.market||row.identity?.market),...(input.competitorShops||[]).map(row=>row.current?.market||row.identity?.market)].map(market).filter(Boolean)))add("market",code,code);
  return registry;
}
function resolveSources(raw,row,input,registry,heading=""){
  const found=[],append=(item,kind=item.kind)=>{
    if(!item||found.some(source=>source.kind===kind&&source.id===item.id))return;
    found.push({kind,id:item.id,label:item.label,href:`#report-source/${kind}/${encodeURIComponent(item.id)}`});
  };
  const explicit=(value,kind)=>{
    for(const id of text(value).split(/[;,；，\n]+/).map(text).filter(Boolean)){
      const target=registry.filter(item=>item.id===id&&(kind?item.kind===kind:true));if(target.length===1)append(target[0]);
    }
  };
  explicit(row?.商品ID,"competitor");explicit(row?.关联商品ID,"competitor");explicit(row?.店铺ID,"shop");
  const type=plain(row?.类型),objectId=text(row?.对象ID||row?.对象ID或国家),destination=type==="product"||type==="商品"?(objectId===text(input.monitorId)?"product":"competitor"):type==="content"?"competitor":type==="shop"||type==="店铺"?"shop":type==="market"?"market":null;
  explicit(row?.对象ID||row?.对象ID或国家,destination);
  if(row?.国家)explicit(market(row.国家),"market");
  if(type==="content")for(const source of [...found])if(source.kind==="competitor")append(source,"content");
  const associated=plain(row?.关联对象||row?.["商品／店铺"]||row?.["商品/店铺"]||"");
  if(associated){
    // Exact original shop names may have a literal operational suffix. This is
    // not an acronym/fuzzy title match and must resolve to only one old object.
    const matches=registry.filter(item=>item.kind==="shop"&&(associated.split(/[｜|]/).map(text).includes(item.label)||associated===item.label||associated.startsWith(item.label+"商品")||associated.startsWith(item.label+" ")));
    if(matches.length===1)append(matches[0]);
    if(/^目标商品(?:品牌|包装|规格|价格|\/|$)/.test(associated)){const own=registry.find(item=>item.kind==="product"&&item.id===input.monitorId);if(own)append(own);}
  }
  // A complete official filename in the report is an exact provenance mapping,
  // not a guess from a product/creator nickname or a shop abbreviation.
  for(const detail of input.priorityDetailResearch?.officialDetails||[]){
    if(detail.objectType!=="shop")continue;
    const shop=registry.find(item=>item.kind==="shop"&&item.id===detail.objectId);if(!shop)continue;
    for(const module of Object.values(detail.moduleStatuses||{})){
      const file=text(module.file).split(/[\\/]/).at(-1);
      if(module.status==="completed"&&module.isComplete===true&&file&&String(raw).includes(file))append(shop);
    }
  }
  for(const match of String(raw).matchAll(/#report-source\/(product|competitor|shop|content|market|monitor)\/([^\s)\]<>]+)/g)){
    let id;try{id=decodeURIComponent(match[2]);}catch{continue;}
    const lookup=match[1]==="content"?"competitor":match[1]==="monitor"?null:match[1];
    const targets=registry.filter(item=>item.id===id&&(!lookup||item.kind===lookup));if(targets.length===1)append(targets[0],match[1]);
  }
  for(const match of String(raw).matchAll(/(?:competitor|shop)\.[^\s;,；，|]+\.(?:current|previous)\.[A-Za-z\d_]+/g)){
    const ref=match[0];if(!Object.hasOwn(input.evidenceIndex||{},ref))continue;
    const parts=ref.match(/^(competitor|shop)\.(.+)\.(?:current|previous)\./);let id;try{id=decodeURIComponent(parts[2]);}catch{continue;}
    const item=registry.find(item=>item.kind===parts[1]&&item.id===id);if(item)append(item);
  }
  // Old reports sometimes supply exact titles instead of IDs. Only a unique
  // complete heading/name match is navigable; prose similarity is not evidence.
  const title=plain(heading).split(/[｜|]/)[0].trim();
  if(title){const matches=registry.filter(item=>[item.label,...item.names].includes(title)&&item.kind!=="market");if(matches.length===1)append(matches[0]);}
  return type==="content"?[...found.filter(source=>source.kind==="content"),...found.filter(source=>!["content","competitor"].includes(source.kind))]:found;
}
function sourceMetrics(sources,input,scope){
  const expected=scope==="product"?"competitor":scope==="shop"?"shop":"";
  if(!expected)return [];
  const objects=sources.filter(source=>source.kind===expected);
  if(objects.length!==1)return [];
  const source=objects[0],row=(source.kind==="shop"?input.competitorShops:input.competitorProducts)?.find(row=>(row.shopId||row.productId)===source.id);
  const current=row?.current;if(!current)return [];
  const total=current.snapshotPeriod==="current_total",metrics=[];
  const add=(label,value)=>{if(value!==null&&value!==undefined&&value!=="")metrics.push({label,value:String(value),scope,objectId:source.id,source:"analysis_input_snapshot"});};
  if(source.kind==="competitor")add("报价记录",current.priceRaw||(current.priceValue!==null&&current.priceValue!==undefined?`${current.comparisonCurrency||""} ${current.priceValue}`.trim():null));
  if(total)add("累计销量",source.kind==="shop"?current.sales:current.totalSales);
  else if(current.sales7d!==null&&current.sales7d!==undefined)add("7D销量",current.sales7d);
  add(total?"累计GMV":"GMV",current.gmvRaw||(current.gmvValue!==null&&current.gmvValue!==undefined?`${current.gmvCurrency||current.comparisonCurrency||""} ${current.gmvValue}`.trim():null));
  if(source.kind==="shop")add("商品数",current.productCount);
  add("视频关联",current.relatedVideos);add("达人关联",current.relatedCreators);
  return metrics;
}
function typeFor(section,block,row={}){
  if(row.优先级&&[row.动作,row.做什么,row.具体动作,row.具体行动,row.具体做法].some(Boolean))return "action";
  if(plain(row.类型)==="风险")return "risk";
  if(plain(row.类型)==="机会")return "opportunity";
  if(/详细解释|资料范围|数据范围|方法说明|证据附录/.test(section.title))return "detail";
  const context=[block.group,block.heading,row.信号].filter(Boolean).join(" ");
  if(/风险|限制|谨慎|来源异常|待验证假设/.test(context))return "risk";
  if(/机会/.test(context))return "opportunity";
  if(row.店铺ID&&!row.商品ID&&!row.对象ID)return "shop";
  if(row.商品ID)return "product";
  if(row["商品／店铺"]||row["商品/店铺"])return "product";
  if(["product","商品"].includes(plain(row.类型)))return "product";
  if(["shop","店铺"].includes(plain(row.类型)))return "shop";
  if(row.国家||/国家|跨国|市场对比/.test(section.title))return "market";
  if(row.指标)return "metric";
  if(/竞品/.test(block.group))return "product";
  if(/店铺/.test(block.group))return "shop";
  if(/竞品店|店铺/.test(section.title)&&block.heading&&!/说明|口径|方法|范围/.test(block.heading))return "shop";
  if(/市场表现/.test(section.title))return "market";
  if(!block.table&&(/行动|运营建议|运营下一步/.test(section.title)||/口径|数据不足|未采集|来源|范围|JSON|XLSX|导出|快照|证据ref|字段/.test(plain(block.raw).slice(0,100))))return "detail";
  return "finding";
}
function quotedObjectMetrics(fields){
  const value=plain(fields.为什么看||fields.已有发现||fields.必要表现||fields.核心数据||"");
  if(!value)return [];
  // These are verbatim report tokens, not live values or inferred object links.
  const definitions=[
    ["累计销量",/(?:累计总销量|累计销量|总销量|累计)\s*[:：为]?\s*([\d,]+(?:\.\d+)?(?:万|亿)?(?:\s*[→–—-]\s*[\d,]+(?:\.\d+)?(?:万|亿)?)?)/],
    ["累计GMV",/(?:总GMV|累计GMV|总销售额)\s*[:：为]?\s*([$£₱¥]?\s*[\d,]+(?:\.\d+)?(?:万|亿)?)/],
    ["视频关联",/(?:关联|已有)\s*(\d+)\s*个(?:带货)?视频/],
    ["达人关联",/(\d+)\s*个达人/],
    ["商品数",/在售\s*(\d+)\s*个商品/],
  ];
  return definitions.flatMap(([label,pattern])=>{const matches=[...value.matchAll(new RegExp(pattern.source,"g"))];return matches.length===1?[{label,value:matches[0][1].trim(),scope:"report_quote",source:"raw_report"}]:[];});
}
function card(section,block,row,input,registry,index){
  const isTable=Boolean(row),raw=isTable?Object.entries(row).map(([key,value])=>`${key}：${value}`).join("\n"):block.raw;
  const fields=isTable?row:Object.fromEntries(block.raw.split(/\n+/).flatMap(line=>{const match=plain(line).match(/^([^：:]{1,18})[：:]\s*(.+)$/);return match?[[match[1],match[2]]]:[];}));
  const inlineBold=block.raw.match(/^\s*(?:[-*+]\s+)?\*\*([^*]+)\*\*/)?.[1];
  const bullet=inlineBold?plain(inlineBold).replace(/[：:]$/," ").trim():/^\s*[-*+]\s+/.test(block.raw)?plain(block.raw).match(/^([^：:]{2,60})[：:]/)?.[1]:"";
  const title=fields.短标题||fields.动作||fields.做什么||fields.具体动作||fields.具体行动||fields.发现||fields.指标||fields.信号||fields.国家||fields.名称||fields.店铺||fields["商品／店铺"]||fields["商品/店铺"]||bullet||block.heading||section.title;
  const conclusion=fields.结论||fields.判断||fields.运营判断||fields.综合判断||fields.为什么重点||fields.为什么看||(!isTable?plain(block.raw):"");
  const evidence=fields.核心数据||fields.事实||fields.必要证据||fields.必要表现||fields.依据||fields["依据／来源"]||fields["依据/来源"]||fields.为什么||fields.已有发现||fields.商品变化||fields.证据||fields["依据与入口"]||"";
  const action=fields.具体做法||fields.建议||fields.做什么||fields.动作||fields.具体动作||fields.具体行动||fields.重点看||fields.核验点||"";
  const sources=resolveSources(raw,fields,input,registry,block.heading||fields.名称||fields.店铺||"");
  const resolvedType=typeFor(section,block,fields);
  let metrics=fields.指标&&fields.数值?[{label:plain(fields.指标),value:plain(fields.数值)}]:fields.国家?["销量变化","视频关联变化","达人关联变化"].filter(key=>fields[key]).map(key=>({label:key,value:plain(fields[key])})):sourceMetrics(sources,input,resolvedType);
  if(!metrics.length&&["product","shop"].includes(typeFor(section,block,fields)))metrics=quotedObjectMetrics(fields);
  const details=[block.heading,...(isTable?[]:[block.group!==block.heading?block.group:""]),raw].filter(Boolean).join("\n\n");
  const completion=fields.完成标准||"";
  const referenceFields=referenceKind(section)?{
    fullTitle:plain(fields.短标题||(!isTable&&(bullet||plain(block.raw).match(/^[^。！？\n]+[。！？]/)?.[0]))||title),
    shortJudgment:referenceText(conclusion),fullEvidence:referenceText(evidence),
    level:explicitLevel(fields.等级||fields.风险等级||fields.机会等级||fields.机会程度||"",raw),
    taskDescription:resolvedType==="action"?referenceText(action):"",category:resolvedType==="action"?plain(fields.类型):"",
    taskTitle:resolvedType==="action"?referenceTaskTitle(fields,action):"",
    completionCriteria:resolvedType==="action"?referenceItems(completion):[],
  }:{};
  if(['risk','opportunity'].includes(resolvedType)&&referenceFields.fullTitle){
    const lead=referenceFields.fullTitle;
    if(referenceFields.shortJudgment.startsWith(lead))referenceFields.shortJudgment=referenceFields.shortJudgment.slice(lead.length).replace(/^[\s：:。]+/,'')||lead;
  }
  return {id:`${section.id}-card-${index}`,type:resolvedType,title:preview(title,24),conclusion:preview(conclusion,60),evidence:preview(evidence,80),metrics,
    fullTitle:plain(title),fullConclusion:plain(conclusion),fullEvidence:plain(evidence),fullAction:plain(action),fullCompletion:plain(completion),
    priority:plain(fields.优先级),action:preview(action,80),completion:preview(completion,80),sources,details,
    ...referenceFields,
    previewTruncated:plain(title).length>24||plain(conclusion).length>60||plain(evidence).length>80||plain(action).length>80||plain(completion).length>80};
}

function referenceKind(section){
  if(!section.referenceEnabled)return "";
  if(/跨国领先市场|国家市场对比|国家对比/.test(section.title))return "market";
  if(/机会|风险/.test(section.title))return "findings";
  if(/今日行动|运营建议|运营下一步/.test(section.title))return "actions";
  return "";
}
function referenceTaskTitle(fields,action){
  const raw=String(fields.做什么||fields.具体动作||fields.具体行动||fields.动作||action),explicit=fields.短标题||raw.match(/\*\*([^*]+)\*\*/)?.[1];
  if(explicit)return plain(explicit);
  const lead=referenceText(raw).split(/[，；;\n]/)[0];
  return /^(?:确认|补齐|补充|重新核对)/.test(lead)?lead.split('、')[0]:lead;
}
const citationLine=line=>/^(?:analysis[-–—]evidence|fastmoss[-–—]selected[-–—]snapshots|\+\d+\s*$)/i.test(text(line));
function referenceText(value){return plain(String(value).split(/\r?\n/).filter(line=>!citationLine(line)).join("\n")).trim();}
function referenceItems(value){return referenceText(value).split(/\n+|[；;]/).map(value=>value.replace(/^\s*(?:[-*•]|\d+[.、])\s*/,"").trim()).filter(Boolean);}
function explicitLevel(value,raw=""){
  const direct=plain(value);if(/^(?:高|中|低|高风险|中风险|低风险|待验证|待评估)$/.test(direct))return direct;
  return referenceText(raw).match(/(?:参考(?:价值|等级)|风险(?:等级)?|机会(?:程度|等级))\s*[：:]\s*(高风险|中风险|低风险|待验证|高|中|低)(?=$|[\s，。；;｜|)）])/u)?.[1]||null;
}
function referenceFindingBlocks(block){
  if(block.table||/^\s*(?:[-*+]\s*)?\*\*/.test(block.raw))return [block];
  // The old pasted report uses unbulleted paragraphs. Each paragraph is one
  // finding; a single bold object with multiple evidence paragraphs stays whole.
  const parts=block.raw.split(/\n\s*\n/).filter(part=>referenceText(part));
  return parts.length>1?parts.map(raw=>({...block,raw})): [block];
}
function countryIdentity(value){
  const token=plain(value).replace(/^[\s\p{Regional_Indicator}]+/u,"");
  for(const [name,code] of Object.entries(countryCodes))if(token===name||token===code||token.startsWith(name)||new RegExp(`^${code}(?=$|[\\s：:｜|（(])`).test(token))return {code,name};
  return null;
}
function reportCountryProducts(code,input,raw){
  const selected=input.monitoredObjects?.productIds?new Set(input.monitoredObjects.productIds.map(text)):null;
  const rows=(input.competitorProducts||[]).filter(row=>{
    const identityMarket=market(row.identity?.market),snapshotMarket=market(row.current?.market);
    return (!selected||selected.has(text(row.productId)))&&(identityMarket||snapshotMarket)===code&&(!identityMarket||!snapshotMarket||identityMarket===snapshotMarket);
  });
  // Photos identify actual original selected products, not a synthetic country
  // representative. Exact IDs/full titles explicitly named in this report lead.
  const mentioned=rows.filter(row=>new RegExp(`(?<![\\w])${String(row.productId).replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}(?![\\w])`).test(raw)||plain(raw).includes(plain(row.identity?.title||row.identity?.name))&&plain(row.identity?.title||row.identity?.name).length>15);
  return {rows,illustrated:mentioned.length?mentioned:rows};
}
function comparableCountryMetrics(rows){
  if(!rows.length||new Set(rows.map(row=>text(row.productId))).size!==rows.length)return [];
  const valid=rows.filter(({current:s})=>s&&!s.error&&!['failed','partial','invalid'].includes(s.status)&&!s.missingFields?.includes('totalSales')&&!/proxy/i.test(s.sourceScope||'')&&(s.snapshotPeriod||s.evidence?.snapshotPeriod)==='current_total'&&(!s.snapshotPeriod||!s.evidence?.snapshotPeriod||s.snapshotPeriod===s.evidence.snapshotPeriod)&&typeof s.totalSales==='number'&&Number.isFinite(s.totalSales)&&s.totalSales>=0);
  // Refuse partial or mixed-batch sums. Timestamp/source/period agreement is
  // proven from the archived input, never read from today's live snapshots.
  if(valid.length!==rows.length)return [];
  const keys=valid.map(({current:s})=>JSON.stringify([s.sourceType,s.sourceVersion,s.sourceScope||'',s.batchId||'',s.capturedAt||s.collectedAt,s.snapshotPeriod||s.evidence?.snapshotPeriod,s.dateRange||null,s.dateRanges||null,s.dateFrom||null,s.dateTo||null,s.periodStart||null,s.periodEnd||null,s.periodMetadata||null]));
  if(new Set(keys).size!==1||!valid[0].current.sourceType||!(valid[0].current.capturedAt||valid[0].current.collectedAt))return [];
  const sum=valid.reduce((sum,{current})=>sum+current.totalSales,0);if(!Number.isFinite(sum))return [];
  return [{label:'已选样本累计销量',value:String(sum),scope:'selected_sample_current_total',source:'analysis_input_snapshot',sampleCount:valid.length,objectIds:valid.map(row=>text(row.productId)),capturedAt:valid[0].current.capturedAt||valid[0].current.collectedAt}];
}
function sampleTraits(rows){
  const titles=rows.map(row=>plain(row.identity?.title||row.identity?.name));
  const tokens=pattern=>[...new Map(titles.flatMap(title=>[...title.matchAll(pattern)].map(match=>{const value=match[0].replace(/\s+/g,' ');return [value.toLowerCase().replace(/[\s-]/g,''),value];}))).values()];
  return {specification:tokens(/\b\d+(?:[/.–-]\d+)?\s*(?:PCS|Pieces?|cm|inch(?:es)?|g)\b/gi).join(' / '),style:tokens(/\b(?:Curly|Wavy|Straight|Synthetic|Human Hair|Clip[ -]?in|Tape[ -]?in|Wire Weft)\b/gi).join(' / ')};
}
function marketReferenceLayout(section,input,raw,registry){
  const view={kind:'market',countries:[],whyWorth:[],limitations:[],learn:[],summary:''};
  const blocks=paragraphs(section.lines),groups={};let active='summary';
  for(const line of section.lines){
    const match=plain(line).replace(/^#{1,6}\s+/,'').match(/^(领先市场|为什么值得看|当前限制|运营最应该学)[：:]\s*(.*)$/);
    if(match){active=match[1];(groups[active]??=[]).push(match[2]);}else(groups[active]??=[]).push(line);
  }
  view.whyWorth=referenceItems((groups['为什么值得看']||[]).join('\n'));
  view.limitations=referenceItems((groups['当前限制']||[]).join('\n'));
  view.learn=referenceItems((groups['运营最应该学']||[]).join('\n'));
  const candidates=[];
  for(const block of blocks)if(block.table&&block.table.columns.includes('国家'))for(const row of block.table.rows){const fields=Object.fromEntries(block.table.columns.map((name,index)=>[name,row[index]]));candidates.push({identity:countryIdentity(fields.国家),fields,judgment:referenceText(fields.结论||fields.判断||''),raw:row.join(' | ')});}
  for(const fragment of referenceItems((groups['领先市场']||[]).join('\n')))candidates.push({identity:countryIdentity(fragment),fields:{},judgment:referenceText(fragment),raw:fragment});
  for(const candidate of candidates){
    if(!candidate.identity)continue;
    const {code,name}=candidate.identity,fields=candidate.fields;
    // Do not turn country mentions inside an uncertainty paragraph into new
    // "leading market" cards, or split a comparative clause into fake evidence.
    if(view.countries.some(country=>country.code===code))continue;
    const {rows,illustrated}=reportCountryProducts(code,input,raw);
    const explicitIds=plain(fields.关联商品ID||'').split(/[;,；，\n]+/).map(text).filter(Boolean);
    const photoRows=explicitIds.length?rows.filter(row=>explicitIds.includes(text(row.productId))):illustrated;
    const traits=sampleTraits(photoRows);
    const explicitMetrics=referenceText(fields.核心数据||'');
    const metrics=explicitMetrics?[{label:'报告数据',value:explicitMetrics,scope:'report_quote',source:'raw_report'}]:comparableCountryMetrics(rows);
    const refs=photoRows.map(row=>registry.find(item=>item.kind==='competitor'&&item.id===text(row.productId))).filter(Boolean).map(item=>({kind:'competitor',id:item.id,label:item.label,href:`#report-source/competitor/${encodeURIComponent(item.id)}`}));
    view.countries.push({code,name,referenceLevel:explicitLevel(fields.参考价值||fields.参考等级||'',candidate.raw),metrics,specification:referenceText(fields.已核实规格||fields.主流规格||fields.规格||'')||traits.specification,style:referenceText(fields.已核实风格||fields.主流风格||fields.风格||'')||traits.style,specificationLabel:fields.已核实规格?'已核实规格':fields.主流规格?'报告主流规格':'关联样本规格',styleLabel:fields.已核实风格?'已核实风格':fields.主流风格?'报告主流风格':'关联样本风格',productRefs:refs,judgment:candidate.judgment,details:referenceText(candidate.raw)});
    if(fields.结论)view.whyWorth.push(`${name}：${referenceText(fields.结论)}`);
    if(fields.限制)view.limitations.push(`${name}：${referenceText(fields.限制)}`);
    if(fields.借鉴点)view.learn.push(`${name}：${referenceText(fields.借鉴点)}`);
  }
  view.summary=referenceText((groups.summary||[]).filter(line=>!text(line).startsWith('|')&&!line.includes('\t')).join('\n'));
  return view;
}
function readinessFromSection(section){
  const lines=section.lines;let start=-1,first='';
  for(let index=0;index<lines.length;index++){const match=plain(lines[index]).replace(/^#{1,6}\s+/,'').match(/^(?:进入下一阶段的条件|下一阶段条件)\s*[：:]?\s*(.*)$/);if(match){start=index;first=match[1];break;}}
  if(start<0)return null;
  const rest=[];for(const line of lines.slice(start+1)){if(/^\s*#{2,6}\s+/.test(line))break;rest.push(line);}
  const summary=referenceText([first,...rest].join('\n'));if(!summary)return null;
  const conditions=referenceItems(summary).flatMap(item=>item.split(/，(?=(?:PH|US|P0|同时|并补齐|获得|正式SKU|成本))/)).filter(item=>!/^再决定/.test(item)).map(label=>({label,status:null}));
  return {conditions,summary,status:null};
}

/** Pure extraction: never infer a recommendation, recalculate a market, or edit
 * the source report. Eligibility/currentness must be verified by the backend. */
export function buildOperatorReportPresentation({analysis={},input={},displayEligible=false,current=false,promptCurrent=false,validation={status:"unverified",reason:"未校验"}}={}){
  const raw=String(analysis.raw_report||"");
  const views=splitAnalysisReport(raw);
  const source={rawReportHash:hash(raw),generatedAt:text(analysis.generatedAt),promptId:text(analysis.promptId),promptVersion:text(analysis.promptVersion),promptHash:text(analysis.promptHash),inputFingerprint:text(analysis.inputFingerprint),...(views.bundled?{reportBundleVersion:'full-and-brief.v1',fullReportHash:hash(views.full),briefHash:hash(views.brief)}:{})};
  const result={schemaVersion:OPERATOR_REPORT_PRESENTATION_SCHEMA,module:text(analysis.module),displayEligible:Boolean(displayEligible),current:Boolean(displayEligible&&current),promptCurrent:Boolean(promptCurrent),source,validation,
    summary:{title:MODULE_TITLES[analysis.module]||"分析报告",status:"",currentDecision:"",conclusion:"",details:""},sections:[]};
  if(!displayEligible||!raw.trim())return result;
  const registry=sourceRegistry(input),sections=reportSections(views.brief);
  for(const section of sections){
    section.referenceEnabled=['snapshot_screening','priority_detail_synthesis'].includes(analysis.module);
    const cards=[];
    const blocks=paragraphs(section.lines).flatMap(block=>referenceKind(section)==='findings'?referenceFindingBlocks(block):[block]);
    for(const block of blocks){
      if(analysis.module==="priority_detail_synthesis"&&!["2.8","2.9","3.0"].includes(analysis.promptVersion)&&section.originalIndex===0&&/关键判断|重要发现|当前优先行动/.test(block.group)){
        const previous=cards.find(item=>item.detailGroup===block.group);
        if(previous)previous.details+="\n\n"+block.raw;
        else cards.push({...card(section,block,null,input,registry,cards.length),title:block.group,type:"detail",detailGroup:block.group,metrics:[],action:"",priority:""});
        continue;
      }
      if(block.table){for(const cells of block.table.rows)cards.push(card(section,block,Object.fromEntries(block.table.columns.map((key,index)=>[key,cells[index]])),input,registry,cards.length));}
      else cards.push(card(section,block,null,input,registry,cards.length));
    }
    // Untitled long explanations belong in the appendix, not repeated generic
    // finding tiles. Their complete text is still retained in the same section.
    for(const item of cards)if(item.type==="finding"&&item.title===section.title&&!item.metrics.length&&!item.priority)item.type="detail";
    const synthesisSummary=analysis.module==="priority_detail_synthesis"&&/综合摘要|综合结论|核心结论/.test(sections[0]?.title||"");
    const kind=referenceKind(section),referenceLayout=kind==='market'?marketReferenceLayout(section,input,raw,registry):kind==='actions'?{kind,readiness:readinessFromSection(section)}:kind?{kind}:null;
    result.sections.push({id:section.id,originalIndex:synthesisSummary?section.originalIndex-1:section.originalIndex,sourceChapterIndex:section.originalIndex,title:section.title,cards,...(referenceLayout?{referenceLayout}:{})});
  }
  const first=sections[0],summaryLines=first?.lines||[],status=summaryLines.find(line=>/^(?:状态|市场状态)\s*[：:]/.test(plain(line)));
  const hasLeadSummary=first?.originalIndex===0&&/市场状态|综合摘要|综合结论|市场热度|店铺动作/.test(first.title);
  const judgement=summaryLines.find(line=>/^(?:判断|综合结论|总体结论|结论)\s*[：:]/.test(plain(line)));
  const decision=summaryLines.find(line=>/^当前决策\s*[：:]/.test(plain(line)));
  result.summary.status=status?plain(status).replace(/^(?:状态|市场状态)\s*[：:]\s*/,""):"";
  if(decision){result.summary.currentDecision=plain(decision).replace(/^当前决策\s*[：:]\s*/,"");result.summary.title=preview(result.summary.currentDecision,24);}
  if(judgement&&hasLeadSummary){
    result.summary.conclusion=plain(judgement).replace(/^(?:判断|综合结论|总体结论|结论)\s*[：:]\s*/,"");
    const leadCards=result.sections[0].cards.filter(item=>item.details.includes(judgement.trim())||/^状态\s*[：:]/.test(plain(item.details)));
    result.summary.details=leadCards.map(item=>item.details).join("\n\n")||plain(judgement);
    // The lead conclusion lives once, above the cards. Keep its full boundary in
    // summary.details rather than repeating a second near-identical text block.
    result.sections[0].cards=result.sections[0].cards.filter(item=>!item.details.includes(judgement.trim())&&!/^状态\s*[：:]/.test(plain(item.details)));
    const complete=plain(judgement).replace(/^(?:判断|综合结论|总体结论|结论)\s*[：:]\s*/,"");
    if(!["3.5","3.6","2.8","2.9","1.7","1.5"].includes(analysis.promptVersion)&&Array.from(complete).length<=160)result.summary.conclusion=complete;
  }else if(hasLeadSummary){
    const candidate=result.sections[0]?.cards.find(item=>item.conclusion&&item.type!=="action");
    if(candidate){
      const lead=plain(candidate.fullConclusion||candidate.conclusion).replace(/^第二阶段详情把第一阶段最关键的问题进一步拆开了[：:]\s*/,"");
      result.summary.conclusion=lead;result.summary.details=candidate.details;result.sections[0].cards=result.sections[0].cards.filter(item=>item!==candidate);
    }
  }
  // Legacy summaries predate the 60-character contract. Prefer an intact short
  // bold conclusion so its explicit limitation cannot disappear after “but”.
  const primaryBold=(summaryLines.join("\n").split(/^###\s/m)[0]||"").match(/\*\*([^*]+)\*\*/)?.[1];
  if(hasLeadSummary&&!judgement&&primaryBold&&/[。；;，,]|但|不能|尚未|仍未/.test(primaryBold)&&Array.from(plain(primaryBold)).length<=160)result.summary.conclusion=plain(primaryBold);
  result.summary.completeConclusion=result.summary.conclusion;
  result.summary.decision=result.summary.currentDecision;
  return result;
}
