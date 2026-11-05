import { buildProductAnalysisInsights } from "./product-analysis-insight-engine.mjs";
import { buildContentEvidenceAnalysis } from "./product-content-evidence-analysis.mjs";

const text=value=>String(value??"").trim();
const list=value=>Array.isArray(value)?value.map(text).filter(Boolean):text(value).split(/[,，;；|\n]+/).map(text).filter(Boolean);
const unique=values=>[...new Set((values||[]).filter(Boolean))];
const numberOrNull=value=>value===null||value===undefined||value===""||!Number.isFinite(Number(value))?null:Number(value);
const numberField=(record,keys)=>{for(const key of keys){const value=numberOrNull(record?.[key]);if(value!==null)return value;}return null;};
const first=(values,fallback="未采集")=>list(values).find(Boolean)||fallback;
const percent=value=>value===null||value===undefined?"未采集":`${(Number(value)*100).toFixed(1)}%`;
const integer=value=>value===null||value===undefined?"未采集":Math.round(Number(value)).toLocaleString("zh-CN");
const decimal=value=>value===null||value===undefined?"未采集":Number(value).toLocaleString("zh-CN",{maximumFractionDigits:2});
const productId=row=>text(row?.id||row?.productId||row?.productUrl||row?.title);
const salesOf=row=>numberField(row,["sales7d","sales"]);
const gmvOf=row=>numberField(row,["gmv7dValue","gmvValue","gmv7dUsd","gmvUsd","gmv"]);
const priceOf=row=>numberField(row,["priceValue","priceUsd","price"]);
const normalizeMarket=value=>({MY:"马来西亚",ID:"印尼",PH:"菲律宾",TH:"泰国",VN:"越南",SG:"新加坡",US:"美国",GB:"英国",UK:"英国",FR:"法国",DE:"德国",ES:"西班牙",IT:"意大利",BR:"巴西",MX:"墨西哥",JP:"日本",GLOBAL:"全球"})[text(value).toUpperCase()]||text(value)||"未采集";

