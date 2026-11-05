const RESULT_SCHEMA = "growth-video-analysis.v1";

const nullableString = { type: ["string", "null"] };
const nullableNumber = { type: ["number", "null"] };

export const geminiVideoAnalysisDetailedJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion", "provider", "modelLabel", "sourceVideo", "executiveSummary", "videoOverview",
    "visualConsistencyBlock", "analysisDiscipline", "hookAnalysis", "shotBreakdown", "rhythmAnalysis", "scriptAnalysis", "productFacts", "sellingPoints", "audience",
    "viralDrivers", "weaknesses", "complianceRisks", "reusableStructure", "replicability", "structurePattern",
    "transferableProductRequirements", "productVideoLinkage", "creativeDirections",
    "seedancePayload", "confidence", "evidenceNotes",
  ],
  properties: {
    schemaVersion: { type: "string", enum: [RESULT_SCHEMA] },
    provider: { type: "string", enum: ["gemini-api"] },
    modelLabel: { type: "string" },
    sourceVideo: {
      type: "object",
      additionalProperties: false,
      required: ["videoId", "title", "product", "market", "influencer", "metrics"],
      properties: {
        videoId: { type: "string" }, title: { type: "string" }, product: { type: "string" },
        market: { type: "string" }, influencer: { type: "string" },
        metrics: {
          type: "object",
          additionalProperties: false,
          required: ["views", "likes", "comments", "shares", "orders", "gmv"],
          properties: {
            views: { type: "number" }, likes: { type: "number" }, comments: { type: "number" },
            shares: { type: "number" }, orders: { type: "number" }, gmv: { type: "number" },
          },
        },
      },
    },
    executiveSummary: { type: "string" },
    visualConsistencyBlock: { type: "object", additionalProperties: true },
    analysisDiscipline: { type: "object", additionalProperties: true },
    videoOverview: {
      type: "object", additionalProperties: true,
      required: ["synopsis", "totalDuration", "language", "format", "productRole"],
      properties: {
        synopsis: { type: "string" }, totalDuration: nullableNumber, language: nullableString,
        format: nullableString, productRole: nullableString,
      },
    },
    hookAnalysis: {
      type: "object", additionalProperties: true,
      required: ["hookType", "first3Seconds", "visualHook", "verbalHook", "whyItWorks"],
      properties: {
        hookType: nullableString, first3Seconds: { type: "string" }, visualHook: nullableString,
        verbalHook: nullableString, whyItWorks: { type: "string" },
      },
    },
    shotBreakdown: {
      type: "array", minItems: 1,
      items: {
        type: "object", additionalProperties: false,
        required: ["index", "start", "end", "duration", "shotType", "visual", "action", "productDisplay", "onScreenText", "spokenLine", "audio", "rhythm", "purpose", "reusableElement"],
        properties: {
          index: { type: "integer" }, start: { type: "number" }, end: { type: "number" }, duration: { type: "number" },
          shotType: nullableString, visual: { type: "string" }, action: nullableString, productDisplay: nullableString,
          onScreenText: nullableString, spokenLine: nullableString, audio: nullableString, rhythm: nullableString,
          purpose: nullableString, reusableElement: nullableString,
        },
      },
    },
    rhythmAnalysis: {
      type: "object", additionalProperties: true,
      required: ["totalDuration", "first3Seconds", "shotCount", "averageShotDuration", "rhythmSegmentation", "editingStyle", "audioRhythm"],
      properties: {
        totalDuration: { type: "number" }, first3Seconds: { type: "string" }, shotCount: { type: "integer" },
        averageShotDuration: { type: "number" }, rhythmSegmentation: { type: "array", items: { type: "string" } },
        editingStyle: { type: "string" }, audioRhythm: { type: "string" },
      },
    },
    scriptAnalysis: { type: "object", additionalProperties: true },
    productFacts: { type: "object", additionalProperties: true },
    sellingPoints: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["point", "evidence", "timeRange", "strength"],
        properties: { point: { type: "string" }, evidence: { type: "string" }, timeRange: nullableString, strength: { type: "number" } },
      },
    },
    audience: { type: "object", additionalProperties: true },
    viralDrivers: { type: "array", items: { type: "object", additionalProperties: true } },
    weaknesses: { type: "array", items: { type: "object", additionalProperties: true } },
    complianceRisks: { type: "array", items: { type: "object", additionalProperties: true } },
    reusableStructure: { type: "object", additionalProperties: true },
    replicability: { type: "object", additionalProperties: true },
    structurePattern: { type: "object", additionalProperties: true },
    transferableProductRequirements: { type: "array", items: { type: "string" } },
    productVideoLinkage: { type: "object", additionalProperties: true },
    creativeDirections: {
      type: "array", minItems: 5, maxItems: 20,
      items: {
        type: "object", additionalProperties: false,
        required: ["id", "name", "angle", "hook", "scenario", "persona", "coreShots", "scriptOutline", "cta", "duration", "ratio", "whyItMayWork", "risk"],
        properties: {
          id: { type: "string" }, name: { type: "string" }, angle: { type: "string" }, hook: { type: "string" },
          scenario: { type: "string" }, persona: { type: "string" }, coreShots: { type: "array", items: { type: "string" } },
          scriptOutline: { type: "array", items: { type: "string" } }, cta: { type: "string" }, duration: { type: "number" },
          ratio: { type: "string", enum: ["9:16"] }, whyItMayWork: { type: "string" }, risk: { type: "string" },
        },
      },
    },
    seedancePayload: {
      type: "object", additionalProperties: false,
      required: ["ratio", "duration", "variants", "selectedDirectionIds", "generationPrompt", "negativePrompt", "reviewChecklist"],
      properties: {
        ratio: { type: "string", enum: ["9:16"] }, duration: { type: "number" }, variants: { type: "integer" },
        selectedDirectionIds: { type: "array", minItems: 3, maxItems: 3, items: { type: "string" } },
        generationPrompt: { type: "string" }, negativePrompt: { type: "string" },
        reviewChecklist: { type: "array", items: { type: "string" } },
      },
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    evidenceNotes: { type: "array", items: { type: "string" } },
  },
};

