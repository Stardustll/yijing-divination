import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_PRESETS, REASONING_EFFORT_PRESETS, callAiCompletion } from '../src/ai/provider.mjs';

const DEEPSEEK_CONFIG = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-flash'
};

/**
 * 用假 fetch 截获 callAiCompletion 实际下发的请求体。
 * @param {object} config - AI 配置。
 * @param {string} effort - 思考深度。
 * @returns {Promise<object>} 请求体 JSON。
 */
async function captureBody(config, effort) {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }] })
    };
  };
  try {
    await callAiCompletion(config, { messages: [{ role: 'user', content: 'ping' }], reasoningEffort: effort });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return captured;
}

test('DeepSeek 预设使用官网现行模型名与 1M 上下文', () => {
  const deepseek = PROVIDER_PRESETS.deepseek;
  assert.equal(deepseek.defaultModel, 'deepseek-flash');
  assert.deepEqual(deepseek.recommendedModels, ['deepseek-flash', 'deepseek-v4-pro']);
  assert.equal(deepseek.defaultContextWindow, 1048576);
  assert.doesNotMatch(JSON.stringify(deepseek), /deepseek-(chat|reasoner)/);
});

test('思考等级统一为小写规范令牌', () => {
  assert.deepEqual(REASONING_EFFORT_PRESETS.map((r) => r.id), ['auto', 'off', 'low', 'medium', 'high', 'max']);
  for (const preset of REASONING_EFFORT_PRESETS) assert.equal(preset.label, preset.id);
});

test('DeepSeek 按 thinking 开关加 reasoning_effort 下发思考控制', async () => {
  const off = await captureBody(DEEPSEEK_CONFIG, 'off');
  assert.deepEqual(off.thinking, { type: 'disabled' });
  assert.equal(Object.hasOwn(off, 'reasoning_effort'), false);

  const low = await captureBody(DEEPSEEK_CONFIG, 'low');
  assert.deepEqual(low.thinking, { type: 'enabled' });
  assert.equal(low.reasoning_effort, 'low');

  const max = await captureBody(DEEPSEEK_CONFIG, 'max');
  assert.equal(max.reasoning_effort, 'max');

  const medium = await captureBody(DEEPSEEK_CONFIG, 'medium');
  assert.equal(medium.reasoning_effort, 'high', 'DeepSeek 只认 low/high/max，medium 按官方映射下发 high');

  const auto = await captureBody(DEEPSEEK_CONFIG, 'auto');
  assert.equal(Object.hasOwn(auto, 'thinking'), false);
  assert.equal(Object.hasOwn(auto, 'reasoning_effort'), false);
});

test('其余 OpenAI 兼容端点只下发 low/medium/high，max 降级为 high', async () => {
  const openaiConfig = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-5' };

  const max = await captureBody(openaiConfig, 'max');
  assert.equal(max.reasoning_effort, 'high');

  const off = await captureBody(openaiConfig, 'off');
  assert.equal(Object.hasOwn(off, 'reasoning_effort'), false);
  assert.equal(Object.hasOwn(off, 'thinking'), false);
});

test('Gemini 的 off 使用最低合法预算 128，避免 2.5 Pro 拒绝 thinkingBudget 0', async () => {
  const geminiConfig = {
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: 'test-key',
    model: 'gemini-2.5-pro'
  };
  const off = await captureBody(geminiConfig, 'off');
  assert.equal(off.generationConfig.thinkingConfig.thinkingBudget, 128);
});
