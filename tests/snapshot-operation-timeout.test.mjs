import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotOperation} from '../automation/snapshot-operation-timeout.mjs';
test('stalled page fails within deadline; successful operations retain results',async()=>{
  assert.equal(await snapshotOperation(()=>42,100),42);
  await assert.rejects(snapshotOperation(()=>new Promise(()=>{}),10),{code:'SNAPSHOT_OPERATION_TIMEOUT'});
  await assert.rejects(snapshotOperation(()=>{throw Error('page closed');},100),/page closed/);
});
