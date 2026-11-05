#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "../automation/config.mjs";
import { buildCodexMonitoringAnalysisRequest, CODEX_MONITORING_MODULES } from "../automation/codex-monitoring-analysis.mjs";

const args=process.argv.slice(2),value=flag=>{const index=args.indexOf(flag);return index>=0?args[index+1]:"";};
const monitorId=value("--monitor-id"),module=value("--module"),output=value("--output"),configuredData=value("--data-directory"),knownModules=new Set(Object.values(CODEX_MONITORING_MODULES));
if(!monitorId||!module||!output){console.error("用法：node scripts/prepare-codex-monitoring-analysis.mjs --monitor-id <pm_id> --module <competitor_monitoring|competitor_shop_monitoring> --output <request.json>");process.exitCode=2;}
else if(!knownModules.has(module)){console.error(`不支持的分析模块：${module}`);process.exitCode=2;}
else{
  try{
    const directory=configuredData?path.resolve(configuredData):dataDir,monitors=JSON.parse(await readFile(path.join(directory,"product-monitors.json"),"utf8")),monitor=monitors.find(row=>String(row.id)===monitorId);
    if(!monitor)throw new Error(`未找到商品档案：${monitorId}`);
    const request=buildCodexMonitoringAnalysisRequest(monitor,module),target=path.resolve(output);
    await writeFile(target,`${JSON.stringify(request,null,2)}\n`,"utf8");
    process.stdout.write(`${JSON.stringify({monitorId,module,promptId:request.promptId,promptVersion:request.promptVersion,promptHash:request.promptHash,inputFingerprint:request.inputFingerprint,output:target},null,2)}\n`);
  }catch(error){console.error(error.message);process.exitCode=1;}
}
