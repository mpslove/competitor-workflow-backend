import path from 'node:path';
import {stat} from 'node:fs/promises';
export async function requiredAnalysisFiles(files){
  const unique=[...new Set(files.map(file=>path.resolve(file)))];
  for(const file of unique){
    const info=await stat(file).catch(()=>null);
    if(!info?.isFile()||info.size===0)throw new Error(`分析必需附件缺失或为空：${path.basename(file)}；未发送分析`);
  }
  return unique;
}
