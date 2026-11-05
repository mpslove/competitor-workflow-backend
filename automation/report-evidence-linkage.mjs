// Identity/time/source-data integrity is checked by the outer input receipt.
// Archive status and notes are supplied context, not newly introduced market
// evidence. A report may express them in prose without repeating their ref IDs.
const CONTEXT_REFS = new Set(['archive.notes','archive.productStatus']);
export function reportEvidenceLinkage(parts, index = {}) {
  const errors = [], contextRefs = [];
  if (!parts?.bundled) return {errors,contextRefs};
  for (const [ref, evidence] of Object.entries(index)) {
    if (!parts.brief.includes(ref) || parts.full.includes(ref)) continue;
    if (CONTEXT_REFS.has(ref) && evidence?.ref === ref &&
        evidence.sourceType === 'user_archive_input' &&
        typeof evidence.value === 'string' && evidence.value.trim()) {
      contextRefs.push(ref);
    } else errors.push('简报引用未出现在完整分析中：'+ref);
  }
  return {errors,contextRefs};
}
