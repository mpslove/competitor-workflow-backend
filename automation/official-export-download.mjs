// Retry only the same active module. Keep a single listener across attempts so
// a late download cannot be mistaken for the next module's export.
export async function downloadOfficialModule(page,button,moduleKey,{timeoutMs=20000,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now}={}) {
 let download=null;
 const messages=new Set(),receive=value=>{download=value;};
 page.on('download',receive);
 try {
  for(let attempt=0;attempt<2;attempt++){
   if(download)return download;
   await button.click();
   const deadline=now()+timeoutMs;
   while(!download&&now()<deadline){
    for(const value of await page.locator('.ant-message, .ant-notification').allTextContents().catch(()=>[])){
     const message=String(value).replace(/\s+/g,' ').trim().slice(0,300);
     if(message)messages.add(message);
    }
    if([...messages].some(message=>/验证码|登录|权限|额度|次数.*上限|余额|订阅|升级会员/.test(message)))break;
    await wait(250);
   }
   if(download)return download;
   // Unknown/permission errors are not silently retried. status-2 is retained
   // verbatim, not reclassified as "no data" or a successful empty workbook.
   if(attempt||![...messages].some(message=>/export\.status-2/.test(message)))break;
   if([...messages].some(message=>/验证码|登录|权限|额度|次数.*上限|余额|订阅|升级会员/.test(message)))break;
   await wait(3000);
  }
  throw new Error(`${moduleKey} 未触发 XLSX 下载${messages.size?`；官网提示：${[...messages].join('；')}`:''}`);
 } finally {page.off('download',receive);}
}
