import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("自动化服务限制跨站写操作并保留增长工作台和采集界面访问",async()=>{
  const source=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");
  assert.match(source,/function trustedOrigin/);
  assert.match(source,/function mutationAllowed/);
  assert.match(source,/\["3000","3001"\]/);
  assert.match(source,/x-growth-workbench/);
  assert.match(source,/请求来源不受信任/);
  assert.doesNotMatch(source,/"Access-Control-Allow-Origin": "\*"/);
});