const FAMILY_PLAYBOOKS=Object.freeze({
  apparel:{
    label:"服饰/运动服饰",
    sku:[
      ["基础主推款","保持当前核心版型与件数组合","验证核心版型的基础转化"],
      ["颜色与尺码核心款","保持结构不变，优先补齐主流颜色和连续尺码","降低尺码断层并验证颜色偏好"],
      ["面料升级款","保持版型，升级可验证的弹性、厚度、透气或速干属性","验证功能溢价；属性必须有材料或检测证据"],
      ["场景扩展款","围绕目标运动或日常穿搭场景调整袖长、裤长或支撑结构","验证场景扩展，不与基础款混合判断"],
    ],
    product:[
      ["版型与尺码","用尺码表、模特参数和关键部位尺寸验证合身度；不要只用S/M/L标签"],
      ["面料性能","优先验证弹性、透气、速干、厚度与是否易透；未有材料或检测证据时不得写成已证实功能"],
      ["运动细节","根据当前结构验证腰头稳定、缝线、活动自由度、口袋和卷边等可拍摄细节"],
      ["颜色与搭配","把颜色、上衣和下装组合拆成清晰SKU，避免消费者误解到手件数"],
    ],
    packaging:[["尺码信息","目标市场语言展示尺码表、模特参数、面料成分、洗护方式和套装件数"],["退换预防","包装和详情页统一标注版型、弹性、颜色差异与测量误差"],["套装表达","首页帧同时展示上衣与下装，并明确“几件套”和不包含的配件"]],
    scenario:[["核心运动场景","展示深蹲、伸展、跑跳等真实动作中的版型和活动自由度"],["日常穿搭场景","验证从运动到通勤/休闲的穿搭迁移，但不要把风格偏好写成市场事实"],["尺码决策场景","用不同身材模特或真实尺码反馈降低选择成本"]],
    content:[
      ["上身版型与动作测试","首页帧先展示完整上身效果，再用深蹲、拉伸、抬臂等动作验证版型、弹性和稳定性",["完整套装首页帧","模特参数与尺码","正侧背面版型","连续运动动作","细节与洗护"],["3秒留存","商品点击率","尺码咨询率","支付转化率","退款率"]],
      ["面料与细节证据","近景展示纹理、厚度、缝线、腰头和弹性；速干、防透等声明仅在有证明或实测时使用",["面料近景","拉伸回弹","关键缝线","强光/运动实测","证据说明"],["完播率","点击率","评论中的材质问题","退款原因"]],
      ["尺码与身材适配","用明确身高、体重、三围和所穿尺码说明真实适配，不用“所有人都显瘦”等绝对话术",["模特参数","尺码选择","不同角度上身","动作表现","尺码结论"],["收藏率","尺码咨询率","换码率","退款率"]],
      ["颜色与套装选择","横向展示颜色和套装件数，说明每个SKU实际包含内容与适用场景",["颜色同框","每个SKU内容","场景搭配","价格差异","购买指引"],["SKU点击率","各SKU转化率","客单价","单笔贡献利润"]],
    ],
  },
  beauty:{
    label:"美妆个护/美容工具",sku:[["基础单品","与当前产品核心结构一致","验证基础需求"],["双件分色装","同款×2并用颜色区分用途/用户","验证多件装和分色场景"],["多件组合装","按真实使用频率设置数量，不预设囤货成立","验证客单与复购前置需求"],["完整护理套装","当前商品＋强关联且真实包含的护理工具","验证完整使用场景"]],
    product:[["核心接触面","验证软硬度、尺寸、边缘和接触舒适度，安全等级须有证明"],["结构易用性","围绕握持、操作角度、局部触达和冲洗维护验证改进"],["卫生与收纳","验证快干、防尘和分色管理；不得无证据宣称抗菌"],["耐用性","记录变形、掉毛、开裂、异味等真实测试结果"]],
    packaging:[["功能识别","正面清楚展示各端/部件作用和实际件数"],["本地化说明","目标市场语言展示步骤、清洁、保存和注意事项"],["证据边界","材料等级、抗菌、治疗或功效声明必须附对应证明"]],
    scenario:[["完整护理流程","展示准备、使用、清洁和收纳"],["局部操作","放大产品最有辨识度的结构和接触方式"],["套装场景","对比单品与完整工具套装的使用差异"]],
    content:[["手部操作对比","对比原有方式与当前工具的步骤和接触差异",["问题首页帧","结构特写","使用过程","结果","清洗收纳"],["3秒留存","点击率","加购率","支付转化率"]],["结构功能拆解","一条素材只讲一个可验证结构卖点",["完整产品首页帧","关键部件","局部动作","结果","注意事项"],["完播率","点击率","功能理解度"]],["清洁与收纳","展示使用后冲洗、快干与收纳，不延伸无证据卫生功效",["使用后状态","冲洗","干燥","收纳","下次使用"],["收藏率","评论问题","售后问题率"]],["组合价值","明确单品、分色装和护理套装分别包含什么",["SKU同框","数量差异","使用对象","价格","购买指引"],["SKU转化率","客单价","贡献利润","退款率"]]],
  },
  fragrance:{
    label:"香水/香氛",sku:[["试香/便携规格","较小容量或真实分装规格","降低首次尝试门槛"],["标准容量主推款","当前核心香型与标准容量","验证主力客单"],["香型探索套装","多个真实香型的小规格组合","验证香型偏好"],["礼赠套装","标准容量＋真实包含的礼赠包装/配件","验证节庆与礼赠场景"]],
    product:[["香型定位","明确前中后调与适用场景，但主观感受不得冒充普遍事实"],["留香与扩散","只使用真实测试或评价证据，不能无依据承诺时长"],["容量与喷头","清楚展示容量、瓶身尺寸、喷雾范围和便携性"],["人群与场景","按通勤、约会、夜间或礼赠分别测试表达"]],
    packaging:[["容量可见","包装正面明确mL/oz、香型和是否为正装"],["运输保护","验证防漏、喷头保护和玻璃瓶运输方案"],["合规信息","成分、易燃品运输和目标市场标签要求未采集时不得宣称合规"]],
    scenario:[["近距离试香","展示喷雾、瓶身和香调描述"],["日夜场景","分别测试通勤和夜间表达"],["礼赠开箱","展示真实包装内容与规格"]],
    content:[["香型场景化","用具体场景和情绪描述香型，不把主观偏好写成确定功效",["瓶身首页帧","喷雾","香调文字","人物场景","容量"],["3秒留存","点击率","香型咨询","转化率"]],["容量与喷头","展示真实容量、便携性和喷雾表现",["尺寸对比","喷头近景","喷雾","随身携带","包装"],["完播率","点击率","漏液投诉率"]],["试香选择","对比不同香型或规格并给出选择条件",["香型同框","香调区别","适用场景","规格","购买指引"],["SKU转化率","客单价","退款率"]],["礼赠开箱","完整展示礼盒和实际包含物",["封装","开箱","瓶身","配件","礼赠场景"],["收藏率","分享率","礼盒SKU转化率"]]],
  },
  home:{
    label:"家居清洁/生活用品",sku:[["基础功能款","与当前核心结构一致","验证基础需求"],["规格升级款","增加可验证的容量、尺寸或耐用结构","验证功能溢价"],["替换耗材款","仅在产品确有可替换耗材时提供","验证复购与连带"],["完整场景套装","当前商品＋真实需要的配件/耗材","验证完整解决方案"]],
    product:[["清洁效率","用同面积、同污渍、同时间的对照验证，不使用主观夸大"],["结构耐用","验证连接件、承重、密封、耐磨和易损部位"],["操作负担","围绕安装、握持、移动、清洗和收纳减少步骤"],["耗材与维护","明确耗材寿命、替换方式和真实成本"]],
    packaging:[["结构与尺寸","明确尺寸、容量、配件数量和适配范围"],["步骤说明","用目标市场语言展示安装、使用、维护和收纳"],["风险提示","材料、承重、耐温和化学兼容性须有证据"]],
    scenario:[["高频问题场景","用真实污渍或家务任务展示完整解决过程"],["小空间收纳","验证占地、折叠或挂放方式"],["耗材替换","展示耗材寿命与替换步骤"]],
    content:[["前后对比","同条件展示使用前、操作过程和结果",["问题首页帧","同条件说明","操作","结果","清洁维护"],["3秒留存","点击率","支付转化率","退款率"]],["结构拆解","展示关键连接、容量、尺寸和易损部位",["整机首页帧","部件","安装","受力/操作","收纳"],["完播率","评论问题","售后率"]],["效率实测","用可复现的面积、时间或次数比较",["测试条件","计时/计数","操作","结果","限制"],["收藏率","点击率","质疑评论率"]],["套装与耗材","说明每个SKU的配件和耗材成本",["SKU同框","配件","替换","价格","购买指引"],["SKU转化率","客单价","连带率","贡献利润"]]],
  },
  food:{
    label:"食品/饮料",sku:[["试吃规格","小规格或少量装","验证口味与首购"],["主力规格","与当前核心规格一致","验证主力复购基础"],["混合口味装","只组合真实存在的口味","验证选择偏好"],["家庭/分享装","增加真实数量并核算保质期与履约","验证客单和消耗场景"]],
    product:[["口味与口感","只引用配方、评价或实测，不把主观口感写成所有用户事实"],["成分与过敏原","配料、营养、过敏原和禁忌必须来自包装/检测"],["规格与保质期","明确净含量、件数、保质期和储存条件"],["运输完整性","验证温度、挤压、破损和临期风险"]],
    packaging:[["法定标签","目标市场语言展示配料、净含量、日期、过敏原和生产信息"],["规格识别","首页帧清楚显示件数、口味和单包净含量"],["运输防护","根据真实产品验证防漏、防碎或温控方案"]],
    scenario:[["试吃口感","展示真实开封、质地和食用方式"],["日常食用","按早餐、零食、冲泡或烹饪等真实场景测试"],["分享组合","展示每个口味和实际件数"]],
    content:[["开封试吃","展示包装、质地、食用方式和真实主观反馈",["包装首页帧","开封","质地","试吃","成分/规格"],["3秒留存","点击率","转化率","复购率"]],["规格透明","说明净含量、件数、口味和储存",["全套同框","单包规格","配料标签","储存","购买指引"],["咨询率","退款率","破损率"]],["食用场景","演示真实使用或搭配方法",["准备","步骤","成品","口感","注意事项"],["收藏率","分享率","转化率"]],["组合选择","对比试吃、主力和分享规格",["规格同框","口味","适用人数","价格","保质期"],["SKU转化率","客单价","复购率","贡献利润"]]],
  },
  tools:{
    label:"工具/五金",sku:[["常用规格单品","当前最常用规格","验证核心任务"],["常用规格组合","仅组合高频且兼容规格","验证套装便利"],["完整规格套装","覆盖真实适配范围并逐项列明","验证专业需求"],["耐用升级款","升级可验证的材料、精度或承载结构","验证专业溢价"]],
    product:[["适配范围","逐项列出尺寸、接口和不兼容对象"],["材料与耐用","硬度、扭矩、承重和耐磨须有测试证据"],["精度与安全","展示定位、防滑和操作风险，避免无证据专业等级"],["收纳与识别","让规格、取用顺序和缺件检查清晰可见"]],
    packaging:[["规格清单","包装列出每个部件、尺寸和数量"],["适配警示","明确适用/不适用设备和安全注意"],["收纳保护","验证工具盒、固定和防锈/运输方案"]],
    scenario:[["真实任务","用一个完整维修或安装任务验证"],["规格选择","展示如何选择正确规格"],["耐用对照","仅按可复现条件展示材料与受力"]],
    content:[["任务实测","从问题到完成展示一个真实任务",["任务首页帧","规格选择","操作","结果","检查"],["3秒留存","完播率","点击率","转化率"]],["规格适配","逐项展示尺寸、接口和不兼容对象",["套装同框","规格标识","适配示例","错误示例","购买指引"],["收藏率","适配咨询率","退款率"]],["材料与受力","按可复现条件测试耐磨、受力或精度",["材料近景","测试条件","受力","结果","限制"],["质疑评论率","售后率","退货率"]],["收纳效率","展示完整清单、取用与归位",["开箱","清单","取用","任务","归位"],["完播率","客单价","缺件投诉率"]]],
  },
  pet:{
    label:"宠物用品",sku:[["基础适配款","与当前宠物类型和尺寸一致","验证基础使用"],["尺寸分级款","按真实体型/重量范围分级","降低适配退货"],["替换耗材装","仅在确有耗材时设置","验证复购"],["完整护理/使用套装","当前商品＋真实相关配件","验证完整场景"]],
    product:[["宠物适配","明确物种、体型、重量和不适用情况"],["材料与安全","接触材料、边缘、强度和清洁方式须有证据"],["宠物接受度","通过真实使用观察，不把单个宠物反应当作普遍事实"],["主人操作","减少安装、固定、清洁和收纳步骤"]],
    packaging:[["适配信息","明确宠物类型、体型、尺寸和使用限制"],["使用安全","展示监督要求、清洁和替换频率"],["件数透明","清楚标注每个SKU实际包含内容"]],
    scenario:[["首次适应","展示循序接触和主人操作"],["高频使用","展示真实喂养、清洁、出行或玩耍场景"],["尺寸选择","对比不同体型的适配边界"]],
    content:[["宠物真实使用","连续展示准备、接触、使用和结束后的状态",["宠物与产品首页帧","准备","使用","反应","清洁"],["3秒留存","完播率","点击率","退货率"]],["尺寸适配","用体型、重量和尺寸说明选择方法",["尺寸表","宠物参数","穿戴/使用","活动","边界"],["收藏率","尺寸咨询率","换货率"]],["主人操作","展示安装、清洁和收纳效率",["部件","安装","使用","拆卸","维护"],["完播率","售后问题率"]],["套装选择","说明每个SKU与适用场景",["SKU同框","件数","体型","场景","购买指引"],["SKU转化率","客单价","复购率"]]],
  },
  electronics:{
    label:"电子/数码",sku:[["基础规格款","当前核心容量/功率/接口","验证基础需求"],["容量或功率升级款","只提升可验证参数","验证性能溢价"],["多接口/多设备款","明确每个接口和同时使用限制","验证多设备场景"],["配件套装","当前商品＋真实兼容线材/适配器","验证完整使用"]],
    product:[["参数透明","容量、功率、协议和接口必须来自真实规格"],["兼容性","明确支持和不支持的设备/协议"],["温升与安全","温升、保护和认证须有测试或证书"],["便携结构","验证重量、尺寸、线材和收纳"]],
    packaging:[["参数与认证","包装清楚展示输入输出、协议、容量和真实认证"],["兼容清单","列出典型设备与限制"],["配件清单","明确是否含线材、充电头或转接件"]],
    scenario:[["多设备使用","展示每个接口和实际功率"],["出行便携","展示尺寸、重量和携带"],["兼容测试","用真实设备验证连接和速度"]],
    content:[["真实参数实测","以仪表或设备界面展示容量、功率或速度",["产品首页帧","参数","连接","实测","限制"],["完播率","点击率","质疑评论率","退货率"]],["兼容性验证","逐个展示支持设备和不支持情况",["设备同框","连接","识别","使用","兼容清单"],["收藏率","兼容咨询率","转化率"]],["便携场景","展示尺寸、重量、线材和收纳",["手持尺寸","重量","装包","使用","收纳"],["点击率","转化率"]],["规格选择","对比基础、升级和多接口款",["SKU同框","参数差异","适用设备","价格","购买指引"],["SKU转化率","客单价","退款率"]]],
  },
  generic:{
    label:"通用品类",sku:[["基础验证款","与当前商品定义一致","验证基础需求"],["规格变体款","只改变一个可验证规格","验证规格偏好"],["功能升级款","增加一项可验证结构/功能","验证功能溢价"],["场景组合款","当前商品＋真实相关配件","验证完整场景"]],
    product:[["核心结构","围绕当前形态和功能验证一个清晰差异"],["使用效率","减少步骤、降低误用并清楚展示限制"],["材料与耐用","所有等级、寿命和安全声明必须有证据"],["规格区分","使不同SKU的尺寸、数量和用途可被快速识别"]],
    packaging:[["功能识别","包装正面说明产品是什么、做什么和包含什么"],["本地化说明","目标市场语言展示步骤、规格和注意事项"],["证据边界","不使用未经证明的材质、安全或绝对功效"]],
    scenario:[["核心使用场景","展示问题、操作和结果"],["规格选择","说明每个SKU适用条件"],["维护收纳","展示使用后的处理方式"]],
    content:[["核心问题与结果","展示真实问题、操作和结果",["问题首页帧","产品","操作","结果","限制"],["3秒留存","点击率","转化率"]],["结构功能","近景拆解一个关键结构",["整品","结构","动作","结果","规格"],["完播率","功能理解度"]],["使用步骤","完整展示准备、操作和处理",["准备","步骤","结果","维护","注意事项"],["收藏率","评论问题","售后率"]],["SKU选择","对比不同规格和用途",["SKU同框","规格","场景","价格","购买指引"],["SKU转化率","客单价","退款率"]]],
  },
});

