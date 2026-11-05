import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
test('legacy shop names resolve only within the product market',async()=>{
 const source=await readFile(new URL('../automation/product-monitor-store.mjs',import.meta.url),'utf8');
 const context={text:v=>String(v??'').trim(),unique:v=>[...new Set(v)],shopKey:s=>s.sourceShopId||s.shopId||s.id,fastMossMarketCode:v=>({菲律宾:'PH',马来西亚:'MY'}[v]||v)};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('function resolveCandidateShop('),source.indexOf('const eventId =')),context);
 const shops=[{name:'Same',shopId:'ph1',market:'PH'},{name:'Same',shopId:'my1',market:'MY'},{name:'Same',shopId:'ph1',market:'PH'}];
 assert.equal(context.resolveCandidateShop(shops,'Same','菲律宾').shopId,'ph1');
 assert.equal(context.resolveCandidateShop(shops,'Same','马来西亚').shopId,'my1');
 assert.equal(context.resolveCandidateShop(shops,'my1').shopId,'my1');
 assert.throws(()=>context.resolveCandidateShop(shops,'Same'),/多家候选/);
 assert.throws(()=>context.resolveCandidateShop([...shops,{name:'Same',shopId:'ph2',market:'PH'}],'Same','PH'),/多家候选/);
});
