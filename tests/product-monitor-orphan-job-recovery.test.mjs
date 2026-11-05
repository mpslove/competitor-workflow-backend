import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function availablePort(){
  const server=net.createServer();
  await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}

async function waitForJson(url,predicate=()=>true,timeout=10_000){
  const started=Date.now();
  while(Date.now()-started<timeout){
    try{
      const response=await fetch(url);
      if(response.ok){
        const value=await response.json();
        if(predicate(value))return value;
      }
    }catch{}
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  throw new Error(`等待服务状态超时：${url}`);
}

function orphanJob(id,monitorId,createdAt){
  return {
    id,
    schemaVersion:"codex-product-monitor-job.v1",
    idempotencyKey:`${monitorId}:discovery:test`,
    businessDate:"2026-09-03",
    monitorId,
    provider:"fastmoss",
    runKind:"discovery",
    reason:"regression-test",
    status:"pending",
    phase:"waiting_for_local_script",
    percent:0,
    createdAt,
    updatedAt:createdAt,
    notBefore:createdAt,
    attempts:0,
    lease:null,
  };
}

test("启动恢复会隔离孤儿商品监控任务、继续排空队列且保持 3108 服务存活",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-monitor-orphan-recovery-"));
  const jobsDir=path.join(directory,"codex-product-monitor-jobs");
  await mkdir(jobsDir,{recursive:true});
  const jobs=[
    orphanJob("cpmj_orphan_recovery_1","pm_missing_monitor_1","2026-09-03T00:00:00.000Z"),
    orphanJob("cpmj_orphan_recovery_2","pm_missing_monitor_2","2026-09-03T00:00:01.000Z"),
  ];
  for(const job of jobs)await writeFile(path.join(jobsDir,`${job.id}.json`),JSON.stringify(job),"utf8");
  const workflowPort=await availablePort();
  const child=spawn(process.execPath,[path.join(root,"automation/server.mjs")],{
    cwd:root,
    stdio:"ignore",
    env:{
      ...process.env,
      COMPETITOR_DISABLE_SCHEDULER:"true",
      COMPETITOR_WORKFLOW_PORT:String(workflowPort),
      COMPETITOR_WORKFLOW_DATA_DIR:directory,
    },
  });
  try{
    await waitForJson(`http://127.0.0.1:${workflowPort}/api/health`);
    const result=await waitForJson(
      `http://127.0.0.1:${workflowPort}/api/codex/product-monitor-jobs?limit=10`,
      value=>value.jobs?.length===2&&value.jobs.every(job=>job.status==="failed"),
    );
    for(const job of result.jobs){
      assert.equal(job.phase,"orphaned_monitor");
      assert.equal(job.result?.reason,"monitor_not_found");
      assert.equal(job.result?.skipped,true);
      assert.match(job.message,/未启动浏览器/);
      assert.equal(job.lease,null);
    }
    const health=await waitForJson(`http://127.0.0.1:${workflowPort}/api/health`);
    assert.equal(health.ok,true,"隔离孤儿任务后服务必须继续响应");
    assert.equal(child.exitCode,null,"孤儿任务不得导致服务进程退出");
  }finally{
    if(child.exitCode===null)child.kill("SIGTERM");
    await new Promise(resolve=>{
      if(child.exitCode!==null)return resolve();
      child.once("exit",resolve);
      setTimeout(resolve,2_000).unref?.();
    });
    await rm(directory,{recursive:true,force:true});
  }
});
