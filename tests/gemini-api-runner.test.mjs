import assert from "node:assert/strict";
import test from "node:test";
import { analyzeAssetWithGeminiApi, sanitizeGeminiError } from "../automation/gemini-api-runner.mjs";

const video = {
  videoId: "7111111111111111111",
  videoUrl: "https://www.tiktok.com/@fixture/video/7111111111111111111",
  title: "API 视频测试",
  productName: "测试商品",
  market: "US",
};

function analysisFixture() {
  return {
    schemaVersion: "growth-video-analysis.v1",
    provider: "gemini-api",
    modelLabel: "fixture-model",
    sourceVideo: { videoId: video.videoId },
    shotBreakdown: [{ index: 1, start: 0, end: 2, duration: 2, visual: "商品近景" }],
    creativeDirections: Array.from({ length: 8 }, (_, index) => ({ id: `dir_${index + 1}`, name: `方向 ${index + 1}` })),
    seedancePayload: { ratio: "9:16", variants: 3, selectedDirectionIds: ["dir_1", "dir_2", "dir_3"] },
  };
}

test("通过 Files API 分析视频、要求结构化 JSON 并删除远程临时文件", async () => {
  const calls = { upload: [], get: [], generate: [], delete: [], progress: [] };
  const client = {
    files: {
      async upload(input) { calls.upload.push(input); return { name: "files/test-video", uri: "https://files.example/test", mimeType: "video/mp4", state: "PROCESSING" }; },
      async get(input) { calls.get.push(input); return { name: "files/test-video", uri: "https://files.example/test", mimeType: "video/mp4", state: "ACTIVE" }; },
      async delete(input) { calls.delete.push(input); return {}; },
    },
    models: {
      async generateContent(input) { calls.generate.push(input); return { text: JSON.stringify(analysisFixture()), modelVersion: "gemini-api-test" }; },
    },
  };
  const result = await analyzeAssetWithGeminiApi(
    { file: "/tmp/video-fixture.mp4", sizeBytes: 456_789, temporary: true },
    video,
    async (phase, message) => calls.progress.push({ phase, message }),
    { apiKey: "test-key-not-real", model: "gemini-test", client },
  );
  assert.equal(calls.upload.length, 1);
  assert.equal(calls.get.length, 1);
  assert.equal(calls.generate.length, 3);
  assert.equal(calls.delete.length, 1);
  assert.equal(calls.generate[0].config.responseMimeType, "application/json");
  assert.equal(calls.generate[0].config.responseJsonSchema.properties.provider.enum[0], "gemini-api");
  assert.ok(calls.generate[1].config.responseJsonSchema.properties.sellingPoints);
  assert.ok(calls.generate[2].config.responseJsonSchema.properties.creativeDirections);
  assert.equal(result.provider, "gemini-api");
  assert.equal(result.modelLabel, "gemini-api-test");
  assert.equal(result.sourceAsset.sizeBytes, 456_789);
  assert.ok(calls.progress.some(item => item.message.includes("不再打开 Gemini 网页")));
});

test("Gemini 错误不会泄露 API Key", () => {
  const secret = "AIzaSecretValueThatMustNeverAppear123456";
  const error = sanitizeGeminiError(new Error(`request failed?key=${secret}`), secret);
  assert.doesNotMatch(error.message, new RegExp(secret));
  assert.match(error.message, /REDACTED/);
});
