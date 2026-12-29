import { describe, expect, it, vi } from 'vitest';
import {
  buildDirectReadingMessages,
  buildDualEngineProposal,
  DEFAULT_STRATEGY_CONFIG,
  fetchProviderModels,
  parseSseStream,
  sanitizeSecretText,
  streamAiCompletion,
  type HttpTransport
} from '../src/index.js';
import { consumeSseStream } from '../src/sse-client.js';
import { divine } from '@yijing/core';
import type { VerificationAnalytics } from '@yijing/contracts';

const emptyAnalytics: VerificationAnalytics = {
  totalReadings: 0,
  verifiedCount: 0,
  pendingCount: 0,
  accuracyRate: 0,
  strictAccuracyRate: 0,
  averageScore: null,
  outcomeDistribution: { accurate: 0, partial: 0, inaccurate: 0, pending: 0 },
  timingDistribution: { early: 0, exact: 0, late: 0, missed: 0, na: 0 },
  byMode: [],
  byCategory: [],
  byStrategyVersion: [],
  feedbackTagCounts: [],
  suggestOptimize: false
};

describe('Phase 3 AI P1 regressions', () => {
  it('handles split \\r\\n across chunks in parseSseStream without leaving trailing \\r', async () => {
    async function* splitChunks() {
      yield 'data: {"choices":[{"delta":{"content":"你好"}}]}\r';
      yield '\n\r';
      yield '\ndata: [DONE]\r\n\r\n';
    }
    const gen = parseSseStream('openai', splitChunks(), 'test-model');
    const events: string[] = [];
    let step = await gen.next();
    while (!step.done) {
      if (step.value.type === 'delta') events.push(step.value.text);
      step = await gen.next();
    }
    expect(events).toEqual(['你好']);
    expect(step.value.text).toBe('你好');
  });

  it('closes the underlying SSE generator when onDelta callback throws', async () => {
    let finallyRan = false;
    const transport: HttpTransport = {
      async request() {
        throw new Error('unexpected request');
      },
      async stream() {
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          async text() { return ''; },
          async *stream() {
            try {
              yield 'data: {"choices":[{"delta":{"content":"first"}}]}\n\n';
              yield 'data: {"choices":[{"delta":{"content":"second"}}]}\n\n';
            } finally {
              finallyRan = true;
            }
          }
        };
      }
    };

    await expect(streamAiCompletion(
      {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test-1234567890',
        model: 'gpt-4.1'
      },
      {
        messages: [{ role: 'user', content: 'hi' }],
        transport,
        onDelta: () => {
          throw new Error('ui callback crashed');
        }
      }
    )).rejects.toThrow('ui callback crashed');
    expect(finallyRan).toBe(true);
  });

  it('strips trailing /messages for Anthropic model discovery and drains Ollama error body', async () => {
    const requestedUrls: string[] = [];
    const anthropicTransport: HttpTransport = {
      async request(req) {
        requestedUrls.push(req.url);
        return {
          ok: true,
          status: 200,
          headers: {},
          async text() { return ''; },
          async json<T>() { return { data: [{ id: 'claude-sonnet-4' }] } as T; }
        };
      },
      async stream() { throw new Error('unused'); }
    };
    const anthRes = await fetchProviderModels(
      {
        provider: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1/messages',
        apiKey: 'sk-ant-1234567890'
      },
      { transport: anthropicTransport }
    );
    expect(requestedUrls[0]).toBe('https://api.anthropic.com/v1/models');
    expect(anthRes.models).toEqual(['claude-sonnet-4']);

    const drainSpy = vi.fn(async () => 'ollama error body');
    const ollamaTransport: HttpTransport = {
      async request() {
        return {
          ok: false,
          status: 500,
          headers: {},
          text: drainSpy,
          async json<T>() { return {} as T; }
        };
      },
      async stream() { throw new Error('unused'); }
    };
    await fetchProviderModels(
      { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
      { transport: ollamaTransport }
    );
    expect(drainSpy).toHaveBeenCalledTimes(2);
  });

  it('enforces maxLineBytes/maxTotalBytes and single-space data: stripping in consumeSseStream', async () => {
    const payloads: string[] = [];
    await consumeSseStream<string>(
      ['data:  two-spaces\n\n'],
      (item) => { payloads.push(item); },
      { parse: (d) => d }
    );
    expect(payloads).toEqual([' two-spaces']);

    await expect(consumeSseStream(
      ['data: ' + 'x'.repeat(128) + '\n\n'],
      () => {},
      { maxLineBytes: 32, parse: (d) => d }
    )).rejects.toThrow(/单行超过大小上限/);

    await expect(consumeSseStream(
      ['data: 12345678\n\n', 'data: 12345678\n\n'],
      () => {},
      { maxTotalBytes: 20, parse: (d) => d }
    )).rejects.toThrow(/总大小上限/);
  });

  it('re-throws AbortError and returns usage from buildDualEngineProposal', async () => {
    const ac = new AbortController();
    const abortTransport: HttpTransport = {
      async request() {
        ac.abort();
        throw new DOMException('Aborted', 'AbortError');
      },
      async stream() { throw new Error('unused'); }
    };
    await expect(buildDualEngineProposal(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-1234567890', model: 'gpt-4.1' },
      { version: 1, config: structuredClone(DEFAULT_STRATEGY_CONFIG) },
      emptyAnalytics,
      [],
      { transport: abortTransport, signal: ac.signal }
    )).rejects.toThrow();

    const usagePayload = {
      choices: [{ message: { content: JSON.stringify({ proposedPatch: { liuyaoWeights: { movingLineWeight: 1.5 } }, changeSummary: 'test' }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
    };
    const usageTransport: HttpTransport = {
      async request() {
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'application/json' },
          async text() { return JSON.stringify(usagePayload); },
          async json<T>() { return usagePayload as T; }
        };
      },
      async stream() { throw new Error('unused'); }
    };
    const res = await buildDualEngineProposal(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-1234567890', model: 'gpt-4.1' },
      { version: 1, config: structuredClone(DEFAULT_STRATEGY_CONFIG) },
      emptyAnalytics,
      [],
      { transport: usageTransport }
    );
    expect(res.analyzerMode).toBe('ai');
    expect(res.usage?.totalTokens).toBe(150);
  });

  it('redacts quoted x-api-key values and filters forbidden liuyao terms from meihua systemHistory', () => {
    expect(sanitizeSecretText('header x-api-key: "secret-key-999" failed')).not.toContain('secret-key-999');
    expect(sanitizeSecretText('header x-api-key: "secret-key-999" failed')).toContain('x-api-key: ***');
    expect(sanitizeSecretText("x-api-key='secret-key-888'")).not.toContain('secret-key-888');
    expect(sanitizeSecretText("x-api-key='secret-key-888'")).toContain('x-api-key=***');

    const meihuaChart = divine({ mode: 'meihua', method: 'numbers', numbers: [3, 5] });
    const built = buildDirectReadingMessages(meihuaChart, null, {
      history: [
        { role: 'system', content: '参考六亲与世应旺衰判断' },
        { role: 'system', content: '重点观察体用生克与时令旺衰' }
      ]
    });
    expect(built.systemPrompt).not.toContain('参考六亲与世应旺衰判断');
    expect(built.systemPrompt).toContain('重点观察体用生克与时令旺衰');
  });
});
