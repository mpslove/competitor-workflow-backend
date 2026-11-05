import assert from "node:assert/strict";
import test from "node:test";

import { extractFastMossVisibleMetricCards, selectFastMossLinkedShop } from "../automation/browser-runner.mjs";

test("FastMoss 店铺快照只读取指标标签紧邻的真实数值",()=>{
  const result=extractFastMossVisibleMetricCards([
    {label:"总销量",text:"4.29万 总销量"},
    {label:"总销售额",text:"₱414.16万 总销售额"},
    {label:"在售商品数",text:"24 在售商品数"},
    {label:"带货直播数",text:"221 带货直播数"},
    {label:"带货视频数",text:"2193 带货视频数"},
    {label:"带货达人数",text:"765 带货达人数"},
  ],"shop");
  assert.deepEqual(result.metrics,{sales:42_900,gmvValue:4_141_600,productCount:24,relatedVideos:2193,relatedCreators:765,relatedLives:221});
  assert.deepEqual(result.missingFields,[]);
});

test("FastMoss 商品快照区分累计指标，不把页脚和同行增速当成业务值",()=>{
  const result=extractFastMossVisibleMetricCards([
    {label:"价格：",text:"价格： $28.98 - 29.99"},
    {label:"总销量",text:"4.48万 总销量"},
    {label:"总GMV",text:"$96.57万 总GMV"},
    {label:"带货达人数",text:"1085 带货达人数"},
    {label:"视频数量",text:"1885 视频数量"},
    {label:"评论数：",text:"评论数： 2960"},
    {label:"总GMV",text:"商品详情 总GMV FastMoss 全球470w+用户信赖 关于我们"},
    {label:"带货视频数",text:"2193 带货视频数 同行增速 182个/月"},
  ],"product");
  assert.deepEqual(result.metrics,{priceValue:28.98,totalSales:44_800,gmvValue:965_700,relatedVideos:1885,relatedCreators:1085,reviewCount:2960});
  assert.equal(result.metrics.sales7d,undefined);
  assert.equal(result.metrics.relatedLives,undefined);
  assert.ok(result.missingFields.includes("relatedLives"));
});

test("FastMoss 页面金额兼容巴西小数逗号和墨西哥币种前缀",()=>{
  const br=extractFastMossVisibleMetricCards([{label:"价格：",text:"价格： R$ 29,99"}],"product");
  const mx=extractFastMossVisibleMetricCards([{label:"价格：",text:"价格： MX$301.12"}],"product");
  assert.equal(br.metrics.priceValue,29.99);
  assert.equal(mx.metrics.priceValue,301.12);
  assert.equal(mx.rawMetrics.priceValue,"MX$301.12");
});

test("FastMoss 快照拒绝从整页大容器抽取任意数字",()=>{
  const result=extractFastMossVisibleMetricCards([
    {label:"总销售额",text:"店铺详情 总销售额 在售商品数 FastMoss 全球470w+用户信赖 关于我们 公司简介"},
    {label:"在售商品数",text:"店铺详情 总销售额 在售商品数 FastMoss 全球470w+用户信赖 关于我们 公司简介"},
  ],"shop");
  assert.equal(result.metrics.gmvValue,undefined);
  assert.equal(result.metrics.productCount,undefined);
});

test("FastMoss 商品页从真实店铺链接和头像 alt 提取稳定店铺身份",()=>{
  assert.deepEqual(selectFastMossLinkedShop([{
    url:"https://www.fastmoss.com/zh/shop-marketing/detail/1111111111111111111",
    text:"推荐店铺",
    imageAlt:"Unrelated Store",
  },{
    url:"https://www.fastmoss.com/zh/shop-marketing/detail/7496319896119773606",
    text:"店铺详情 Athletic Dept 运动与户外",
    imageAlt:"Athletic Dept",
  }]),{
    id:"7496319896119773606",
    name:"Athletic Dept",
    url:"https://www.fastmoss.com/zh/shop-marketing/detail/7496319896119773606",
  });
});

test("FastMoss 店铺身份解析拒绝没有官网详情 ID 的名称猜测",()=>{
  assert.equal(selectFastMossLinkedShop([{url:"",text:"店铺详情 Athletic Dept",imageAlt:"Athletic Dept"}]),null);
});
