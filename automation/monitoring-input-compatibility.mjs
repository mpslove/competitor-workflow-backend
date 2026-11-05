import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const text=value=>String(value??"").trim();
const hash=value=>createHash("sha256").update(value).digest("hex");
const comparisonModules=new Set(["competitor_monitoring","competitor_shop_monitoring"]);
export const isSnapshotComparisonModule=module=>comparisonModules.has(module);
const empty=value=>value===undefined||value===null||value==="";

// An official detail URL identifies an object, never a market/name substring.
// Only these already-used providers/routes share TikTok's numeric object IDs.
function officialObjectId(value,kind){
  try{
    const url=new URL(value);
    if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash)return "";
    if(url.hostname==="tk.zhenghedata.com"&&url.pathname===`/${kind}/search/detail`){
      if([...url.searchParams.keys()].some(key=>key!=="id")||url.searchParams.getAll("id").length!==1)return "";
      const id=url.searchParams.get("id");return /^\d{10,24}$/.test(id||"")?id:"";
    }
    if(!["fastmoss.com","www.fastmoss.com"].includes(url.hostname)||url.search)return "";
    const route=kind==="shop"?"shop-marketing":"e-commerce";
    return url.pathname.match(new RegExp(`^/(?:[a-z]{2}/)?${route}/detail/(\\d{10,24})/?$`))?.[1]||"";
  }catch{return "";}
}

function provenIdentityValue(row,kind,field,value){
  if(typeof value!=="string"||!value||value!==value.trim())return false;
  const primary=kind==="shop"?"shopId":"productId",urlKey=kind==="shop"?"shopUrl":"productUrl";
  const records=[row.identity,row.current,row.previous].filter(record=>record&&typeof record==="object");
  const knownIds=new Set([row[primary],...records.flatMap(record=>[record.id,record[primary],...(kind==="shop"?[record.sourceShopId]:[])])].filter(value=>typeof value==="string"&&value));
  if(field!==urlKey)return knownIds.has(value);
  const incomingId=officialObjectId(value,kind);
  if(!incomingId)return false;
  // The original snapshot/identity must already carry the same official ID.
  const originalUrls=records.flatMap(record=>[record[urlKey],record.evidence?.sourceUrl]);
  return originalUrls.some(url=>officialObjectId(url,kind)===incomingId);
}

/** Inputs must first pass the caller's original strict hash normalization. */
export function compareIdentityNavigationEnrichment(original,current){
  if(!original||!current||!isSnapshotComparisonModule(original.module)||original.module!==current.module)return null;
  const restored=structuredClone(current),changedPaths=[],changedObjects=[];
  for(const [list,kind,primary,allowed] of [
    ["competitorProducts","product","productId",new Set(["id","productId","productUrl"])],
    ["competitorShops","shop","shopId",new Set(["id","shopId","sourceShopId","shopUrl"])],
  ]){
    const before=original[list],after=restored[list];
    if(!Array.isArray(before)||!Array.isArray(after)||before.length!==after.length)return null;
    if(new Set(before.map(row=>row[primary])).size!==before.length)return null;
    for(let index=0;index<before.length;index++){
      const oldRow=before[index],newRow=after[index];
      if(!oldRow[primary]||oldRow[primary]!==newRow[primary]||!oldRow.identity||!newRow.identity)return null;
      for(const field of new Set([...Object.keys(oldRow.identity),...Object.keys(newRow.identity)])){
        const oldValue=oldRow.identity[field],newValue=newRow.identity[field];
        if(JSON.stringify(oldValue)===JSON.stringify(newValue))continue;
        if(!allowed.has(field)||!empty(oldValue)||!provenIdentityValue(oldRow,kind,field,newValue))return null;
        const property=`${list}.${index}.identity.${field}`;
        changedPaths.push(property);
        if(!changedObjects.some(row=>row.kind===kind&&row.id===oldRow[primary]))changedObjects.push({kind,id:oldRow[primary]});
        if(Object.hasOwn(oldRow.identity,field))newRow.identity[field]=oldValue;
        else delete newRow.identity[field];
      }
    }
  }
  // Nothing else may differ: values, dates, provenance, snapshot pairs, currency,
  // prompts, scope, object relations and even non-empty identity replacements.
  if(!changedPaths.length||JSON.stringify(restored)!==JSON.stringify(original))return null;
  return {kind:"identity_navigation_enrichment",changedPaths,changedObjects};
}

function readArchiveJson(directory,file){
  const root=realpathSync(directory),target=realpathSync(path.join(directory,file));
  if(!target.startsWith(root+path.sep))return null;
  const stat=statSync(target);
  if(!stat.isFile()||stat.size>8*1024*1024)return null;
  return JSON.parse(readFileSync(target,"utf8"));
}

// Legacy briefs did not archive their inputs in the monitor. Recover only the
// deterministic v6 job with an exact request, actual prompt and finished result.
// New briefs are anchored at normal persistence; unknown job protocols fail shut.
export function recoverComparisonInputArchive(analysis,directory){
  if(!isSnapshotComparisonModule(analysis?.module)||!text(analysis.raw_report))return null;
  return recoverMonitoringInputArchive(analysis,directory);
}

// Presentation-only history verification also needs the unchanged original
// receipts of the two overview stages; it grants no analysis/collection access.
export function recoverMonitoringInputArchive(analysis,directory){
  if(![...comparisonModules,"snapshot_screening","priority_detail_synthesis"].includes(analysis?.module)||!text(analysis.raw_report))return null;
  const protocol="module-markdown-batched-files-v6",kind="monitoring";
  const taskId=`webgpt_${hash(JSON.stringify({protocol,monitorId:analysis.monitorId,module:analysis.module,kind,inputFingerprint:analysis.inputFingerprint,promptHash:analysis.promptHash})).slice(0,32)}`;
  try{
    const envelope=readArchiveJson(directory,`${taskId}/request.json`),result=readArchiveJson(directory,`${taskId}/result.json`),request=envelope?.request;
    if(envelope?.taskId!==taskId||envelope.kind!==kind||envelope.protocolVersion!==protocol||result?.taskId!==taskId||result.provider!=="chatgpt-web")return null;
    if(["monitorId","module","inputFingerprint","promptId","promptVersion","promptHash"].some(key=>request?.[key]!==analysis[key]))return null;
    if(typeof request.prompt!=="string"||hash(request.prompt)!==analysis.promptHash||envelope.masterPrompt!==request.prompt)return null;
    if(typeof result.response!=="string"||result.response!==analysis.raw_report)return null;
    const created=Date.parse(envelope.createdAt),completed=Date.parse(result.completedAt),generated=Date.parse(analysis.generatedAt);
    if(!Number.isFinite(created)||!Number.isFinite(completed)||!Number.isFinite(generated)||created>completed||completed>generated)return null;
    return {input:request.input,reportHash:hash(text(result.response)),source:"completed_worker_archive",jobId:taskId};
  }catch{return null;}
}
