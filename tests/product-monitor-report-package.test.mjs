import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import XLSX from "xlsx";
import { buildProductMonitorReportPackage } from "../automation/product-monitor-report-package.mjs";

test("完整研究生成统一口径22张分析表、监控表和今日变化摘要",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"monitor-report-"));
  try{
    const output=path.join(root,"pm-1","2026-08-19","source.json");
    const source={reportDate:"2026-08-19",capturedAt:"2026-08-19T02:00:00.000Z",taskId:"pm-1",batchId:"pm-1_2026-08-19_1",query:"toilet cleaner",market:"美国",source:"郑和数据企业版pro",collectionMode:"zhenghe-detail-export-first-with-dom-fallback",periods:{recent7:[{id:"p1",title:"Cleaner",sales:80,gmvRaw:"$800"}],recent30:[{id:"p1",title:"Cleaner",market:"美国",shop:"Shop A",rank:1,sales:100,gmv:2000,gmvRaw:"$2,000",priceRaw:"$20",growthRate:25,relatedVideos:3,relatedCreators:2}],recent90:[{id:"p1",title:"Cleaner",sales:300,gmvRaw:"$6,000"}]},selectedProductIds:["p1","p2"],selectedProducts:[{id:"p1",title:"Cleaner",market:"美国",shop:"Shop A",rank:1,sales7d:80,gmv7dRaw:"$800",priceRaw:"$20",relatedVideos:3,relatedCreators:2},{id:"p2",title:"Cleaner Pro",market:"美国",shop:"Shop B",rank:2,sales7d:50,gmv7dRaw:"$600",priceRaw:"$12",relatedVideos:1,relatedCreators:1}],details:[{status:"completed",productId:"p1",overview:{listedAt:"2026-08-01",videosTotal:3,creatorsTotal:2},videos:[{productId:"p1",productTitle:"Cleaner",videoId:"v1",creator:"Alice",views:5000}],creators:[{productId:"p1",productTitle:"Cleaner",nickname:"Alice",videos:2}],lives:[],reviews:[]}],shops:[{status:"completed",shopId:"s1",name:"Shop A",logoUrl:"https://example.com/shop-a.png",detailUrl:"https://tk.zhenghedata.com/shop/search/detail?id=s1",collectionMode:"zhenghe-shop-detail-export",capturedAt:"2026-08-19T02:10:00.000Z",overview:{market:"美国",category:"家居用品",shopType:"本土店",periodSalesRaw:"1.2万",periodRevenueRaw:"$24万",averagePriceRaw:"$20",productCount:50,activeProductCount:30,creatorsNew:4,creatorsTotal:80,videosNew:12,videosTotal:150,livesNew:2,livesTotal:20,sourceUpdatedAt:"2026-08-19 10:00:00"},exports:{products:{rowCount:50},creators:{rowCount:80},videos:{rowCount:150},lives:{rowCount:20}}}]};
    source.analysisProducts=[...source.selectedProducts,{id:"p3",title:"Cleaner MY",market:"马来西亚",shop:"Shop MY",rank:3,sales7d:40,gmv7dRaw:"RM400",priceRaw:"RM10"}];
    source.analysisSummary={standardName:"测试统一口径",standardVersion:"v-next",analysisPoolProductIds:["p1","p2","p3"],coreProductIds:["p1","p2","p3"],classifications:source.analysisProducts.map(item=>({productId:item.id,classification:"A",includedInCore:true,reason:"测试A类"})),classCounts:{A:3,B:0,C:0,D:0,E:0},metrics:{rawProductCount:3,deduplicatedProductCount:3,analysisPoolCount:3,selectedProductCount:2,returnedSelectedProductCount:2,missingSelectedProductCount:0,coreProductCount:3,excludedProductCount:0}};
    source.shops.push(
      {status:"partial",shopId:"s2",name:"Shop Partial",missingFields:["creators"],capturedAt:"2026-08-19T02:11:00.000Z",exports:{products:{status:"completed",rowCount:12},creators:{status:"missing",rowCount:0,error:"未取得官方文件"},videos:{status:"completed",rowCount:25},lives:{status:"completed",rowCount:3}}},
      {status:"partial",shopId:"s3",name:"Shop Official 2000",missingFields:["videos"],capturedAt:"2026-08-19T02:12:00.000Z",exports:{products:{status:"completed",rowCount:18},creators:{status:"completed",rowCount:40},videos:{status:"capped",sourceType:"zhenghe_shop_xlsx_official_export",file:"/tmp/s3-videos.xlsx",rowCount:2000,limitReached:true},lives:{status:"completed",rowCount:5}}},
    );
    const result=await buildProductMonitorReportPackage(source,output);
    const workbook=XLSX.readFile(result.workbookFile);
    assert.deepEqual(workbook.SheetNames,["01_商品总览","02_竞品每日数据","03_竞品变化记录","04_视频数据","05_达人数据","06_竞品店铺数据","07_采集质量"]);
    const summary=await readFile(result.summaryFile,"utf8");
    assert.match(summary,/首次基线只记录当前值，不计算变化或异常/);assert.doesNotMatch(summary,/待Gemini解析|首次发现/);
    assert.equal(result.counts.products,2);assert.equal(result.counts.changes,0);assert.equal(result.counts.videos,1);assert.equal(result.counts.creators,1);assert.equal(result.counts.shops,3);
    assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets["01_商品总览"]).length,2);
    assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets["03_竞品变化记录"])[0]["日期"],"首次基线：不计算变化或异常");
    const shop=XLSX.utils.sheet_to_json(workbook.Sheets["06_竞品店铺数据"])[0];
    assert.equal(shop["店铺ID"],"s1");assert.equal(shop["店铺头像"],"https://example.com/shop-a.png");assert.equal(shop["近30天销量"],"1.2万");assert.equal(shop["视频明细"],150);
    const shopRows=XLSX.utils.sheet_to_json(workbook.Sheets["06_竞品店铺数据"]);
    const partialShop=shopRows.find(row=>row["店铺ID"]==="s2"),cappedShop=shopRows.find(row=>row["店铺ID"]==="s3");
    assert.equal(partialShop["采集状态"],"部分完成");assert.equal(partialShop["达人明细"],"未采集");assert.match(partialShop["缺失模块"],/达人/);
    assert.equal(cappedShop["视频明细"],2000);assert.equal(cappedShop["采集状态"],"完成");assert.match(cappedShop["官方返回2000行模块"],/视频（2000 行）/);assert.doesNotMatch(cappedShop["缺失模块"],/视频/);assert.doesNotMatch(cappedShop["完整性说明"],/触顶|不完整|补导/);
    const qualityRows=XLSX.utils.sheet_to_json(workbook.Sheets["07_采集质量"]);
    assert.ok(qualityRows.length>=4);
    const official2000Quality=qualityRows.find(row=>row["对象ID"]==="s3"&&row["模块"]==="videos");
    assert.equal(official2000Quality["状态"],"completed");assert.equal(official2000Quality["返回行数"],2000);assert.equal(official2000Quality["官方返回达到2000行"],"是");assert.equal(official2000Quality["错误原因"]??"","");
    const analysisWorkbook=XLSX.readFile(result.analysisWorkbookFile),monitoringWorkbook=XLSX.readFile(result.monitoringWorkbookFile);
    assert.deepEqual(analysisWorkbook.SheetNames,[
      "01_分析摘要","02_目标国家核心商品","03_数据清洗","04_目标市场核心盘","05_产品结构分析","06_跨国市场比较","07_价格分析","08_SKU与测试价格","09_全球市场概览","10_国家×产品结构","11_全球同款案例","12_官方分析全集","13_排除商品及原因","14_数据质量检查","15_国家×价格×结构","16_数据缺口清单","17_阶段执行路线图","18_成本与利润模型","19_达人测试记录","20_投放测试记录","21_供应链风险","22_售后问题归因",
    ]);
    assert.ok(XLSX.utils.sheet_to_json(analysisWorkbook.Sheets["01_分析摘要"]).some(row=>row.项目==="统一口径"));
    assert.ok(XLSX.utils.sheet_to_json(analysisWorkbook.Sheets["18_成本与利润模型"]).every(row=>row.状态==="待补数据"));
    assert.deepEqual(monitoringWorkbook.SheetNames,["01_监控对象","02_每日快照","03_变化记录","04_店铺监控","05_数据质量","06_口径说明"]);
    const analysisCoreRows=XLSX.utils.sheet_to_json(analysisWorkbook.Sheets["02_目标国家核心商品"]);
    const analysisPoolRows=XLSX.utils.sheet_to_json(analysisWorkbook.Sheets["12_官方分析全集"]);
    assert.equal(result.counts.analysisProducts,3);assert.equal(analysisCoreRows.length,2);assert.equal(analysisPoolRows.length,3);
    assert.equal(XLSX.utils.sheet_to_json(monitoringWorkbook.Sheets["01_监控对象"]).length,2);
    assert.match(await readFile(result.analysisReportFile,"utf8"),/正式分析使用完整官方 XLSX 去重候选中的 A\+B/);
    const analysisSummary=JSON.parse(await readFile(result.analysisSummaryFile,"utf8"));assert.equal(analysisSummary.schemaVersion,"product-analysis-export.v1");
  }finally{await rm(root,{recursive:true,force:true});}
});
