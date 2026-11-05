// Live audit: one idempotent archive. No bulk actions or credentials.
const base='http://127.0.0.1:3108';
const key='e2e-bow-bracelet-us-20260908';
const product={idempotencyKey:key,name:'【端到端测试】粉色串珠蝴蝶结吊饰手链',market:'US',markets:['US'],currency:'USD',plannedPrice:'25',productStatus:'pending_evaluation',scheduleMode:'monthly',owner:'流程验证',category:'珠宝与配饰',keywords:'bow charm beaded bracelet pink elastic bracelet',description:'测试来源：Little Words Project Bow Charm Beaded Bracelet，粉色/透明/金色，弹力串珠与固定蝴蝶结吊饰。来源商品材质描述为 acrylic、mother of pearl、crystal beads；本测试不推断供货商品材质，不代表拥有品牌授权。',imageUrl:'https://target.scene7.com/is/image/Target/GUEST_a4c2f2e2-e96a-403e-96e2-840cc292b0f7?fmt=pjpeg&hei=300&wid=300',productUrl:'https://www.target.com/p/-/A-94713947',notes:'真实端到端流程验证。计划售价25 USD参考来源商品页标价，不是经营定价建议。只用于验证采集、分析与回填，不执行上架、购买、广告或库存操作。'};
async function request(route,body){const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const d=await r.json();if(!r.ok)throw new Error(JSON.stringify(d));return d;}
if(process.argv[2]==='create'){
 const r=await request('/api/product-monitors',product);console.log(JSON.stringify({id:r.monitor.id,reused:r.reused,job:r.monitor.collectionTask}));
}else{
 const {monitors}=await request('/api/product-monitors');const m=monitors.find(x=>x.creationRequest?.key===key);if(!m)throw new Error('尚未建档');
 const {jobs}=await request('/api/product-monitor-jobs?monitorId='+m.id+'&limit=8');
 console.log(JSON.stringify({id:m.id,status:m.status,stage:m.stage,lastCollection:m.lastCollection,candidates:{products:m.candidateProducts.length,shops:m.candidateShops.length},selected:{products:m.monitoredProductIds,shops:m.monitoredShopIds},twoStage:{one:m.fastmossTwoStage?.stageOne?.status,two:m.fastmossTwoStage?.stageTwo?.status},analyses:Object.fromEntries(Object.entries(m.codexModuleAnalysisStates||{}).map(([k,v])=>[k,{status:v.status,message:v.message}])),jobs:jobs.map(j=>({id:j.id,status:j.status,phase:j.phase,percent:j.percent,message:j.message,error:j.error}))}));
}
