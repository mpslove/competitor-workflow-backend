import { spawn } from "node:child_process";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";
import { dataDir } from "./config.mjs";
import { readOpportunityResearch } from "./opportunity-research.mjs";
import { writeJsonAtomic } from "./store.mjs";

const profileDir=path.join(dataDir,"script-browser-profiles","zhenghe");
const resultFile=path.join(dataDir,"opportunity-research-latest.json");
const exportRoot=path.join(dataDir,"opportunity-detail-exports");
const endpoint="http://127.0.0.1:9413";
const modules=[
  ["overviewExport","商品概览与销售分析","商品数据趋势","overview",0],
  ["creators","关联达人","关联达人","author",-1],
  ["videos","关联视频","关联视频","video",-1],
  ["lives","关联直播","关联直播","live",-1],
  ["reviews","商品评论","商品评论","comments",-1],
];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function probe(){try{return (await fetch(`${endpoint}/json/version`,{signal:AbortSignal.timeout(1500)})).ok}catch{return false}}
async function ensureBrowser(){
  if(await probe())return;
  await mkdir(profileDir,{recursive:true});
  const candidates=["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/Applications/Chromium.app/Contents/MacOS/Chromium"];
  let executable="";for(const file of candidates)try{if((await stat(file)).isFile()){executable=file;break}}catch{}
  if(!executable)throw new Error("找不到 Chrome");
  const child=spawn(executable,["--remote-debugging-port=9413",`--user-data-dir=${profileDir}`,"--remote-allow-origins=*","--no-first-run","https://tk.zhenghedata.com/product/sales"],{detached:true,stdio:"ignore"});child.unref();
  for(let i=0;i<60&&!await probe();i++)await sleep(350);
  if(!await probe())throw new Error("郑和详情导出浏览器启动失败");
}

function workbookSnapshot(buffer){
  const workbook=XLSX.read(buffer,{type:"buffer",cellDates:true});
  const sheet=workbook.Sheets[workbook.SheetNames[0]];
  const objects=XLSX.utils.sheet_to_json(sheet,{defval:""});
  const headers=objects.length?Object.keys(objects[0]):[];
  return {headers,rows:objects.map(row=>headers.map(header=>String(row[header]??"").trim())).filter(row=>row.some(Boolean)),rowObjects:objects};
}

async function exportBasicInfo(page,item,batchDir){
  void page;void item;void batchDir;
  return {available:false,rows:[],headers:[],rowObjects:[],status:"not_officially_exported",module:"商品基础信息",capturedAt:new Date().toISOString(),error:"郑和当前页面未提供该模块官方导出；已停用 DOM 读取和本地合成 XLSX"};
}

function waitForExpectedDownload(page,fileLabel,timeout=30_000){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{page.off("download",onDownload);reject(new Error(`等待${fileLabel}导出超时`))},timeout);
    const onDownload=download=>{
      if(!download.suggestedFilename().includes(fileLabel))return;
      clearTimeout(timer);page.off("download",onDownload);resolve(download);
    };
    page.on("download",onDownload);
  });
}

