import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

test("建档只排队，郑和发现总表导入后生成候选且新三段式来源任务保持幂等", async () => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-monitor-official-import-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const store=await import(`../automation/product-monitor-store.mjs?test=${Date.now()}`);
    await store.initializeProductMonitors();
    const createInput={requestId:"create-mask-brush-20260902",name:"Double Ended Silicone Mask Brush 双头硅胶面膜刷",imageUrl:"data:image/png;base64,AA==",market:"MY",scheduleMode:"daily"};
    const created=await store.createProductMonitorWithResult(createInput);
    const monitor=created.monitor;
    assert.equal(created.reused,false);
    assert.deepEqual([monitor.discoveryProvider,monitor.monitoringProvider,monitor.detailProvider],["zhenghe","fastmoss","zhenghe"]);
    const repeated=await store.createProductMonitorWithResult({...createInput,requestId:undefined,idempotencyKey:createInput.requestId});
    assert.equal(repeated.reused,true);
    assert.equal(repeated.monitor.id,monitor.id,"相同建档幂等键必须复用原档案");
    assert.equal(store.listProductMonitors().length,1,"重复建档请求不能新增档案");
    assert.equal((await readdir(path.join(directory,"codex-product-monitor-jobs"))).length,1,"重复建档请求不能新增 discovery 任务");
    await assert.rejects(store.createProductMonitorWithResult({...createInput,name:"不同商品"}),error=>error?.status===409&&/幂等键/.test(error.message));
    const concurrentInput={...createInput,requestId:"create-mask-brush-concurrent",name:"并发建档测试商品",discoveryProvider:"zhenghe"};
    const concurrentCreates=await Promise.all(Array.from({length:12},()=>store.createProductMonitorWithResult(concurrentInput)));
    assert.equal(new Set(concurrentCreates.map(item=>item.monitor.id)).size,1,"并发相同建档请求必须复用一个档案");
    assert.equal(concurrentCreates.filter(item=>!item.reused).length,1);
    assert.equal((await readdir(path.join(directory,"codex-product-monitor-jobs"))).length,2,"每个唯一建档请求只能新增一个 discovery 任务");
    const queue=await import("../automation/codex-product-monitor-queue.mjs");
    const concurrentMonitor=concurrentCreates[0].monitor,discoveryJob=await queue.readProductMonitorJob(concurrentMonitor.collectionTask.jobId);
    await queue.updateProductMonitorJob(discoveryJob.id,{status:"completed",phase:"completed",percent:100,result:{sourceFile:"/tmp/already-imported.xlsx"}});
    const sameScan=await store.queueProductMonitorCollection(concurrentMonitor.id,{runKind:"scheduled",periodKey:discoveryJob.businessDate});
    assert.notEqual(sameScan.job.id,discoveryJob.id,"FastMoss scheduled 不得跨来源复用郑和 discovery 主表");
    assert.equal(sameScan.job.provider,"fastmoss");
    const repeatedScheduled=await store.queueProductMonitorCollection(concurrentMonitor.id,{runKind:"scheduled",periodKey:discoveryJob.businessDate});
    assert.equal(repeatedScheduled.job.id,sameScan.job.id,"同业务日相同 FastMoss 周期任务必须幂等复用");
    assert.equal(repeatedScheduled.reused,true);
    await store.updateProductMonitor(concurrentMonitor.id,{imageUrl:"data:image/png;base64,DIFFERENT=="});
    const revisedScan=await store.queueProductMonitorCollection(concurrentMonitor.id,{runKind:"scheduled",periodKey:discoveryJob.businessDate});
    assert.notEqual(revisedScan.job.id,discoveryJob.id,"同业务日图片修订后不能被旧 scheduled 预查误复用");
    assert.equal(monitor.status,"queued");
    assert.equal(monitor.stage,"waiting_for_local_script");
    assert.equal(monitor.candidateProducts.length,0);
    assert.match(monitor.collectionTask.jobId,/^cpmj_/);
    assert.equal(monitor.collectionTask.owner,"local-script");
    assert.equal(monitor.collectionTask.scheduler,"codex");
    const workbook=XLSX.utils.book_new();
    const sheet=XLSX.utils.json_to_sheet([
      {"商品ID":"1234567890123456789","商品名称":"Double Ended Silicone Mask Brush","店铺ID":"shop_beauty_001","店铺名称":"Beauty Store","国家/地区":"马来西亚","售价":"RM4.90","近7日销量":"321","近7日GMV":"RM1572.90","关联达人数":"12","关联视频数":"34","商品链接":"https://example.test/product/1234567890123456789"},
      {"商品ID":"2234567890123456789","商品名称":"Unselected Silicone Face Brush","店铺ID":"shop_beauty_002","店铺名称":"Other Beauty Store","国家/地区":"马来西亚","售价":"RM6.90","近7日销量":"123","近7日GMV":"RM848.70","关联达人数":"4","关联视频数":"8","商品链接":"https://example.test/product/2234567890123456789"},
      {"商品ID":"3234567890123456789","商品名称":"Silicone Mask Brush 3","店铺ID":"shop_beauty_003","店铺名称":"Beauty Store 3","国家/地区":"马来西亚","售价":"RM5.90","近7日销量":"100","近7日GMV":"RM590.00","商品链接":"https://example.test/product/3234567890123456789"},
      {"商品ID":"4234567890123456789","商品名称":"Silicone Mask Brush 4","店铺ID":"shop_beauty_004","店铺名称":"Beauty Store 4","国家/地区":"马来西亚","售价":"RM5.80","近7日销量":"90","近7日GMV":"RM522.00","商品链接":"https://example.test/product/4234567890123456789"},
      {"商品ID":"5234567890123456789","商品名称":"Silicone Mask Brush 5","店铺ID":"shop_beauty_005","店铺名称":"Beauty Store 5","国家/地区":"马来西亚","售价":"RM5.70","近7日销量":"80","近7日GMV":"RM456.00","商品链接":"https://example.test/product/5234567890123456789"},
      {"商品ID":"6234567890123456789","商品名称":"Silicone Mask Brush 6","店铺ID":"shop_beauty_006","店铺名称":"Beauty Store 6","国家/地区":"马来西亚","售价":"RM5.60","近7日销量":"70","近7日GMV":"RM392.00","商品链接":"https://example.test/product/6234567890123456789"},
    ]);
    XLSX.utils.book_append_sheet(workbook,sheet,"商品");
    const exportFile=path.join(directory,"zhenghe-discovery-export.xlsx");
    XLSX.writeFile(workbook,exportFile);
    const imported=await store.importProductMonitorOfficialExport(monitor.id,{provider:"zhenghe",runKind:"discovery",filePath:exportFile,jobId:monitor.collectionTask.jobId,collectedAt:"2026-09-01T16:30:00.000Z"});
    assert.equal(imported.status,"awaiting_selection");
    assert.equal(imported.candidateProducts.length,6);
    assert.equal(imported.candidateProducts[0].sales,321);
    assert.equal(imported.imageSearch.sourceType,"zhenghe_product_search_workbook");
    assert.equal(imported.imageSearch.officialExportClicks,1);
    assert.equal(imported.sourceMeta.officialExportClicks,1,"点击次数必须保留主表导入时的原始语义");
    assert.deepEqual(imported.sourceMeta.exportManifestSummary,{
      sourcePolicy:"archived-official-files-only",mainTableFileCount:1,productModuleFileCount:0,shopModuleFileCount:0,moduleFileReferenceCount:0,
      duplicateObjectModuleCount:0,duplicateFileReferenceCount:0,officialExportFileCount:1,doesNotRepresentClickCount:true,
    });
    assert.equal(imported.sourceMeta.officialExportFileCount,1);
    assert.equal(imported.sourceMeta.productRows,6);
    assert.equal(imported.sourceMeta.dataDate,"2026-09-02","归档业务日必须按上海时区跨日");
    assert.ok(imported.imageSearch.exportFile.includes(`${path.sep}2026-09-02${path.sep}`));
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.schemaVersion,"verified-official-product-export.v1");
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.status,"verified");
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.provider,"zhenghe");
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.sourceType,"zhenghe_product_search_workbook");
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.collectionMode,"zhenghe_workbook_export");
    assert.match(imported.sourceMeta.verifiedOfficialProductExport.fileHash,/^[a-f\d]{64}$/);
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.rowCount,6);
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.productCount,6);
    assert.deepEqual(imported.sourceMeta.verifiedOfficialProductExport.candidateCoverage,{expected:6,matched:6,rate:1});
    assert.deepEqual(imported.sourceMeta.verifiedOfficialProductExport.selectedCoverage,{expected:0,matched:0,rate:1});
    assert.equal(imported.sourceMeta.verifiedOfficialProductExport.provenance,"current_bound_export");
    assert.equal(imported.analysisProfile.definition.imageEvidence.semanticVerified,false);
    assert.equal(imported.analysisProfile.definition.imageEvidence.searchBoundVerified,true);
    assert.equal(imported.analysisSummary.analysisGate.blocked,false);
    assert.ok(imported.analysisSummary.marketAnalysis,"官网识图 XLSX 导入后应生成商品总览市场分析");
    assert.equal(imported.analysisSummary.dataValidity.sourceType,"zhenghe_product_search_workbook");
    assert.equal(imported.analysisReports,null,"尚未选择监控对象时不应生成空的统一分析报告");
    const synced=await store.syncProductMonitorCollectionTask(monitor.id,{id:monitor.collectionTask.jobId,status:"completed",phase:"completed",percent:100,runKind:"discovery",result:{batchId:imported.lastCollection.batchId,sourceFile:exportFile}});
    assert.equal(synced.status,"awaiting_selection","任务完成同步不能跳过监控对象选择");
    assert.equal(synced.stage,"selecting");
    assert.equal(synced.monitoredProductIds.length,0);
    assert.equal(synced.monitoredShopIds.length,0);
    const selectedProductId=imported.candidateProducts[0].id;
    const unselectedProductId=imported.candidateProducts[1].id;
    await assert.rejects(store.updateMonitoredTargets(monitor.id,{productIds:[],shopIds:[]}),/至少选择 1 个/);
    await assert.rejects(store.updateMonitoredTargets(monitor.id,{productIds:["not-a-current-candidate"],shopIds:[]}),/不属于当前候选/);
    await assert.rejects(store.updateMonitoredTargets(monitor.id,{productIds:[selectedProductId],shopIds:["not-a-current-shop"]}),/店铺不属于当前候选/);
    imported.candidateShops.unshift({id:"Beauty Store",name:"Beauty Store",linkedCandidate:true});
    const ambiguousShop={id:"shop_beauty_alt",shopId:"shop_beauty_alt",sourceShopId:"shop_beauty_alt",name:"Beauty Store",linkedCandidate:true};
    imported.candidateShops.unshift(ambiguousShop);
    await assert.rejects(store.updateMonitoredTargets(monitor.id,{productIds:[selectedProductId],shopIds:["Beauty Store"]}),/请改用 shopId/);
    imported.candidateShops=imported.candidateShops.filter(shop=>shop!==ambiguousShop);
    const selected=await store.updateMonitoredTargets(monitor.id,{productIds:[selectedProductId],shopIds:["Beauty Store"]});
    assert.equal(selected.status,"awaiting_monitoring_baseline");
    assert.equal(selected.stage,"waiting_for_monitoring_baseline");
    assert.deepEqual(selected.monitoredShopIds,["shop_beauty_001"],"店铺名称只用于回退解析，落库应优先稳定 shopId");
    assert.deepEqual(selected.sourceMeta.verifiedOfficialProductExport.selectedCoverage,{expected:1,matched:1,rate:1});
    assert.deepEqual(selected.sourceMeta.verifiedOfficialProductExport.selectedProductIds,[selectedProductId]);
    assert.equal(selected.productSnapshots[selectedProductId],undefined,"郑和发现数据不能直接建立 FastMoss 监控基线");
    assert.equal(selected.collectionPolicy,"zhenghe_discovery_fastmoss_selected_snapshot_zhenghe_priority_details");

    const baselineWorkbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(baselineWorkbook,XLSX.utils.json_to_sheet([
      {"商品ID":selectedProductId,"商品名称":"Double Ended Silicone Mask Brush","店铺ID":"shop_beauty_001","店铺名称":"Beauty Store","国家/地区":"马来西亚","售价":"RM4.90","近7天销量":"321","近7天GMV":"RM1572.90","关联达人数":"12","关联视频数":"34","商品链接":`https://www.fastmoss.com/zh/e-commerce/detail/${selectedProductId}`},
    ]),"商品");
    const baselineFile=path.join(directory,"fastmoss-baseline.xlsx");
    XLSX.writeFile(baselineWorkbook,baselineFile);
    const baseline=await store.importProductMonitorOfficialExport(monitor.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-02",selected:{productIds:selected.monitoredProductIds,shopIds:selected.monitoredShopIds},filePath:baselineFile,jobId:"cpmj_fastmoss_baseline",collectedAt:"2026-09-02T02:00:00.000Z"});
    assert.equal(baseline.status,"monitoring");
    assert.equal(baseline.productSnapshots[selectedProductId].length,1);
    assert.equal(baseline.productSnapshots[selectedProductId][0].sourceType,"fastmoss_product_search_workbook");
    assert.equal(baseline.events.filter(event=>event.type==="baseline").length,1);
    assert.match(baseline.nextRunAt,/T18:00:00\.000Z$/,"每天 02:00（Asia/Shanghai）应安排下一次轻量官方导出");
    assert.equal(baseline.fastmossTwoStage.stageOne.status,"baseline_only");
    assert.deepEqual(baseline.fastmossTwoStage.stageOne.priorityStores,[],"首次基线不能筛出重点店铺或触发详情");
    assert.deepEqual(baseline.fastmossTwoStage.stageTwo.pending,[],"首次基线不得排入待采详情任务");
    const scheduledOnce=await store.queueProductMonitorCollection(monitor.id,{runKind:"scheduled",periodKey:"2099-09-03"});
    const scheduledAgain=await store.queueProductMonitorCollection(monitor.id,{runKind:"scheduled",periodKey:"2099-09-03"});
    assert.equal(scheduledAgain.job.id,scheduledOnce.job.id,"同档案、同周期和同筛选条件只能排入一个 FastMoss 官方导出任务");
    assert.equal(scheduledAgain.reused,true);
    assert.equal(baseline.analysisSummary.analysisPoolSource,"official_xlsx_candidates");
    assert.equal(baseline.analysisSummary.metrics.analysisPoolCount,6);
    assert.equal(baseline.analysisSummary.metrics.selectedProductCount,1);
    assert.equal(baseline.analysisSummary.metrics.returnedSelectedProductCount,1);
    assert.equal(baseline.analysisSummary.metrics.coreProductCount,1);
    assert.equal(baseline.analysisSummary.marketAnalysis.sourcePolicy,"official_export_only");
    assert.equal(baseline.research,null,"官方商品总表分析不应伪装成逐行详情 research");
    assert.equal(baseline.analysisSummary.templateAnalysis.status,"awaiting_ai","官方 XLSX 导入后只能完成证据准备，最终分析必须由 Gemini API 生成");
    assert.equal(baseline.analysisReports.status,"awaiting_ai");
    assert.equal(baseline.analysisReports.reportDate,"2026-09-02");
    assert.equal(baseline.analysisReports.sourcePolicy,"official_export_only");
    assert.equal(baseline.analysisReports.selectedProductCount,1);
    const expectedAnalysisFiles={
      sourceFile:"source.json",
      analysisWorkbookFile:"analysis_detail.xlsx",
      monitoringWorkbookFile:"monitoring_list.xlsx",
      analysisReportFile:"analysis_report.md",
      analysisSummaryFile:"analysis_summary.json",
    };
    for(const [field,fileName] of Object.entries(expectedAnalysisFiles)){
      assert.equal(path.basename(baseline.analysisReports[field]),fileName);
      await readFile(baseline.analysisReports[field]);
    }
    const analysisSource=JSON.parse(await readFile(baseline.analysisReports.sourceFile,"utf8"));
    assert.deepEqual(analysisSource.selectedProductIds,[selectedProductId]);
    assert.deepEqual(analysisSource.selectedProducts.map(product=>product.id||product.productId),[selectedProductId]);
    assert.equal(JSON.stringify(analysisSource.selectedProducts).includes(unselectedProductId),false,"统一分析 source.json 不得混入未选择候选");
    assert.deepEqual(analysisSource.analysisSummary,baseline.analysisSummary);
    const analysisSummaryFile=JSON.parse(await readFile(baseline.analysisReports.analysisSummaryFile,"utf8"));
    assert.deepEqual(analysisSummaryFile.analysisSummary,baseline.analysisSummary,"落盘 JSON 必须与当前 monitor 的统一分析同一批次");
    const monitoringWorkbook=XLSX.readFile(baseline.analysisReports.monitoringWorkbookFile);
    const monitoringRows=XLSX.utils.sheet_to_json(monitoringWorkbook.Sheets["01_监控对象"]);
    assert.equal(monitoringRows.length,1);
    assert.equal(String(monitoringRows[0]["商品ID"]),selectedProductId);
    const fiveProductIds=imported.candidateProducts.slice(0,5).map(product=>product.id);
    const selectedFive=await store.updateMonitoredTargets(monitor.id,{productIds:fiveProductIds,shopIds:[]});
    assert.deepEqual(selectedFive.sourceMeta.verifiedOfficialProductExport.selectedCoverage,{expected:5,matched:5,rate:1},"5 个合法目标必须重算为 5/5 覆盖");
    assert.equal(selectedFive.monitoredProductIds.length,5);
    assert.equal(selectedFive.monitoredShopIds.length,5);
    const allProductIds=imported.candidateProducts.map(product=>product.id);
    const selectedAll=await store.updateMonitoredTargets(monitor.id,{productIds:allProductIds,shopIds:[]});
    assert.deepEqual(selectedAll.sourceMeta.verifiedOfficialProductExport.selectedCoverage,{expected:6,matched:6,rate:1},"全部当前候选均可进入监控，不再限制为 5 个");
    assert.equal(selectedAll.monitoredProductIds.length,6);
    assert.equal(selectedAll.monitoredShopIds.length,6);

    const zhenghe=await store.createProductMonitor({discoveryProvider:"zhenghe",name:"旋转拖把",imageUrl:"data:image/png;base64,AA==",market:"BR",scheduleMode:"daily"});
    const zhengheWorkbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(zhengheWorkbook,XLSX.utils.json_to_sheet([{"商品ID":"9876543210987654321","商品名称":"Spin Mop","店铺名称":"Mop Store","国家/地区":"巴西","售价":"R$49.90","近7日销量":"456","近7日GMV":"R$22754.40","商品链接":"https://tk.zhenghedata.com/product/search/detail?id=9876543210987654321"}]),"商品");
    const zhengheFile=path.join(directory,"zhenghe-export.xlsx");
    XLSX.writeFile(zhengheWorkbook,zhengheFile);
    const zhengheImported=await store.importProductMonitorOfficialExport(zhenghe.id,{provider:"zhenghe",filePath:zhengheFile,jobId:zhenghe.collectionTask.jobId,collectedAt:"2026-09-01T02:00:00.000Z"});
    const zhengheProductId=zhengheImported.candidateProducts[0].id;
    const zhengheSelected=await store.updateMonitoredTargets(zhenghe.id,{productIds:[zhengheProductId],shopIds:[]});
    assert.equal(zhengheSelected.productSnapshots[zhengheProductId],undefined,"郑和发现总表只建立候选，不建立周期基线");
    const zhengheFastMossBaselineWorkbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(zhengheFastMossBaselineWorkbook,XLSX.utils.json_to_sheet([{"商品ID":zhengheProductId,"商品名称":"Spin Mop","店铺名称":"Mop Store","国家/地区":"巴西","售价":"R$49.90","近7天销量":"456","近7天GMV":"R$22754.40","商品链接":`https://www.fastmoss.com/zh/e-commerce/detail/${zhengheProductId}`}]),"商品");
    const zhengheFastMossBaselineFile=path.join(directory,"spin-mop-fastmoss-baseline.xlsx");
    XLSX.writeFile(zhengheFastMossBaselineWorkbook,zhengheFastMossBaselineFile);
    const zhengheBaseline=await store.importProductMonitorOfficialExport(zhenghe.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-02",selected:{productIds:zhengheSelected.monitoredProductIds,shopIds:zhengheSelected.monitoredShopIds},filePath:zhengheFastMossBaselineFile,jobId:"cpmj_spin_mop_baseline",collectedAt:"2026-09-02T02:00:00.000Z"});
    assert.equal(zhengheBaseline.productSnapshots[zhengheProductId].length,1);
    assert.deepEqual(zhengheBaseline.events.filter(event=>event.entityId===zhengheProductId).map(event=>event.type),["baseline"],"首批 FastMoss 周期数据只建立基线，不得计算变化");

    const moduleStatus=module=>({module,status:"completed",sourceType:"zhenghe_detail_xlsx",rowCount:module==="videos"?1:0,file:path.join(directory,`${module}.xlsx`),rows:[]});
    const detailSourceFile=path.join(directory,"detail-source.json");
    await writeFile(detailSourceFile,JSON.stringify({
      reportDate:"2026-09-02",batchId:"detail-analysis-current-research",query:"Spin Mop",market:"GLOBAL",sourceType:"zhenghe_official_detail_package",collectionMode:"codex-official-xlsx-export-only",
      selectedProductIds:[zhengheProductId],selectedProducts:[{id:zhengheProductId,title:"Spin Mop",shop:"Mop Store",sales:456,priceRaw:"R$49.90"}],periods:{recent30:[{id:zhengheProductId,title:"Spin Mop",shop:"Mop Store",sales:456,priceRaw:"R$49.90"}]},
      details:[{productId:zhengheProductId,status:"completed",moduleStatuses:{creators:moduleStatus("creators"),videos:{...moduleStatus("videos"),rows:[{productId:zhengheProductId,videoId:"video-1",title:"真实视频明细"}]},lives:moduleStatus("lives"),reviews:moduleStatus("reviews")},videos:[{productId:zhengheProductId,videoId:"video-1",title:"真实视频明细"}],creators:[],lives:[],reviews:[]}],shops:[],
    }),"utf8");
    const detailImported=await store.importProductMonitorResearchSource(zhenghe.id,{resultFilePath:detailSourceFile,runKind:"details",collectedAt:"2026-09-02T03:00:00.000Z"});
    assert.equal(detailImported.analysisSummary.marketAnalysis.contentDirections.videoDetailCount,1,"统一分析必须读取刚导入的 research 明细");
    assert.equal(detailImported.analysisSummary.dataGaps.some(gap=>gap.field==="视频与商品关联键"),false,"已导入视频关联明细后不能继续误报未采集");
    const detailAnalysisSource=JSON.parse(await readFile(detailImported.research.sourceFile,"utf8"));
    assert.equal(detailAnalysisSource.analysisSummary.marketAnalysis.contentDirections.videoDetailCount,1,"落盘报告 source 必须使用本批新 research 重算结果");
    const stagedDirectory=path.join(directory,"analysis-rebuild-stage");
    const stagedMonitor=structuredClone(detailImported);
    await store.persistOfficialAnalysisReports(stagedMonitor,{force:true,dataDirectory:stagedDirectory});
    const stagedSource=JSON.parse(await readFile(stagedMonitor.analysisReports.sourceFile,"utf8"));
    assert.equal(stagedSource.details.length,1,"离线重建写入空 staging 目录时不得清空已验证详情");
    assert.equal(stagedSource.details[0].videos.length,1,"离线重建必须保留官方视频逐行明细");
    assert.equal(stagedSource.analysisSummary.marketAnalysis.contentDirections.videoDetailCount,1);

    const reusedOfficial=await store.importProductMonitorOfficialExport(zhenghe.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-02",selected:{productIds:zhengheSelected.monitoredProductIds,shopIds:zhengheSelected.monitoredShopIds},filePath:zhengheFastMossBaselineFile,jobId:"cpmj_spin_mop_baseline_replay",collectedAt:"2026-09-02T02:30:00.000Z"});
    assert.equal(reusedOfficial.monitoringSourceMeta.verifiedOfficialProductExport.fileHash,zhengheBaseline.monitoringSourceMeta.verifiedOfficialProductExport.fileHash);
    assert.equal(reusedOfficial.lastCollection.productSnapshotsAdded,0,"相同官方文件不得重复追加历史批次");
    assert.equal(reusedOfficial.productSnapshots[zhengheProductId].length,1);
    assert.deepEqual(reusedOfficial.events.filter(event=>event.entityId===zhengheProductId).map(event=>event.type),["baseline"]);

    const changedWorkbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(changedWorkbook,XLSX.utils.json_to_sheet([{"商品ID":"9876543210987654321","商品名称":"Spin Mop","店铺名称":"Mop Store","国家/地区":"巴西","售价":"R$44.90","近7天销量":"600","近7天GMV":"R$26940.00","商品链接":"https://www.fastmoss.com/zh/e-commerce/detail/9876543210987654321"}]),"商品");
    const changedFile=path.join(directory,"spin-mop-fastmoss-second.xlsx");
    XLSX.writeFile(changedWorkbook,changedFile);
    const changed=await store.importProductMonitorOfficialExport(zhenghe.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-03",selected:{productIds:zhengheSelected.monitoredProductIds,shopIds:zhengheSelected.monitoredShopIds},filePath:changedFile,jobId:"cpmj_spin_mop_second",collectedAt:"2026-09-03T02:00:00.000Z"});
    assert.equal(changed.lastCollection.productSnapshotsAdded,1);
    assert.equal(changed.productSnapshots[zhengheProductId].length,2,"第二份不同官方文件才追加第二批历史");
    assert.equal(changed.events.filter(event=>event.entityId===zhengheProductId&&event.type==="baseline").length,1,"第二批不能重复建立基线");
    const secondBatchEventTypes=changed.events.filter(event=>event.entityId===zhengheProductId&&event.type!=="baseline").map(event=>event.type);
    assert.ok(secondBatchEventTypes.includes("price_change"),"第二批应计算真实价格变化");
    assert.ok(secondBatchEventTypes.includes("sales"),"第二批应计算真实销量变化");
    assert.ok(secondBatchEventTypes.includes("gmv"),"第二批应计算真实 GMV 变化");
    const due=await store.enqueueDueProductMonitorCollections(new Date("2099-09-01T03:00:00.000Z"));
    assert.deepEqual(due.filter(item=>item.monitorId===zhenghe.id).map(item=>item.runKind),["scheduled"]);

    const failedMonitor=await store.createProductMonitor({discoveryProvider:"zhenghe",name:"失败状态测试商品",imageUrl:"data:image/png;base64,AA==",market:"GLOBAL",scheduleMode:"daily"});
    const failedState=await store.syncProductMonitorCollectionTask(failedMonitor.id,{id:failedMonitor.collectionTask.jobId,status:"failed",phase:"script_failed",percent:0,error:"官网导出失败",message:"官网导出脚本未完成"});
    assert.equal(failedState.collectionTask.status,"failed");
    assert.equal(failedState.status,"failed");
    assert.equal(failedState.stage,"collection_failed");
    assert.equal(failedState.lastCollection.status,"failed");
    assert.equal(failedState.lastCollection.completedAt,undefined,"失败采集不能写成已完成");
    assert.equal(failedState.analysisReports,null,"失败且无有效官方文件时不能生成分析报告");

    await assert.rejects(store.importProductMonitorOfficialExport(failedMonitor.id,{provider:"fastmoss",filePath:exportFile}),/官方导出来源与 discovery 任务不一致/);
    const emptyWorkbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(emptyWorkbook,XLSX.utils.aoa_to_sheet([["商品ID","商品名称"]]),"商品");
    const emptyFile=path.join(directory,"empty.xlsx");
    XLSX.writeFile(emptyWorkbook,emptyFile);
    await assert.rejects(store.importProductMonitorOfficialExport(failedMonitor.id,{provider:"zhenghe",filePath:emptyFile,collectedAt:"2026-09-02T03:00:00.000Z"}),/为空|未识别到商品表头/);
    const failedImport=store.readProductMonitor(failedMonitor.id);
    assert.equal(failedImport.sourceMeta.verifiedOfficialProductExport.status,"failed");
    assert.equal(failedImport.sourceMeta.verifiedOfficialProductExport.rowCount,0);
    assert.equal(failedImport.analysisSummary.analysisGate.blocked,true);
    assert.equal(failedImport.analysisSummary.analysisGate.evidenceStatus.officialExport,false);
    await assert.rejects(store.persistOfficialAnalysisReports({...imported,id:"pm_../../escape"}),/商品监控 ID 非法/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
