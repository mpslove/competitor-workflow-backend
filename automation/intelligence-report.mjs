import { geminiApiKey, geminiModel } from "./config.mjs";
import { buildReportFacts, saveReport } from "./intelligence-store.mjs";

function compactProduct(item = {}) {
  return {
    productId: item.productId, title: item.title, score: item.score, lifecycle: item.lifecycleLabel,
    sales: item.sales, gmvUsd: item.gmvUsd, relatedVideos: item.relatedVideos,
    relatedCreators: item.relatedCreators, reasons: item.reasons,
  };
}

function factualContent(facts) {
  return {
    todayNewTop10: facts.newItems.map(compactProduct),
    fastestGrowingTop10: facts.top.map(compactProduct),
    revivalsTop5: facts.revivals.map(compactProduct),
    declining: facts.declining.map(compactProduct),
    opportunityChanges: facts.alerts,
    tasksToHandle: facts.tasks,
    highReplicationVideos: facts.topReplicationVideos,
    newVideoStructures: facts.newStructures,
    diffusionSignals: facts.diffusionSignals,
  };
}

function fallbackReport(facts) {
  const content = factualContent(facts);
  const summary = facts.top.length
    ? `今日已计算 ${facts.counts.opportunities} 个商品机会；TOP1 为“${facts.top[0].title}”，机会分 ${facts.top[0].score}。当前有 ${facts.counts.alerts} 条机会变化提醒、${facts.counts.activeTasks} 个进行中测品任务。`
    : "今天尚无可计算的商品快照；请先完成郑和四榜采集。";
  return { date: facts.date, generator: "rules", headline: `${facts.date || "今日"} TikTok Shop 情报日报`, summary, content };
}

function responseText(payload = {}) {
  return (payload.candidates || []).flatMap(candidate => candidate.content?.parts || []).map(part => part.text || "").join("").trim();
}

export async function generateDailyIntelligenceReport(date = "") {
  const facts = buildReportFacts(date);
  if (!facts.date) return saveReport(fallbackReport(facts));
  const fallback = fallbackReport(facts);
  if (!geminiApiKey) return saveReport(fallback);
  const prompt = `你是 TikTok Shop 增长工作台的每日情报分析师。只能使用下方真实快照事实，不得补造销量、趋势、视频或达人数据。

请输出 JSON：
{
  "headline":"一句话标题",
  "summary":"150-300字管理摘要",
  "priorityActions":["今天必须做的动作，最多5条"],
  "riskNotes":["风险与机会消失提醒，最多5条"],
  "observations":["说明数据不足时应等待什么证据，最多8条"]
}

真实事实：
${JSON.stringify({
    date: facts.date,
    newItems: facts.newItems.map(compactProduct),
    top: facts.top.map(compactProduct),
    revivals: facts.revivals.map(compactProduct),
    declining: facts.declining.map(compactProduct),
    alerts: facts.alerts,
    highReplicationVideos: facts.topReplicationVideos,
    newVideoStructures: facts.newStructures,
    diffusionSignals: facts.diffusionSignals,
    activeTasks: facts.tasks.map(task => ({ id: task.id, productId: task.productId, title: task.title, status: task.status, priority: task.priority })),
  }, null, 2)}`;
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": geminiApiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.15, responseMimeType: "application/json", maxOutputTokens: 4096 },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || `Gemini 日报生成失败（${response.status}）`);
    const ai = JSON.parse(responseText(payload));
    return saveReport({
      date: facts.date,
      generator: `gemini-api:${geminiModel}`,
      headline: String(ai.headline || fallback.headline),
      summary: String(ai.summary || fallback.summary),
      content: { ...factualContent(facts), priorityActions: ai.priorityActions || [], riskNotes: ai.riskNotes || [], observations: ai.observations || [] },
    });
  } catch (error) {
    return saveReport({ ...fallback, content: { ...fallback.content, generationWarning: error.message } });
  }
}