export function detectProductAnalysisFamily(definition={},monitor={}){
  const value=[definition.productType,definition.coreFunction,...list(definition.productForm),...list(definition.usageScenarios),monitor.product?.category,monitor.product?.name].map(text).join(" ").toLowerCase();
  if(/香水|香氛|perfume|fragrance|parfum|eau\s+de/.test(value))return "fragrance";
  if(/服装|女装|男装|运动服|运动套装|上衣|裤|裙|dress|apparel|clothing|leggings?|shirt|jacket|sports?\s*set|activewear/.test(value))return "apparel";
  if(/食品|饮料|零食|粮|猫粮|狗粮|food|beverage|snack|drink/.test(value)&&!/宠物|pet/.test(value))return "food";
  if(/五金|扳手|钻头|套筒|螺丝|工具|hardware|wrench|drill|socket|screwdriver/.test(value))return "tools";
  if(/宠物|猫|狗|pet|kitten|puppy/.test(value))return "pet";
  if(/电子|数码|充电|电源|耳机|electronic|phone|power\s*bank|charger|headphone/.test(value))return "electronics";
  if(/美妆|个护|护肤|美容|洁面|面膜|洗浴|沐浴|beauty|skin|facial|makeup|bath|shower/.test(value))return "beauty";
  if(/家居|厨房|清洁|收纳|拖把|抹布|home|household|kitchen|cleaning|mop/.test(value))return "home";
  return "generic";
}

function roundedPrice(value){
  if(!Number.isFinite(value))return null;
  if(value>=10000)return Math.round(value/100)*100;
  if(value>=100)return Math.round(value);
  return Number(value.toFixed(2));
}

function priceRange(main,low,high){return main?{currency:main.currency,min:roundedPrice(main.median*low),max:roundedPrice(main.median*high)}:"未采集";}

const PRODUCT_STATUS_LABELS=Object.freeze({
  pending_evaluation:"待评估",pending_listing:"待上架",testing:"已上架·测品中",scaling:"已起量·放量中",stable:"稳定运营",paused:"暂停/淘汰",
  draft:"待评估",listed_testing:"已上架·测品中",growing:"已起量·放量中",active:"稳定运营",retired:"暂停/淘汰",eliminated:"暂停/淘汰",
});
const DATA_PERIOD_LABELS=Object.freeze({
  recent7:"近7天",recent30:"近30天",recent90:"近90天",recent180:"近180天",recent365:"近365天",
  today:"今日",daily:"每日",weekly:"每周",monthly:"每月","7d":"近7天","30d":"近30天","90d":"近90天","180d":"近180天","365d":"近365天",
});
const displayStatus=value=>PRODUCT_STATUS_LABELS[text(value).toLowerCase()]||text(value)||"未采集";
const displayPeriod=value=>DATA_PERIOD_LABELS[text(value).toLowerCase()]||text(value)||"未采集";

function stableDetailKey(module,row,detailProductId){
  const product=text(row?.productId||detailProductId)||"unknown-product";
  const id=(...keys)=>keys.map(key=>text(row?.[key])).find(Boolean)||"";
  const key=(kind,value)=>value?`${module}|${product}|${kind}:${value}`:"";
  if(module==="videos"){
    const direct=key("id",id("videoId","itemId","awemeId"))||key("url",id("videoUrl","shareUrl"));
    if(direct)return direct;
    const time=id("publishedAt","createdAt","postedAt","publishTime"),account=id("creatorId","authorId","creator","nickname","author");
    return time&&account?`${module}|${product}|time:${time}|account:${account}|title:${id("title")}`:"";
  }
  if(module==="creators"){
    const direct=key("id",id("creatorId","authorId","userId"))||key("url",id("profileUrl","creatorUrl","authorUrl"));
    if(direct)return direct;
    const account=id("nickname","creator","author","user","account");
    return account?`${module}|${product}|account:${account}|country:${id("country","market")}`:"";
  }
  if(module==="lives"){
    const direct=key("id",id("liveId","liveRoomId","roomId"))||key("url",id("liveUrl","roomUrl"));
    if(direct)return direct;
    const time=id("startedAt","liveAt","publishedAt","createdAt","startTime"),account=id("creatorId","authorId","creator","nickname","author","user","account");
    return time&&account?`${module}|${product}|time:${time}|account:${account}|title:${id("title")}`:"";
  }
  if(module==="reviews"){
    const direct=key("id",id("reviewId","commentId","id"));
    if(direct)return direct;
    const time=id("reviewedAt","createdAt","postedAt","reviewTime"),account=id("userId","authorId","user","nickname","creator","author","account"),content=id("content","comment","text");
    return (time&&(account||content))|| (account&&content)?`${module}|${product}|time:${time}|account:${account}|content:${content}|rating:${id("rating")}`:"";
  }
  return "";
}

function detailRows(monitor,module){
  const details=monitor.research?.details||monitor.details||[];
  const entries=details.flatMap(detail=>{
    const rows=Array.isArray(detail?.[module])?detail[module]:Array.isArray(detail?.moduleStatuses?.[module]?.rows)?detail.moduleStatuses[module].rows:[];
    return rows.map(row=>({row,detailProductId:detail?.productId}));
  });
  const seen=new Set();
  return entries.filter(({row,detailProductId})=>{const key=stableDetailKey(module,row,detailProductId);if(!key)return true;if(seen.has(key))return false;seen.add(key);return true;}).map(entry=>entry.row);
}

function detailedEvidence(monitor={}){
  const videos=detailRows(monitor,"videos"),creators=detailRows(monitor,"creators"),lives=detailRows(monitor,"lives"),reviews=detailRows(monitor,"reviews");
  const topVideos=[...videos].sort((a,b)=>(numberField(b,["sales"])||0)-(numberField(a,["sales"])||0)||(numberField(b,["views"])||0)-(numberField(a,["views"])||0)).slice(0,5).map(row=>({productId:text(row.productId)||"未采集",title:text(row.title)||"未采集",creator:text(row.creator)||"未采集",publishedAt:text(row.publishedAt)||"未采集",views:numberField(row,["views"]),sales:numberField(row,["sales"]),gmv:numberField(row,["gmv"]),likes:numberField(row,["likes"]),comments:numberField(row,["comments"]),shares:numberField(row,["shares"]),videoUrl:text(row.videoUrl)||"未采集"}));
  const topCreators=[...creators].sort((a,b)=>(numberField(b,["sales"])||0)-(numberField(a,["sales"])||0)||(numberField(b,["gmv"])||0)-(numberField(a,["gmv"])||0)).slice(0,5).map(row=>({productId:text(row.productId)||"未采集",creator:text(row.nickname||row.creator)||"未采集",country:normalizeMarket(row.country),followers:numberField(row,["followers"]),sales:numberField(row,["sales"]),gmv:numberField(row,["gmv"]),videos:numberField(row,["videos"]),lives:numberField(row,["lives"]),profileUrl:text(row.profileUrl)||"未采集"}));
  const ratingRows=reviews.map(row=>numberField(row,["rating"])).filter(value=>value!==null),lowRating=reviews.filter(row=>{const rating=numberField(row,["rating"]);return rating!==null&&rating<=3;});
  const sum=(rows,keys)=>{const values=rows.map(row=>numberField(row,keys)).filter(value=>value!==null);return {value:values.length?values.reduce((total,value)=>total+value,0):null,collected:values.length};};
  return {
    videos:{rowCount:videos.length,views:sum(videos,["views"]),sales:sum(videos,["sales"]),gmv:sum(videos,["gmv"]),engagementRows:videos.filter(row=>["likes","comments","shares"].some(key=>numberField(row,[key])!==null)).length,topRows:topVideos},
    creators:{rowCount:creators.length,followers:sum(creators,["followers"]),sales:sum(creators,["sales"]),gmv:sum(creators,["gmv"]),topRows:topCreators},
    lives:{rowCount:lives.length,sales:sum(lives,["sales"]),gmv:sum(lives,["gmv"]),viewerRows:lives.filter(row=>numberField(row,["viewers"])!==null).length},
    reviews:{rowCount:reviews.length,ratingCollectedCount:ratingRows.length,averageRating:ratingRows.length?ratingRows.reduce((total,value)=>total+value,0)/ratingRows.length:null,lowRatingCount:lowRating.length,lowRatingSamples:lowRating.slice(0,5).map(row=>({productId:text(row.productId)||"未采集",rating:numberField(row,["rating"]),content:text(row.content).slice(0,120)||"未采集",reviewedAt:text(row.reviewedAt)||"未采集"}))},
  };
}

