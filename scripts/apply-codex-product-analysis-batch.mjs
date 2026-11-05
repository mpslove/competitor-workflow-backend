#!/usr/bin/env node
import path from "node:path";
import { dataDir } from "../automation/config.mjs";
import {
  discoverCodexProductAnalysisDrafts,
  persistCodexProductAnalysisBatch,
} from "../automation/codex-product-analysis-persistence.mjs";

const args=process.argv.slice(2),value=flag=>{const index=args.indexOf(flag);return index>=0?args[index+1]:"";};
const apply=args.includes("--apply"),dryRun=args.includes("--dry-run"),draftsRoot=value("--drafts")||value("--drafts-directory"),configuredData=value("--data-directory");
const valueFlags=new Set(["--drafts","--drafts-directory","--data-directory"]);
const unknown=args.filter((arg,index)=>!valueFlags.has(arg)&&!["--apply","--dry-run"].includes(arg)&&(index===0||!valueFlags.has(args[index-1])));

if(apply&&dryRun){console.error("--apply 与 --dry-run 不能同时使用");process.exitCode=2;}
else if(!draftsRoot){console.error("用法：node scripts/apply-codex-product-analysis-batch.mjs --drafts <草稿根目录> [--data-directory <数据目录>] [--dry-run|--apply]");process.exitCode=2;}
else if(valueFlags.has(args.at(-1))){console.error(`${args.at(-1)} 后缺少参数`);process.exitCode=2;}
else if(unknown.length){console.error(`未知参数：${unknown.join(" ")}`);process.exitCode=2;}
else{
  try{
    const draftsDirectory=path.resolve(draftsRoot),drafts=await discoverCodexProductAnalysisDrafts(draftsDirectory);
    const result=await persistCodexProductAnalysisBatch({drafts,dataDirectory:configuredData?path.resolve(configuredData):dataDir,apply});
    process.stdout.write(`${JSON.stringify({...result,draftsDirectory},null,2)}\n`);
  }catch(error){console.error(`${error.code?`[${error.code}] `:""}${error.message}`);process.exitCode=1;}
}
