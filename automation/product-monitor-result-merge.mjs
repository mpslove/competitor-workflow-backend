const text=value=>String(value??"").trim();

const plainObject=value=>Boolean(value&&typeof value==="object"&&!Array.isArray(value));

function mergeDefined(previous,current){
  if(current===undefined||current===null||current==="")return previous;
  if(Array.isArray(current))return current.length?current:(Array.isArray(previous)&&previous.length?previous:current);
  if(plainObject(current)){
    const result={...(plainObject(previous)?previous:{})};
    for(const [key,value] of Object.entries(current))result[key]=mergeDefined(result[key],value);
    return result;
  }
  return current;
}

function moduleEvidence(entity,moduleKey){
  const value=entity?.moduleStatuses?.[moduleKey]||entity?.exports?.[moduleKey]||null;
  if(!value)return null;
  const status=text(value.status).toLowerCase();
  const source=text(value.sourceType||value.collectionMode).toLowerCase();
  const file=text(value.file||value.sourceFile);
  const official=Boolean(file&&/(xlsx|workbook|official[_-]?export)/i.test(`${source} ${file}`));
  // “完成”表示官网这次实际生成的 XLSX 已完整接收和校验，而不是推断
  // 平台后台还存在更多行。历史 capped 证据在合并时原地升级，避免再次导出。
  if(official&&(status==="completed"||status==="capped")){
    const capOnlyError=/2,?000|触及.*上限|达到.*上限|平台上限|不能视为完整全集/.test(text(value.error));
    return {...value,status:"completed",isComplete:true,limitReached:Boolean(value.limitReached),error:capOnlyError?"":value.error};
  }
  return value;
}

function moduleEvidenceScore(value){
  if(!value)return 0;
  const status=text(value.status).toLowerCase();
  const source=text(value.sourceType||value.collectionMode).toLowerCase();
  const file=text(value.file||value.sourceFile);
  const official=Boolean(file&&/(xlsx|workbook|official[_-]?export)/i.test(`${source} ${file}`));
  if(status==="completed"&&official)return 50;
  if(status==="capped"&&official)return 50;
  if(status==="unavailable"&&value.terminal)return 30;
  if(status==="completed"||status==="capped")return 20;
  if(status==="partial")return 10;
  if(status==="failed"||status==="missing")return 1;
  return 5;
}

function chooseModule(previous,current,moduleKey){
  const previousEvidence=moduleEvidence(previous,moduleKey);
  const currentEvidence=moduleEvidence(current,moduleKey);
  // The retry result wins ties so a newer verified workbook can replace an older
  // workbook. A weaker/missing retry result must never erase completed evidence.
  if(moduleEvidenceScore(currentEvidence)>=moduleEvidenceScore(previousEvidence)){
    return {evidence:currentEvidence,rows:current?.[moduleKey],from:"current"};
  }
  return {evidence:previousEvidence,rows:previous?.[moduleKey],from:"previous"};
}

export function mergeProductMonitorEntity(previous,current,moduleKeys=[]){
  if(!previous)return current;
  if(!current)return previous;
  const result=mergeDefined(previous,current);
  const moduleStatuses={...(previous.moduleStatuses||previous.exports||{})};
  for(const moduleKey of moduleKeys){
    const chosen=chooseModule(previous,current,moduleKey);
    if(chosen.evidence)moduleStatuses[moduleKey]=chosen.evidence;
    else delete moduleStatuses[moduleKey];
    if(chosen.rows!==undefined)result[moduleKey]=chosen.rows;
  }
  if(moduleKeys.length){
    result.moduleStatuses=moduleStatuses;
    result.exports=moduleStatuses;
    const incompleteKeys=moduleKeys.filter(key=>text(moduleStatuses[key]?.status).toLowerCase()!=="completed");
    result.missingFields=incompleteKeys;
    const currentFailed=text(current.status).toLowerCase()==="failed";
    const previousUsable=moduleKeys.some(key=>moduleEvidenceScore(moduleEvidence(previous,key))>=30);
    if(currentFailed&&previousUsable)result.status=previous.status||"partial";
    if(!incompleteKeys.length){
      result.status="completed";
      if(text(result.collectionMode).endsWith("-partial"))result.collectionMode=text(result.collectionMode).slice(0,-8);
    }
  }
  return result;
}

export function mergeRowsById(previous,current,key,moduleKeys=[]){
  const rows=new Map();
  for(const item of previous||[]){
    const id=text(item?.[key]);
    if(id)rows.set(id,item);
  }
  for(const item of current||[]){
    const id=text(item?.[key]);
    if(!id)continue;
    rows.set(id,mergeProductMonitorEntity(rows.get(id),item,moduleKeys));
  }
  return [...rows.values()];
}
