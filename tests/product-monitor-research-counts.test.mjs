import assert from "node:assert/strict";
import test from "node:test";
import { productMonitorResearchCounts } from "../automation/product-monitor-store.mjs";

test("详情统计从当前记录重算，不保留互相冲突的旧完成数", () => {
  const details = [
    { status:"completed", videos:[{}], creators:[{},{}], lives:[], reviews:[{}] },
    { status:"partial", videos:[{}], creators:[], lives:[{}], reviews:[] },
    { status:"failed", videos:[], creators:[], lives:[], reviews:[] },
  ];
  const shops = [
    { status:"completed", exports:{ products:{ rowCount:10 }, creators:{ rowCount:3 }, videos:{ rowCount:5 }, lives:{ rowCount:1 } } },
    { status:"partial", exports:{ products:{ rowCount:2 }, creators:{ rowCount:0 }, videos:{ rowCount:1 }, lives:{ rowCount:0 } } },
  ];
  const counts = productMonitorResearchCounts({}, details, shops);
  assert.deepEqual({ complete:counts.detailsCompleted, partial:counts.detailsPartial, failed:counts.detailsFailed }, { complete:1, partial:1, failed:1 });
  assert.deepEqual({ complete:counts.shopsCompleted, partial:counts.shopsPartial, failed:counts.shopsFailed }, { complete:1, partial:1, failed:0 });
  assert.equal(counts.products, 3);
  assert.equal(counts.shopProducts, 12);
});

test("合并补抓批次时商品总数不小于已保存的详情数", () => {
  const details = Array.from({ length:7 },()=>({ status:"completed" }));
  const counts = productMonitorResearchCounts({ selectedProducts:[{ productId:"latest-only" }] }, details, []);
  assert.equal(counts.products, 7);
});
