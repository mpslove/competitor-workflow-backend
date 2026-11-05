import assert from "node:assert/strict";
import test from "node:test";
import { buildBrowserJobRequest } from "../automation/codex-browser-bridge.mjs";

const task = {
  id: "cvw_test",
  product: { name: "TWS 耳机竞品项目", imageUrl: "https://image.zhenghedata.com/us/product/example.jpeg", category: "手机与数码" },
  filters: { sourceModule: "product_image_search", market: "US", searchPeriod: "recent30", sortBy: "orders", targetCount: 100 },
};

test("creates a Codex in-app browser job without credentials or a Chrome profile", () => {
  const request = buildBrowserJobRequest(task, "zhenghe", "cvb_test");
  const serialized = JSON.stringify(request);
  assert.equal(request.executionMode, "codex-in-app-browser-shared-session");
  assert.equal(request.browserRequirement.family, "iab");
  assert.equal(request.provider, "zhenghe");
  assert.equal(request.target.moduleName, "商品分析 → 商品搜索 → 识图搜索 → 第一名商品 → 关联视频");
  assert.match(serialized, /企业版pro/);
  assert.match(serialized, /product.imageUrl 存在时必须点击识图搜索/);
  assert.match(serialized, /点击开始识图/);
  assert.match(serialized, /不打开、不选择商品类目/);
  assert.match(serialized, /不得切换到视频商品榜或其他全站热榜/);
  assert.match(serialized, /不要执行 SKU、商品链接、最低播放、最低订单或最低GMV筛选/);
  assert.doesNotMatch(serialized, /password|cookie|localStorage|remote-debugging-port|browser-profiles/i);
});
