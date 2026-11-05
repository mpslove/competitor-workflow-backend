import { geminiApiKey, geminiModel } from "./config.mjs";
import { buildProductAnalysisFacts, productAnalysisFactHash, saveProductAiAnalysis } from "./intelligence-store.mjs";

function responseText(payload = {}) {
  return (payload.candidates || []).flatMap(candidate => candidate.content?.parts || []).map(part => part.text || "").join("").trim();
}

function normalizeModule(value = {}) {
  const list = item => (Array.isArray(item) ? item : item ? [item] : []).map(String).filter(Boolean).slice(0, 8);
  return {
    conclusion: String(value.conclusion || "证据不足，暂不下结论"), confidence: ["high", "medium", "low"].includes(value.confidence) ? value.confidence : "low",
    evidence: list(value.evidence), uncertainties: list(value.uncertainties), actions: list(value.actions),
  };
}

export async function generateProductAiAnalysis(productId, marketContext = {}) {
  if (!geminiApiKey) throw new Error("Gemini API 尚未配置，不能生成商品情报分析");
  const facts = buildProductAnalysisFacts(productId, marketContext);
  const prompt = `你是 TikTok Shop 商品情报分析师。你只能解释下面 JSON 中的真实事实，严禁补造数字、渠道占比、节日、天气、因果关系或未来销量。

规则：
1. 每条 evidence 必须引用事实 JSON 中存在的明确数值、日期、达人或视频；不要写泛泛理由。
2. 销售渠道数据缺失时，不得声称商品卡、视频或直播是主渠道。
3. 生命周期必须区分“规则阶段”和“AI解释”；历史不足30天时必须降低置信度。
4. 市场竞争只代表传入的郑和榜单样本，不能称为全市场份额。
5. canForecast=false 时，forecast 结论必须明确“暂不可做数值预测”，不得给出未来销量、GMV、爆发日期或概率。
6. 已解析视频只能引用 videoAnalyses；未解析视频只能引用其表现数据，不得猜镜头和脚本。

严格输出 JSON：
{
  "executiveSummary":"120-220字总览",
  "drivers":{"conclusion":"","confidence":"high|medium|low","evidence":[],"uncertainties":[],"actions":[]},
  "lifecycle":{"conclusion":"","confidence":"high|medium|low","evidence":[],"uncertainties":[],"actions":[]},
  "competition":{"conclusion":"","confidence":"high|medium|low","evidence":[],"uncertainties":[],"actions":[]},
  "forecast":{"conclusion":"","confidence":"high|medium|low","evidence":[],"uncertainties":[],"actions":[]},
  "dataGaps":["缺失数据及影响"],
  "nextBestActions":["最多5条可执行动作"]
}

真实事实：
${JSON.stringify(facts, null, 2)}`;
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": geminiApiKey },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1, responseMimeType: "application/json", maxOutputTokens: 6144 } }),
    signal: AbortSignal.timeout(120_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Gemini 商品分析失败（${response.status}）`);
  const raw = JSON.parse(responseText(payload));
  const list = value => (Array.isArray(value) ? value : value ? [value] : []).map(String).filter(Boolean).slice(0, 10);
  const analysis = {
    executiveSummary: String(raw.executiveSummary || ""), drivers: normalizeModule(raw.drivers),
    lifecycle: normalizeModule(raw.lifecycle), competition: normalizeModule(raw.competition), forecast: normalizeModule(raw.forecast),
    dataGaps: list(raw.dataGaps), nextBestActions: list(raw.nextBestActions).slice(0, 5),
  };
  return saveProductAiAnalysis(productId, { generator: `gemini-api:${geminiModel}`, factHash: productAnalysisFactHash(facts), facts, analysis });
}
