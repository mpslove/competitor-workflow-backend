import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {requiredAnalysisFiles} from '../automation/analysis-source-files.mjs';

test('必需附件缺失、空文件或目录时阻止分析；有效附件去重',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'analysis-files-'));
  try{
    const valid=path.join(dir,'valid.xlsx'),empty=path.join(dir,'empty.xlsx');
    await writeFile(valid,'fixture');await writeFile(empty,'');
    assert.deepEqual(await requiredAnalysisFiles([valid,valid]),[valid]);
    for(const file of [empty,dir,path.join(dir,'missing.xlsx')])await assert.rejects(requiredAnalysisFiles([valid,file]),/未发送分析/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
