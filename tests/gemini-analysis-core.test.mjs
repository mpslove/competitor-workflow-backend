import assert from "node:assert/strict";
import test from "node:test";
import { buildGeminiVideoPrompt, extractGeminiAnalysisJson, normalizeGeminiAnalysis } from "../automation/gemini-analysis-core.mjs";

const video = {
  videoId: "7000000000000000001",
  videoUrl: "https://www.tiktok.com/@test/video/7000000000000000001",
  title: "TWS commute test",
  productName: "TWS 测试耳机",
  creator: "creator-a",
  market: "US",
  views: 20000,
  orders: 101,
  gmv: 1500,
};

function fixture() {
  return {
    schemaVersion: "growth-video-analysis.v1",
    provider: "gemini-api",
    modelLabel: "Gemini Flash",
    sourceVideo: { videoId: video.videoId },
    shotBreakdown: [{ index: 1, start: 0, end: 2, visual: "佩戴展示" }],
    creativeDirections: Array.from({ length: 8 }, (_, index) => ({ id: `dir_${index + 1}`, name: `方向 ${index + 1}` })),
    seedancePayload: { ratio: "9:16", variants: 3, selectedDirectionIds: ["dir_1", "dir_2", "dir_3"] },
  };
}

test("生成只允许真实视频证据的 Gemini 结构化提示", () => {
  const prompt = buildGeminiVideoPrompt(video);
  assert.match(prompt, /逐秒分析本条已上传的真实视频/);
  assert.match(prompt, /VIDEO_NOT_READABLE/);
  assert.match(prompt, new RegExp(video.videoId));
  assert.match(prompt, /creativeDirections/);
});

test("解析 Gemini JSON 代码块并补齐增长工作台来源字段", () => {
  const raw = `说明文字\n\n\`\`\`json\n${JSON.stringify(fixture())}\n\`\`\``;
  const parsed = extractGeminiAnalysisJson(raw);
  const result = normalizeGeminiAnalysis(parsed, video, { modelLabel: "gemini-test-model" });
  assert.equal(result.sourceVideo.videoId, video.videoId);
  assert.equal(result.sourceVideo.product, video.productName);
  assert.equal(result.provider, "gemini-api");
  assert.equal(result.creativeDirections.length, 8);
  assert.equal(result.modelLabel, "gemini-test-model");
});

test("规范化 Gemini 偶发的字符串型复刻证据和联动解释", () => {
  const result = normalizeGeminiAnalysis({
    ...fixture(),
    replicability: {
      structureSimplicity: 90, creatorIndependence: 95, productTransferability: 85,
      shootingEase: 90, proofReproducibility: 80, finalScore: 88,
      evidence: "桌面拍摄容易复刻", blockers: "需要直观功能反馈",
    },
    structurePattern: { label: "多功能演示", hook: "痛点", body: "演示", proof: "实拍", cta: "购买", shotRecipe: "拆包；演示；CTA" },
    productVideoLinkage: { logic: "内容演示驱动转化", evidenceGap: "缺少商品日快照" },
  }, video);
  assert.deepEqual(result.replicability.evidence, ["桌面拍摄容易复刻"]);
  assert.deepEqual(result.structurePattern.shotRecipe, ["拆包；演示；CTA"]);
  assert.equal(result.productVideoLinkage.conclusion, "内容演示驱动转化");
  assert.deepEqual(result.productVideoLinkage.missingData, ["缺少商品日快照"]);
});

test("拒绝未读取视频或缺少镜头的推测性结果", () => {
  assert.throws(() => normalizeGeminiAnalysis({ error:"VIDEO_NOT_READABLE" }, video), /未能读取/);
  assert.throws(() => normalizeGeminiAnalysis({ ...fixture(), shotBreakdown:[] }, video), /镜头时间轴/);
});