export function buildProductSpecificDecisionSupport({monitor={},profile={},marketAnalysis={}}={}){
  const definition=profile.definition||{},family=detectProductAnalysisFamily(definition,monitor),playbook=FAMILY_PLAYBOOKS[family]||FAMILY_PLAYBOOKS.generic,targetMarket=marketAnalysis.targetMarket||normalizeMarket(monitor.market),target=marketAnalysis.targetCore||{},mainPrice=marketAnalysis.priceAnalysis?.targetPrices?.[0]||null,form=first(definition.productForm,definition.productType||"当前商品"),scenario=first(definition.usageScenarios,"使用场景未采集"),problem=first(definition.problemsSolved,definition.coreFunction||"核心需求未采集"),confidence=target.productCount>=5?"中":target.productCount>=3?"中低":"低",detail=detailedEvidence(monitor);
  const multipliers=[[.9,1.05],[1,1.15],[1.15,1.35],[1.2,1.5]];
  const skuRecommendations=playbook.sku.map(([sku,structure,role],index)=>({sku,structure:structure.replace("当前核心结构",form),testPrice:priceRange(mainPrice,...multipliers[index]),role,basis:mainPrice?`以${targetMarket} ${mainPrice.sampleSize} 个同币种A/B售价样本中位数 ${mainPrice.currency} ${decimal(mainPrice.median)} 为测试锚点；不是已验证成交价，也未计成本`:`${targetMarket} A/B同币种售价样本未采集，先保留SKU结构，不生成数值价格`,evidenceLabel:"测试建议",confidence:mainPrice?confidence:"低",productFamily:family}));
  const localize=message=>message.replaceAll("当前商品",definition.productType||"当前商品").replaceAll("目标市场",targetMarket).replaceAll("当前结构",form);
  const competitiveness={productFamily:family,productFamilyLabel:playbook.label,productType:definition.productType||"当前商品",targetMarket,differentiationLevel:(marketAnalysis.structures||[]).length>1?"存在多个结构，可通过单变量测试识别有效差异":"当前结构样本较集中，差异化必须用真实转化和退款验证",evidenceInsufficient:(target.productCount||0)<3,summary:(target.productCount||0)<3?`${targetMarket}只有 ${target.productCount||0} 个A/B样本，以下为${playbook.label}的商品专属测试方向，不代表优势已被市场验证。`:`${targetMarket}有 ${target.productCount} 个A/B样本；建议围绕${playbook.label}的核心购买决策做单变量测试，而不是照搬通用品类话术。`,productSuggestions:playbook.product.map(([direction,suggestion])=>({direction,suggestion:localize(suggestion),evidenceLabel:"测试建议"})),packagingSuggestions:playbook.packaging.map(([direction,suggestion])=>({direction,suggestion:localize(suggestion),evidenceLabel:"测试建议"})),scenarioSuggestions:playbook.scenario.map(([direction,suggestion])=>({direction,suggestion:scenario==="使用场景未采集"?`${localize(suggestion)}；当前档案使用场景未采集，需先确认。`:localize(suggestion).replace("核心运动场景",scenario),evidenceLabel:"测试建议"})),evidenceLabel:(target.productCount||0)<3?"测试建议":"综合判断"};
  const directions=playbook.content.map(([name,coreMessage,shots,validationMetrics])=>({name,coreMessage:localize(coreMessage).replace("核心需求未采集",problem),shots,validationMetrics,evidenceLabel:"测试建议"}));
  const contentDirections={productFamily:family,hasVideoDetail:detail.videos.rowCount>0,videoDetailCount:detail.videos.rowCount,detailEvidence:detail,evidenceBoundary:detail.videos.rowCount?`已取得 ${detail.videos.rowCount} 条逐行视频明细：${detail.videos.views.collected} 条有播放、${detail.videos.sales.collected} 条有销量、${detail.videos.gmv.collected} 条有GMV。可用于筛选高表现样本；没有曝光归因、点击、订单与商品销量时间窗对齐前，不能证明脚本导致商品增长。`:`官方商品表仅提供商品级关联视频数，逐行视频明细未采集，不能判断具体脚本、画面或达人是否有效。`,directions,prohibitedClaims:[...(family==="apparel"?["没有材料或实测支持的速干、防透、塑形等绝对性能"]:[]),...(family==="food"?["没有配料、检测或合规资料支持的健康、营养和治疗功效"]:[]),...(family==="fragrance"?["没有实测支持的固定留香时长或人人适用的香味结论"]:[]),"没有检测报告支持的材质、安全或认证声明","把相关性、单条内容成绩或测试建议表述为已验证因果"],evidenceLabel:"测试建议"};
  const skuNames=skuRecommendations.slice(0,3).map(row=>row.sku),productType=definition.productType||"当前商品",coreFunction=definition.coreFunction||productType;
  const validationPlan={hypotheses:[{name:`${productType}的核心价值是否被${targetMarket}用户理解`,test:[`基础表达：${productType}`,`功能表达：${coreFunction}`],observe:["3秒留存","商品点击率","加购率","支付转化率"],decisionRule:"功能表达在至少两个连续批次的点击、加购或支付指标上稳定改善，才保留为主卖点",evidenceLabel:"测试建议"},{name:"商品专属SKU结构是否成立",test:skuNames,observe:["各SKU转化率","客单价","单笔贡献利润","退款率"],decisionRule:"不能只看销量；贡献利润、转化和退款至少两项改善后才扩大库存",evidenceLabel:"测试建议"},{name:`${scenario==="使用场景未采集"?"核心使用场景":scenario}是否优于通用展示`,test:["通用产品展示",`${scenario}完整场景展示`],observe:["3秒留存","完播率","商品点击率","支付转化率"],decisionRule:"场景素材在相同流量条件下持续优于通用展示，才作为主素材方向",evidenceLabel:"测试建议"}],searchKeywords:unique([productType,...list(definition.productForm),...list(definition.essentialFeatures).slice(0,5),...list(definition.usageScenarios)]).slice(0,10),keywordBoundary:"搜索词只来自当前商品定义；目标市场当地语同义词须确认后使用，不沿用其他商品关键词。"};
  return {family,playbookLabel:playbook.label,skuRecommendations,competitiveness,contentDirections,validationPlan};
}

const paragraph=(label,content)=>({label,content:text(content)||"未采集"});
const table=(title,columns,rows)=>({title,columns,rows});
const displayTableNumber=(column,value)=>{
  if(typeof value!=="number"||!Number.isFinite(value))return value;
  if(/效率|价格|售价|最低|中位|最高|Q25|Q75|GMV|金额/.test(column))return Number(value.toFixed(2));
  if(/商品|店铺|样本|销量|达人|视频|直播|评论|数量/.test(column))return Math.round(value);
  return Number(value.toFixed(2));
};
const displayTables=tables=>(tables||[]).map(value=>({...value,rows:(value.rows||[]).map(row=>Object.fromEntries(Object.entries(row).map(([column,entry])=>[column,displayTableNumber(column,entry)])))}));

