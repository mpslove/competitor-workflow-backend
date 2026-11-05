import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import XLSX from "xlsx";
import { dataDir, tasksDir } from "../automation/config.mjs";
import {
  applyFastmossProductFilters,
  assertFastMossOfficialWorkbookName,
  fastmossDay7SalesDescendingFromUrl,
  fastmossOfficialExportOnce,
  fastmossProductFilterContract,
  officialExportAssetDir,
  officialExportImportDir,
  openFastMossImageSearchPanel,
  submitFastMossImageSearch,
} from "../automation/browser-runner.mjs";

function emptyLocator(){
  const locator={
    count:async()=>0,
    nth:()=>locator,
    last:()=>locator,
    isVisible:async()=>false,
    isEnabled:async()=>false,
    click:async()=>{},
    innerText:async()=>"",
    textContent:async()=>"",
    evaluate:async()=>null,
    evaluateAll:async()=>[],
    selectOption:async()=>{},
    locator:()=>locator,
    getByRole:()=>locator,
    getByText:()=>locator,
  };
  return locator;
}

function singleLocator(spec={}){
  const locator={
    count:async()=>1,
    nth:()=>locator,
    last:()=>locator,
    isVisible:async()=>spec.visible!==false,
    isEnabled:async()=>typeof spec.enabled==="function"?spec.enabled():spec.enabled!==false,
    click:async()=>spec.click?.(),
    innerText:async()=>spec.innerText?.()??spec.text??"",
    textContent:async()=>spec.textContent?.()??spec.text??"",
    evaluate:async callback=>spec.evaluate?spec.evaluate(callback):callback(spec.element||{tagName:"DIV",getAttribute:()=>"",parentElement:null,className:""}),
    evaluateAll:async callback=>spec.evaluateAll?spec.evaluateAll(callback):callback(spec.elements||[]),
    selectOption:async value=>spec.selectOption?.(value),
    locator:selector=>spec.locator?.(selector)||emptyLocator(),
    getByRole:(role,options)=>spec.getByRole?.(role,options)||emptyLocator(),
    getByText:(text,options)=>spec.getByText?.(text,options)||emptyLocator(),
    waitFor:async options=>spec.waitFor?.(options),
    setInputFiles:async file=>spec.setInputFiles?.(file),
  };
  return locator;
}

function locatorList(items=[]){
  const empty=emptyLocator();
  return {
    count:async()=>items.length,
    nth:index=>items[index]||empty,
    last:()=>items.at(-1)||empty,
    isVisible:async()=>false,
    isEnabled:async()=>false,
    evaluateAll:async callback=>callback([]),
  };
}

function workbookBuffer(){
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([["商品名称","店铺名称"],["测试商品","测试店铺"]]),"商品");
  return XLSX.write(workbook,{type:"buffer",bookType:"xlsx"});
}

function fakeExportPage({fileName="fastmoss.xlsx",contents=workbookBuffer(),withConfirm=false,url="https://www.fastmoss.com/zh/e-commerce/search"}={}){
  let exportClicks=0,confirmClicks=0,saveCalls=0,resolveDownload;
  const download={
    suggestedFilename:()=>fileName,
    failure:async()=>null,
    saveAs:async destination=>{saveCalls+=1;await writeFile(destination,contents);},
  };
  const downloadEvent=withConfirm?new Promise(resolve=>{resolveDownload=resolve;}):Promise.resolve(download);
  const exportButton=singleLocator({click:()=>{exportClicks+=1;}});
  const confirmButton=singleLocator({click:()=>{confirmClicks+=1;resolveDownload(download);}});
  const page={
    url:()=>url,
    waitForEvent:async event=>{assert.equal(event,"download");return downloadEvent;},
    getByRole:(role,{name}={})=>{
      if(role==="button"&&name==="数据导出")return exportButton;
      if(role==="button"&&name instanceof RegExp&&name.test("确认导出")&&withConfirm)return confirmButton;
      return emptyLocator();
    },
    getByText:()=>emptyLocator(),
  };
  return {page,stats:()=>({exportClicks,confirmClicks,saveCalls})};
}

