import path from 'node:path';
import {writeFile} from 'node:fs/promises';
const extensions={'image/png':'png','image/jpeg':'jpg','image/pjpeg':'jpg','image/webp':'webp'};
export async function analysisImageAttachment(value,dir,{fetchImage=fetch}={}){
 if(!value)return '';
 let bytes,mime;
 const match=/^data:([^;,]+);base64,(.+)$/is.exec(value);
 if(match){mime=match[1].toLowerCase();bytes=Buffer.from(match[2],'base64');}
 else{
  const url=new URL(value);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('商品图片地址无效；未发送分析');
  const response=await fetchImage(url,{signal:AbortSignal.timeout(25000)});
  if(!response.ok)throw new Error(`商品原图下载失败（${response.status}）；未发送分析`);
  mime=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  if(!extensions[mime])throw new Error('商品原图格式不支持；未发送分析');
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>12*1024*1024)throw new Error('商品图片超过12MB；未发送分析');chunks.push(chunk);}
  bytes=Buffer.concat(chunks);
 }
 if(!extensions[mime]||!bytes.length||bytes.length>12*1024*1024)throw new Error('商品原图为空、过大或格式不支持；未发送分析');
 const file=path.join(dir,`product-image.${extensions[mime]}`);await writeFile(file,bytes);return file;
}
