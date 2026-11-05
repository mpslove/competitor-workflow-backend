import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {getCodexMonitoringPrompt,buildCodexMonitoringAnalysisRequest} from '../automation/codex-monitoring-analysis.mjs';
import {buildChatGptWebBusinessAnalysisInput,generateChatGptWebBusinessAnalysis} from '../automation/chatgpt-web-business-analysis.mjs';
test('legacy overview cannot launch a browser task',async()=>{
 await assert.rejects(generateChatGptWebBusinessAnalysis({module:'product_overview'}),error=>error.status===410);
 await assert.rejects(generateChatGptWebBusinessAnalysis({}),error=>error.status===410);
 for(const [module,version] of [['snapshot_screening','3.7'],['competitor_monitoring','1.8'],['competitor_shop_monitoring','1.6'],['priority_detail_synthesis','3.0']])assert.equal(getCodexMonitoringPrompt(module).promptVersion,version);
 const source=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
 const index=source.slice(source.indexOf('function codexAnalysisRequestIndex('),source.indexOf('function requestedCodexAnalysisRequestIndex('));
 assert.ok(!index.includes('buildCodexProductAnalysisRequest'));
});
test('comparison sends a snapshot-only package and baseline without discovery requirements',()=>{
 const request=buildCodexMonitoringAnalysisRequest({id:'test',market:'PH',product:{name:'Example',imageUrl:'SECRET_IMAGE',notes:'SECRET_NOTE'},monitoredProductIds:['123'],candidateProducts:[{id:'123',name:'Competitor',imageUrl:'SECRET_IMAGE'}],fastmossTwoStage:{stageTwo:{analysisInput:{secret:'SECRET_DETAIL'}}},codexModuleAnalyses:{snapshot_screening:{raw_report:'SECRET_REPORT'}}},'competitor_monitoring');
 assert.deepEqual(request.sourceFiles,[]);
 assert.equal(request.input.analysisPhase,'snapshot_comparison');
 assert.equal(request.input.competitorProducts[0].isBaseline,true);
 assert.equal(request.input.competitorProducts[0].previous,null);
 assert.deepEqual(request.input.competitorProducts[0].changes,[]);
 assert.ok(!JSON.stringify(request.input).includes('SECRET'));
 assert.ok(!('verifiedZhengheDiscoveryExport' in request.input));
 assert.ok(!request.input.dataGaps.join().includes('XLSX'));
 assert.ok(buildChatGptWebBusinessAnalysisInput(request).includes('snapshot-comparison.json'));
});
test('provided comparison prompt retains five sections and fact boundaries',()=>{
 const p=getCodexMonitoringPrompt('competitor_monitoring');
 assert.equal(p.promptVersion,'1.8');
 for(const term of ['市场热度','谁在变化','我的价格位置','跨国异动','今日行动','current_total','同期变化不构成因果','具体做法','可比商品ID'])assert.ok(p.prompt.includes(term),term);
});
test('shop comparison has its own prompt and only selected snapshots with product links',()=>{
 const req=buildCodexMonitoringAnalysisRequest({id:'shop-test',market:'MY',product:{name:'Brush'},monitoredProductIds:['p'],monitoredShopIds:['s'],candidateProducts:[{id:'p',shopId:'s',name:'Brush'}],candidateShops:[{id:'s',name:'Shop',logoUrl:'SECRET_IMAGE'}],fastmossTwoStage:{stageTwo:{analysisInput:{secret:'SECRET_DETAILS'}}}},'competitor_shop_monitoring');
 assert.equal(req.promptVersion,'1.6');assert.deepEqual(req.sourceFiles,[]);
 assert.equal(req.input.competitorProducts[0].identity.shopId,'s');
 assert.equal(req.input.competitorShops[0].shopId,'s');assert.equal(req.input.competitorShops[0].isBaseline,true);
 assert.ok(!JSON.stringify(req.input).includes('SECRET'));
 for(const heading of ['店铺动作摘要','哪家店在行动','商品与店铺联动','运营行动','详细解释'])assert.ok(req.prompt.includes(heading));
 assert.ok(buildChatGptWebBusinessAnalysisInput(req).includes('店铺轻量快照对比'));
});
test('daily brief v1.7 adds card titles and concrete steps without removing decision guards',()=>{
 const {prompt}=getCodexMonitoringPrompt('competitor_monitoring');
 assert.equal((prompt.match(/^## [1-5]｜/gm)||[]).length,5);
 for(const header of ['| 类型 | 对象ID | 名称 | 短标题 | 事实 | 判断 | 建议 | 证据 |','| 国家 | 短标题 | 销量变化 | 视频关联变化 | 达人关联变化 | 判断 | 证据 |','| 优先级 | 动作 | 具体做法 | 类型 | 对象ID或国家 | 依据 | 完成标准 | 证据 |'])assert.ok(prompt.includes(header));
 for(const rule of ['最多1.5屏','不重写完整研究报告','没有紧急业务事项不设P0','无变化、缺7D、字段缺失不自动变成任务','不足不凑数','至少3个可比报价','P25–P75报价区间','两次累计值间隔很短','页面存在模块不代表本轮有明细','一事实只出现一次'])assert.ok(prompt.includes(rule),rule);
});
test('daily brief reuses selected shop snapshots without detail files or cross-module reports',()=>{
 const req=buildCodexMonitoringAnalysisRequest({id:'brief',market:'PH',product:{name:'Hair'},monitoredProductIds:['p'],monitoredShopIds:['s'],candidateProducts:[{id:'p',shopId:'s'}],candidateShops:[{id:'s',name:'Shop',logoUrl:'SECRET_LOGO'}],fastmossTwoStage:{stageTwo:{analysisInput:{private:'SECRET_DETAILS'}}}},'competitor_monitoring');
 assert.equal(req.input.competitorShops[0].shopId,'s');assert.deepEqual(req.sourceFiles,[]);assert.ok(!JSON.stringify(req.input).includes('SECRET'));
 assert.match(req.outputContract.instruction,/同源工作台简报/);
});
test('repeated snapshots use competitor comparison; initial baseline keeps overview',async()=>{
 const s=await readFile(new URL('../automation/server.mjs',import.meta.url),'utf8');
 const code=s.slice(s.indexOf('function businessAnalysisModuleAfterCollection('),s.indexOf('function codexAnalysisRequestIndex('));
 const route=new Function('text','CODEX_MONITORING_STAGE_MODULES',code+';return businessAnalysisModuleAfterCollection;')(String,{snapshot_screening:'snapshot_screening',priority_detail_synthesis:'priority_detail_synthesis'});
 const monitor={monitoredProductIds:['p'],lastCollection:{status:'completed',mode:'fastmoss-selected-object-snapshot',productSnapshotsAdded:1},codexModuleAnalyses:{snapshot_screening:{status:'completed'}}};
 const job={status:'completed',runKind:'scheduled',provider:'fastmoss'};
 assert.equal(route({...job,reason:'manual_product_table_refresh'},monitor),'competitor_monitoring');
 assert.equal(route({...job,reason:'schedule_due'},monitor),'competitor_monitoring');
 assert.equal(route({...job,reason:'initial_selected_object_baseline'},monitor),'snapshot_screening');
 assert.equal(route(job,{...monitor,codexModuleAnalyses:{}}),'snapshot_screening');
 assert.equal(route({...job,runKind:'discovery',provider:'zhenghe'},monitor),null);
 for(const status of ['partial','failed','running'])assert.equal(route({...job,status},monitor),null);
 for(const status of ['partial','failed'])assert.equal(route(job,{...monitor,lastCollection:{...monitor.lastCollection,status}}),null);
 assert.equal(route(job,{...monitor,lastCollection:{...monitor.lastCollection,missingShopIds:['s']}}),null);
 assert.equal(route(job,{...monitor,lastCollection:{...monitor.lastCollection,productSnapshotsAdded:0}}),null);
 assert.equal(route({...job,runKind:'details'},monitor),'priority_detail_synthesis');
 const detail={...monitor,fastmossTwoStage:{stageTwo:{status:'ready_for_secondary_analysis'}},research:{shops:[{exports:{products:{status:'completed'},videos:{status:'unavailable',terminal:true,error:'官网暂无数据'}}}]}};
 assert.equal(route({...job,runKind:'details'},detail),'priority_detail_synthesis');
 assert.equal(route({...job,runKind:'details',status:'partial'},{...detail,lastCollection:{status:'partial'}}),'priority_detail_synthesis');
 detail.research.shops[0].exports.videos.error='未触发 XLSX 下载';
 assert.equal(route({...job,runKind:'details'},detail),'priority_detail_synthesis');
 detail.research.shops[0].exports.videos.status='failed';
 assert.equal(route({...job,runKind:'details'},detail),'priority_detail_synthesis');
});
