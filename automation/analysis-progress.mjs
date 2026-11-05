import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
const labels={worker_leased:'准备分析会话',master_prompt_delivered:'核对完整提示词',master_prompt_completed:'整理分析资料',uploading_attachment_batches:'上传分析资料',analysis_input_sending:'发送分析指令',awaiting_analysis_response:'GPT 综合分析中',analysis_input_delivered:'GPT 综合分析中',response_received:'校验分析结果',completed:'等待回填'};
export function progressView(request,progress={},failure=null,now=Date.now()){
 const updated=Date.parse(progress.updatedAt||request.createdAt),elapsedSeconds=Number.isFinite(updated)?Math.max(0,Math.floor((now-updated)/1000)):0;
 const waiting=['awaiting_analysis_response','analysis_input_delivered'].includes(progress.phase);
 const stalled=elapsedSeconds>(waiting?16*60:5*60)&&progress.phase!=='completed';
 const failed=Boolean(failure?.failedAt&&Date.parse(failure.failedAt)>=updated);
 return {monitorId:request.request.monitorId,module:request.request.module,taskId:request.taskId,phase:progress.phase||'queued',label:failed?'分析暂停，等待恢复':stalled?'本阶段等待超时':labels[progress.phase]||'等待分析',elapsedSeconds,stalled,failed,updatedAt:progress.updatedAt||request.createdAt,completedBatches:progress.attachmentBatches?.completed||0,totalBatches:progress.totalAttachmentBatches||0,attachmentsReady:Boolean(progress.attachmentsReady),analysisInputSent:Boolean(progress.analysisInputSent),message:failed?friendlyAnalysisError(failure.error):stalled?'已保留发送记录；请检查分析浏览器，恢复时不会重新采集数据。':''};
}
export function friendlyAnalysisError(error=''){
 const s=String(error);
 if(/登录|captcha|验证码|login/i.test(s))return '需要登录分析浏览器或完成验证，再恢复分析。';
 if(/限流|quota|rate.?limit/i.test(s))return '分析平台限制请求，请稍后恢复。';
 if(/connectOverCDP|locator\.|Timeout|超时/i.test(s))return '分析浏览器响应超时，任务与已发送记录已保留。';
 if(/引用|校验|invalid_codex/i.test(s))return '报告未通过校验，原结果已保留。';
 return '分析未完成，任务已保留，可恢复重试。';
}
export async function readAnalysisProgress(directory,targets,{blocked={},fingerprints={}}={}){
 const wanted=new Set(targets),latest=new Map();
 if(!wanted.size)return [];
 for(const name of await readdir(directory).catch(()=>[])){
  try{
   const dir=path.join(directory,name),request=JSON.parse(await readFile(path.join(dir,'request.json'),'utf8')),key=request.request.monitorId+':'+request.request.module;
   if(!wanted.has(key))continue;
   if(fingerprints[key]&&request.request.inputFingerprint!==fingerprints[key])continue;
   const progress=JSON.parse(await readFile(path.join(dir,'progress.json'),'utf8').catch(()=>'{}'));
   const failure=JSON.parse(await readFile(path.join(dir,'error.json'),'utf8').catch(()=>'null'));
   const item=progressView(request,progress,failure),stamp=Date.parse(request.createdAt)||0;
   if(blocked[key])Object.assign(item,{failed:true,label:'分析已暂停',message:friendlyAnalysisError(blocked[key].message)});
   if(!latest.has(key)||stamp>latest.get(key).stamp)latest.set(key,{stamp,item});
  }catch{}
 }
 for(const key of wanted)if(!latest.has(key)){
  const split=key.lastIndexOf(':'),monitorId=key.slice(0,split),module=key.slice(split+1);
  latest.set(key,{item:{monitorId,module,phase:'queued',label:blocked[key]?'分析已暂停':'已排队，等待分析浏览器',elapsedSeconds:0,failed:Boolean(blocked[key]),stalled:false,totalBatches:0,completedBatches:0,analysisInputSent:false,message:blocked[key]?friendlyAnalysisError(blocked[key].message):''}});
 }
 return [...latest.values()].map(x=>x.item);
}
