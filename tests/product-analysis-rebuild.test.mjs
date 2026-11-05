import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

const makeProduct=(id,index=0)=>({
  id:String(id),title:`Spin Mop ${index}`,name:`Spin Mop ${index}`,shop:`Shop ${index}`,market:"巴西",
  category:"家居用品 - 清洁工具 - 拖把",priceRaw:"R$49.90",priceUsd:49.9,sales:100-index,
  gmvRaw:`R$${(4990-index*49.9).toFixed(2)}`,gmvUsd:4990-index*49.9,directImageMatch:true,
});

function workbookRows(products) {
  return products.map(product=>({
    "商品ID":product.id,"商品名称":product.title,"店铺名称":product.shop,"国家/地区":product.market,
    "商品类目":product.category,"售价":product.priceRaw,"近7日销量":String(product.sales),"近7日GMV":product.gmvRaw,
    "商品链接":`https://tk.zhenghedata.com/product/search/detail?id=${product.id}`,
  }));
}

async function writeWorkbook(filePath, rows) {
  await mkdir(path.dirname(filePath),{recursive:true});
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(rows),"商品");
  XLSX.writeFile(workbook,filePath);
}

test("离线补齐只复用现有官方 XLSX，dry-run 零写且 apply 二次幂等", async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-analysis-rebuild-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const products=Array.from({length:20},(_,index)=>makeProduct(9000000000000000000n+BigInt(index),index));
    const monitor={
      id:"pm_rebuild_single",discoveryProvider:"zhenghe",product:{name:"Spin Mop",category:"家居用品 - 清洁工具 - 拖把",imageUrl:"",currency:"BRL"},
      market:"BR",productStatus:"pending_evaluation",scheduleMode:"daily",scanPeriod:"recent7",status:"monitoring",stage:"monitoring",
      candidateProducts:products,monitoredProductIds:products.slice(0,3).map(item=>item.id),candidateShops:[],monitoredShopIds:[],
      productSnapshots:Object.fromEntries(products.slice(0,3).map(item=>[item.id,[{productId:item.id,title:item.title,capturedAt:"2026-09-01T02:00:00.000Z",sales:item.sales,priceUsd:item.priceUsd,gmvUsd:item.gmvUsd,sourceVersion:"baseline"}]])),
      shopSnapshots:{},snapshots:[],events:[],auditLog:[{id:"audit_keep",action:"archive_created"}],sourceMeta:null,imageSearch:null,
      analysisProfile:null,analysisSummary:null,analysisReports:null,research:null,updatedAt:"2026-09-01T02:00:00.000Z",
    };
    const monitorFile=path.join(directory,"product-monitors.json");
    await writeFile(monitorFile,JSON.stringify([monitor],null,2));
    const exportFile=path.join(directory,"product-search-exports","2026-09-01","cvw_exact","official.xlsx");
    await writeWorkbook(exportFile,workbookRows(products.slice(0,19)));
    const rebuild=await import(`../automation/product-analysis-rebuild.mjs?test=${Date.now()}`);
    const store=await import(`../automation/product-monitor-store.mjs?signature=${Date.now()}`);
    assert.equal(
      store.analysisContentSignature({generatedAt:"a",nested:{generatedAt:"b",value:1}}),
      store.analysisContentSignature({generatedAt:"c",nested:{generatedAt:"d",value:1}}),
      "顶层和嵌套 generatedAt 都不能触发相同分析内容重写",
    );
    assert.notEqual(
      store.analysisContentSignature({nested:{collectedAt:"2026-09-01T00:00:00Z"}}),
      store.analysisContentSignature({nested:{collectedAt:"2026-09-02T00:00:00Z"}}),
      "真实采集时间属于来源证据，不能被当成纯生成时间忽略",
    );
    const inspected=await rebuild.inspectOfficialProductWorkbook(exportFile);
    const exact=rebuild.chooseUniqueOfficialWorkbookMatch(monitor,[inspected]);
    assert.equal(exact.status,"matched","95% 候选覆盖且已选 100% 覆盖应可匹配");
    const below={...inspected,file:"below.xlsx",fileHash:"below",productIds:inspected.productIds.slice(0,17)};
    assert.equal(rebuild.chooseUniqueOfficialWorkbookMatch(monitor,[below]).status,"not_found","无绑定历史文件低于 90% 候选覆盖不得匹配");
    const tie={...inspected,file:"tie.xlsx",fileHash:"tie"};
    assert.equal(rebuild.chooseUniqueOfficialWorkbookMatch(monitor,[inspected,tie]).status,"ambiguous","不同哈希的同分最佳文件不得自动选择");

    const before=await readFile(monitorFile);
    const dryRun=await rebuild.rebuildProductAnalysesFromExistingExports({apply:false,dataDirectory:directory});
    assert.equal(dryRun.mode,"dry-run");
    assert.equal(dryRun.changed,1);
    assert.deepEqual(await readFile(monitorFile),before,"dry-run 不得写 product-monitors.json");
    await assert.rejects(access(path.join(directory,"product-monitor-reports")),/ENOENT/);

    const first=await rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory});
    assert.equal(first.changed,1);
    assert.equal(first.reportsWritten,1);
    const applied=JSON.parse(await readFile(monitorFile,"utf8"))[0];
    assert.equal(applied.imageSearch.exportFile,exportFile);
    assert.equal(applied.imageSearch.recoveredFromExistingOfficialExport,true);
    assert.equal(applied.analysisSummary.analysisGate.blocked,false);
    assert.equal(applied.analysisReports.status,"awaiting_ai");
    assert.equal(applied.analysisSummary.templateAnalysis.status,"awaiting_ai");
    assert.equal(applied.analysisSummary.templateAnalysis.author,null);
    assert.equal(applied.analysisSummary.templateAnalysis.sections.length,0,"规则引擎不得冒充最终分析");
    assert.equal(applied.analysisSummary.templateAnalysis.evidenceDraft.notFinal,true);
    assert.deepEqual(applied.auditLog,monitor.auditLog,"离线补齐不得追加审计事件");
    assert.deepEqual(applied.productSnapshots,monitor.productSnapshots,"离线补齐不得追加或改写快照");
    assert.equal(applied.status,monitor.status,"离线补齐不得改状态");

    const monitorBytesAfterFirst=await readFile(monitorFile);
    const second=await rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory});
    assert.equal(second.changed,0,"相同官方文件第二次执行不得再改档案");
    assert.equal(second.reportsWritten,0,"相同分析输入第二次执行不得重写报告");
    assert.deepEqual(await readFile(monitorFile),monitorBytesAfterFirst);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("历史多文件包必须在显式 legacy root 下联合覆盖候选与已选 100%", async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-analysis-legacy-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const products=Array.from({length:4},(_,index)=>makeProduct(8000000000000000000n+BigInt(index),index));
    const legacyRoot=path.join(directory,"legacy"),firstName="郑和数据 - 畅销商品榜.xlsx",secondName="郑和数据 - 新品榜.xlsx",shopName="郑和数据 - TK小店榜.xlsx";
    await writeWorkbook(path.join(legacyRoot,firstName),workbookRows(products.slice(0,2)));
    await writeWorkbook(path.join(legacyRoot,secondName),workbookRows(products.slice(2)));
    await writeWorkbook(path.join(legacyRoot,shopName),[{"店铺名称":"Official Shop","近7日GMV":"1000"}]);
    const monitor={
      id:"pm_rebuild_package",discoveryProvider:"zhenghe",product:{name:"Spin Mop",category:"家居用品 - 清洁工具 - 拖把",imageUrl:"",currency:"BRL"},
      market:"BR",productStatus:"pending_evaluation",scanPeriod:"recent7",status:"monitoring",stage:"monitoring",
      candidateProducts:products,monitoredProductIds:[products[0].id],candidateShops:[],monitoredShopIds:[],productSnapshots:{},shopSnapshots:{},snapshots:[],events:[],auditLog:[],
      sourceMeta:{source:"郑和历史官方导出",exportFiles:[firstName,secondName,shopName],updatedAt:"2026-08-20T02:00:00.000Z"},imageSearch:null,
      analysisProfile:null,analysisSummary:null,analysisReports:null,research:null,updatedAt:"2026-08-20T02:00:00.000Z",
    };
    await writeFile(path.join(directory,"product-monitors.json"),JSON.stringify([monitor],null,2));
    const rebuild=await import(`../automation/product-analysis-rebuild.mjs?legacy=${Date.now()}`);
    const withoutRoot=await rebuild.rebuildProductAnalysesFromExistingExports({apply:false,dataDirectory:directory});
    assert.equal(withoutRoot.results[0].evidenceStatus,"legacy_root_required");
    const applied=await rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory,legacyExportRoot:legacyRoot});
    assert.equal(applied.changed,1);
    const saved=JSON.parse(await readFile(path.join(directory,"product-monitors.json"),"utf8"))[0];
    assert.equal(saved.sourceMeta.officialExportPackage.status,"verified");
    assert.equal(saved.sourceMeta.officialExportPackage.sourceFiles.length,2,"店铺榜不是商品逐行主表，不能混进商品样本包");
    assert.deepEqual(saved.sourceMeta.officialExportPackage.candidateCoverage,{expected:4,matched:4,rate:1});
    assert.deepEqual(saved.sourceMeta.officialExportPackage.selectedCoverage,{expected:1,matched:1,rate:1});
    for(const filePath of saved.sourceMeta.officialExportPackage.sourceFiles)await access(filePath);
    const second=await rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory,legacyExportRoot:legacyRoot});
    assert.equal(second.changed,0);
    assert.equal(second.reportsWritten,0);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("明确绑定的官方表允许部分覆盖，记录缺口并用官方事实覆盖旧缓存", async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-analysis-bound-partial-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const products=Array.from({length:10},(_,index)=>makeProduct(7000000000000000000n+BigInt(index),index));
    const exportFile=path.join(directory,"product-search-exports","2026-09-01","pm_bound_partial","official.xlsx");
    const official=products.slice(0,2).map((product,index)=>({...product,title:`Official ${index}`,shop:`Official Shop ${index}`,sales:20-index,priceRaw:"R$12.50",gmvRaw:"R$250.00"}));
    await writeWorkbook(exportFile,workbookRows(official));
    const monitor={
      id:"pm_bound_partial",discoveryProvider:"zhenghe",product:{name:"Spin Mop",category:"拖把",currency:"BRL"},market:"BR",status:"monitoring",stage:"monitoring",scanPeriod:"recent7",
      candidateProducts:products.map((product,index)=>({...product,title:`STALE ${index}`,sales:9999,sales7d:8888,gmv:7777,gmv7d:6666,price:5555,priceUsd:4444,manualSelectionNote:`keep-${index}`})),
      monitoredProductIds:[products[0].id,products[5].id],candidateShops:[],monitoredShopIds:[],productSnapshots:{},events:[{id:"keep-event"}],auditLog:[{id:"keep-audit"}],jobs:[{id:"keep-job"}],
      imageSearch:{status:"failed",provider:"zhenghe",error:"later retry failed"},sourceMeta:{sourceType:"zhenghe_product_search_workbook",imageSearch:{status:"success",provider:"zhenghe",sourceType:"zhenghe_product_search_workbook",collectionMode:"zhenghe_workbook_export",exportFile,exportedCount:999}},analysisProfile:null,analysisSummary:null,
    };
    const monitorFile=path.join(directory,"product-monitors.json");await writeFile(monitorFile,JSON.stringify([monitor],null,2));
    const rebuild=await import(`../automation/product-analysis-rebuild.mjs?partial=${Date.now()}`);
    const applied=await rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory});
    assert.equal(applied.preflight.monitorCount,1);
    const saved=JSON.parse(await readFile(monitorFile,"utf8"))[0],meta=saved.sourceMeta.verifiedOfficialProductExport;
    assert.equal(meta.schemaVersion,"verified-official-product-export.v1");
    assert.equal(meta.status,"verified");assert.equal(meta.provenance,"current_bound_export");
    assert.deepEqual(meta.candidateCoverage,{expected:10,matched:2,rate:.2});
    assert.deepEqual(meta.selectedCoverage,{expected:2,matched:1,rate:.5});
    assert.deepEqual(meta.missingSelectedProductIds,[products[5].id]);
    assert.equal(saved.candidateProducts[0].title,"Official 0");assert.equal(saved.candidateProducts[0].sales,20);assert.equal(saved.candidateProducts[0].sales7d,20);
    assert.equal(saved.candidateProducts[0].price,12.5);assert.equal(saved.candidateProducts[0].priceUsd,undefined);assert.equal(saved.candidateProducts[0].manualSelectionNote,"keep-0");
    assert.equal(saved.candidateProducts[5].officialExportMissing,true);assert.equal(saved.candidateProducts[5].sales,undefined,"缺失官方行不能继续沿用旧销量");
    assert.deepEqual(saved.productSnapshots,monitor.productSnapshots);assert.deepEqual(saved.events,monitor.events);assert.deepEqual(saved.auditLog,monitor.auditLog);assert.deepEqual(saved.jobs,monitor.jobs);assert.equal(saved.status,monitor.status);
    const second=await rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory});assert.equal(second.changed,0);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("无绑定历史表须高覆盖且唯一，强 provenance 可消除不同哈希歧义", async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-analysis-match-policy-"));
  try{
    const products=Array.from({length:20},(_,index)=>makeProduct(6000000000000000000n+BigInt(index),index));
    const firstFile=path.join(directory,"first.xlsx"),secondFile=path.join(directory,"second.xlsx");
    await writeWorkbook(firstFile,workbookRows(products.slice(0,19)));await writeWorkbook(secondFile,workbookRows(products.slice(0,18).map(product=>({...product,title:`Different ${product.id}`}))));
    const rebuild=await import(`../automation/product-analysis-rebuild.mjs?match=${Date.now()}`),first=await rebuild.inspectOfficialProductWorkbook(firstFile),second=await rebuild.inspectOfficialProductWorkbook(secondFile);
    const monitor={id:"pm_match_policy",candidateProducts:products,monitoredProductIds:[products[0].id],sourceMeta:null,imageSearch:null};
    assert.equal(rebuild.chooseUniqueOfficialWorkbookMatch(monitor,[first,second]).status,"matched","95% 对 90% 是明显唯一最佳");
    const near={...second,productIds:products.slice(0,19).map(item=>item.id),file:"near.xlsx"};
    assert.equal(rebuild.chooseUniqueOfficialWorkbookMatch(monitor,[first,near]).status,"ambiguous","相同高覆盖不同哈希不得猜测");
    const stronglyBound={...monitor,sourceMeta:{verifiedOfficialProductExport:{fileHash:first.fileHash}}};
    assert.equal(rebuild.chooseUniqueOfficialWorkbookMatch(stronglyBound,[first,near]).match.workbook.fileHash,first.fileHash);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("空包成员写失败元数据；非法 monitor.id 在任何写入前拒绝", async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-analysis-invalid-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const product=makeProduct("5000000000000000000"),legacyRoot=path.join(directory,"legacy"),emptyName="empty.xlsx";
    await writeWorkbook(path.join(legacyRoot,emptyName),[]);
    const base={id:"pm_invalid_package",discoveryProvider:"zhenghe",product:{name:"Spin Mop"},status:"monitoring",stage:"monitoring",candidateProducts:[product],monitoredProductIds:[product.id],candidateShops:[],monitoredShopIds:[],productSnapshots:{},events:[],auditLog:[],jobs:[],sourceMeta:{exportFiles:[emptyName]},imageSearch:null,analysisProfile:null,analysisSummary:null};
    const monitorFile=path.join(directory,"product-monitors.json");await writeFile(monitorFile,JSON.stringify([base],null,2));
    const rebuild=await import(`../automation/product-analysis-rebuild.mjs?invalid=${Date.now()}`),before=await readFile(monitorFile);
    const dry=await rebuild.rebuildProductAnalysesFromExistingExports({apply:false,dataDirectory:directory,legacyExportRoot:legacyRoot});
    assert.equal(dry.results[0].evidenceStatus,"empty_product_table");assert.equal(dry.results[0].verification.status,"failed");assert.deepEqual(await readFile(monitorFile),before);
    await writeFile(monitorFile,JSON.stringify([{...base,id:"pm_../../escape"}],null,2));const unsafeBefore=await readFile(monitorFile);
    await assert.rejects(rebuild.rebuildProductAnalysesFromExistingExports({apply:true,dataDirectory:directory,legacyExportRoot:legacyRoot}),error=>error.code==="invalid_monitor_id");
    assert.deepEqual(await readFile(monitorFile),unsafeBefore);await assert.rejects(access(path.join(directory,"product-monitor-official-exports")),/ENOENT/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
