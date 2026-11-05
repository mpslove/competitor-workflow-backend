import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function attachmentPlan(files, taskId) {
  const hashes = await Promise.all(files.map(async file => createHash('sha256').update(await readFile(file)).digest('hex')));
  const signature = createHash('sha256').update(JSON.stringify({files, hashes})).digest('hex');
  const batches = [];
  for (let i = 0; i < files.length; i += 10) batches.push(files.slice(i, i + 10));
  return { signature, batches: batches.map((files, index) => ({ files,
    message: `资料上传批次 ${index + 1}/${batches.length}；任务 ${taskId}；清单 ${signature}。\n本条仅上传资料，不是分析指令。资料尚未全部确认，请勿分析、总结或给出结论。只回复“本批资料已收到，等待最终分析指令”。只有收到本任务的最终分析指令后，才使用所有批次附件进行分析。`
  })) };
}

// Persist receipts only after the matching user message and completed reply are verified.
export async function deliverAttachmentBatches(plan, receipts, sendAndConfirm, save) {
  if (receipts?.signature && receipts.signature !== plan.signature) throw new Error('附件清单已变化，请创建新分析任务；未混用旧批次');
  let completed = receipts?.completed || 0;
  if (!Number.isInteger(completed) || completed < 0 || completed > plan.batches.length) throw new Error('附件批次进度无效');
  for (let index = completed; index < plan.batches.length; index++) {
    await sendAndConfirm(plan.batches[index], index);
    completed = index + 1;
    await save({signature: plan.signature, completed, total: plan.batches.length});
  }
  return completed;
}
