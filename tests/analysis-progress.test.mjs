import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {progressView,friendlyAnalysisError,readAnalysisProgress} from '../automation/analysis-progress.mjs';
test('idle skips history scan; new input never displays a previous completed run',async()=>{
 assert.deepEqual(await readAnalysisProgress('/no-such-directory',[]),[]);
 const dir=mkdtempSync(path.join(tmpdir(),'progress-scope-'));
 try{
  mkdirSync(path.join(dir,'old'));
  writeFileSync(path.join(dir,'old','request.json'),JSON.stringify({...req,request:{...req.request,inputFingerprint:'old'}}));
  writeFileSync(path.join(dir,'old','progress.json'),JSON.stringify({phase:'completed',updatedAt:req.createdAt}));
  const key='m:priority_detail_synthesis';
  const [queued]=await readAnalysisProgress(dir,[key],{fingerprints:{[key]:'new'}});
  assert.equal(queued.phase,'queued');assert.match(queued.label,/排队/);
  const [old]=await readAnalysisProgress(dir,[key],{fingerprints:{[key]:'old'}});
  assert.equal(old.phase,'completed');
 }finally{rmSync(dir,{recursive:true});}
});
import {DurableAnalysisTargets} from '../automation/durable-analysis-targets.mjs';
const req={taskId:'task',request:{monitorId:'m',module:'priority_detail_synthesis'},createdAt:'2026-09-10T00:00:00Z'};
test('stage-specific timeout never mistakes normal model thinking for upload stall',()=>{
 const now=Date.parse(req.createdAt)+6*60000;
 assert.equal(progressView(req,{phase:'awaiting_analysis_response'},null,now).stalled,false);
 assert.equal(progressView(req,{phase:'uploading_attachment_batches'},null,now).stalled,true);
 assert.equal(progressView(req,{phase:'completed'},null,now).stalled,false);
});
test('old errors cannot mask resumed progress; no stack traces exposed',()=>{
 const p=progressView(req,{phase:'awaiting_analysis_response',updatedAt:'2026-09-10T00:01:00Z'},{failedAt:req.createdAt,error:'secret stack'},Date.parse(req.createdAt)+120000);
 assert.equal(p.failed,false);assert.equal(p.message,'');
 assert.match(friendlyAnalysisError('connectOverCDP secret stack'),/超时/);
 assert.doesNotMatch(friendlyAnalysisError('secret stack'),/secret/);
});
test('failure counts survive restart and explicit resume clears them',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'analysis-recovery-'));
 try{const file=path.join(dir,'state.json'),a=new DurableAnalysisTargets(file);a.add('m:module');assert.equal(a.recordFailure('m:module'),1);a.recordFailure('m:module');const b=new DurableAnalysisTargets(file);assert.equal(b.recordFailure('m:module'),3);b.block('m:module','failed');b.resume('m:module');assert.equal(b.failures['m:module'],undefined);assert.equal(b.blocked['m:module'],undefined);}finally{rmSync(dir,{recursive:true});}
});