function buildDetailedProductAnalysisResultLegacy({monitor={},profile={},marketAnalysis={},classifications=[],candidates=[],dataGaps=[]}={}){
  if(!marketAnalysis)return null;
  const definition=profile.definition||{},target=marketAnalysis.targetCore||{},cleaning=marketAnalysis.cleaning||{},cross=marketAnalysis.crossMarket||{},price=marketAnalysis.priceAnalysis||{},judgment=marketAnalysis.judgment||{},support={family:marketAnalysis.productFamily||detectProductAnalysisFamily(definition,monitor),playbookLabel:marketAnalysis.productFamilyLabel||"商品专属",skuRecommendations:marketAnalysis.skuRecommendations||[],competitiveness:marketAnalysis.competitiveness||{},contentDirections:marketAnalysis.contentDirections||{},validationPlan:marketAnalysis.validationPlan||{}},details=support.contentDirections.detailEvidence||detailedEvidence(monitor),targetMarket=marketAnalysis.targetMarket||normalizeMarket(monitor.market),productType=definition.productType||text(monitor.product?.name)||"当前商品",form=first(definition.productForm,"未采集"),scenario=first(definition.usageScenarios,"未采集"),status=displayStatus(definition.productStatus||monitor.productStatus),period=displayPeriod(definition.dataPeriod||monitor.scanPeriod),currentPrice=text(definition.currentPrice||definition.plannedPrice)||"未采集",classRows=["A","B","C","D","E"].map(label=>({分类:label,全球官方表:cleaning.classCounts?.[label]??"未采集",目标市场:cleaning.targetClassCounts?.[label]??"未采集",判定标准:cleaning.classificationPolicy?.[label]||"未采集"})),strong=cross.strongestReferenceMarket||null,targetPrice=price.targetPrices?.[0]||null,referencePrice=price.referencePrices?.[0]||null;
  const targetFacts=[paragraph("数据事实",`${targetMarket}正式核心盘包含 ${target.productCount??"未采集"} 个A/B商品、${target.shopCount??"未采集"} 家去重店铺；样本周期销量 ${integer(target.periodSales)}，累计销量 ${integer(target.cumulativeSales)}。`),paragraph("数据事实",`有销量商品 ${target.activeProductCount??"未采集"} 个，活跃商品率 ${percent(target.activeProductRate)}；单商品效率 ${decimal(target.productEfficiency)}，单店效率 ${decimal(target.shopEfficiency)}。`),paragraph("数据事实",`TOP1商品贡献 ${percent(target.top1ProductConcentration)}，TOP3商品贡献 ${percent(target.top3ProductConcentration)}，TOP1店铺贡献 ${percent(target.top1ShopConcentration)}。`),paragraph("数据事实",`商品级关联达人 ${integer(target.relatedCreators)}、关联视频 ${integer(target.relatedVideos)}、关联直播 ${integer(target.relatedLives)}；仅统计官方表实际返回字段。`)];
  const sections=[
    {id:"product-recognition",number:1,title:"本次商品识别",summary:`本轮分析对象为“${productType}”，目标市场为${targetMarket}；所有商品定义只来自当前建档、当前原图绑定证据与本批官方XLSX。`,paragraphs:[paragraph("数据事实",`分析对象：${productType}。产品结构：${form}。核心功能：${definition.coreFunction||"未采集"}。主要场景：${scenario}。目标用户：${list(definition.targetUsers).join("、")||"未采集"}。`),paragraph("数据事实",`目标市场：${targetMarket}；当前/计划售价：${currentPrice}${definition.currency?` ${definition.currency}`:""}；商品状态：${status}；数据周期：${period}。`),paragraph(definition.imageEvidence?.semanticVerified?"数据事实":"证据限制",definition.imageEvidence?.semanticVerified?"当前商品定义已绑定本次原图指纹的结构化识别。":definition.imageEvidence?.searchBoundVerified?"当前原图已绑定官方识图导出，但没有经复核的像素语义；图片只支持识图候选归属，未采集的材质、功效和结构不得从图片臆造。":"当前原图语义未采集，商品定义只使用可验证建档字段。")],tables:[table("产品定义",["字段","结果"],[{字段:"产品形态",结果:form},{字段:"规格/容量/尺寸",结果:list(definition.specifications).join("、")||"未采集"},{字段:"材质/成分/技术",结果:list(definition.materials).join("、")||"未采集"},{字段:"解决问题",结果:list(definition.problemsSolved).join("、")||"未采集"},{字段:"替代品",结果:list(definition.substitutes).join("、")||"未采集"},{字段:"易误匹配词",结果:list(definition.misleadingKeywords).join("、")||"未采集"}])]},
    {id:"conclusion-first",number:2,title:"结论先行",summary:`${target.validation?.label||"证据不足"}。${judgment.worthDoing||"尚不能形成进入判断"}`,paragraphs:[paragraph(target.validation?.evidenceLabel||"数据事实",`${target.validation?.summary||"目标市场核心样本未采集"}`),paragraph("数据事实",`${targetMarket}A/B样本周期销量 ${integer(target.periodSales)}，TOP1商品贡献 ${percent(target.top1ProductConcentration)}；${strong?`${strong.market}为本批销量最高的非目标参考市场，A/B商品 ${strong.productCount} 个、店铺 ${strong.shopCount} 家、周期销量 ${integer(strong.periodSales)}。`:"本批没有可用的非目标参考市场。"}`),...(judgment.opportunities||[]).map(value=>paragraph("综合判断",`机会：${value}`)),...(judgment.risks||[]).map(value=>paragraph("综合判断",`风险：${value}`)),paragraph("最终判断",`${judgment.worthDoing||"证据不足"}。在成本、合规和目标市场真实转化未验证前，不把官方搜索样本直接等同于可盈利机会。`)],tables:[]},
    {id:"data-cleaning",number:3,title:"数据清洗",summary:`本批官方XLSX共 ${marketAnalysis.sample?.rawCount??candidates.length} 行，去重后 ${marketAnalysis.sample?.deduplicatedCount??candidates.length} 个；A+B共 ${marketAnalysis.sample?.coreCount??"未采集"} 个进入正式分析，C/D/E只作非核心参考。`,paragraphs:[paragraph("数据事实",cleaning.coreRule),paragraph("数据事实",`${targetMarket}分类结果：A ${cleaning.targetClassCounts?.A??"未采集"}、B ${cleaning.targetClassCounts?.B??"未采集"}、C ${cleaning.targetClassCounts?.C??"未采集"}、D ${cleaning.targetClassCounts?.D??"未采集"}、E ${cleaning.targetClassCounts?.E??"未采集"}。`),...(cleaning.excludedTopSellers||[]).slice(0,5).map(row=>paragraph("清洗影响",`“${row.title}”样本周期销量 ${integer(row.periodSales)}，归为${row.classification}类：${row.reason}；不用于证明${productType}需求。`))],tables:[table("A–E清洗结果",["分类","全球官方表","目标市场","判定标准"],classRows)]},
    {id:"core-market",number:4,title:`${targetMarket}核心市场`,summary:`${target.validation?.summary||"目标市场A/B样本未采集"}`,paragraphs:[...targetFacts,paragraph("综合判断",(target.productCount||0)<=1?`只有 ${target.productCount||0} 个核心样本时，活跃率和集中度没有市场代表性；不能据此证明${targetMarket}需求强。`:(target.top1ProductConcentration??0)>=.7?`销量较集中，当前更像头部单点驱动而非均匀的多店需求；进入测试时必须验证去除TOP1后的剩余成交。`:`销量未高度集中于单一商品，存在一定多点成交；仍需结合利润和连续周期验证。`)],tables:[table("核心盘指标",["指标","结果"],[{指标:"A/B核心商品",结果:target.productCount??"未采集"},{指标:"去重店铺",结果:target.shopCount??"未采集"},{指标:"样本周期销量",结果:integer(target.periodSales)},{指标:"累计销量",结果:integer(target.cumulativeSales)},{指标:"活跃商品率",结果:percent(target.activeProductRate)},{指标:"TOP1商品贡献率",结果:percent(target.top1ProductConcentration)},{指标:"TOP3商品贡献率",结果:percent(target.top3ProductConcentration)},{指标:"关联达人/视频/直播",结果:`${integer(target.relatedCreators)} / ${integer(target.relatedVideos)} / ${integer(target.relatedLives)}`}])]},
    {id:"product-structure",number:5,title:"产品结构分析",summary:(marketAnalysis.structures||[]).length?`A/B正式样本拆分为 ${(marketAnalysis.structures||[]).length} 种官方类目结构；目标市场销量领先结构为“${marketAnalysis.structures[0]?.structure||"未采集"}”。`:"A/B产品结构未采集。",paragraphs:(marketAnalysis.structures||[]).slice(0,6).map(row=>paragraph("数据事实",`${row.structure}：${row.relationship}，${row.productCount} 个商品、${row.shopCount} 家店；${targetMarket} ${row.targetProductCount} 个、样本周期销量 ${integer(row.targetPeriodSales)}；参考市场 ${row.referenceProductCount} 个、销量 ${integer(row.referencePeriodSales)}。`)).concat(paragraph("综合判断",(marketAnalysis.structures||[]).length>1?"存在多种可比较结构，后续SKU测试应一次只改变一个结构变量，不能把类目差异直接解释为产品优势。":"当前正式样本结构较集中；只能说明供给集中在同一类目结构，不能证明照搬该结构即可转化。")),tables:[table("A/B结构表现",["产品结构","关系","商品","店铺",`${targetMarket}商品`,`${targetMarket}销量`],(marketAnalysis.structures||[]).slice(0,10).map(row=>({产品结构:row.structure,关系:row.relationship,商品:row.productCount,店铺:row.shopCount,[`${targetMarket}商品`]:row.targetProductCount,[`${targetMarket}销量`]:row.targetPeriodSales??"未采集"})))]},
    {id:"cross-market",number:6,title:"跨国市场比较",summary:strong?`${strong.market}是本批A/B样本中最强的非目标参考市场；它只能验证结构和内容供给，不能把当地价格或销量直接迁移到${targetMarket}。`:`本批没有可用的非目标A/B参考市场。`,paragraphs:[...(cross.formalMarkets||[]).slice(0,8).map(row=>paragraph("数据事实",`${row.market}：A/B商品 ${row.productCount} 个、店铺 ${row.shopCount} 家、样本周期销量 ${integer(row.periodSales)}、累计销量 ${integer(row.cumulativeSales)}、单商品效率 ${decimal(row.productEfficiency)}、TOP1贡献 ${percent(row.top1ProductConcentration)}。`)),paragraph("综合判断",strong&&target.productCount?`${strong.market}与${targetMarket}均有A/B样本；前者可作为结构和内容参考，但市场规模、竞争和用户支付不能跨国直接等同。`:"目标市场或参考市场缺少A/B样本，跨国迁移判断证据不足。"),paragraph("证据限制",cross.rule||"不同币种不直接汇总或比较金额。")],tables:[table("国家/地区比较",["市场","A/B商品","店铺","周期销量","累计销量","商品效率","TOP1贡献"],(cross.formalMarkets||[]).slice(0,12).map(row=>({市场:row.market,"A/B商品":row.productCount,店铺:row.shopCount,周期销量:row.periodSales??"未采集",累计销量:row.cumulativeSales??"未采集",商品效率:row.productEfficiency??"未采集",TOP1贡献:percent(row.top1ProductConcentration)})))]},
    {id:"price",number:7,title:"价格分析",summary:targetPrice?`${targetMarket}有 ${targetPrice.sampleSize} 个同币种A/B售价样本，中位数为 ${targetPrice.currency} ${decimal(targetPrice.median)}；该分布是官方搜索售价，不是实际成交价或可盈利价格。`:`${targetMarket}A/B售价未采集，不能生成当地数值价格带。`,paragraphs:[paragraph("数据事实",targetPrice?`${targetMarket} ${targetPrice.currency} 售价样本：最低 ${decimal(targetPrice.min)}、Q25 ${decimal(targetPrice.q25)}、中位 ${decimal(targetPrice.median)}、Q75 ${decimal(targetPrice.q75)}、最高 ${decimal(targetPrice.max)}，样本量 ${targetPrice.sampleSize}。`:`${targetMarket}没有可用的A/B同币种售价样本。`),paragraph("数据事实",referencePrice?`参考市场${price.referenceMarket} ${referencePrice.currency}：最低 ${decimal(referencePrice.min)}、中位 ${decimal(referencePrice.median)}、最高 ${decimal(referencePrice.max)}，样本量 ${referencePrice.sampleSize}。`:`参考市场价格未采集。`),paragraph("综合判断",targetPrice&&targetPrice.sampleSize>=3?`当前可以把 ${targetPrice.currency} ${decimal(targetPrice.q25)}–${decimal(targetPrice.q75)} 作为样本中部区间设计测试，不得称为消费者标准接受价。`:`目标市场价格样本少于3个，任何数值只能作为单点案例。`),paragraph("证据限制",price.archivePriceComparison?.reason||"档案当前/计划售价未采集，不能判断其在目标市场价格分布中的位置。")],tables:[table("官方售价分布",["市场","币种","样本","最低","Q25","中位","Q75","最高"],[...(price.targetPrices||[]).map(row=>({市场:targetMarket,币种:row.currency,样本:row.sampleSize,最低:row.min,Q25:row.q25,中位:row.median,Q75:row.q75,最高:row.max})),...(price.referencePrices||[]).map(row=>({市场:price.referenceMarket,币种:row.currency,样本:row.sampleSize,最低:row.min,Q25:row.q25,中位:row.median,Q75:row.q75,最高:row.max}))])]},
    {id:"sku",number:8,title:"建议SKU与测试价格",summary:`以下为${support.playbookLabel}商品专属的SKU测试矩阵；数值只以${targetMarket}同币种A/B售价样本为锚点，未包含成本、履约、佣金、退款和广告。`,paragraphs:(support.skuRecommendations||[]).map(row=>paragraph("测试建议",`${row.sku}：${row.structure}；${typeof row.testPrice==="object"?`${row.testPrice.currency} ${decimal(row.testPrice.min)}–${decimal(row.testPrice.max)}`:row.testPrice||"未采集"}；作用为${row.role}。依据：${row.basis}，置信度${row.confidence}。`)).concat(paragraph("证据限制","测试价格不是已确认售价；只有补齐采购、包装、物流、平台、佣金、广告、优惠、税费和退款损耗后，才能判断是否可盈利。")),tables:[table("SKU测试矩阵",["SKU","结构","测试价格","经营作用","置信度"],(support.skuRecommendations||[]).map(row=>({SKU:row.sku,结构:row.structure,测试价格:typeof row.testPrice==="object"?`${row.testPrice.currency} ${decimal(row.testPrice.min)}–${decimal(row.testPrice.max)}`:row.testPrice||"未采集",经营作用:row.role,置信度:row.confidence}))) ]},
    {id:"competitiveness",number:9,title:"产品竞争力设计",summary:support.competitiveness?.summary||"竞争力建议未生成。",paragraphs:[...(support.competitiveness?.productSuggestions||[]).map(row=>paragraph("产品层面",`${row.direction}：${row.suggestion}`)),...(support.competitiveness?.packagingSuggestions||[]).map(row=>paragraph("包装层面",`${row.direction}：${row.suggestion}`)),...(support.competitiveness?.scenarioSuggestions||[]).map(row=>paragraph("场景层面",`${row.direction}：${row.suggestion}`)),paragraph("综合判断",support.competitiveness?.differentiationLevel||"差异化证据未采集")],tables:[]},
    {id:"content",number:10,title:"内容方向",summary:support.contentDirections?.evidenceBoundary||"内容明细未采集。",paragraphs:[paragraph("数据事实",`逐行视频 ${details.videos.rowCount} 条（播放字段 ${details.videos.views.collected} 条、销量字段 ${details.videos.sales.collected} 条、GMV字段 ${details.videos.gmv.collected} 条）；逐行达人 ${details.creators.rowCount} 条；直播 ${details.lives.rowCount} 条；评论 ${details.reviews.rowCount} 条。`),...(details.videos.topRows||[]).slice(0,3).map(row=>paragraph("数据事实",`高表现视频样本：“${row.title}”，达人 ${row.creator}，播放 ${integer(row.views)}、销量 ${integer(row.sales)}、GMV ${decimal(row.gmv)}、点赞/评论/分享 ${integer(row.likes)}/${integer(row.comments)}/${integer(row.shares)}。`)),...(details.creators.topRows||[]).slice(0,3).map(row=>paragraph("数据事实",`达人样本：${row.creator}（${row.country}），粉丝 ${integer(row.followers)}、带货销量 ${integer(row.sales)}、GMV ${decimal(row.gmv)}、视频 ${integer(row.videos)}、直播 ${integer(row.lives)}。`)),paragraph("数据事实",details.reviews.rowCount?`已采集 ${details.reviews.rowCount} 条评论，${details.reviews.ratingCollectedCount} 条有评分，平均 ${details.reviews.averageRating===null?"未采集":details.reviews.averageRating.toFixed(2)} 分，低于或等于3分 ${details.reviews.lowRatingCount} 条。`:`逐行评论未采集，不能形成真实差评结论。`),...(support.contentDirections?.directions||[]).map(row=>paragraph("测试建议",`${row.name}：${row.coreMessage}；镜头顺序：${(row.shots||[]).join(" → ")}；验证指标：${(row.validationMetrics||[]).join("、")}。`)),paragraph("证据限制",`禁止宣称：${(support.contentDirections?.prohibitedClaims||[]).join("；")||"未采集"}。单条视频成绩不能证明脚本导致商品增长。`)],tables:[table("高表现逐行视频样本",["标题","达人","发布时间","播放","销量","GMV","链接"],(details.videos.topRows||[]).map(row=>({标题:row.title,达人:row.creator,发布时间:row.publishedAt,播放:row.views??"未采集",销量:row.sales??"未采集",GMV:row.gmv??"未采集",链接:row.videoUrl})))]},
    {id:"worth-doing",number:11,title:"是否值得做",summary:judgment.worthDoing||"证据不足",paragraphs:[...(judgment.opportunities||[]).map(value=>paragraph("值得继续验证",value)),...(judgment.risks||[]).map(value=>paragraph("不适合重仓",value)),paragraph("最终判断",`${judgment.worthDoing||"证据不足"}。${target.validation?.summary||"目标市场验证未采集"}`),paragraph("退出条件","如果目标市场测试不能形成可重复支付、成本模型为负、合规或供应链关键字段无法补齐，应停止扩大库存；不能用参考市场头部商品替代本地验证。")],tables:[]},
    {id:"validation",number:12,title:"本轮最重要的验证假设",summary:`围绕${productType}在${targetMarket}的价值表达、SKU结构和场景内容进行小规模验证；所有判断以真实转化、贡献利润和退款为准。`,paragraphs:(support.validationPlan?.hypotheses||[]).flatMap((row,index)=>[paragraph("测试建议",`假设${index+1}｜${row.name}`),paragraph("测试设计",(row.test||[]).join("；")),paragraph("观察指标",(row.observe||[]).join("、")),paragraph("判断规则",row.decisionRule)]),tables:[]},
    {id:"gaps",number:13,title:"当前缺失的数据与下一步",summary:dataGaps.length?`当前有 ${dataGaps.length} 项明确数据缺口；P0优先补齐后才能形成正式Go/No-Go。`:"当前规则未识别到新增数据缺口。",paragraphs:[...(dataGaps||[]).map(row=>paragraph(row.priority||"数据缺口",`${row.field}：${row.status||"未采集"}。影响：${row.impact}。补充方式：${row.method}；频率：${row.frequency}。`)),paragraph("下一步",`下一轮搜索词仅使用当前商品定义：${(support.validationPlan?.searchKeywords||[]).join("、")||"未生成"}。${support.validationPlan?.keywordBoundary||"不沿用其他商品关键词。"}`),paragraph("数据规则","缺失字段统一显示“未采集”；不同币种不直接汇总金额；没有相邻可比较快照时不输出趋势；重新生成分析复用当前已归档XLSX，不触发新的官方导出。")],tables:[table("数据缺口",["优先级","缺失数据","当前状态","影响","补充方式","频率"],(dataGaps||[]).map(row=>({优先级:row.priority,缺失数据:row.field,当前状态:row.status||"未采集",影响:row.impact,补充方式:row.method,频率:row.frequency})))]},
  ];
  const resultSections=sections.map(section=>{
    const rows=section.paragraphs||[];
    const isLimit=row=>/限制|缺口|未采集/.test(row.label);
    const isAction=row=>/建议|设计|观察|判断规则|下一步|退出/.test(row.label);
    const isJudgment=row=>/判断|机会|风险|清洗影响|重仓|验证/.test(row.label)&&!isAction(row);
    return {
      ...section,
      tables:displayTables(section.tables),
      facts:rows.filter(row=>!isLimit(row)&&!isAction(row)&&!isJudgment(row)).map(row=>({label:row.label,text:row.content})),
      judgments:rows.filter(isJudgment).map(row=>({label:row.label,text:row.content})),
      actions:rows.filter(isAction).map(row=>({label:row.label,text:row.content})),
      evidenceLimit:rows.filter(isLimit).map(row=>row.content).join("；")||"本节只使用当前建档、当前商品图片证据和已归档官方XLSX；缺失字段显示“未采集”。",
    };
  });
  return {resultVersion:"product-analysis-detailed-result.v2",mode:"final_analysis_result",generatedAt:new Date().toISOString(),productFamily:support.family,productFamilyLabel:support.playbookLabel,productType,targetMarket,sourcePolicy:"current_product_archive_and_image_evidence_plus_existing_verified_official_xlsx",reusePolicy:"same archived XLSX inputs rebuild analysis without export",sections:resultSections,sectionMap:Object.fromEntries(resultSections.map(section=>[section.id,section]))};
}

