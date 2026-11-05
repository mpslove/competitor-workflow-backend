#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { selectedSnapshots, analysisEvidence } from "./chatgpt-web-evidence.mjs";
import { preparationMessage, dataMessage } from "./chatgpt-analysis-delivery.mjs";
import { attachmentPlan, deliverAttachmentBatches } from "./chatgpt-attachment-batches.mjs";
import { requiredAnalysisFiles } from './analysis-source-files.mjs';
import { analysisImageAttachment } from './analysis-image-attachment.mjs';

const execFileAsync=promisify(execFile);
const option=name=>{const index=process.argv.indexOf(`--${name}`);return index>=0?process.argv[index+1]:"";};
const taskId=option("task"),workerId=option("worker"),jobDir=path.resolve(option("job-dir")||"."),contentCenterRoot=path.resolve(option("content-center-root")||".");
if(!/^webgpt_[a-f\d]+$/i.test(taskId)||!/^worker-\d+$/.test(workerId))throw new Error("网页 GPT Worker 参数无效");
const workerNumber=Number(workerId.split("-")[1]);
const basePort=Math.max(1024,Number.parseInt(process.env.CHATGPT_WEB_SHARED_WORKER_BASE_PORT||"9331",10)||9331);
const endpoint=`http://127.0.0.1:${basePort+workerNumber-1}`;
const lockDir=path.join(process.env.CONTENT_CENTER_PLATFORM_DATA_DIR?path.resolve(process.env.CONTENT_CENTER_PLATFORM_DATA_DIR):path.join(contentCenterRoot,"platform-data"),"worker-runner-locks",`${workerId}.lock`);
const browserCli=path.join(contentCenterRoot,"worker-browser-cli.mjs");
const pasteMessageCli=new URL("./chatgpt-web-paste-message.mjs",import.meta.url).pathname;
const responseStatusCli=new URL("./chatgpt-web-response-status.mjs",import.meta.url).pathname;

