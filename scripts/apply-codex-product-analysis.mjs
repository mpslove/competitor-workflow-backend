#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "../automation/config.mjs";
import { persistCodexProductAnalysis } from "../automation/codex-product-analysis-persistence.mjs";

const args=process.argv.slice(2),value=flag=>{
  const index=args.indexOf(flag);return index>=0?args[index+1]:"";
};
const apply=args.includes("--apply"),dryRun=args.includes("--dry-run"),monitorId=value("--monitor-id"),input=value("--input"),configuredData=value("--data-directory");
const valueFlags=new Set(["--monitor-id","--input","--data-directory"]),unknown=args.filter((arg,index)=>!valueFlags.has(arg)&&!["--apply","--dry-run"].includes(arg)&&(index===0||!valueFlags.has(args[index-1])));

if(apply&&dryRun){console.error("--apply 与 --dry-run 不能同时使用");process.exitCode=2;}
else if(!monitorId||!input){console.error("用法：node scripts/apply-codex-product-analysis.mjs --monitor-id <pm_id> --input <analysis.json> [--dry-run|--apply]");process.exitCode=2;}
else if(valueFlags.has(args.at(-1))){console.error(`${args.at(-1)} 后缺少参数`);process.exitCode=2;}
else if(unknown.length){console.error(`未知参数：${unknown.join(" ")}`);process.exitCode=2;}
else{
  try{
    const analysis=JSON.parse(await readFile(path.resolve(input),"utf8"));
    const result=await persistCodexProductAnalysis({monitorId,analysis,dataDirectory:configuredData?path.resolve(configuredData):dataDir,apply});
    process.stdout.write(`${JSON.stringify(result,null,2)}\n`);
  }catch(error){
    console.error(`${error.code?`[${error.code}] `:""}${error.message}`);process.exitCode=1;
  }
}
