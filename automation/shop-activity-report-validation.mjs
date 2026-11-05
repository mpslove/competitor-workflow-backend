const HEADINGS=['店铺动作摘要','哪家店在行动','商品与店铺联动','运营行动','详细解释'];
const TABLES=[
  {section:1,limit:5,columns:['店铺ID','店铺','市场','动作类型','事实','判断','建议','证据']},
  {section:2,limit:3,columns:['店铺ID','商品ID','商品变化','店铺变化','判断','证据']},
  {section:3,limit:5,columns:['优先级','店铺ID','动作','依据','完成标准','类型','对象ID','证据']},
];
const CARD_TABLES=[
  {section:1,limit:5,columns:['店铺ID','店铺','市场','短标题','动作类型','事实','判断','建议','证据']},
  {section:2,limit:3,columns:['店铺ID','商品ID','短标题','商品变化','店铺变化','判断','证据']},
  {section:3,limit:5,columns:['优先级','店铺ID','动作','具体做法','依据','完成标准','类型','对象ID','证据']},
];
const text=value=>String(value??'').trim();
const clean=value=>text(value).replace(/\*\*|__|`/g,'').trim();
const prefix=(kind,id)=>`${kind}.${encodeURIComponent(text(id))}.`;

function cells(line){
  const value=text(line);
  if(!value.startsWith('|'))return null;
  return value.replace(/^\|/,'').replace(/\|$/,'').split(/(?<!\\)\|/).map(clean);
}

function sections(report,errors){
  const lines=String(report||'').split(/\r?\n/),found=[];
  for(let line=0;line<lines.length;line++){
    const match=lines[line].match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if(!match)continue;
    const heading=clean(match[1]).match(/^0?([1-5])\s*[｜|.．、:：-]\s*(.+)$/);
    if(heading&&HEADINGS.includes(heading[2]))found.push({index:Number(heading[1])-1,title:heading[2],line});
  }
  if(found.length!==HEADINGS.length||found.some((item,index)=>item.index!==index||item.title!==HEADINGS[index])){
    errors.push('店铺动作简报必须按顺序包含五个固定章节');
    return null;
  }
  return found.map((item,index)=>lines.slice(item.line+1,found[index+1]?.line??lines.length));
}

function tableRows(lines,contract,errors){
  const label=HEADINGS[contract.section],header=lines.findIndex(line=>{
    const parts=cells(line);
    return parts?.length===contract.columns.length&&parts.every((part,index)=>part===contract.columns[index]);
  });
  if(header<0){errors.push(`${label}缺少固定表头`);return [];}
  const separator=cells(lines[header+1]);
  if(separator?.length!==contract.columns.length||!separator.every(part=>/^:?-{3,}:?$/.test(part))){
    errors.push(`${label}缺少有效表格分隔行`);return [];
  }
  const rows=[];
  let end=header+2;
  for(;end<lines.length;end++){
    const parts=cells(lines[end]);
    if(!parts)break;
    if(parts.length!==contract.columns.length){errors.push(`${label}第${rows.length+1}行列数不符`);continue;}
    rows.push(Object.fromEntries(contract.columns.map((column,columnIndex)=>[column,parts[columnIndex]])));
  }
  if(lines.some((line,index)=>(index<header||index>=end)&&cells(line)))errors.push(`${label}包含额外未校验表格`);
  if(rows.length>contract.limit)errors.push(`${label}超出${contract.limit}行展示上限`);
  return rows;
}

function productOwner(product,shops,index){
  const marketOf=row=>text(row.current?.market)||text(row.identity?.market);
  const productMarket=marketOf(product),sameMarket=shop=>Boolean(productMarket)&&productMarket===marketOf(shop);
  const explicit=[...new Set([product.identity?.shopId,product.current?.shopId].map(text).filter(Boolean))];
  if(explicit.length)return explicit.length===1&&shops.some(shop=>text(shop.shopId)===explicit[0]&&sameMarket(shop))?explicit[0]:'';
  // Some verified snapshots use the canonical store name as their shop ID.
  // Only accept that exact, unambiguous link when the product snapshot's
  // store field is itself present in the evidence index; never fuzzy-match.
  const names=['shop','shopName'].flatMap(field=>{
    const value=text(product.current?.[field]),ref=`${prefix('competitor',product.productId)}current.${field}`;
    return value&&Object.hasOwn(index,ref)&&text(index[ref]?.value)===value?[value]:[];
  });
  if(!names.length||!productMarket)return '';
  const owners=names.map(name=>shops.filter(shop=>sameMarket(shop)&&[shop.shopId,shop.identity?.name,shop.current?.name].map(text).includes(name)));
  if(owners.some(matches=>matches.length!==1))return '';
  const ownerIds=[...new Set(owners.map(matches=>text(matches[0].shopId)))];
  return ownerIds.length===1?ownerIds[0]:'';
}

function evidenceRefs(value,index,allowedPrefixes,requiredPrefixes,label,errors){
  const refs=text(value).split(/[;；,，、\n]+/).map(clean).filter(Boolean);
  if(!refs.length){errors.push(`${label}缺少证据ref`);return;}
  for(const ref of refs){
    if(!Object.hasOwn(index,ref)){errors.push(`${label}引用了不存在的证据ref`);continue;}
    if(!allowedPrefixes.some(item=>ref.startsWith(item)))errors.push(`${label}证据不属于对应店铺或关联商品`);
  }
  for(const required of requiredPrefixes)if(!refs.some(ref=>Object.hasOwn(index,ref)&&ref.startsWith(required)))errors.push(`${label}缺少对应对象的证据ref`);
}

// Only the current shop brief calls this validator. Historical reports and
// other modules keep their existing parsing and version-invalidation paths.
export function validateShopActivityReport(report,input={},version='1.4'){
  const errors=[],blocks=sections(report,errors);
  if(!blocks)return errors;
  const summary=blocks[0].map(clean).join('\n');
  if(!/^状态\s*[：:]\s*(发现动作线索|未发现明显动作|数据不足)\s*$/m.test(summary))errors.push('店铺动作摘要缺少有效状态');
  if(!/^判断\s*[：:]\s*\S.+$/m.test(summary))errors.push('店铺动作摘要缺少判断');
  const shopRows=input.competitorShops||[],shops=new Set(shopRows.map(row=>text(row.shopId))),index=input.evidenceIndex||{};
  const products=new Map((input.competitorProducts||[]).map(row=>[text(row.productId),productOwner(row,shopRows,index)]));
  const shopPrefixes=shopId=>[prefix('shop',shopId),...[...products].filter(([,owner])=>owner===shopId).map(([id])=>prefix('competitor',id))];
  const tables=(['1.5','1.6'].includes(version)?CARD_TABLES:TABLES).map(contract=>tableRows(blocks[contract.section],contract,errors));
  for(const [tableIndex,rows] of tables.entries())for(const [rowIndex,row] of rows.entries()){
    const label=`${HEADINGS[tableIndex+1]}第${rowIndex+1}行`,shopId=text(row['店铺ID']);
    if(!shops.has(shopId)){errors.push(`${label}店铺ID不在当前监控对象中`);continue;}
    if(tableIndex===0){
      const types=text(row['动作类型']).split('、'),validTypes=new Set(['商品结构','内容','达人','直播','价格','经营变化']);
      if(types.some(type=>!validTypes.has(type)))errors.push(`${label}动作类型无效`);
      evidenceRefs(row['证据'],index,shopPrefixes(shopId),[],label,errors);
    }else if(tableIndex===1){
      const productId=text(row['商品ID']);
      if(!products.has(productId)||products.get(productId)!==shopId){errors.push(`${label}商品ID未归属该店铺`);continue;}
      const allowed=[prefix('shop',shopId),prefix('competitor',productId)];
      evidenceRefs(row['证据'],index,allowed,allowed,label,errors);
    }else{
      const type=text(row['类型']),objectId=text(row['对象ID']);
      if(!['P0','P1','持续观察'].includes(row['优先级']))errors.push(`${label}优先级无效`);
      if(!['shop','product','content','monitor'].includes(type)){errors.push(`${label}跳转类型无效`);continue;}
      if(['shop','monitor'].includes(type)){
        if(objectId!==shopId)errors.push(`${label}跳转对象不是对应店铺`);
        evidenceRefs(row['证据'],index,shopPrefixes(shopId),[],label,errors);
      }else{
        if(!products.has(objectId)||products.get(objectId)!==shopId){errors.push(`${label}跳转商品未归属该店铺`);continue;}
        evidenceRefs(row['证据'],index,[prefix('shop',shopId),prefix('competitor',objectId)],[],label,errors);
      }
    }
  }
  return errors;
}