async function atomic(file,value){const temporary=`${file}.${process.pid}.tmp`;await writeFile(temporary,`${JSON.stringify(value,null,2)}\n`,"utf8");await rename(temporary,file);}
async function progress(patch){const file=path.join(jobDir,"progress.json"),current=await readFile(file,"utf8").then(JSON.parse).catch(()=>({}));await atomic(file,{...current,...patch,taskId,workerId,updatedAt:new Date().toISOString()});}
async function browser(command,args=[]){const {stdout}=await execFileAsync(process.execPath,[browserCli,command,endpoint,...args],{cwd:contentCenterRoot,timeout:16*60_000,maxBuffer:3*1024*1024});return JSON.parse(stdout);}
async function sendMessage(messagePath,files=[],pageUrl=""){
  const {stdout}=await execFileAsync(process.execPath,[pasteMessageCli,endpoint,messagePath,...files,...(pageUrl?["--page-url",pageUrl]:[])],{cwd:contentCenterRoot,timeout:4*60_000,maxBuffer:3*1024*1024});
  return JSON.parse(stdout);
}
async function responseStatus(pageUrl="",expectedMessagePath=""){
  const {stdout}=await execFileAsync(process.execPath,[responseStatusCli,endpoint,...(pageUrl?["--page-url",pageUrl]:[]),...(expectedMessagePath?["--expected-message-file",expectedMessagePath]:[])],{cwd:contentCenterRoot,timeout:60_000,maxBuffer:3*1024*1024});
  return JSON.parse(stdout);
}
async function ownerAlive(owner={}){
  const pid=Number(owner.pid);if(!Number.isInteger(pid)||pid<1)return false;
  try{process.kill(pid,0);}catch{return false;}
  try{
    const {stdout}=await execFileAsync("ps",["-p",String(pid),"-o","command="],{timeout:3000});
    const command=String(stdout||"");
    return command.includes("worker-task-runner.mjs")&&command.includes(`--task ${owner.taskId}`)&&command.includes(`--worker ${owner.workerId}`);
  }catch{return false;}
}
async function acquire(){
  await mkdir(path.dirname(lockDir),{recursive:true});
  try{await mkdir(lockDir);}
  catch(error){
    if(error.code!=="EEXIST")throw error;
    const owner=await readFile(path.join(lockDir,"owner.json"),"utf8").then(JSON.parse).catch(()=>null);
    if(await ownerAlive(owner)){console.error("WORKER_BUSY");process.exit(75);}
    await rm(lockDir,{recursive:true,force:true});await mkdir(lockDir);
  }
  await atomic(path.join(lockDir,"owner.json"),{workerId,taskId,pid:process.pid,project:"tiktok-shop",acquiredAt:new Date().toISOString()});
}
async function release(){const owner=await readFile(path.join(lockDir,"owner.json"),"utf8").then(JSON.parse).catch(()=>null);if(owner?.pid===process.pid&&owner?.taskId===taskId)await rm(lockDir,{recursive:true,force:true});}
function collectExistingFiles(value,files=new Set()){
  if(typeof value==="string"&&/\.(?:xlsx?|png|jpe?g|webp)$/i.test(value))files.add(path.resolve(value));
  else if(Array.isArray(value))value.forEach(item=>collectExistingFiles(item,files));
  else if(value&&typeof value==="object")Object.values(value).forEach(item=>collectExistingFiles(item,files));
  return files;
}
async function imageAttachment(request){
  const value=String(request?.input?.productImageEvidence?.imageUrl||request?.input?.archive?.product?.imageUrl||"");
  return analysisImageAttachment(value,jobDir);
}
async function snapshotAttachment(request){
  const snapshots=selectedSnapshots(request?.input);
  const count=[snapshots.products,snapshots.shops].reduce((total,group)=>total+Object.values(group||{}).reduce((sum,rows)=>sum+(Array.isArray(rows)?rows.length:0),0),0);
  if(!count)return "";
  const file=path.join(jobDir,"fastmoss-selected-snapshots.json");
  await writeFile(file,`${JSON.stringify({schemaVersion:"fastmoss-selected-snapshots.v1",monitorId:request.monitorId,capturedRecords:count,...snapshots},null,2)}\n`,"utf8");
  return file;
}
async function waitForCompletedResponse(pageUrl,expectedMessagePath){
  const deadline=Date.now()+15*60_000;
  let previousResponse="";
  while(Date.now()<deadline){
    const status=await responseStatus(pageUrl,expectedMessagePath);
    const response=String(status.response||"").trim();
    if(status.lastUserMessageMatches&&!status.generating&&response&&response===previousResponse)return status;
    previousResponse=status.lastUserMessageMatches&&!status.generating?response:"";
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  throw new Error("等待网页 GPT 分析回复超时");
}

await acquire();
try{
  const payload=JSON.parse(await readFile(path.join(jobDir,"request.json"),"utf8"));
  await stat(browserCli);
  // The shared status command includes the complete last user message and can
  // exceed stdout limits after a large historical turn. Use the bounded local
  // status probe so a previous long conversation cannot block a new task.
  const status=await responseStatus();
  if(!status.loggedIn)throw new Error(`${workerId} 专属浏览器尚未登录 ChatGPT`);
  if(status.temporaryLimited)throw new Error(`${workerId} 网页 GPT 临时限流`);
  const previous=await readFile(path.join(jobDir,"progress.json"),"utf8").then(JSON.parse).catch(()=>({}));
  await progress({phase:previous.analysisInputSent?'awaiting_analysis_response':"worker_leased",endpoint});
  let pageUrl=String(previous.conversationUrl||payload.resumeConversationUrl||"");
  // Two-message delivery: rule acknowledgement first, current attachments second.
  if(!pageUrl)await browser("goto",["https://chatgpt.com/"]);
  else await browser("goto",[pageUrl]);
  if(!previous.masterPromptSent){
    const masterPath=path.join(jobDir,"master-prompt.txt"),masterPrompt=preparationMessage(payload.masterPrompt,taskId);
    if(!masterPrompt)throw new Error("网页 GPT 分析提示词为空");
    const masterAttachments=[];
    let delivery=masterPrompt;
    if(Buffer.byteLength(masterPrompt,'utf8')>24000){
      const fullPromptPath=path.join(jobDir,'complete-analysis-instructions.txt');
      await writeFile(fullPromptPath,masterPrompt,'utf8');
      masterAttachments.push(fullPromptPath);
      delivery=preparationMessage('完整分析规则已附在 complete-analysis-instructions.txt。请完整读取附件中的所有规则和输出约定，不得以摘要替代，不得降低分析深度。附件是本轮完整提示词，不是经营数据；后续还会发送当前资料。若无法完整读取，请明确说明，不要开始分析。',taskId);
    }
    await writeFile(masterPath,delivery,"utf8");
    try{
      const existing=pageUrl?await responseStatus(pageUrl,masterPath):null;
      if(existing?.lastUserMessageMatches){pageUrl=existing.url||pageUrl;}
      else {const master=await sendMessage(masterPath,masterAttachments,pageUrl);pageUrl=master.url||pageUrl;}
      await progress({phase:"master_prompt_delivered",conversationUrl:pageUrl});
      await waitForCompletedResponse(pageUrl,masterPath);
    }catch(error){
      if(!String(error?.message||"").includes("MESSAGE_NOT_DELIVERED"))throw error;
      const after=await responseStatus(pageUrl,masterPath);
      if(!after.lastUserMessageMatches)throw error;
      pageUrl=after.url||pageUrl;
      await waitForCompletedResponse(pageUrl,masterPath);
    }
    if(!/^https:\/\/chatgpt\.com\/c\//.test(pageUrl))throw new Error("网页 GPT 未建立可持久化分析会话");
    await progress({phase:"master_prompt_completed",conversationUrl:pageUrl,masterPromptSent:true});
  }
  await rm(path.join(jobDir,"error.json"),{force:true});
  const promptPath=path.join(jobDir,"analysis-input.txt");
  // Preserve the exact delivery proof when recovering a task already sent.
  const message=previous.analysisInputSent?await readFile(promptPath,"utf8"):dataMessage(payload.analysisInput,taskId);
  if(!message)throw new Error("网页 GPT 商品信息和采集数据为空");
  await writeFile(promptPath,message,"utf8");
  const sourceWorkbooks=[];
  const comparisonOnly=["competitor_monitoring","competitor_shop_monitoring"].includes(payload.request?.module);
  if(!comparisonOnly)sourceWorkbooks.push(...await requiredAnalysisFiles([...collectExistingFiles(payload.request?.sourceFiles)]));
  if(payload.request?.module==="priority_detail_synthesis"){
    const details=payload.request?.input?.priorityDetailResearch?.officialDetails||[];
    let detailFiles=0;
    for(const detail of details)for(const module of Object.values(detail.moduleStatuses||{})){
      if(!["completed","partial","capped"].includes(module.status)||!module.file)continue;
      if(!await stat(module.file).then(value=>value.isFile()).catch(()=>false))throw new Error(`综合分析详情文件不存在：${module.file}`);
      sourceWorkbooks.push(module.file);detailFiles++;
    }
    if(!detailFiles)throw new Error("综合分析缺少可上传的官方详情文件；未退回第一阶段");
  }
  // 第二条消息保持可读；原始 XLSX、商品原图和 FastMoss 结构化快照
  // 作为真实附件上传，避免把整表压成一大段 JSON 对话文本。
  const productImage=comparisonOnly?null:await imageAttachment(payload.request);
  // The evidence attachment already contains the same adjacent snapshots.
  // Keep a single representation instead of uploading a second snapshot file.
  const fastmossSnapshot=null;
  const evidenceFile=path.join(jobDir,comparisonOnly?"snapshot-comparison.json":"analysis-evidence.json");
  await atomic(evidenceFile,analysisEvidence(payload.request));
  const unique=[...new Set([...sourceWorkbooks,...(productImage?[productImage]:[]),...(fastmossSnapshot?[fastmossSnapshot]:[]),evidenceFile])];
  await requiredAnalysisFiles(unique);
  if(unique.length>10&&!previous.analysisInputSent)await writeFile(promptPath,`${message}\n\n本任务共 ${unique.length} 个附件已分批上传在本会话前面的资料消息中。现在是最终分析指令：请读取本任务全部批次的原始附件，按已提供的本阶段提示词分析。若有附件无法读取，明确报告缺失，不得用上一阶段报告代替详情。`,"utf8");
  const visible=await responseStatus(pageUrl,promptPath);
  const deliveredAlready=visible.lastUserMessageMatches;
  if(previous.analysisInputSent&&!deliveredAlready)throw new Error("该任务已发送过分析数据，但当前会话无法确认原消息，需要人工确认；未重复发送");
  await progress({phase:deliveredAlready?"analysis_input_delivered":"analysis_input_sending",analysisInputSent:deliveredAlready,attachmentCount:unique.length,sourceWorkbookCount:sourceWorkbooks.length});
  let reply;
  if(deliveredAlready)reply=await waitForCompletedResponse(pageUrl,promptPath);
  else{
    try{
      if(unique.length>10){
        const plan=await attachmentPlan(unique,taskId);
        await deliverAttachmentBatches(plan,previous.attachmentBatches,async(batch,index)=>{
          const batchPath=path.join(jobDir,`attachment-batch-${index+1}.txt`);
          await writeFile(batchPath,batch.message,"utf8");
          await progress({phase:"uploading_attachment_batches",activeAttachmentBatch:index+1,totalAttachmentBatches:plan.batches.length});
          const existing=await responseStatus(pageUrl,batchPath);
          if(!existing.lastUserMessageMatches){
            try{const sent=await sendMessage(batchPath,batch.files,pageUrl);pageUrl=sent.url||pageUrl;}
            catch(error){const after=await responseStatus(pageUrl,batchPath);if(!after.lastUserMessageMatches)throw error;}
          }
          await waitForCompletedResponse(pageUrl,batchPath);
        },async receipts=>progress({attachmentBatches:receipts,conversationUrl:pageUrl}));
        await progress({phase:"analysis_input_sending",attachmentsReady:true});
      }
      const delivered=await sendMessage(promptPath,unique.length>10?[]:unique,pageUrl);
      pageUrl=delivered.url||pageUrl;
      await progress({phase:"awaiting_analysis_response",analysisInputSent:true,conversationUrl:pageUrl});
      reply=await waitForCompletedResponse(pageUrl,promptPath);
    }
    catch(error){
      // The shared CLI's delivery proof compares the visible message exactly.
      // ChatGPT prepends uploaded file names to that DOM text, so a successfully
      // delivered attachment message can be reported as MESSAGE_NOT_DELIVERED.
      // Recover only when the page itself proves that our exact command is the
      // last user message; otherwise preserve the real delivery error.
      if(!String(error?.message||"").includes("MESSAGE_NOT_DELIVERED"))throw error;
      const after=await responseStatus(pageUrl,promptPath);
      if(!after.lastUserMessageMatches)throw error;
      await progress({phase:"analysis_input_delivered",analysisInputSent:true,deliveryRecovered:true});
      reply=await waitForCompletedResponse(pageUrl,promptPath);
    }
  }
  await writeFile(path.join(jobDir,"response.txt"),reply.response||"","utf8");
  await progress({phase:"response_received",analysisInputSent:true});
  const response=String(reply.response||"").trim();
  if(!response)throw new Error("网页 GPT 返回空回复");
  await atomic(path.join(jobDir,"result.json"),{taskId,workerId,provider:"chatgpt-web",conversationUrl:pageUrl,response,attachments:unique,sourceWorkbooks,completedAt:new Date().toISOString()});
  await progress({phase:"completed",completedAt:new Date().toISOString()});
}catch(error){
  await atomic(path.join(jobDir,"error.json"),{taskId,workerId,error:error.message,failedAt:new Date().toISOString()}).catch(()=>{});
  throw error;
}finally{await release();}