// Gemini rejects deeply nested response schemas on some current Flash aliases.
// Keep the API schema shallow, then enforce the business-critical nested fields
// in normalizeGeminiAnalysis before anything is written to the growth workbench.
export const geminiVideoAnalysisJsonSchema = {
  type: "object",
  additionalProperties: true,
  required: [
    "schemaVersion", "provider", "modelLabel", "sourceVideo", "shotBreakdown", "creativeDirections", "seedancePayload",
  ],
  properties: {
    schemaVersion: { type: "string", enum: [RESULT_SCHEMA] },
    provider: { type: "string", enum: ["gemini-api"] },
    modelLabel: { type: "string" },
    sourceVideo: { type: "object", additionalProperties: true },
    shotBreakdown: { type: "array", minItems: 1, items: { type: "object", additionalProperties: true } },
    creativeDirections: { type: "array", minItems: 5, maxItems: 20, items: { type: "object", additionalProperties: true } },
    seedancePayload: { type: "object", additionalProperties: true },
  },
};

export const geminiVideoCoreJsonSchema = {
  type: "object", additionalProperties: false,
  required: ["schemaVersion", "provider", "modelLabel", "sourceVideo", "executiveSummary", "visualConsistencyBlock", "analysisDiscipline", "videoOverview", "hookAnalysis", "shotBreakdown", "rhythmAnalysis", "scriptAnalysis", "productFacts", "confidence", "evidenceNotes"],
  properties: {
    schemaVersion: { type: "string", enum: [RESULT_SCHEMA] }, provider: { type: "string", enum: ["gemini-api"] }, modelLabel: { type: "string" },
    sourceVideo: { type: "object", additionalProperties: true }, executiveSummary: { type: "string" },
    visualConsistencyBlock: { type: "object", additionalProperties: true }, analysisDiscipline: { type: "object", additionalProperties: true },
    videoOverview: { type: "object", additionalProperties: true }, hookAnalysis: { type: "object", additionalProperties: true },
    shotBreakdown: { type: "array", minItems: 1, items: { type: "object", additionalProperties: true } },
    rhythmAnalysis: { type: "object", additionalProperties: true }, scriptAnalysis: { type: "object", additionalProperties: true }, productFacts: { type: "object", additionalProperties: true },
    confidence: { type: "number", minimum: 0, maximum: 1 }, evidenceNotes: { type: "array", items: { type: "string" } },
  },
};

