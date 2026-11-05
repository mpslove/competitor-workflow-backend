import assert from "node:assert/strict";
import test from "node:test";
import { buildZhengheDetailUrl } from "../automation/zhenghe-browser-open.mjs";

test("buildZhengheDetailUrl only builds allowlisted Zhenghe detail routes", () => {
  assert.equal(
    buildZhengheDetailUrl({ type: "product", id: "1734331797464319452" }),
    "https://tk.zhenghedata.com/product/search/detail?id=1734331797464319452",
  );
  assert.equal(
    buildZhengheDetailUrl({ type: "shop", id: "7494395869970531234" }),
    "https://tk.zhenghedata.com/shop/search/detail?id=7494395869970531234",
  );
});

test("buildZhengheDetailUrl rejects guessed or missing identifiers", () => {
  assert.throws(() => buildZhengheDetailUrl({ type: "product", id: "Sikat Mandi" }), /缺少真实郑和 ID/);
  assert.throws(() => buildZhengheDetailUrl({ type: "shop", id: "" }), /链接未采集/);
  assert.throws(() => buildZhengheDetailUrl({ type: "video", id: "1734331797464319452" }), /仅支持/);
});
