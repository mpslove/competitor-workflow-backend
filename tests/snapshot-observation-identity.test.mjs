import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
test('同一观察重试保持幂等，不同时间的零变化观察保留新基线',async()=>{
  const source=await readFile(new URL('../automation/browser-runner.mjs',import.meta.url),'utf8');
  const expression=source.match(/const snapshotHash=(.*);/)[1];
  const hash=new Function('createHash','collectedAt','periodKey','canonicalRecords',`return ${expression}`);
  const records=[{id:'p1',sales:100}];
  const first=hash(createHash,'2026-09-08T00:00:00Z','recent30',records);
  assert.equal(first,hash(createHash,'2026-09-08T00:00:00Z','recent30',records));
  assert.notEqual(first,hash(createHash,'2026-09-09T00:00:00Z','recent30',records));
});
