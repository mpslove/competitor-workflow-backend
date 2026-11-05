export function preparationMessage(prompt,taskId) {
  if(!String(prompt||"").trim())throw new Error("网页 GPT 分析提示词为空");
  return [
    "【规则准备消息｜"+taskId+"】",
    "本条只设置分析规则，资料尚未发送。仅回复“已收到规则，等待本轮资料”，不要开始分析，不引用会话中旧商品或旧附件。只有下一条带相同任务标识的“本轮资料已齐，开始分析”消息到达后，才执行以下规则。",
    String(prompt).trim(),
    "当前仍是规则准备阶段：只确认收到并等待下一条资料，不生成报告。"
  ].join("\n\n");
}
export function dataMessage(message,taskId) {
  if(!String(message||"").trim())throw new Error("网页 GPT 商品信息和采集数据为空");
  return String(message).trim()+"\n\n【本轮资料已齐，开始分析｜"+taskId+"】\n请结合本条建档信息和附件执行上一条规则。仅使用本轮资料；不要用旧附件替代本轮缺失的文件。";
}
