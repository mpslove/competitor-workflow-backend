import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {downloadOfficialModule} from '../automation/official-export-download.mjs';
function fixture(message,onClick=()=>{}){
 const page=new EventEmitter();let time=0,clicks=0;
 page.locator=()=>({allTextContents:async()=>[message]});
 return {page,button:{click:async()=>onClick(page,++clicks)},options:{timeoutMs:500,now:()=>time,wait:async ms=>{time+=ms;}},clicks:()=>clicks};
}
test('status-2 retries once and returns the real download',async()=>{
 const f=fixture('export.status-2',(p,n)=>{if(n===2)p.emit('download',{file:'real.xlsx'});});
 assert.equal((await downloadOfficialModule(f.page,f.button,'videos',f.options)).file,'real.xlsx');
 assert.equal(f.clicks(),2);assert.equal(f.page.listenerCount('download'),0);
});
test('persistent official error remains a failure and removes listener',async()=>{
 const f=fixture('export.status-2');
 await assert.rejects(downloadOfficialModule(f.page,f.button,'creators',f.options),/export.status-2/);
 assert.equal(f.clicks(),2);assert.equal(f.page.listenerCount('download'),0);
});
test('permission errors are not retried',async()=>{
 const f=fixture('export.status-2 导出额度不足');
 await assert.rejects(downloadOfficialModule(f.page,f.button,'creators',f.options),/额度不足/);
 assert.equal(f.clicks(),1);
});