async function exportModule(page,item,key,label,fileLabel,tabKey,exportIndex,batchDir){
  const directory=path.join(batchDir,String(item.id));await mkdir(directory,{recursive:true});
  const file=path.join(directory,`${key}-v9.xlsx`);
  try{
    if((await stat(file)).size>0){const snapshot=workbookSnapshot(await readFile(file));return {...snapshot,available:true,status:"exported",exportFile:file,sourceFileName:`郑和数据 - ${fileLabel}.xlsx`,module:fileLabel,capturedAt:new Date().toISOString(),reused:true}}
  }catch{}
  const tab=page.locator(`[id$="-tab-${tabKey}"]`).first();
  if(!await tab.isVisible().catch(()=>false))return {available:false,rows:[],headers:[],status:"tab_missing"};
  await tab.click();
  let stableCycles=0,lastSignal="";
  for(let attempt=0;attempt<20;attempt++){
    const spinning=await page.locator(".ant-spin-spinning").evaluateAll(elements=>elements.filter(element=>element.offsetWidth||element.offsetHeight||element.getClientRects().length).length).catch(()=>0);
    const rows=await page.locator("tbody.ant-table-tbody tr.ant-table-row").count().catch(()=>0);
    const emptyVisible=await page.locator(".ant-empty").evaluateAll(elements=>elements.some(element=>element.offsetWidth||element.offsetHeight||element.getClientRects().length)).catch(()=>false);
    const signal=`${rows}:${emptyVisible}`;
    stableCycles=!spinning&&signal===lastSignal?stableCycles+1:0;lastSignal=signal;
    if(stableCycles>=2)break;
    await sleep(500);
  }
  // Zhenghe keeps the tab panel element empty and mounts the report sections
  // below the tab container. With the real role=tab selected, the last visible
  // export button belongs to the active module (overview and sales precede it).
  const exportButtons=page.getByText("导出",{exact:true});
  if(!await exportButtons.count())return {available:true,rows:[],headers:[],status:"no_export_button"};
  const downloadPromise=waitForExpectedDownload(page,fileLabel);
  const button=exportIndex>=0?exportButtons.nth(exportIndex):exportButtons.last();
  if(!await button.isVisible().catch(()=>false))return {available:true,rows:[],headers:[],status:"no_export_button"};
  await button.click({force:true});
  let download;
  try{download=await downloadPromise}catch(error){return {available:true,rows:[],headers:[],status:"empty_or_not_triggered",error:error.message}}
  const sourceFileName=download.suggestedFilename();
  await download.saveAs(file);
  const snapshot=workbookSnapshot(await readFile(file));
  return {...snapshot,available:true,status:"exported",exportFile:file,sourceFileName,module:fileLabel,capturedAt:new Date().toISOString()};
}

async function openProductDetail(page,item,attempts=3){
  const url=item.sourceUrl||`https://tk.zhenghedata.com/product/search/detail?id=${item.id}`;
  let lastError;
  for(let attempt=1;attempt<=attempts;attempt++){
    try{
      await page.goto(url,{waitUntil:"domcontentloaded",timeout:30_000});
      await page.getByText("商品概览",{exact:true}).first().waitFor({state:"visible",timeout:15_000});
      return;
    }catch(error){
      lastError=error;
      if(attempt<attempts)await sleep(2_000*attempt);
    }
  }
  throw new Error(`郑和商品详情连续 ${attempts} 次未打开（当前页面 ${page.url()}）：${lastError?.message||"未知错误"}`);
}

async function stableDetailText(page,item){
  let best="",bestScore=-1;
  for(let attempt=0;attempt<10;attempt++){
    const text=String(await page.locator("body").innerText()).replace(/\s+/g," ").trim();
    const numeric=(text.match(/\d+(?:[.,]\d+)?/g)||[]).length;
    const missing=(text.match(/(?:--|暂无)/g)||[]).length;
    const titleBonus=text.toLowerCase().includes(String(item.title||"").slice(0,20).toLowerCase())?30:0;
    const score=numeric+titleBonus-missing*2;
    if(score>bestScore){best=text;bestScore=score}
    if(titleBonus&&numeric>=25&&missing<=4)break;
    await sleep(1_000);
  }
  return best;
}

