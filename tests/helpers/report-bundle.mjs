// Protocol fixture; never used as production data.
export function bundle(brief, full = brief) {
  const chapter = text => /^##\s+1[｜|]/m.test(text) ? text : '## 1｜分析结果\n'+text;
  return '【完整报告开始】\n'+chapter(full)+'\n## 99｜证据与局限\n测试资料范围。\n【完整报告结束】\n【工作台简报开始】\n'+chapter(brief)+'\n【工作台简报结束】';
}
