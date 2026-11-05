import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';

// Small, synchronous journal: an accepted request is durable before returning
// to the caller. Only explicit targets are restored, never historical archives.
export class DurableAnalysisTargets extends Set {
  constructor(file) {
    super(); this.file=file;this.retries={};this.blocked={};this.failures={};
    try {const saved=JSON.parse(readFileSync(file,'utf8'));for(const key of saved.targets||[])super.add(key);this.retries=saved.retries||{};this.blocked=saved.blocked||{};this.failures=saved.failures||{};}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  persist(){
    mkdirSync(path.dirname(this.file),{recursive:true});
    const temporary=`${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary,JSON.stringify({targets:[...this],retries:this.retries,blocked:this.blocked,failures:this.failures,updatedAt:new Date().toISOString()}),{mode:0o600});
    renameSync(temporary,this.file);
  }
  add(key){if(!this.has(key)){super.add(key);try{this.persist();}catch(error){super.delete(key);throw error;}}return this;}
  delete(key){const blocked=this.blocked[key],deleted=super.delete(key);if(deleted){delete this.blocked[key];try{this.persist();}catch(error){super.add(key);if(blocked)this.blocked[key]=blocked;throw error;}}return deleted;}
  retry(key,until){if(until)this.retries[key]=until;else delete this.retries[key];this.persist();}
  block(key,message){this.blocked[key]={message,at:new Date().toISOString()};this.persist();}
  recordFailure(key){this.failures[key]=(this.failures[key]||0)+1;this.persist();return this.failures[key];}
  clearFailures(key){delete this.failures[key];this.persist();}
  resume(key){delete this.blocked[key];delete this.failures[key];this.persist();}
}

export function requiresHumanAction(error){
  return /历史引用不一致|已有不同分析内容|已有不同历史文件|需要人工确认|登录|验证码|可疑活动|限流|额度|套餐|权限|login|captcha|verification|quota|rate.?limit|access denied|unauthorized/i.test(String(error?.stderr||error?.message||error||""));
}

// Cached deterministic failures cannot heal by resubmitting the same response.
// Keep the request and original result for inspection, without a retry loop.
export function requiresAnalysisReview(error){
  return ['invalid_codex_monitoring_analysis','analysis_history_conflict','ai_monitoring_analysis_not_adopted'].includes(error?.code);
}
