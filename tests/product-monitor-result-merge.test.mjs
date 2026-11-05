import assert from "node:assert/strict";
import test from "node:test";

import { mergeProductMonitorEntity, mergeRowsById } from "../automation/product-monitor-result-merge.mjs";

const moduleEvidence=(module,{status="completed",file=`/official/${module}-old.xlsx`,rowCount=1}={})=>({
  module,status,file,rowCount,sourceType:"zhenghe_detail_xlsx_official_export",
});

test("retry 的缺失模块不覆盖旧的已完成官方 XLSX 与逐行明细",()=>{
  const previous={
    productId:"p1",status:"completed",capturedAt:"2026-09-01T02:00:00.000Z",
    videos:[{videoId:"v1",title:"真实旧明细"}],creators:[{creatorId:"c1"}],lives:[],reviews:[],
    moduleStatuses:{
      videos:moduleEvidence("videos"),creators:moduleEvidence("creators"),
      lives:moduleEvidence("lives",{rowCount:0}),reviews:moduleEvidence("reviews",{rowCount:0}),
    },
  };
  const retry={
    productId:"p1",status:"failed",capturedAt:"2026-09-02T02:00:00.000Z",
    videos:[],creators:[],lives:[],reviews:[],
    moduleStatuses:{
      videos:{module:"videos",status:"failed",sourceType:"not_collected",error:"本次下载失败"},
      creators:{module:"creators",status:"missing",sourceType:"not_collected"},
    },
  };
  const [merged]=mergeRowsById([previous],[retry],"productId",["creators","videos","lives","reviews"]);
  assert.equal(merged.status,"completed");
  assert.equal(merged.capturedAt,retry.capturedAt,"对象级采集时间仍记录本次尝试");
  assert.deepEqual(merged.videos,previous.videos);
  assert.deepEqual(merged.creators,previous.creators);
  assert.equal(merged.moduleStatuses.videos.file,"/official/videos-old.xlsx");
  assert.equal(merged.moduleStatuses.creators.file,"/official/creators-old.xlsx");
  assert.equal(merged.exports.videos.file,"/official/videos-old.xlsx");
});

test("retry 只替换实际取得新官方 XLSX 的模块，其他模块保留旧证据",()=>{
  const previous={
    shopId:"s1",status:"partial",logoUrl:"https://img.test/old.png",
    products:[{productId:"p1"}],videos:[{videoId:"v1"}],creators:[{creatorId:"c1"}],lives:[],
    exports:{
      products:moduleEvidence("products"),videos:moduleEvidence("videos"),
      creators:moduleEvidence("creators"),lives:{module:"lives",status:"missing",sourceType:"not_collected"},
    },
  };
  const retry={
    shopId:"s1",status:"partial",logoUrl:"",
    products:[],videos:[],creators:[],lives:[{liveId:"l2"}],
    moduleStatuses:{
      products:{module:"products",status:"failed",sourceType:"not_collected"},
      lives:moduleEvidence("lives",{file:"/official/lives-new.xlsx",rowCount:1}),
    },
  };
  const merged=mergeProductMonitorEntity(previous,retry,["products","creators","videos","lives"]);
  assert.equal(merged.logoUrl,previous.logoUrl,"空字符串不能擦除旧店铺图");
  assert.deepEqual(merged.products,previous.products);
  assert.deepEqual(merged.videos,previous.videos);
  assert.deepEqual(merged.lives,retry.lives);
  assert.equal(merged.moduleStatuses.products.file,"/official/products-old.xlsx");
  assert.equal(merged.moduleStatuses.lives.file,"/official/lives-new.xlsx");
});

test("相同强度的新官方 XLSX 可以替换旧文件但不会重复对象",()=>{
  const previous={productId:"p1",videos:[{videoId:"old"}],moduleStatuses:{videos:moduleEvidence("videos")}};
  const current={productId:"p1",videos:[{videoId:"new"}],moduleStatuses:{videos:moduleEvidence("videos",{file:"/official/videos-new.xlsx"})}};
  const rows=mergeRowsById([previous],[current],"productId",["videos"]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].moduleStatuses.videos.file,"/official/videos-new.xlsx");
  assert.deepEqual(rows[0].videos,current.videos);
});

test("历史 capped 官方文件合并为完成且清理 -partial 后缀时不会生成花括号",()=>{
  const previous={
    productId:"p-cap",status:"partial",collectionMode:"zhenghe-detail-export-first-with-dom-fallback-partial",
    videos:[{videoId:"v-cap"}],creators:[],lives:[],reviews:[],
    moduleStatuses:{
      videos:{...moduleEvidence("videos",{status:"capped",file:"/official/videos-2000.xlsx",rowCount:2000}),limitReached:true,error:"触及 2,000 行上限，不能视为完整全集"},
      creators:moduleEvidence("creators",{rowCount:0}),
      lives:moduleEvidence("lives",{rowCount:0}),
      reviews:moduleEvidence("reviews",{rowCount:0}),
    },
  };
  const retry={
    productId:"p-cap",status:"failed",collectionMode:"zhenghe-detail-export-first-with-dom-fallback-partial",
    moduleStatuses:{videos:{module:"videos",status:"failed",sourceType:"not_collected",error:"重试失败"}},
  };
  const merged=mergeProductMonitorEntity(previous,retry,["creators","videos","lives","reviews"]);
  assert.equal(merged.status,"completed");
  assert.equal(merged.moduleStatuses.videos.status,"completed");
  assert.equal(merged.moduleStatuses.videos.isComplete,true);
  assert.equal(merged.moduleStatuses.videos.rowCount,2000);
  assert.equal(merged.moduleStatuses.videos.limitReached,true);
  assert.equal(merged.moduleStatuses.videos.error,"");
  assert.equal(merged.collectionMode,"zhenghe-detail-export-first-with-dom-fallback");
  assert.doesNotMatch(merged.collectionMode,/\{\}|-partial$/);
  assert.deepEqual(merged.missingFields,[]);
});
