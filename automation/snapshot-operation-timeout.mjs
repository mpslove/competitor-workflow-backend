export async function snapshotOperation(operation, milliseconds=75_000) {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(operation),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Object.assign(new Error('FastMoss 页面操作超时，已终止本次采集，请重试'),{code:'SNAPSHOT_OPERATION_TIMEOUT'})),milliseconds);
    })]);
  } finally {clearTimeout(timer);}
}
