import test from "node:test";
import assert from "node:assert/strict";
import { productMatchProfile } from "../automation/product-monitor-store.mjs";
import { parseZhengheMetric, parseZhengheProductExportRows, parseZhengheProductSearchRow, parseZhengheVideoExportRows } from "../automation/zhenghe-script-runner.mjs";

const spinMop = {
  product: {
    name: "Spin Mop and Bucket Set",
    brand: "",
    category: "Home Supplies > Cleaning Tools",
    keywords: "spin mop, mop and bucket set, microfiber mop, floor cleaning, 360 rotating mop, stainless steel wringer, cleaning tools, easy wring mop",
  },
};

test("generic words do not turn unrelated bestsellers into competitors", () => {
  const hairDryer = productMatchProfile("5 in 1 Hair Dryer Brush and Styling Tools Set · Beauty", spinMop);
  const jewelry = productMatchProfile("Stainless Steel Jewelry Set for Women · Fashion", spinMop);
  assert.equal(hairDryer.matchTier, "weak");
  assert.equal(jewelry.matchTier, "weak");
  assert.equal(hairDryer.autoSelectable, false);
});

test("same product form remains strongly selectable", () => {
  const match = productMatchProfile("360 Rotating Spin Mop with Bucket and Microfiber Replacement Heads · Home Cleaning", spinMop);
  assert.equal(match.matchTier, "strong");
  assert.equal(match.autoSelectable, true);
  assert.ok(match.matchedTerms.includes("mop"));
  assert.ok(match.matchedTerms.includes("bucket"));
});

test("currency prefixes are not mistaken for million suffixes", () => {
  assert.equal(parseZhengheMetric("MX$278.00"), 278);
  assert.equal(parseZhengheMetric("RM 49.90"), 49.9);
  assert.equal(parseZhengheMetric("$303.2K"), 303_200);
  assert.equal(parseZhengheMetric("$1.90M"), 1_900_000);
  assert.equal(parseZhengheMetric(""), null);
  assert.equal(parseZhengheMetric("未采集"), null);
  assert.equal(parseZhengheMetric("0"), 0);
});

test("blank workbook metrics remain missing instead of becoming fake zero", () => {
  const [row] = parseZhengheProductExportRows([{
    "商品ID":"173000000000000099", "商品名称":"Missing Metrics", "销量":"", "销售额":"", "售价":"", "关联达人":"",
  }]);
  assert.equal(row.sales, null);
  assert.equal(row.gmv, null);
  assert.equal(row.price, null);
  assert.equal(row.relatedCreators, null);
});

test("关联视频工作簿按表头映射，并保留封面与缺失指标", () => {
  const [row]=parseZhengheVideoExportRows([{
    "视频ID":"735000000000000001","视频标题":"真实视频","视频链接":"https://www.tiktok.com/@creator/video/735000000000000001",
    "视频封面":"https://image.example/cover.jpg","达人昵称":"creator","播放量":"1.2万","销量":"","GMV":"$0","发布时间":"2026-08-20",
  }],{id:"173000000000000001",name:"商品A"},{filters:{market:"US"},product:{name:"商品A"}});
  assert.equal(row.video_id,"735000000000000001");
  assert.equal(row.cover_url,"https://image.example/cover.jpg");
  assert.equal(row.views,12_000);
  assert.equal(row.orders,null);
  assert.equal(row.gmv,0);
});

test("product image-search row preserves commerce, content and shop metrics", () => {
  const parsed = parseZhengheProductSearchRow([
    "Spin Mop", "SOIVEN\n跨境店\n总销量：6.78万", "1.53万\n46.99%", "$30.32万\n(¥205.39万)", "$19.99\n(¥135.43)", "125.21万", "0.59%", "1,191", "2,129", "2,630", "10%", "6.78万", "2026-05-13 22:32:12",
  ]);
  assert.equal(parsed.sales, 15_300);
  assert.equal(parsed.growthRate, 46.99);
  assert.equal(parsed.exposure, 1_252_100);
  assert.equal(parsed.conversionRate, 0.59);
  assert.equal(parsed.relatedCreators, 1_191);
  assert.equal(parsed.relatedVideos, 2_129);
  assert.equal(parsed.relatedLives, 2_630);
  assert.equal(parsed.commissionRate, 10);
  assert.equal(parsed.totalSales, 67_800);
  assert.equal(parsed.shopType, "跨境店");
  assert.equal(parsed.shopTotalSales, 67_800);
});

test("direct workbook export maps competitor fields by header and product id", () => {
  const rows = parseZhengheProductExportRows([
    {
      "商品ID": "173000000000000001",
      "商品名称": "Kit Conjunto Fitness",
      "店铺ID": "749000000000000001",
      "店铺名称": "Arm Fitness",
      "国家/地区": "巴西",
      "销量": "6,725",
      "销售额": "R$83.28万",
      "售价": "R$134.90",
      "关联达人": "3,974",
      "关联视频": "8,559",
      "佣金比例": "0.11",
      "预估上架时间": "2026-03-28 03:04:25",
    },
    {
      "商品ID": "173000000000000002",
      "商品名称": "MFVIM Women's Sports",
      "店铺名称": "MFVIM",
      "国家/地区": "美国",
      "销量": "2,492",
      "销售额": "$5.69万",
      "售价": "$22.99",
      "关联达人": "1,042",
      "关联视频": "1,738",
      "预估上架时间": "2026-05-17 03:23:45",
    },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "173000000000000001");
  assert.equal(rows[0].shopId, "749000000000000001");
  assert.equal(rows[0].shop, "Arm Fitness");
  assert.equal(rows[0].sales, 6_725);
  assert.equal(rows[0].relatedVideos, 8_559);
  assert.equal(rows[0].commissionRate, 11);
  assert.equal(rows[1].id, "173000000000000002");
  assert.equal(rows[1].shop, "MFVIM");
  assert.equal(rows[1].sales, 2_492);
  assert.equal(rows[1].relatedCreators, 1_042);
  assert.equal(rows[1].listedAt, "2026-05-17 03:23:45");
});