function coreMonitoredProductIds(monitor={},classifications=[]){
  const byId=new Map((classifications||[]).map(row=>[text(row?.productId||row?.id),row]));
  return unique((monitor.monitoredProductIds||[]).map(text).filter(id=>{
    const classification=byId.get(id);
    return classification&&(classification.includedInCore===true||["A","B"].includes(text(classification.classification).toUpperCase()));
  }));
}

function insightParagraphs(findings=[]){
  const rows=[];
  for(const finding of findings||[]){
    if(text(finding?.fact))rows.push(paragraph("数据事实",finding.fact));
    if(text(finding?.interpretation))rows.push(paragraph("综合判断",`${finding.interpretation}${finding.confidence?`（证据置信度：${finding.confidence}）`:""}`));
    if(finding?.status&&!["calculated","none_detected"].includes(finding.status))rows.push(paragraph("反证/限制",`当前证据状态为“${finding.status}”，本项不能形成确定结论。`));
    if(text(finding?.action))rows.push(paragraph("行动建议",finding.action));
  }
  return rows;
}

function dedupeParagraphs(rows=[]){
  const seen=new Set();
  return rows.filter(row=>{
    const key=`${text(row?.label)}|${text(row?.content)}`;
    if(!text(row?.content)||seen.has(key))return false;
    seen.add(key);
    return true;
  });
}

function correlationDescription(label,value={}){
  const coefficient=numberOrNull(value?.coefficient),sampleSize=numberOrNull(value?.sampleSize);
  if(coefficient===null)return `${label}不可判断${sampleSize!==null?`（可对齐样本 ${integer(sampleSize)} 个）`:""}`;
  const strength=Math.abs(coefficient)>=.6?"较强":Math.abs(coefficient)>=.3?"中等":"较弱";
  const direction=coefficient>0?"同向":coefficient<0?"反向":"无方向";
  return `${label}呈${strength}${direction}关系（r=${coefficient.toFixed(2)}，n=${integer(sampleSize)}）`;
}

