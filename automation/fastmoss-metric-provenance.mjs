// These fields were inherited from discovery candidates by the generic snapshot
// constructor. The lightweight collector does not observe them. Keep source
// workbooks intact, but never represent their metrics as a FastMoss observation.
const inherited={
 product:['sales','salesRaw','priceUsd','gmvUsd','gmv7dUsd','shopTotalSales','shopTotalSalesRaw','totalRevenueValue','totalRevenueRaw','growthRate','exposure','exposureRaw','conversionRate','newCreators','newVideos','newLives','relatedVideoViews','commissionRate','commissionRaw','rating','listedAt'],
 shop:['rank','gmvUsd','averagePriceValue','averagePriceUsd','averagePriceRaw','totalSales','totalSalesRaw','totalRevenueValue','totalRevenueRaw','activeProductCount','activeProductDefinition','productIds','newCreators','newVideos','newLives','rating','reviewCount','likes','likesRaw','accountVideos','accountVideosRaw'],
};

export function excludeInheritedFastMossMetrics(row={},type='product'){
 if(row.sourceType!=='fastmoss_selected_object_snapshot'||row.collectionMode!=='fastmoss_lightweight_snapshot')return row;
 const next={...row};
 if(type==='shop'){
  for(const key of ['productDetailCount','creatorDetailCount','videoDetailCount','liveDetailCount','dataCompleteness','officialExportCompleteness','detailMissingFields','sourceUpdatedAt'])delete next[key];
 }
 for(const key of inherited[type]||[]){
  if(Object.hasOwn(next,key))next[key]=/Raw$|Definition$|listedAt/.test(key)?'':null;
 }
 // Historical generic constructors also copied discovery display strings.
 // Restore them from the immutable visible observation, never from candidates.
 const observations=Array.isArray(row.evidence?.observations)?row.evidence.observations:[];
 const rawFields=type==='product'
  ? {priceRaw:'priceValue',gmvRaw:'gmvValue',totalSalesRaw:'totalSales',sales7dRaw:'sales7d'}
  : {gmvRaw:'gmvValue',salesRaw:'sales',productCountRaw:'productCount'};
 for(const [raw,field] of Object.entries(rawFields)){
  if(Object.hasOwn(next,raw))next[raw]=String(observations.find(item=>item.field===field)?.value??'');
 }
 // Legacy pool ranks were calculated using inherited discovery sales. Only
 // retain a category rank actually observed on this FastMoss page.
 if(type==='product'&&row.rankMetric==='sales7d'&&!observations.some(item=>item.field==='categoryRank')){
  next.rank=null;next.categoryRank=null;next.rankType='unavailable';
  for(const key of ['rankMetric','rankSampleSize','rankScope','rankCohortId','rankBatchId'])delete next[key];
 }
 return next;
}