test("官网导出目录同时支持旧工作流任务和商品监控任务", () => {
  assert.equal(officialExportImportDir("cvw_demo_1"), path.join(tasksDir, "cvw_demo_1", "imports"));
  assert.equal(officialExportImportDir("pm_demo_1"), path.join(dataDir, "product-monitor-official-downloads", "pm_demo_1", "imports"));
  assert.equal(officialExportAssetDir("pm_demo_1"), path.join(dataDir, "product-monitor-official-downloads", "pm_demo_1", "assets"));
  assert.throws(() => officialExportImportDir("../invalid"), /任务 ID 无效/);
});

test("FastMoss 识图只点击图搜入口并在识图面板内点击搜索", async () => {
  let panelOpen=false,triggerClicks=0,panelSearchClicks=0,globalSearchClicks=0,uploaded="";
  const fileInput=singleLocator({setInputFiles:file=>{uploaded=file;}});
  const panelSearch=singleLocator({click:()=>{panelSearchClicks+=1;}});
  const dialog=singleLocator({
    locator:selector=>selector.includes('input[type="file"')?fileInput:emptyLocator(),
    getByRole:(role,{name}={})=>role==="button"&&name==="搜索"?panelSearch:emptyLocator(),
  });
  const trigger=singleLocator({click:()=>{triggerClicks+=1;panelOpen=true;}});
  const globalSearch=singleLocator({click:()=>{globalSearchClicks+=1;}});
  const page={
    locator:selector=>{
      if(selector.includes('[role="dialog"]'))return panelOpen?dialog:emptyLocator();
      if(selector.includes("aria-label"))return emptyLocator();
      return emptyLocator();
    },
    getByRole:(role,{name}={})=>{
      if(role==="button"&&name==="图搜同款")return trigger;
      if(role==="button"&&name==="搜索")return globalSearch;
      return emptyLocator();
    },
    getByText:()=>emptyLocator(),
  };
  const opened=await openFastMossImageSearchPanel(page,{timeoutMs:100});
  await opened.fileInput.setInputFiles("/tmp/product.jpg");
  const submitted=await submitFastMossImageSearch(opened.scope,{timeoutMs:100});
  assert.equal(opened.triggerClicked,true);
  assert.equal(submitted.searchClicks,1);
  assert.equal(triggerClicks,1);
  assert.equal(panelSearchClicks,1);
  assert.equal(globalSearchClicks,0);
  assert.equal(uploaded,"/tmp/product.jpg");
});

test("FastMoss 不会把页面预置的隐藏文件输入误判为已打开识图面板", async () => {
  let triggered=false,containerChecks=0,hiddenUploads=0,panelUploads=0;
  const hiddenInput=singleLocator({visible:false,setInputFiles:()=>{hiddenUploads+=1;}});
  const panelInput=singleLocator({setInputFiles:()=>{panelUploads+=1;}});
  const dialog=singleLocator({locator:selector=>selector.includes('input[type="file"')?panelInput:emptyLocator()});
  const trigger=singleLocator({click:()=>{triggered=true;}});
  const page={
    locator:selector=>{
      if(selector.includes('[role="dialog"]')){
        containerChecks+=1;
        return triggered&&containerChecks>=3?dialog:emptyLocator();
      }
      if(selector==='input[type="file"][accept*="image"]'||selector==='input[type="file"]')return hiddenInput;
      return emptyLocator();
    },
    getByRole:(role,{name}={})=>role==="button"&&name==="图搜同款"?trigger:emptyLocator(),
    getByText:()=>emptyLocator(),
  };
  const opened=await openFastMossImageSearchPanel(page,{timeoutMs:500});
  await opened.fileInput.setInputFiles("/tmp/product.jpg");
  assert.equal(opened.triggerClicked,true);
  assert.equal(hiddenUploads,0);
  assert.equal(panelUploads,1);
});