function contentEvidenceParagraphs(report={}){
  const byId=new Map((report.findings||[]).map(row=>[row.id,row]));
  const coverage=report.coverage||{},rows=[];
  const video=byId.get("video-performance"),videoMetrics=video?.metrics||{},videoRows=coverage.videos?.rows??0;
  if(videoRows){
    rows.push(paragraph("数据事实",`在已监控A/B商品范围内，纳入 ${integer(videoRows)} 条去重视频明细；播放/销量/GMV字段分别覆盖 ${integer(coverage.videos?.views?.available)}/${integer(coverage.videos?.sales?.available)}/${integer(coverage.videos?.gmv?.available)} 条。`));
    if(videoMetrics.views||videoMetrics.sales)rows.push(paragraph("数据事实",`视频播放中位数 ${integer(videoMetrics.views?.median)}、最高 ${integer(videoMetrics.views?.max)}；视频带货销量中位数 ${decimal(videoMetrics.sales?.median)}、最高 ${decimal(videoMetrics.sales?.max)}。`));
    if(videoMetrics.top1ViewConcentration!==null||videoMetrics.top1SalesConcentration!==null){
      const concentration=Math.max(numberOrNull(videoMetrics.top1ViewConcentration)||0,numberOrNull(videoMetrics.top1SalesConcentration)||0);
      rows.push(paragraph("综合判断",`单条视频占当前明细播放/销量的比例为 ${percent(videoMetrics.top1ViewConcentration)} / ${percent(videoMetrics.top1SalesConcentration)}；${concentration>=.7?"内容成绩高度集中，不能用头部视频代表普遍素材效率。":concentration>=.5?"内容成绩有明显头部效应，需同时验证非头部素材。":"当前明细未显示单条视频绝对主导，但仍不能据此证明内容可复制。"}`));
    }
  }else rows.push(paragraph("反证/限制","已监控A/B商品没有可对齐的逐行视频明细，无法判断视频集中度、效率或具体脚本表现；商品表中的关联视频总数不能替代逐行分析。"));

  const efficiency=byId.get("video-efficiency")?.metrics||{};
  if(numberOrNull(efficiency.sampleSize)>0){
    rows.push(paragraph("数据事实",`${integer(efficiency.sampleSize)} 条视频同时具备有效播放与销量，千次播放销量中位数 ${decimal(efficiency.salesPerThousandViews?.median)}，区间 ${decimal(efficiency.salesPerThousandViews?.min)}–${decimal(efficiency.salesPerThousandViews?.max)}。`));
    rows.push(paragraph("综合判断",`${correlationDescription("视频播放与带货销量",efficiency.viewsSalesCorrelation)}；这是同批次相关线索，未对齐发布时间、流量来源与商品销量窗口前不能解释为视频带来销量。`));
  }else rows.push(paragraph("反证/限制","没有同时具备播放与销量的逐行视频，不能计算素材效率。"));

  const creator=byId.get("creator-concentration")?.metrics||{},creatorRows=coverage.creators?.rows??0;
  if(creatorRows){
    rows.push(paragraph("数据事实",`纳入 ${integer(creatorRows)} 条去重达人明细；粉丝/销量/GMV字段分别覆盖 ${integer(coverage.creators?.followers?.available)}/${integer(coverage.creators?.sales?.available)}/${integer(coverage.creators?.gmv?.available)} 条。`));
    if(creator.top1SalesConcentration!==null||creator.top1GmvConcentration!==null){
      const concentration=Math.max(numberOrNull(creator.top1SalesConcentration)||0,numberOrNull(creator.top1GmvConcentration)||0);
      rows.push(paragraph("综合判断",`TOP1达人占当前明细销量/GMV的 ${percent(creator.top1SalesConcentration)} / ${percent(creator.top1GmvConcentration)}；${concentration>=.7?"达人带货高度集中，复制方案不能只依赖单一账号。":concentration>=.5?"达人表现存在头部集中，需要用腰尾部达人验证可扩散性。":"当前明细的达人贡献相对分散，但仍需相邻周期确认稳定性。"}`));
    }else rows.push(paragraph("反证/限制","达人销量与GMV字段不足，不能判断达人集中度。"));
  }else rows.push(paragraph("反证/限制","已监控A/B商品没有可对齐的逐行达人明细，不能构建达人画像或判断贡献集中度。"));

  const followers=byId.get("creator-followers-association")?.metrics||{};
  rows.push(paragraph(numberOrNull(followers.followersVsSales?.coefficient)!==null||numberOrNull(followers.followersVsGmv?.coefficient)!==null?"综合判断":"反证/限制",`${correlationDescription("粉丝量与达人销量",followers.followersVsSales)}；${correlationDescription("粉丝量与达人GMV",followers.followersVsGmv)}。该横截面关系不能证明粉丝量会带来销售。`));

  const live=byId.get("live-performance")?.metrics||{},liveRows=coverage.lives?.rows??0;
  if(liveRows&&(live.salesTotal!==null||live.gmvTotal!==null||live.viewers))rows.push(paragraph("数据事实",`纳入 ${integer(liveRows)} 条去重直播明细；已返回直播销量合计 ${decimal(live.salesTotal)}、GMV合计 ${decimal(live.gmvTotal)}、观看中位数 ${integer(live.viewers?.median)}。`),paragraph("综合判断",`直播销量/GMV的TOP1集中度为 ${percent(live.top1SalesConcentration)} / ${percent(live.top1GmvConcentration)}；明细与商品表周期未确认一致，因此不计算直播对商品总销量或GMV的贡献率。`));
  else rows.push(paragraph("反证/限制","直播逐行明细或其销量、GMV、观看字段未采集，不能判断直播贡献。"));

  const review=byId.get("review-ratings")?.metrics||{},reviewRows=coverage.reviews?.rows??0;
  if(numberOrNull(review.sampleSize)>0)rows.push(paragraph("数据事实",`纳入 ${integer(reviewRows)} 条去重评论，其中 ${integer(review.sampleSize)} 条有有效评分；平均 ${decimal(review.averageRating)} 分，≤3分 ${integer(review.lowRatingCount)} 条（${percent(review.lowRatingShare)}）。`));
  else rows.push(paragraph("反证/限制",reviewRows?"评论评分字段未采集，不能判断好评或差评结构。":"已监控A/B商品没有可对齐的逐行评论明细，不能形成评论结论。"));
  if((report.reviewThemes||[]).length)rows.push(paragraph("综合判断",`真实评论文本中可复核的高频主题包括：${report.reviewThemes.slice(0,5).map(item=>`${item.theme} ${integer(item.reviewCount)} 条`).join("；")}。这些是关键词命中，不替代完整语义复核。`));

  const alignment=byId.get("product-content-alignment")?.metrics||{},correlations=alignment.correlations||{};
  const aligned=Object.entries(correlations).map(([key,value])=>correlationDescription(({videos:"视频数",creators:"达人数",lives:"直播数",reviews:"评论数"})[key]||key,value));
  if(aligned.length)rows.push(paragraph("综合判断",`按productId对齐商品周期销量后：${aligned.join("；")}。只可用于定位“内容覆盖与销量是否同步”，不能用于判断因果或时间先后。`));
  else rows.push(paragraph("反证/限制","商品ID、商品销量或逐行内容明细不足，内容覆盖与商品销量关系不可判断。"));

  if((report.videoArchetypes||[]).length)rows.push(paragraph("数据事实",`视频标题中可验证的内容结构：${report.videoArchetypes.slice(0,5).map(item=>`${item.name} ${integer(item.videoCount)} 条`).join("；")}；仅代表标题命中，不代表该结构效果更好。`));
  if((report.creatorSegments||[]).length)rows.push(paragraph("数据事实",`达人粉丝分层：${report.creatorSegments.map(item=>`${item.segment} ${integer(item.creatorCount)} 人、带货销量 ${decimal(item.salesTotal)}`).join("；")}。`));
  return dedupeParagraphs(rows);
}

function decisionParagraphs(decision={},includeActions=true){
  return dedupeParagraphs([
    paragraph("数据事实",decision.rationale||"A/B正式样本不足，无法形成市场强弱判断。"),
    paragraph("最终判断",`${decision.verdict||"证据不足，暂不进入规模化决策"}${decision.confidence?`（置信度：${decision.confidence}）`:""}`),
    ...(decision.counterEvidence||[]).map(value=>paragraph("反证/限制",value)),
    ...(includeActions?(decision.actions||[]).map(value=>paragraph("行动建议",`${value.priority||"待定"}｜${value.action}${value.trigger?`；触发条件：${value.trigger}`:""}`)):[]),
    ...(includeActions&&decision.stopConditions?.length?[paragraph("退出条件",decision.stopConditions.join("；"))]:[]),
  ]);
}

function finalizeAnalysisSection(section={}){
  const rows=dedupeParagraphs(section.paragraphs||[]),isLimit=row=>/限制|缺口|未采集|反证/.test(row.label),isAction=row=>/建议|设计|观察|判断规则|下一步|退出|测试方案/.test(row.label),isJudgment=row=>/判断|机会|风险|清洗影响|重仓|验证/.test(row.label)&&!isAction(row)&&!isLimit(row);
  return {...section,paragraphs:rows,tables:displayTables(section.tables),facts:rows.filter(row=>!isLimit(row)&&!isAction(row)&&!isJudgment(row)).map(row=>({label:row.label,text:row.content})),judgments:rows.filter(isJudgment).map(row=>({label:row.label,text:row.content})),actions:rows.filter(isAction).map(row=>({label:row.label,text:row.content})),evidenceLimit:rows.filter(isLimit).map(row=>row.content).join("；")||"本节只使用当前建档、当前商品图片证据、已归档官方XLSX和可对齐逐行明细；相关关系不等于因果。"};
}