export async function exportOpportunityDetails({limit=100,resume=true,progress=()=>{}}={}){
  const research=await readOpportunityResearch();
  if(!research?.opportunities?.length)throw new Error("没有可导出的机会商品");
  await ensureBrowser();
  const {chromium}=await import("playwright-core");const browser=await chromium.connectOverCDP(endpoint);const context=browser.contexts()[0];const page=context.pages()[0]||await context.newPage();page.setDefaultTimeout(20_000);
  const batchId=`detail-${new Date().toISOString().replace(/\D/g,"").slice(0,17)}-${Math.random().toString(36).slice(2,8)}`;
  // 每次刷新写入独立批次，避免把旧 XLSX 当成当前详情复用。
  const batchDir=path.join(exportRoot,research.id||"unscoped",batchId);await mkdir(batchDir,{recursive:true});
  let completed=0,partial=0,failed=0,exportedFiles=0;
  try{
    const selected=research.opportunities.slice(0,Math.max(1,Math.min(500,Number(limit)||100)));
    for(let index=0;index<selected.length;index++){
      const item=selected[index];
      if(resume&&item.detailSchemaVersion===10&&item.detailStatus==="completed"){completed++;continue}
      progress({phase:"product",index:index+1,total:selected.length,id:item.id,title:item.title});
      try{
        await openProductDetail(page,item);await sleep(900);
        const body=await stableDetailText(page,item);
        if(/注册 \/ 登录/.test(body))throw new Error("郑和详情导出浏览器登录失效");
        const details={overview:{title:item.title,sourceUrl:item.sourceUrl,capturedAt:new Date().toISOString(),status:"navigation_only",sourceType:"not_collected",missingFields:["商品概览页面字段未导出"]}};
        const errors=[];
        progress({phase:"module",index:index+1,total:selected.length,id:item.id,module:"商品基础信息"});
        details.basicInfo=await exportBasicInfo(page,item,batchDir).catch(error=>({available:false,rows:[],headers:[],status:"failed",error:error.message}));
        if(details.basicInfo.status==="exported")exportedFiles++;else errors.push(`商品基础信息:${details.basicInfo.error||details.basicInfo.status}`);
        for(const [key,label,fileLabel,tabKey,exportIndex] of modules){
          progress({phase:"module",index:index+1,total:selected.length,id:item.id,module:label});
          const result=await exportModule(page,item,key,label,fileLabel,tabKey,exportIndex,batchDir).catch(error=>({available:false,rows:[],headers:[],status:"failed",error:error.message}));
          details[key]=result;if(result.status==="exported")exportedFiles++;else errors.push(`${label}:${result.error||result.status}`);
        }
        details.salesAnalysis=details.overviewExport?.status==="exported"?{...details.overviewExport,module:"销售分析",aliasOf:"overviewExport"}:{available:false,rows:[],headers:[],status:"covered_by_overview_export",aliasOf:"overviewExport"};
        const basic=details.basicInfo?.record||details.basicInfo?.rowObjects?.[0]||{};
        item.basicInfo=basic;item.originalPriceRaw=basic["售价"]||item.originalPriceRaw;item.commissionRaw=basic["佣金"]||item.commissionRaw;item.totalSalesRaw=basic["总销量"]||item.totalSalesRaw;item.totalGmvRaw=basic["总销售额"]||item.totalGmvRaw;item.ratingRaw=basic["商品评分"]||item.ratingRaw;item.reviewCountRaw=basic["评价数量"]||item.reviewCountRaw;item.listedAt=basic["预估上架时间"]||item.listedAt;item.updatedAtRaw=basic["更新时间"]||item.updatedAtRaw;
        item.details=details;item.relatedCreators=details.creators.status==="exported"?details.creators.rows.length:null;item.relatedVideos=details.videos.status==="exported"?details.videos.rows.length:null;item.relatedLives=details.lives.status==="exported"?details.lives.rows.length:null;item.relatedReviews=details.reviews.status==="exported"?details.reviews.rows.length:null;item.detailStatus=errors.length?"partial":"completed";item.detailSchemaVersion=10;item.detailCapturedAt=details.overview.capturedAt;item.detailBatchId=batchId;item.detailCollectionMode="zhenghe-official-workbook-export-only";item.detailErrors=errors;if(errors.length)partial++;else completed++;
      }catch(error){item.detailStatus="failed";item.detailError=error.message;failed++}
      research.detailProgress={completed,partial,failed,total:selected.length,exportedFiles,current:index+1,batchId,updatedAt:new Date().toISOString(),mode:"zhenghe-seven-module-workbook-export"};await writeJsonAtomic(resultFile,research);
      await sleep(1_200);
    }
    return {completed,partial,failed,exportedFiles,total:selected.length,batchId,batchDir,progress:research.detailProgress};
  }finally{await browser.close().catch(()=>{})}
}

if(import.meta.url===`file://${process.argv[1]}`){
  const limit=Number(process.argv[2]||100);
  exportOpportunityDetails({limit,progress:event=>console.log(JSON.stringify(event))}).then(result=>console.log(JSON.stringify({done:true,...result}))).catch(error=>{console.error(error);process.exitCode=1});
}