test("FastMoss 内联识图面板只使用文件输入所属区域的搜索按钮", async () => {
  let triggered=false,panelSearchClicks=0,globalSearchClicks=0;
  const panelSearch=singleLocator({click:()=>{panelSearchClicks+=1;}});
  const panel=singleLocator({getByRole:(role,{name}={})=>role==="button"&&name==="搜索"?panelSearch:emptyLocator()});
  const inlineInput=singleLocator({visible:false,locator:selector=>selector.startsWith("xpath=ancestor")?panel:emptyLocator()});
  const trigger=singleLocator({click:()=>{triggered=true;}});
  const globalSearch=singleLocator({click:()=>{globalSearchClicks+=1;}});
  const page={
    locator:selector=>{
      if(selector.includes('[role="dialog"]')||selector.includes("aria-label"))return emptyLocator();
      if(selector==='input[type="file"][accept*="image"]'||selector==='input[type="file"]')return triggered?inlineInput:emptyLocator();
      return emptyLocator();
    },
    getByRole:(role,{name}={})=>{
      if(role==="button"&&name==="图搜同款")return trigger;
      if(role==="button"&&name==="搜索")return globalSearch;
      return emptyLocator();
    },
    getByText:()=>emptyLocator(),
  };
  const opened=await openFastMossImageSearchPanel(page,{timeoutMs:100});
  await submitFastMossImageSearch(opened.scope,{timeoutMs:100});
  assert.equal(panelSearchClicks,1);
  assert.equal(globalSearchClicks,0);
});

test("FastMoss 商品总表文件契约只接受 XLSX/XLS，不再接受 CSV", () => {
  assert.equal(assertFastMossOfficialWorkbookName("商品总表.xlsx"),"商品总表.xlsx");
  assert.equal(assertFastMossOfficialWorkbookName("product.xls"),"product.xls");
  assert.throws(()=>assertFastMossOfficialWorkbookName("product.csv"),/只接受 XLSX\/XLS/);
  assert.throws(()=>assertFastMossOfficialWorkbookName("response.json"),/只接受 XLSX\/XLS/);
  assert.throws(()=>assertFastMossOfficialWorkbookName(""),/文件名缺失/);
});

test("FastMoss 筛选契约不会省略全球、全部类目、近7天和销量降序",()=>{
  const defaults=fastmossProductFilterContract({filters:{market:"GLOBAL",category:"ALL",searchPeriod:"recent7",sortBy:"orders"}});
  assert.deepEqual(defaults.marketAliases,["全球","全部"]);
  assert.deepEqual(defaults.categoryAliases,["全部类目","全部"]);
  assert.equal(defaults.periodLabel,"近7天");
  assert.equal(defaults.sortField,"day7_sold_count_show");
  assert.equal(defaults.sortOrder,"2,2");

  const specified=fastmossProductFilterContract({filters:{market:"MY",category:"美容护肤 > 面部护理工具",days:7,sortBy:"sales7d"}});
  assert.equal(specified.marketLabel,"马来西亚");
  assert.equal(specified.categoryLabel,"美容护肤 > 面部护理工具");
  assert.equal(specified.allCategories,false);
  assert.throws(()=>fastmossProductFilterContract({filters:{searchPeriod:"recent30"}}),/只允许近7天/);
  assert.throws(()=>fastmossProductFilterContract({filters:{sortBy:"gmv"}}),/只允许按近7天销量降序/);
});

test("FastMoss 只把明确的近7天销量降序 URL 识别为已验证",()=>{
  assert.equal(fastmossDay7SalesDescendingFromUrl("https://www.fastmoss.com/zh/e-commerce/search?field=day7_sold_count_show&order=2%2C2"),true);
  assert.equal(fastmossDay7SalesDescendingFromUrl("https://www.fastmoss.com/zh/e-commerce/search?field=day7_sold_count_show&order=1%2C1"),false);
  assert.equal(fastmossDay7SalesDescendingFromUrl("https://www.fastmoss.com/zh/e-commerce/search?field=gmv&order=2%2C2"),false);
});

