// Runs in the page context; preserve report structure instead of flattening innerText.
export function extractLatestReport(nodes) {
  const lastUser=nodes.findLastIndex(node=>node.getAttribute('data-message-author-role')==='user');
  const reply=nodes.slice(lastUser+1).filter(node=>node.getAttribute('data-message-author-role')==='assistant').at(-1);
  if(lastUser<0||!reply)return '';
  const root=reply.querySelector('.markdown')||reply;
  const walk=node=>{
    if(node.nodeType===3)return node.textContent||'';
    if(node.nodeType!==1)return '';
    const tag=node.tagName.toLowerCase();
    if(['button','svg','script','style'].includes(tag)||node.matches('[data-testid*="citation"],[data-state][class*="citation"]'))return '';
    const content=()=>Array.from(node.childNodes).map(walk).join('');
    if(tag==='table'){
      const rows=Array.from(node.querySelectorAll('tr')).map(row=>Array.from(row.children).filter(cell=>/^(TH|TD)$/.test(cell.tagName)).map(cell=>walk(cell).replace(/\n+/g,' ').replace(/\|/g,'／').trim()));
      if(!rows.length)return '';
      const width=Math.max(...rows.map(row=>row.length));
      const line=row=>'| '+Array.from({length:width},(_,i)=>row[i]||'').join(' | ')+' |';
      return '\n\n'+[line(rows[0]),line(Array(width).fill('---')),...rows.slice(1).map(line)].join('\n')+'\n\n';
    }
    if(/^h[1-6]$/.test(tag))return '\n\n'+'#'.repeat(Number(tag[1]))+' '+content().trim()+'\n\n';
    if(tag==='strong'||tag==='b')return '**'+content()+'**';
    if(tag==='a'){const href=node.getAttribute('href')||'';return /^https?:\/\//i.test(href)?'['+content()+']('+href+')':content();}
    if(tag==='li')return '\n- '+content().trim()+'\n';
    if(tag==='br')return '\n';
    if(['p','ul','ol','div'].includes(tag))return '\n'+content()+'\n';
    return content();
  };
  return walk(root).replace(/\n{3,}/g,'\n\n').trim();
}
