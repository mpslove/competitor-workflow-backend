#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { extractLatestReport } from "./chatgpt-report-markdown.mjs";
import { sameDeliveredMessage as sameMessage } from "./chatgpt-web-evidence.mjs";

const modulePath=process.env.PLAYWRIGHT_MODULE_PATH||"/Users/yourname/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs";
const {chromium}=await import(modulePath);
const [endpoint,...rawArgs]=process.argv.slice(2);
let expectedPageUrl="",expectedMessageFile="";
for(let index=0;index<rawArgs.length;index+=1){
  if(rawArgs[index]==="--page-url"){expectedPageUrl=rawArgs[++index]||"";}
  else if(rawArgs[index]==="--expected-message-file"){expectedMessageFile=rawArgs[++index]||"";}
}
const canonical=value=>{try{const url=new URL(value);return `${url.origin}${url.pathname.replace(/\/$/,"")}`;}catch{return String(value||"").replace(/\/$/,"");}};
const bounded=(promise,milliseconds,fallback)=>Promise.race([promise,new Promise(resolve=>setTimeout(()=>resolve(fallback),milliseconds))]);
const browser=await chromium.connectOverCDP(endpoint,{timeout:15_000}),context=browser.contexts()[0];
if(!context)throw new Error("没有可控浏览器上下文");
const pages=context.pages();let page=expectedPageUrl?pages.find(item=>canonical(item.url())===canonical(expectedPageUrl)):null;
page||=pages.find(item=>{try{return new URL(item.url()).hostname==="chatgpt.com";}catch{return false;}});
if(!page)throw new Error("找不到网页 GPT 会话");
page.setDefaultTimeout(5_000);
if(expectedPageUrl&&canonical(page.url())!==canonical(expectedPageUrl))throw new Error(`会话地址不匹配：期望 ${expectedPageUrl}，实际 ${page.url()}`);
const stopButtons=page.getByRole("button",{name:/stop|停止/i});let generating=false;
for(let index=(await bounded(stopButtons.count().catch(()=>0),5_000,0))-1;index>=0;index-=1)if(await bounded(stopButtons.nth(index).isVisible().catch(()=>false),3_000,false)){generating=true;break;}
const bodyText=await bounded(page.locator("body").innerText({timeout:5_000}).catch(()=>""),6_000,"");
const stopButtonVisible=generating;
if(!generating){const tail=bodyText.slice(-2000);generating=/(?:^|\n)(?:Pro\s*)?(?:正在)?思考中|(?:thinking|working)(?:\.{0,3}|…)?(?:\n|$)/im.test(tail);}
const lastUserMessage=await bounded(page.locator('[data-message-author-role="user"]').last().innerText({timeout:5_000}).catch(()=>""),6_000,"");
const expectedMessage=expectedMessageFile?await readFile(expectedMessageFile,"utf8"):"";
const diagnosticNormalize=value=>String(value||"").replace(/\s+/g," ").trim();
const visibleNormalized=diagnosticNormalize(lastUserMessage),expectedNormalized=diagnosticNormalize(expectedMessage);
let mismatchOffset=0;while(mismatchOffset<Math.min(visibleNormalized.length,expectedNormalized.length)&&visibleNormalized[mismatchOffset]===expectedNormalized[mismatchOffset])mismatchOffset++;
const messageDiagnostic={mismatchOffset,visible:visibleNormalized.slice(Math.max(0,mismatchOffset-20),mismatchOffset+70),expected:expectedNormalized.slice(Math.max(0,mismatchOffset-20),mismatchOffset+70)};
// Only an assistant message after the latest user turn can complete this task.
const response=generating?"":await bounded(page.locator('[data-message-author-role]').evaluateAll(extractLatestReport).catch(()=>""),9_000,"");
const composer=page.locator('#prompt-textarea, textarea[name="prompt-textarea"], textarea[aria-label="与 ChatGPT 聊天"], [contenteditable="true"]').or(page.getByRole("textbox")).filter({visible:true}).last();
const loggedIn=await bounded(composer.isVisible().catch(()=>false),5_000,false);
const bodyTail=bodyText.slice(-4000);
const uploadProblem=bodyTail.split('\n').filter(line=>/上传|upload|无法|failed|error|失败|限制|limit/i.test(line)).slice(-8).join(' | ');
const temporaryLimited=/(?:请求过于频繁|暂时限制.{0,20}(?:访问|对话记录)|temporarily limited|too many requests|try again.{0,40}(?:minute|later)|请稍等几分钟后再重试)/is.test(bodyTail);
if(temporaryLimited){
  const modal=page.locator('#modal-conversation-history-rate-limit');
  if(await modal.isVisible().catch(()=>false)){
    const acknowledge=modal.getByRole("button").last();
    await acknowledge.click({timeout:5000}).catch(()=>page.keyboard.press("Escape"));
  }
}
const output=JSON.stringify({url:page.url(),loggedIn,temporaryLimited,generating,stopButtonVisible,uploadProblem,messageDiagnostic,lastUserMessageLength:lastUserMessage.length,lastUserMessageMatches:expectedMessage?sameMessage(lastUserMessage,expectedMessage):null,response:String(response||"").trim()});
await new Promise(resolve=>process.stdout.write(`${output}\n`,resolve));
process.exit(0);
