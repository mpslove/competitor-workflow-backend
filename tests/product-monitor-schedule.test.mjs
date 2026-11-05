import test from "node:test";
import assert from "node:assert/strict";
import { nextProductMonitorRunAt } from "../automation/product-monitor-store.mjs";

const localParts = value => {
  const date=new Date(value);
  return { month:date.getMonth()+1,date:date.getDate(),day:date.getDay(),hour:date.getHours(),minute:date.getMinutes() };
};

test("商品监控每天固定在下一次凌晨2点",()=>{
  assert.deepEqual(localParts(nextProductMonitorRunAt("daily",new Date(2026,7,19,12,0,0))),{month:8,date:20,day:4,hour:2,minute:0});
});

test("商品监控每周固定周一凌晨2点",()=>{
  assert.deepEqual(localParts(nextProductMonitorRunAt("weekly",new Date(2026,7,19,12,0,0))),{month:8,date:24,day:1,hour:2,minute:0});
});

test("商品监控每月固定2号凌晨2点",()=>{
  assert.deepEqual(localParts(nextProductMonitorRunAt("monthly",new Date(2026,7,19,12,0,0))),{month:9,date:2,day:3,hour:2,minute:0});
});