export const geminiVideoStrategyJsonSchema = {
  type: "object", additionalProperties: false,
  required: ["sellingPoints", "audience", "viralDrivers", "weaknesses", "complianceRisks", "reusableStructure", "replicability", "structurePattern", "transferableProductRequirements", "productVideoLinkage"],
  properties: {
    sellingPoints: { type: "array", items: { type: "object", additionalProperties: true } }, audience: { type: "object", additionalProperties: true },
    viralDrivers: { type: "array", items: { type: "object", additionalProperties: true } }, weaknesses: { type: "array", items: { type: "object", additionalProperties: true } },
    complianceRisks: { type: "array", items: { type: "object", additionalProperties: true } }, reusableStructure: { type: "object", additionalProperties: true },
    replicability: { type: "object", additionalProperties: true }, structurePattern: { type: "object", additionalProperties: true },
    transferableProductRequirements: { type: "array", items: { type: "string" } }, productVideoLinkage: { type: "object", additionalProperties: true },
  },
};

export const geminiVideoCreativeJsonSchema = {
  type: "object", additionalProperties: false,
  required: ["creativeDirections", "seedancePayload"],
  properties: {
    creativeDirections: { type: "array", minItems: 5, maxItems: 20, items: { type: "object", additionalProperties: true } },
    seedancePayload: { type: "object", additionalProperties: true },
  },
};

