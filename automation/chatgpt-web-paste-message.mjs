#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import {attachmentReadiness} from "./attachment-readiness.mjs";
import {uploadComposerFiles} from "./chatgpt-upload-files.mjs";
import { sameDeliveredMessage as sameMessage } from "./chatgpt-web-evidence.mjs";

const modulePath=process.env.PLAYWRIGHT_MODULE_PATH||"/Users/yourname/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs";
const {chromium}=await import(modulePath);
const [endpoint,messageFile,...rawArgs]=process.argv.slice(2);
if(!endpoint||!messageFile)throw new Error("用法：chatgpt-web-paste-message.mjs <endpoint> <message-file> [attachments...] [--page-url URL]");
let expectedPageUrl="";const files=[];
for(let index=0;index<rawArgs.length;index+=1){
  if(rawArgs[index]==="--page-url"){expectedPageUrl=rawArgs[index+1]||"";index+=1;}
  else files.push(rawArgs[index]);
}
const message=(await readFile(messageFile,"utf8")).trim();
if(!message)throw new Error("待发送消息为空");
const canonical=value=>{try{const url=new URL(value);return `${url.origin}${url.pathname.replace(/\/$/,"")}`;}catch{return String(value||"").replace(/\/$/,"");}};
const browser=await chromium.connectOverCDP(endpoint,{timeout:20000}),context=browser.contexts()[0];
if(!context)throw new Error("没有可控浏览器上下文");
const pages=context.pages();
let page=expectedPageUrl?pages.find(item=>canonical(item.url())===canonical(expectedPageUrl)):null;
page||=pages.find(item=>{try{return new URL(item.url()).hostname==="chatgpt.com";}catch{return false;}})||pages[0]||await context.newPage();
if(expectedPageUrl&&canonical(page.url())!==canonical(expectedPageUrl)){await page.goto(expectedPageUrl,{waitUntil:"domcontentloaded",timeout:60_000});await page.waitForTimeout(2000);}
page.setDefaultTimeout(15000);
const lengthModal=page.locator('#modal-conversation-history-rate-limit');
if(await lengthModal.isVisible().catch(()=>false))throw new Error("网页 GPT 临时限流：等待平台解除限制后重试，未发送消息");
const users=page.locator('[data-message-author-role="user"]');
const box=page.locator('#prompt-textarea, textarea[name="prompt-textarea"], textarea[aria-label="与 ChatGPT 聊天"], [contenteditable="true"]').or(page.getByRole("textbox")).filter({visible:true}).last();
await box.waitFor({state:"visible",timeout:60_000});
await box.focus();
await page.keyboard.press(process.platform==="darwin"?"Meta+A":"Control+A");
await page.keyboard.press("Backspace");
// Prefer a single direct fill: it has the same user-visible result as pasting
// the whole message, but does not overwrite the user's operating-system clipboard.
// Keep insertText only as a compatibility fallback for composer variants whose
// contenteditable implementation rejects Playwright fill().
let directFill=true;
try{await box.fill(message,{timeout:60_000});}
catch{
  directFill=false;
  await box.focus();
  await page.keyboard.insertText(message);
}
if(files.length){
  // A failed upload may leave a partial draft behind. Replace that draft's
  // attachments before retrying; never count old chips as the new batch.
  await box.evaluate(node=>{
    let root=node.closest('form');
    if(!root)for(let p=node.parentElement;p;p=p.parentElement){if(p.querySelector('button[data-testid="send-button"],button[aria-label="Send prompt"],button[aria-label="发送提示"]')){root=p;break;}}
    if(!root)throw new Error('无法定位附件编辑区，未上传');
    for(const button of root.querySelectorAll('button'))if(/remove|移除|删除/i.test(button.getAttribute('aria-label')||button.getAttribute('title')||''))button.click();
  });
  let clean=false;
  for(let i=0;i<40;i++){const state=await box.evaluate(attachmentReadiness,0);if(state.ready){clean=true;break;}await page.waitForTimeout(250);}
  if(!clean)throw new Error('旧附件草稿未清空，未上传新批次');
  const documentInput=page.locator('#upload-files');
  const input=await documentInput.count()?documentInput:page.locator('input[type="file"]').first();
  await uploadComposerFiles(input,files,()=>box.evaluate(attachmentReadiness,files.length),ms=>page.waitForTimeout(ms));
  await page.waitForTimeout(Math.min(8000,1500+files.length*600));
  if(await lengthModal.isVisible().catch(()=>false)){
    const message=await lengthModal.innerText().catch(()=>"");
    await lengthModal.getByRole("button").last().click({timeout:5000}).catch(()=>page.keyboard.press("Escape"));
    throw new Error(`网页 GPT 临时限流：${String(message||"请求过于频繁").replace(/\s+/g," ").trim()}`);
  }
}
const buttons=page.locator('button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="发送提示"], button[aria-label="Send message"], button[aria-label="发送消息"]');
let sendButton=null,deadline=Date.now()+120_000,lastUpload=null;
while(Date.now()<deadline){
  if(files.length){
    const upload=lastUpload=await box.evaluate(attachmentReadiness,files.length);
    if(upload.failed)throw new Error("ATTACHMENT_UPLOAD_FAILED：附件上传失败，未发送分析");
    if(!upload.ready){await page.waitForTimeout(500);continue;}
  }
  for(let index=await buttons.count()-1;index>=0;index-=1){const candidate=buttons.nth(index);if(await candidate.isVisible().catch(()=>false)&&!await candidate.isDisabled().catch(()=>true)){sendButton=candidate;break;}}
  if(sendButton)break;
  await page.waitForTimeout(500);
}
if(!sendButton)throw new Error("MESSAGE_NOT_DELIVERED："+(lastUpload&&!lastUpload.ready?"附件尚未就绪 "+JSON.stringify(lastUpload):"长文本已写入，但发送按钮不可用"));
await sendButton.click({timeout:30_000});
deadline=Date.now()+60_000;let delivered=false;
while(Date.now()<deadline){
  const visible=await users.last().innerText().catch(()=>"");
  // ChatGPT virtualizes long conversations: the mounted message count may
  // decrease after sending. Exact task-tagged text is the delivery receipt.
  if(sameMessage(visible,message)){delivered=true;break;}
  await page.waitForTimeout(500);
}
if(!delivered)throw new Error("MESSAGE_NOT_DELIVERED：未在会话中确认长文本消息");
deadline=Date.now()+60_000;
while((!/^https:\/\/chatgpt\.com\/c\//.test(page.url())||/\/c\/WEB:/i.test(page.url()))&&Date.now()<deadline)await page.waitForTimeout(250);
if(!/^https:\/\/chatgpt\.com\/c\//.test(page.url())||/\/c\/WEB:/i.test(page.url()))throw new Error("MESSAGE_NOT_PERSISTED：ChatGPT 未把临时会话转换为正式会话");
console.log(JSON.stringify({delivered:true,url:page.url(),inputMethod:directFill?"direct-fill":"insert-text-fallback"}));
process.exit(0);
