// The full response is the immutable source; both views share its receipt hash.
export const REPORT_BUNDLE_VERSION = 'full-and-brief.v1';
export function splitAnalysisReport(raw = '') {
  const source = String(raw).trim();
  const match = source.match(/^【完整报告开始】\s*([\s\S]+?)\s*【完整报告结束】\s*【工作台简报开始】\s*([\s\S]+?)\s*【工作台简报结束】$/);
  if (!match) return { bundled: false, full: source, brief: source };
  return { bundled: true, full: match[1].trim(), brief: match[2].trim() };
}
export function validateAnalysisReportBundle(raw, required = false) {
  const source = String(raw || ''), parts = splitAnalysisReport(source);
  if (!parts.bundled) {
    if (required || /【(?:完整报告|工作台简报)(?:开始|结束)】/.test(source)) throw new Error('完整分析或工作台简报缺失/截断，未回填；请重新生成完整双层报告');
    return parts;
  }
  for (const marker of ['完整报告开始','完整报告结束','工作台简报开始','工作台简报结束']) {
    if (source.split('【'+marker+'】').length !== 2) throw new Error('报告分隔标记重复，未回填');
  }
  if (!/^##\s+1[｜|]/m.test(parts.full) || !/^##\s+1[｜|]/m.test(parts.brief)) throw new Error('完整报告与简报必须分别包含独立章节，未回填');
  if (!/^##\s+\d+[｜|]\s*证据与局限/m.test(parts.full)) throw new Error('完整报告缺少证据与局限，未回填');
  return parts;
}