function text(value) {
  return String(value ?? "").trim();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stringList(value) {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  const single = text(value);
  return single ? [single] : [];
}

export function videoIdOf(video = {}) {
  const explicit = text(video.videoId || video.id);
  if (/^[a-z0-9_-]{3,100}$/i.test(explicit)) return explicit;
  const fromUrl = text(video.videoUrl).match(/\/video\/(\d+)/)?.[1];
  if (fromUrl) return fromUrl;
  throw new Error("Gemini 解析任务缺少有效视频 ID");
}

export function buildGeminiVideoPrompt(video = {}) {
  const videoId = videoIdOf(video);
  const source = {
    videoId,
    videoUrl: text(video.videoUrl),
    title: text(video.title),
    product: text(video.productName),
    market: text(video.market),
    influencer: text(video.creator),
    metrics: {
      views: number(video.views),
      likes: number(video.likes),
      comments: number(video.comments),
      shares: number(video.shares),
      orders: number(video.orders),
      gmv: number(video.gmv),
    },
    ...(video.growthContext ? { growthContext: video.growthContext } : {}),
  };
  return `你是视频取证级镜头分析师、影视编导和 TikTok Shop 电商内容分析师。请逐秒分析本条已上传的真实视频，直接读取画面与声音，先完成零创意发散的事实还原，再单独进行营销判断与复刻规划。仅输出一个有效 JSON 代码块，不要输出代码块外说明。

已知榜单信息：
${JSON.stringify(source, null, 2)}

JSON 顶层字段固定为：schemaVersion, provider, modelLabel, sourceVideo, executiveSummary, visualConsistencyBlock, analysisDiscipline, videoOverview, hookAnalysis, shotBreakdown, rhythmAnalysis, scriptAnalysis, productFacts, sellingPoints, audience, viralDrivers, weaknesses, complianceRisks, reusableStructure, replicability, structurePattern, transferableProductRequirements, productVideoLinkage, creativeDirections, seedancePayload, confidence, evidenceNotes。

严格要求：
1. schemaVersion="growth-video-analysis.v1"；provider="gemini-api"；modelLabel 写当前实际模型名称；sourceVideo.videoId 必须等于 "${videoId}"。
2. 事实纪律：每条信息必须区分 observed（直接看到/听到）、inferred（有证据的推断）和 unknown（无法确认）。看不清、听不清、遮挡、画外或无法验证的内容写 null/“无法确认”，禁止利用标题或常识补全。商品功效、材质、尺寸与销量因果不得由外观直接推断。
3. visualConsistencyBlock 必须先提取商品类别、整体形状、尺寸比例、主体颜色、材质/表面质感、结构部件、Logo/文字/图案、独特功能标识、包装特征、immutableAnchors 和 unknowns；它是后续生成的视觉原型约束，不能混入竞品以外的外观。
4. analysisDiscipline 输出 observedFacts、inferences、unknowns、unverifiedClaims 四组数组；所有推断必须引用时间段证据。
5. shotBreakdown 必须覆盖 0 秒到视频结束的完整真实时间轴，不得有无解释缺口或重叠。镜头切换、主体/动作明显变化或叙事功能变化时拆段。每项在原字段外增加 product,subject,environment,lighting,camera,emotion,storyboardFunction,cameraMovement,evidence,uncertainties，严格覆盖：销售产品、主体、动作、环境、光影、摄像机、台词、表达情绪、分镜、运镜10个物理维度。camera 至少描述景别、机位角度、焦点与可观察的镜头感觉；禁止猜测具体焦段。
6. rhythmAnalysis 包含 totalDuration,first3Seconds,shotCount,averageShotDuration,rhythmSegmentation,editingStyle,audioRhythm。
7. scriptAnalysis 必须忠实拆出原视频逐段口播/字幕及 Hook-Problem-Demo-Proof-Offer-CTA；缺失环节明确写“未出现”，不得为了结构完整而编造。
8. productFacts 输出 observableAppearance、observableFunctions、claimedBenefits、usageScenarios、audienceSignals、unverifiedClaims。claimedBenefits 只是视频中的声称，不代表已验证事实。
9. sellingPoints 每项含 point,evidence,timeRange,strength；viralDrivers 与 weaknesses 必须结合真实画面、声音和榜单业绩解释，并区分事实与推断。
10. reusableStructure 只提炼可复用的结构、节奏和表现方式，禁止复制人物肖像、原音乐、原文案、第三方商标或竞品独有外观。
11. replicability 对 structureSimplicity、creatorIndependence、productTransferability、shootingEase、proofReproducibility 分别打 0-100 分，给出 finalScore、evidence 与 blockers。不得把播放量直接当作可复刻性。
12. structurePattern 输出 label、hook、body、proof、cta、shotRecipe，用于相似视频聚类和新结构发现；标签必须描述结构而不是商品名。
13. transferableProductRequirements 列出可套用该结构的商品条件；productVideoLinkage 解释商品增长更可能来自内容扩散、自然需求还是无法判断，并明确证据与缺失数据。
14. creativeDirections 生成 8 个明显不同的复刻方向（允许 5-20 个），每项含 id,name,angle,hook,scenario,persona,coreShots,scriptOutline,cta,duration,ratio,whyItMayWork,risk；商品事实不足时注明待确认。
15. seedancePayload 包含 ratio="9:16",duration,variants=3,selectedDirectionIds（取前3个方向）,generationPrompt,negativePrompt,reviewChecklist。
16. 所有分析使用中文；保留必要的原语言口播与逐字字幕。不得声称“1:1无损”超过视频本身可辨识的信息。若视频未成功读取或无法覆盖时间轴，不得根据标题猜测，改为仅输出 {"error":"VIDEO_NOT_READABLE"}。`;
}

export function buildGeminiVideoSectionPrompt(video = {}, section = "core") {
  const videoId = videoIdOf(video);
  const source = {
    videoId,
    videoUrl: text(video.videoUrl),
    title: text(video.title),
    product: text(video.productName),
    market: text(video.market),
    influencer: text(video.creator),
    metrics: {
      views: number(video.views), likes: number(video.likes), comments: number(video.comments),
      shares: number(video.shares), orders: number(video.orders), gmv: number(video.gmv),
    },
    ...(video.growthContext ? { growthContext: video.growthContext } : {}),
  };
  const shared = `你是视频取证级镜头分析师、影视编导和 TikTok Shop 电商内容分析师。必须直接读取已上传视频的真实画面和声音，先做零创意发散的事实还原，再做营销判断。严格区分 observed（直接证据）、inferred（有证据推断）、unknown（无法确认）与 unverified claim（视频声称但未验证）；所有结论用中文并引用时间段证据。看不清或听不清写“无法确认”，严禁根据标题、常识或商品名补全。无法读取视频或无法建立完整时间轴时返回 {"error":"VIDEO_NOT_READABLE"}。榜单信息：\n${JSON.stringify(source, null, 2)}`;
  if (section === "strategy") return `${shared}\n\n本次只分析营销与迁移策略字段：sellingPoints（point,evidence,timeRange,strength）、audience、viralDrivers、weaknesses、complianceRisks、reusableStructure、replicability、structurePattern、transferableProductRequirements、productVideoLinkage。replicability 必须分别给 structureSimplicity、creatorIndependence、productTransferability、shootingEase、proofReproducibility 0-100 分，并输出 finalScore、evidence、blockers；不得把播放量等同于复刻价值。structurePattern 必须输出 label、hook、body、proof、cta、shotRecipe，标签描述视频结构而非商品名，用于相似视频聚类和新结构发现。productVideoLinkage 必须区分内容扩散、自然需求与证据不足，并列明商品增长、关联视频/达人和榜单指标的证据缺口。transferableProductRequirements 用字符串数组列出适配商品条件。所有字段必须结合真实镜头、口播、字幕和榜单指标。可复用内容仅限结构、节奏、演示方式和转化逻辑，不得复制人物肖像、音乐、原文案、商标或竞品独有外观。`;
  if (section === "creative") return `${shared}\n\n本次只输出 creativeDirections 与 seedancePayload。生成 8 个明显不同的方向（允许 5-20 个），每项包含 id,name,angle,hook,scenario,persona,coreShots,scriptOutline,cta,duration,ratio,whyItMayWork,risk；商品事实不足注明待确认。seedancePayload 必须包含 ratio="9:16",duration,variants=3,selectedDirectionIds（前三个方向）,generationPrompt,negativePrompt,reviewChecklist，并规避第三方商标、原人物肖像、原音乐与原文案。`;
  return `${shared}\n\n本次只分析视频事实与原脚本，不生成新脚本：schemaVersion="growth-video-analysis.v1", provider="gemini-api", modelLabel 写实际模型，sourceVideo.videoId="${videoId}"；输出 executiveSummary、visualConsistencyBlock、analysisDiscipline、videoOverview、hookAnalysis、shotBreakdown、rhythmAnalysis、scriptAnalysis、productFacts、confidence、evidenceNotes。visualConsistencyBlock 必须包含 productType,shape,proportions,colors,materials,components,logosAndText,uniqueVisualFeatures,packaging,immutableAnchors,unknowns。analysisDiscipline 包含 observedFacts,inferences,unknowns,unverifiedClaims。shotBreakdown 从0秒完整覆盖至视频结束，不得出现无解释缺口或重叠；每项必须覆盖 index,start,end,duration，以及销售产品 product、主体 subject、动作 action、环境 environment、光影 lighting、摄像机 camera（shotSize,angle,focus,lensFeeling）、台词 spokenLine/onScreenText、表达情绪 emotion、分镜 storyboardFunction、运镜 cameraMovement，并保留 shotType,visual,productDisplay,audio,rhythm,purpose,reusableElement,evidence,uncertainties。无法确认写 null，不猜具体焦段。scriptAnalysis 忠实按 Hook-Problem-Demo-Proof-Offer-CTA 拆解，未出现的环节明确标注；productFacts 区分 observableAppearance、observableFunctions、claimedBenefits、usageScenarios、audienceSignals、unverifiedClaims。`;
}

function parseCandidate(candidate) {
  const value = JSON.parse(candidate);
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

export function extractGeminiAnalysisJson(raw) {
  const input = text(raw);
  if (!input) throw new Error("Gemini 没有返回解析内容");
  const fenced = [...input.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(match => match[1].trim());
  for (const candidate of fenced) {
    try {
      const value = parseCandidate(candidate);
      if (value) return value;
    } catch { /* inspect the next fenced block */ }
  }
  try {
    const direct = parseCandidate(input);
    if (direct) return direct;
  } catch { /* fall through to balanced object extraction */ }
  const first = input.indexOf("{");
  const last = input.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      const value = parseCandidate(input.slice(first, last + 1));
      if (value) return value;
    } catch { /* handled below */ }
  }
  throw new Error("Gemini 返回内容中没有可解析的 JSON 对象");
}

export function normalizeGeminiAnalysis(input, video = {}, extras = {}) {
  if (input?.error === "VIDEO_NOT_READABLE") throw new Error("Gemini 未能读取上传视频，任务不会生成推测性分析");
  const videoId = videoIdOf(video);
  const directions = Array.isArray(input?.creativeDirections) ? input.creativeDirections : [];
  if (input?.schemaVersion !== RESULT_SCHEMA) throw new Error("Gemini 结果 schemaVersion 无效");
  if (!Array.isArray(input.shotBreakdown) || !input.shotBreakdown.length) throw new Error("Gemini 结果缺少真实镜头时间轴");
  if (directions.length < 5 || directions.length > 20) throw new Error("Gemini 复刻方向数量必须为 5-20 个");
  if (input.seedancePayload?.ratio !== "9:16") throw new Error("Gemini 结果缺少 9:16 Seedance 载荷");
  const sourceVideo = {
    ...(input.sourceVideo || {}),
    videoId,
    title: text(input.sourceVideo?.title || video.title),
    product: text(input.sourceVideo?.product || video.productName),
    market: text(input.sourceVideo?.market || video.market),
    influencer: text(input.sourceVideo?.influencer || video.creator),
    metrics: {
      views: number(input.sourceVideo?.metrics?.views || video.views),
      orders: number(input.sourceVideo?.metrics?.orders || video.orders),
      gmv: number(input.sourceVideo?.metrics?.gmv || video.gmv),
    },
  };
  const rawReplication = input.replicability || {};
  const replicationDimensions = ["structureSimplicity", "creatorIndependence", "productTransferability", "shootingEase", "proofReproducibility"];
  const replicationValues = replicationDimensions.map(key => number(rawReplication[key]));
  const replicability = input.replicability ? {
    ...rawReplication,
    ...Object.fromEntries(replicationDimensions.map((key, index) => [key, replicationValues[index]])),
    finalScore: number(rawReplication.finalScore) || Math.round(replicationValues.reduce((sum, value) => sum + value, 0) / replicationValues.length),
    evidence: stringList(rawReplication.evidence),
    blockers: stringList(rawReplication.blockers),
  } : {
    structureSimplicity: 0, creatorIndependence: 0, productTransferability: 0,
    shootingEase: 0, proofReproducibility: 0, finalScore: 0,
    evidence: [], blockers: ["旧版分析未生成复刻价值维度，需重新解析"],
  };
  const rawPattern = input.structurePattern || {};
  const structurePattern = input.structurePattern
    ? { ...rawPattern, shotRecipe: stringList(rawPattern.shotRecipe) }
    : { label: "待重新解析", hook: "", body: "", proof: "", cta: "", shotRecipe: [] };
  const rawLinkage = input.productVideoLinkage || {};
  const productVideoLinkage = input.productVideoLinkage ? {
    ...rawLinkage,
    conclusion: text(rawLinkage.conclusion || rawLinkage.logic || "证据不足"),
    evidence: stringList(rawLinkage.evidence || rawLinkage.logic),
    missingData: stringList(rawLinkage.missingData || rawLinkage.evidenceGap),
  } : { conclusion: "证据不足", evidence: [], missingData: ["商品日快照与关联视频日快照"] };
  return {
    ...input,
    schemaVersion: RESULT_SCHEMA,
    provider: "gemini-api",
    modelLabel: text(extras.modelLabel || input.modelLabel || "Gemini API"),
    sourceVideo,
    geminiConversationUrl: text(extras.geminiConversationUrl),
    analyzedAt: extras.analyzedAt || new Date().toISOString(),
    analysisPromptVersion: "growth-gemini-video.v4-forensic",
    replicability,
    structurePattern,
    transferableProductRequirements: stringList(input.transferableProductRequirements),
    productVideoLinkage,
    ...(extras.sourceAsset ? { sourceAsset: extras.sourceAsset } : {}),
  };
}

export const geminiAnalysisSchemas = {
  RESULT_SCHEMA,
  videoAnalysis: geminiVideoAnalysisJsonSchema,
  videoAnalysisDetailed: geminiVideoAnalysisDetailedJsonSchema,
  videoCore: geminiVideoCoreJsonSchema,
  videoStrategy: geminiVideoStrategyJsonSchema,
  videoCreative: geminiVideoCreativeJsonSchema,
};
