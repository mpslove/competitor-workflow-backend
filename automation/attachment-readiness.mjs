// Browser-side predicate. ChatGPT may use a div composer, truncate names, or
// append duplicate-name suffixes. Never require a literal full filename.
export function attachmentReadiness(node,expectedCount) {
  let root=node.closest('form');
  if(!root)for(let p=node.parentElement;p;p=p.parentElement){
    if(p.querySelector('button[data-testid="send-button"],button[aria-label="Send prompt"],button[aria-label="发送提示"]')){root=p;break;}
  }
  if(!root)return {ready:false,reason:"composer_not_found"};
  const controls=Array.from(root.querySelectorAll('button'));
  const remove=controls.filter(el=>/remove|移除|删除/i.test(el.getAttribute('aria-label')||el.getAttribute('title')||''));
  const text=root.innerText||'';
  const failed=/上传失败|无法上传|upload failed|failed to upload/i.test(text);
  const busy=Boolean(root.querySelector('[role="progressbar"],[aria-busy="true"]'))||/正在上传|uploading/i.test(text);
  return {failed,ready:!failed&&!busy&&remove.length===expectedCount,attachmentCount:remove.length,expectedCount,busy,reason:busy?"uploading":remove.length!==expectedCount?"attachment_count_mismatch":"ready"};
}