export function buildDetailedProductAnalysisResult({monitor={},profile={},marketAnalysis={},classifications=[],candidates=[],dataGaps=[]}={}){
  if(!marketAnalysis)return null;
  const legacy=buildDetailedProductAnalysisResultLegacy({monitor,profile,marketAnalysis,classifications,candidates,dataGaps}),base=legacy.sectionMap||{};
  const analysisInsights=buildProductAnalysisInsights({monitor,profile,marketAnalysis,classifications,candidates});
  const monitoredIds=(monitor.monitoredProductIds||[]).map(text).filter(Boolean),targetProductIds=coreMonitoredProductIds(monitor,classifications),noCoreScope=!targetProductIds.length;
  const rawContent=buildContentEvidenceAnalysis({monitor,productFamily:legacy.productFamily,targetProductIds:noCoreScope?["__NO_MONITORED_AB_PRODUCT__"]:targetProductIds});
  const contentEvidenceAnalysis={...rawContent,targetProductIds,scopeStatus:noCoreScope?"no_monitored_ab_product":"monitored_ab_products",limitations:[...(rawContent.limitations||[]),...(noCoreScope?[monitoredIds.length?"当前已监控商品均未被本批分类为A/B，逐行内容不进入正式分析。":"当前没有已监控的A/B商品，逐行内容不进入正式分析。"]:[])]};
  const decision=analysisInsights.overallDecision||{verdict:"证据不足，暂不进入规模化决策",confidence:"低",rationale:"分析引擎没有形成可审计的A/B样本结论。",counterEvidence:["跨字段分析结果未生成。"],actions:[],stopConditions:[]};
  const insight=key=>insightParagraphs(analysisInsights.sectionInsights?.[key]||[]),target=marketAnalysis.targetCore||{};
  const playbookTests=rows=>(rows||[]).filter(row=>!/证据限制/.test(row.label)).map(row=>paragraph("测试方案（待验证）",row.content));
  const section=(id,{summary,paragraphs,tables}={})=>finalizeAnalysisSection({...base[id],...(summary!==undefined?{summary}:{}),...(paragraphs!==undefined?{paragraphs}:{}),...(tables!==undefined?{tables}:{} )});
  const contentRows=contentEvidenceParagraphs(contentEvidenceAnalysis),videoExamples=contentEvidenceAnalysis.findings?.find(row=>row.id==="video-efficiency")?.metrics?.examples||[];
  const sections=[
    section("product-recognition"),
    section("conclusion-first",{summary:decision.verdict,paragraphs:decisionParagraphs(decision,true)}),
    section("data-cleaning",{summary:analysisInsights.sectionInsights?.dataCleaning?.[0]?.interpretation||"A/B正式样本用于结论，排除样本只保留为清洗证据。",paragraphs:[...insight("dataCleaning"),...(base["data-cleaning"]?.paragraphs||[]).filter(row=>row.label==="清洗影响")]}),
    section("core-market",{summary:analysisInsights.sectionInsights?.coreMarket?.[0]?.interpretation||"目标市场核心盘证据不足。",paragraphs:[...insight("coreMarket"),paragraph("数据事实",`商品表返回的A/B商品级关联达人/视频/直播合计为 ${integer(target.relatedCreators)} / ${integer(target.relatedVideos)} / ${integer(target.relatedLives)}；这三个汇总数不替代逐行内容分析。`)]}),
    section("product-structure",{summary:analysisInsights.sectionInsights?.productStructure?.[0]?.interpretation||"产品结构之间缺少足够可比样本。",paragraphs:[...insight("productStructure"),...insight("productAge")]}),
    section("cross-market",{summary:analysisInsights.sectionInsights?.crossMarket?.[0]?.interpretation||"跨市场样本不足，不能形成市场优先级。",paragraphs:insight("crossMarket")}),
    section("price",{summary:analysisInsights.sectionInsights?.priceAnalysis?.[0]?.interpretation||"价格与销量关系不可判断。",paragraphs:insight("priceAnalysis")}),
    section("sku",{summary:`以下SKU和价格只作为“${legacy.productFamilyLabel}”测试矩阵，需由价格×销量关系、成本和真实转化验证，不是既定市场结论。`,paragraphs:[...insight("priceAnalysis"),...playbookTests(base.sku?.paragraphs),paragraph("反证/限制","品类playbook只提供测试变量；固定SKU名称、卖点或价格区间均未被当前样本自动验证。")]}),
    section("competitiveness",{summary:"竞争力先由结构效率、市场集中与异常证据判断；品类playbook仅作为后续单变量测试方案。",paragraphs:[...insight("productStructure"),...insight("anomalies"),...playbookTests(base.competitiveness?.paragraphs),paragraph("反证/限制","产品、包装与场景建议属于待验证方案，不得表述为现有商品已经具备的优势。")]}),
    section("content",{summary:contentEvidenceAnalysis.coverage?.videos?.rows?`已对齐 ${targetProductIds.length} 个已监控A/B商品的逐行内容证据，并分析集中度、效率、达人、直播、评论及商品销量关系。`:"已监控A/B商品缺少可对齐逐行内容明细，内容效果不可判断。",paragraphs:[...contentRows,...insight("content"),...playbookTests((base.content?.paragraphs||[]).filter(row=>row.label==="测试建议")),paragraph("反证/限制",`本节只使用已归档且按productId对齐的真实逐行明细；缺失值不补0，不同周期不计算贡献率，标题/评论词命中及相关关系只作证据线索，不表示因果。${noCoreScope?" 当前没有已监控且归为A/B的商品可进入内容分析。":""}`)],tables:[table("可对齐高效率视频样本",["商品ID","视频ID","标题","播放","销量","千次播放销量"],videoExamples.map(row=>({商品ID:row.productId||"未采集",视频ID:row.videoId||"未采集",标题:row.title||"未采集",播放:row.views??"未采集",销量:row.sales??"未采集",千次播放销量:row.salesPerThousandViews??"未采集"}))),table("评论主题",["主题","属性","评论数","文本评论占比","平均评分"],(contentEvidenceAnalysis.reviewThemes||[]).map(row=>({主题:row.theme,属性:row.polarity,评论数:row.reviewCount,文本评论占比:percent(row.shareOfTextReviews),平均评分:row.averageRating??"未采集"})))]}),
    section("worth-doing",{summary:decision.verdict,paragraphs:decisionParagraphs(decision,true)}),
    section("validation",{summary:`本轮验证直接承接“${decision.verdict}”，优先验证反证和可复制性；品类方案只提供测试变量。`,paragraphs:[...(decision.actions||[]).map(value=>paragraph("行动建议",`${value.priority||"待定"}｜${value.action}${value.trigger?`；触发条件：${value.trigger}`:""}`)),...playbookTests(base.validation?.paragraphs),...(decision.stopConditions?.length?[paragraph("退出条件",decision.stopConditions.join("；"))]:[])]}),
    section("gaps",{summary:dataGaps.length?`当前有 ${dataGaps.length} 项明确数据缺口；缺口补齐前只能形成条件式结论。`:"当前规则未识别到新增结构化缺口，但反证与内容明细限制仍需保留。",paragraphs:[...(base.gaps?.paragraphs||[]).filter(row=>row.label!=="下一步"),...(decision.counterEvidence||[]).map(value=>paragraph("反证/限制",value)),...(!targetProductIds.length?[paragraph("数据缺口","没有已监控且归为A/B的商品可用于逐行内容分析。")]:[]),paragraph("下一步",`按决策行动优先级补齐证据；重新生成只复用当前已归档官方XLSX和现有逐行明细，不触发新的官方导出。`)]}),
  ];
  return {...legacy,resultVersion:"product-analysis-detailed-result.v3",generatedAt:new Date().toISOString(),analysisMethod:"cross_field_evidence_analysis_with_content_row_alignment",contentScope:"monitored_ab_products_only",analysisInsights,contentEvidenceAnalysis,sections,sectionMap:Object.fromEntries(sections.map(value=>[value.id,value]))};
}

export function renderDetailedProductAnalysisMarkdown(result={},meta={}){
  const renderParagraph=row=>`- 【${row.label||"分析结果"}】${row.content||"未采集"}`;
  const renderTable=value=>{
    const columns=value.columns||[],rows=value.rows||[];
    if(!columns.length||!rows.length)return "";
    const escape=entry=>text(entry).replaceAll("|","\\|").replace(/\r?\n/g," ")||"未采集";
    return `\n### ${value.title||"明细"}\n\n| ${columns.map(escape).join(" | ")} |\n| ${columns.map(()=>"---").join(" | ")} |\n${rows.map(row=>`| ${columns.map(column=>escape(row?.[column])).join(" | ")} |`).join("\n")}\n`;
  };
  const sections=(result.sections||[]).map(section=>`## ${section.number}. ${section.title}\n\n${section.summary?`${section.summary}\n\n`:""}${(section.paragraphs||[]).map(renderParagraph).join("\n")||"- 未采集"}\n${(section.tables||[]).map(renderTable).join("\n")}`).join("\n\n");
  return `# ${result.targetMarket||"未采集"} TikTok Shop 市场分析｜${result.productType||"当前商品"}\n\n- 生成时间：${result.generatedAt||new Date().toISOString()}\n- 数据源：${meta.source||"官方XLSX"}\n- 数据批次：${meta.batchId||"未采集"}\n- 分析结果版本：${result.resultVersion||"未采集"}\n- 复用规则：${result.reusePolicy||"复用已归档官方XLSX，不重复导出"}\n\n${sections}\n`;
}
