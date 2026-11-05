import { geminiApiKey, geminiModel } from "./config.mjs";

const textOf = payload => (payload.candidates || []).flatMap(item => item.content?.parts || []).map(part => part.text || "").join("").trim();
const cleanText = value => String(value || "").trim();

function decodeDataUrl(value) {
  const match = String(value || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) throw Object.assign(new Error("请上传 JPG、PNG 或 WebP 商品图片"), { status:400 });
  return { mimeType:match[1].toLowerCase(), data:match[2] };
}

async function remoteImage(url) {
  if (!/^https?:\/\//i.test(cleanText(url))) return null;
  try {
    const response = await fetch(url, { signal:AbortSignal.timeout(10_000) });
    const type = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
    if (!response.ok || !["image/jpeg","image/png","image/webp"].includes(type)) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > 4 * 1024 * 1024) return null;
    return { mimeType:type, data:buffer.toString("base64") };
  } catch { return null; }
}

export async function matchWorkbenchProductsByImage(input = {}) {
  if (!geminiApiKey) throw Object.assign(new Error("Gemini API 尚未配置"), { status:503 });
  const queryImage = decodeDataUrl(input.imageDataUrl);
  const raw = Array.isArray(input.candidates) ? input.candidates : [];
  const unique = [...new Map(raw.filter(item => item?.id && item?.imageUrl).map(item => [String(item.id), item])).values()].slice(0, 40);
  if (!unique.length) return { matches:[], inspected:0, generator:`gemini-api:${geminiModel}` };
  const loaded = (await Promise.all(unique.map(async item => ({ item, image:await remoteImage(item.imageUrl) })))).filter(entry => entry.image);
  if (!loaded.length) throw Object.assign(new Error("工作台榜单商品图片暂时无法读取"), { status:502 });
  const parts = [{ text:"你是电商商品识图匹配器。第一张图片是用户上传的目标商品，后续图片是工作台真实榜单候选。只比较可见商品本体的品类、外形、材质、结构、颜色和用途；忽略人物、背景、文案、包装排版。不要因为颜色接近就判定同款。输出最相似的1到8个候选，score为0-100，低于45不要返回。严格输出JSON：{\"matches\":[{\"id\":\"候选ID\",\"score\":88,\"reason\":\"不超过30字的可见依据\"}]}。\n\n目标商品图片：" }, { inlineData:queryImage }];
  loaded.forEach(({ item, image }, index) => {
    parts.push({ text:`\n候选 ${index + 1}，ID=${String(item.id)}，标题=${cleanText(item.title).slice(0,180)}，类目=${cleanText(item.category).slice(0,80)}，市场=${cleanText(item.market).slice(0,40)}：` });
    parts.push({ inlineData:image });
  });
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`, {
    method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":geminiApiKey },
    body:JSON.stringify({ contents:[{ role:"user", parts }], generationConfig:{ temperature:0, responseMimeType:"application/json", maxOutputTokens:1600 } }),
    signal:AbortSignal.timeout(90_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Gemini 识图匹配失败（${response.status}）`);
  const parsed = JSON.parse(textOf(payload));
  const allowed = new Map(unique.map(item => [String(item.id), item]));
  const matches = (Array.isArray(parsed.matches) ? parsed.matches : []).map(match => ({
    id:String(match.id || ""), score:Math.max(0,Math.min(100,Number(match.score) || 0)), reason:cleanText(match.reason).slice(0,80), product:allowed.get(String(match.id || "")),
  })).filter(match => match.product && match.score >= 45).sort((a,b) => b.score - a.score).slice(0,8);
  return { matches, inspected:loaded.length, generator:`gemini-api:${geminiModel}` };
}