test("FastMoss 持久浏览器任务会实际重选并验证默认筛选，而不是只记录日志",async()=>{
  const selections={market:"美国",category:"美容护肤",period:"近30天"};
  const makeSelect=(kind,label,options)=>singleLocator({
    visible:true,
    element:{tagName:"SELECT",getAttribute:name=>name==="aria-label"?label:"",parentElement:{innerText:label},className:""},
    locator:selector=>{
      if(selector==="option")return singleLocator({evaluateAll:()=>options});
      if(selector==="option:checked")return singleLocator({textContent:()=>options.find(option=>option.value===selections[kind])?.label||selections[kind]});
      return emptyLocator();
    },
    selectOption:value=>{selections[kind]=value;},
  });
  const selects=[
    makeSelect("market","国家/地区",[{label:"全部",value:"GLOBAL"},{label:"美国",value:"美国"}]),
    makeSelect("category","商品类目",[{label:"全部类目",value:"ALL"},{label:"美容护肤",value:"美容护肤"}]),
    makeSelect("period","时间周期",[{label:"近7天",value:"recent7"},{label:"近30天",value:"近30天"}]),
  ];
  let currentUrl="https://www.fastmoss.com/zh/e-commerce/search";
  const salesHeader=singleLocator({text:"近7天销量",click:()=>{currentUrl="https://www.fastmoss.com/zh/e-commerce/search?field=day7_sold_count_show&order=2%2C2";}});
  const page={
    url:()=>currentUrl,
    locator:selector=>{
      if(selector==="select")return locatorList(selects);
      if(selector==="table tbody tr")return locatorList(Array.from({length:5},()=>singleLocator()));
      if(selector.includes("loading"))return singleLocator({evaluateAll:()=>0});
      if(selector.includes("option:checked")||selector.includes("aria-selected"))return emptyLocator();
      return emptyLocator();
    },
    getByRole:()=>emptyLocator(),
    getByText:(text,{exact}={})=>exact&&text==="近7天销量"?salesHeader:emptyLocator(),
  };
  const applied=await applyFastmossProductFilters(page,{filters:{market:"GLOBAL",category:"ALL",searchPeriod:"recent7",sortBy:"orders"}});
  assert.deepEqual(selections,{market:"GLOBAL",category:"ALL",period:"recent7"});
  assert.deepEqual(applied,["目标市场=全球","识图类目=全部类目","周期=近7天","排序=近7天销量降序"]);
});

test("FastMoss 官方导出每次调用只点击一次导出入口并保存可解析工作簿", async t => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"fastmoss-export-test-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const direct=fakeExportPage();
  const result=await fastmossOfficialExportOnce(direct.page,{id:"pm_test"},{importDir:directory,nowFn:()=>123,confirmTimeoutMs:10});
  assert.deepEqual(direct.stats(),{exportClicks:1,confirmClicks:0,saveCalls:1});
  assert.equal(result.officialExportClicks,1);
  assert.equal(result.fileName,"fastmoss.xlsx");
  await access(result.downloadPath);
});

test("FastMoss 导出确认弹窗复用同一个下载监听，不会重复点击导出入口", async t => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"fastmoss-confirm-test-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const confirmed=fakeExportPage({withConfirm:true});
  const result=await fastmossOfficialExportOnce(confirmed.page,{id:"pm_test"},{importDir:directory,nowFn:()=>456,confirmTimeoutMs:100});
  assert.deepEqual(confirmed.stats(),{exportClicks:1,confirmClicks:1,saveCalls:1});
  assert.equal(result.officialExportClicks,1);
});

test("FastMoss 拒绝非官网来源、CSV 和伪装成 XLSX 的响应", async t => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"fastmoss-reject-test-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const otherSite=fakeExportPage({url:"https://example.com/export"});
  await assert.rejects(()=>fastmossOfficialExportOnce(otherSite.page,{id:"pm_test"},{importDir:directory}),/不是 FastMoss 官网/);
  assert.equal(otherSite.stats().exportClicks,0);

  const csv=fakeExportPage({fileName:"products.csv",contents:Buffer.from("a,b\n1,2")});
  await assert.rejects(()=>fastmossOfficialExportOnce(csv.page,{id:"pm_test"},{importDir:directory,confirmTimeoutMs:10}),/只接受 XLSX\/XLS/);
  assert.deepEqual(csv.stats(),{exportClicks:1,confirmClicks:0,saveCalls:0});

  const fakeWorkbook=fakeExportPage({fileName:"products.xlsx",contents:Buffer.from("<html>login</html>")});
  await assert.rejects(()=>fastmossOfficialExportOnce(fakeWorkbook.page,{id:"pm_test"},{importDir:directory,nowFn:()=>789,confirmTimeoutMs:10}),/不是 XLSX\/XLS 二进制工作簿/);
  assert.deepEqual(fakeWorkbook.stats(),{exportClicks:1,confirmClicks:0,saveCalls:1});
  await assert.rejects(()=>access(path.join(directory,"789_fastmoss_products.xlsx")));
});
