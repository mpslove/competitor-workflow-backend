// Reset native selection so retrying the same file fires a fresh change event.
// Retry only a silent zero-attachment result, never a busy or rejected upload.
export async function uploadComposerFiles(input,files,readiness,wait) {
  for(let attempt=0;attempt<2;attempt++){
    await input.setInputFiles([]);
    await input.setInputFiles(files,{timeout:Math.max(60000,files.length*15000)});
    let state;
    for(let poll=0;poll<8;poll++){
      await wait(1000);
      state=await readiness();
      if(state.failed||state.busy||state.attachmentCount>0)return state;
    }
    if(state?.reason!=='attachment_count_mismatch')return state;
  }
}
