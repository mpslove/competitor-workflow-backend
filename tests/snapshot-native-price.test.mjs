import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('页面快照原币价格不被旧 USD 或 GMV 币种覆盖',async()=>{
 const source=await readFile(new URL('../automation/fastmoss-two-stage-monitoring-decision.mjs',import.meta.url),'utf8');
 const block=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 const value=new Function('text','number','SNAPSHOT_COLLECTION_MODE',block('function fieldValue(','function fieldReliability(')+';return fieldValue;')(String,v=>v==null?null:Number(v),'snapshot');
 const row={collectionMode:'snapshot',priceValue:391.07,priceUsd:370.42,priceRaw:'₱391.07',currency:'PHP',gmvCurrency:'USD'};
 assert.deepEqual(value(row,'price',['priceUsd','priceValue']),{value:391.07,key:'priceValue'});
 assert.equal(value({...row,priceValue:null},'price',['priceUsd']).value,null);
 const currency=new Function('text','currencyFromRaw',block('function currencyFor(','function parsedDateRange(')+';return currencyFor;')(v=>String(v||''),v=>v?.startsWith('₱')?'PHP':'');
 assert.equal(currency(row,'priceValue'),'PHP');
 assert.equal(currency(row,'priceUsd'),'USD');
});
