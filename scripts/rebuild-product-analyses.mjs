#!/usr/bin/env node
import { rebuildProductAnalysesFromExistingExports } from "../automation/product-analysis-rebuild.mjs";

const args=process.argv.slice(2),apply=args.includes("--apply"),dryRun=args.includes("--dry-run");
if(apply&&dryRun){console.error("--apply 与 --dry-run 不能同时使用");process.exitCode=2;}
else{
  const legacyIndex=args.indexOf("--legacy-export-root");
  const monitorIndexes=args.flatMap((arg,index)=>arg==="--monitor-id"?[index]:[]),monitorIds=monitorIndexes.map(index=>args[index+1]).filter(Boolean);
  if(legacyIndex>=0&&!args[legacyIndex+1]){console.error("--legacy-export-root 后必须提供目录");process.exitCode=2;}
  else if(monitorIndexes.some(index=>!args[index+1])){console.error("--monitor-id 后必须提供商品档案 ID");process.exitCode=2;}
  else{
    const unknown=args.filter((arg,index)=>!["--apply","--dry-run","--legacy-export-root","--monitor-id"].includes(arg)&&(index===0||!["--legacy-export-root","--monitor-id"].includes(args[index-1])));
    if(unknown.length){console.error(`未知参数：${unknown.join(" ")}`);process.exitCode=2;}
    else{
      const result=await rebuildProductAnalysesFromExistingExports({apply,legacyExportRoot:legacyIndex>=0?args[legacyIndex+1]:"",monitorIds});
      process.stdout.write(`${JSON.stringify(result,null,2)}\n`);
    }
  }
}
