import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('analysis commit preserves in-flight collection and concurrent archive changes',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'analysis-commit-'));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const file=path.join(directory,'product-monitors.json');
    await writeFile(file,JSON.stringify([{id:'pm_commit_test',product:{name:'Brush'},market:'MY'}]));
    const store=await import('../automation/product-monitor-store.mjs');
    await store.initializeProductMonitors();
    const live=store.readProductMonitor('pm_commit_test');
    live.research={status:'running'};live.lastCollection={status:'running'};
    const revision=store.productMonitorRevision();
    await store.commitProductMonitorAnalysis('pm_commit_test',async()=>{
      const rows=JSON.parse(await readFile(file,'utf8'));
      rows[0].codexAnalysisHistoryRefs=[{test:'new-reference'}];
      live.notes='changed while persistence awaited';
      await writeFile(file,JSON.stringify(rows));
    });
    assert.equal(live.research.status,'running');
    assert.equal(live.lastCollection.status,'running');
    assert.equal(live.notes,'changed while persistence awaited');
    assert.deepEqual(live.codexAnalysisHistoryRefs,[{test:'new-reference'}]);
    const saved=JSON.parse(await readFile(file,'utf8'))[0];
    assert.equal(saved.notes,live.notes);
    assert.equal(saved.research.status,'running');
    assert.notEqual(store.productMonitorRevision(),revision);
  }finally{await rm(directory,{recursive:true,force:true});}
});
