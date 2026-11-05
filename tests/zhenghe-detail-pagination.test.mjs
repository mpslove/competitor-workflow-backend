import test from "node:test";
import assert from "node:assert/strict";
import { detailRowIdentity, expectedRowsFromPagination, incrementalPaginationComplete, largestPageSize, mergeDetailRows, paginationPageBatches, paginationQuality } from "../automation/zhenghe-detail-pagination.mjs";
import { classifyZhengheDetailPage, resolveZhengheDetailNavigationUrl, reusableCompletedModule, zhengheDetailId } from "../automation/zhenghe-detail-readiness.mjs";

test("分页总数支持普通数字和万单位", () => {
  assert.equal(expectedRowsFromPagination("共 1,006 条"), 1006);
  assert.equal(expectedRowsFromPagination("总计 2.02万 条"), 20200);
  assert.equal(expectedRowsFromPagination("没有总数", 624), 624);
});

test("逐行明细优先按真实ID和链接去重", () => {
  const rows = mergeDetailRows(
    [{ videoId:"v1", cells:["旧"] }],
    [{ videoId:"v1", cells:["新"] }, { links:[{ href:"https://example.com/v2" }], cells:["第二条"] }],
    "videos",
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cells[0], "新");
  assert.match(detailRowIdentity(rows[1], "videos"), /example\.com\/v2/);
});

test("郑和接口达人和直播记录使用业务 ID 去重", () => {
  const creators=mergeDetailRows([{authorId:"a1",nickname:"旧"}],[{authorId:"a1",nickname:"新"},{authorId:"a2"}],"creators");
  const lives=mergeDetailRows([{roomId:"r1"}],[{roomId:"r1"},{roomId:"r2"}],"lives");
  assert.deepEqual(creators.map(row=>row.nickname||row.authorId),["新","a2"]);
  assert.equal(lives.length,2);
});

test("视频和直播不能按达人或主播 ID 合并", () => {
  const videos=mergeDetailRows([{videoId:"v1",authorId:"a1"}],[{videoId:"v2",authorId:"a1"}],"videos");
  const lives=mergeDetailRows([{roomId:"r1",authorId:"a1"}],[{roomId:"r2",authorId:"a1"}],"lives");
  assert.equal(videos.length,2);
  assert.equal(lives.length,2);
});

test("只有翻页到底且总数一致才标记完整", () => {
  assert.equal(paginationQuality({ rowCount:624, expectedRowCount:624, paginationExhausted:true }).status, "completed");
  assert.equal(paginationQuality({ rowCount:100, expectedRowCount:624, paginationExhausted:true }).status, "partial");
  assert.equal(paginationQuality({ rowCount:624, expectedRowCount:624, paginationExhausted:false }).status, "partial");
  assert.equal(paginationQuality({ rowCount:20, expectedRowCount:null, paginationExhausted:true }).status, "completed");
});

test("每页条数选择最大的可用选项", () => {
  assert.deepEqual(largestPageSize(["10 条/页", "100 条/页", "50 条/页"]), { value:"100 条/页", size:100 });
});

test("API 分页按受控并发拆成批次且不超过安全上限", () => {
  assert.deepEqual(paginationPageBatches(10,{startPage:2,concurrency:4,maxPages:8}),[[2,3,4,5],[6,7,8]]);
  assert.deepEqual(paginationPageBatches(3,{startPage:1,concurrency:20,maxPages:3}),[[1,2,3]]);
});

test("历史全集与新增页合并后总数一致可结束增量采集", () => {
  assert.equal(incrementalPaginationComplete({previousComplete:true,previousRowCount:100,mergedRowCount:103,expectedRowCount:103,encounteredKnownPage:true}),true);
  assert.equal(incrementalPaginationComplete({previousComplete:true,previousRowCount:105,mergedRowCount:105,expectedRowCount:103,encounteredKnownPage:true}),false);
  assert.equal(paginationQuality({rowCount:103,expectedRowCount:103,incrementalComplete:true}).status,"completed");
});

test("详情地址跳回工作台并显示登录入口时立即识别登录失效", () => {
  assert.equal(classifyZhengheDetailPage({
    url:"https://tk.zhenghedata.com/dashboard",
    text:"工作台 注册 / 登录 商品 小店",
    entity:"shop",
  }).status,"auth_required");
  assert.equal(classifyZhengheDetailPage({
    url:"https://tk.zhenghedata.com/shop/search/detail?id=1",
    text:"店铺概览 商品列表 关联达人",
    entity:"shop",
  }).status,"ready");
});

test("补抓只复用行数与证据一致的已完成模块", () => {
  const complete={videos:[{videoId:"v1"},{videoId:"v2"}],moduleStatuses:{videos:{status:"completed",isComplete:true,expectedRowCount:2,sourceType:"zhenghe_detail_api_pagination"}}};
  const reused=reusableCompletedModule(complete,"videos");
  assert.equal(reused.rows.length,2);
  assert.equal(reused.evidence.reusedFromPrevious,true);
  assert.equal(reused.evidence.newRowCount,0);
  assert.equal(reusableCompletedModule({videos:[{videoId:"v1"}],moduleStatuses:{videos:{status:"completed",isComplete:true}}},"videos").rows.length,1);
  assert.equal(reusableCompletedModule({...complete,videos:[{videoId:"v1"}]},"videos"),null);
  assert.equal(reusableCompletedModule({moduleStatuses:{videos:{status:"partial"}},videos:[]},"videos"),null);
});

test("仅从郑和商品页允许的导航链接解析真实店铺 ID", () => {
  const resolved=resolveZhengheDetailNavigationUrl([
    "/dashboard",
    "/shop/search/detail?id=7494626569732457974&from=product",
  ],"shop");
  assert.equal(resolved,"https://tk.zhenghedata.com/shop/search/detail?id=7494626569732457974");
  assert.equal(zhengheDetailId(resolved,"shop"),"7494626569732457974");
  assert.equal(resolveZhengheDetailNavigationUrl("https://example.com/shop/search/detail?id=7494626569732457974","shop"),"");
  assert.equal(resolveZhengheDetailNavigationUrl("/product/search/detail?id=1737122834304304630","shop"),"");
});
