import { geminiApiKey, geminiModel } from "./config.mjs";

function responseText(payload = {}) {
  return (payload.candidates || []).flatMap(item => item.content?.parts || []).map(part => part.text || "").join("").trim();
}

const clean = value => [...new Set((Array.isArray(value) ? value : []).map(item => String(item || "").trim()).filter(Boolean))].slice(0, 8);

export async function expandProductKeywords(keyword, market = "") {
  const source = String(keyword || "").trim();
  if (!source) throw Object.assign(new Error("商品关键词不能为空"), { status: 400 });
  if (!geminiApiKey) throw Object.assign(new Error("Gemini API 尚未配置"), { status: 503 });
  const prompt = `你是 TikTok Shop 跨境选品检索助手。把用户商品词扩展成用于商品榜检索的短关键词，不增加无法从原词推断的功能或品牌。\n商品词：${source}\n目标市场：${market || "未指定"}\n严格输出 JSON：{"english":["最多8个英文短词"],"local":["最多8个目标市场常用本地语言短词"],"categoryHints":["最多5个类目提示"]}`;
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": geminiApiKey },
    body: JSON.stringify({ contents:[{ role:"user", parts:[{ text:prompt }] }], generationConfig:{ temperature:0.1, responseMimeType:"application/json", maxOutputTokens:1200 } }),
    signal: AbortSignal.timeout(60_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Gemini 关键词扩展失败（${response.status}）`);
  const parsed = JSON.parse(responseText(payload));
  return { source, market, english:clean(parsed.english), local:clean(parsed.local), categoryHints:clean(parsed.categoryHints).slice(0,5), generator:`gemini-api:${geminiModel}` };
}
