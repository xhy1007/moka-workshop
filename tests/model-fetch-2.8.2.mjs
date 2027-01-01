// 2.8.2 模型列表拉取回归测试
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let src = fs.readFileSync(path.join(ROOT, 'src/llmClient.js'), 'utf8');
src += '\nglobalThis.__LLM__ = { fetchRelayModels, extractModelIdsFromPayload, buildModelFetchCandidates, fetchModelsViaSTBackend };\n';

const storage = new Map();
const sandbox = {
  console, setTimeout, clearTimeout, structuredClone,
  URL, URLSearchParams, TextDecoder, TextEncoder, AbortController, Response, Headers, Request,
  window: { localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) } },
  getTopWin() { return this.window; },
  getRequestHeaders() { return { 'X-CSRF-Token': 'tok' }; },
  getSTContext() { return { chat: [] }; },
  fetch: async () => { throw new Error('fetch mock not set'); },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'llmClient.js' });
const LLM = sandbox.__LLM__;
assert.ok(LLM, 'should expose llm helpers');

// 1) 多种返回结构 + models/ 前缀
const ids = LLM.extractModelIdsFromPayload({ data: [{ id: 'b' }, { id: 'a' }, { name: 'models/c' }] });
assert.deepEqual(Array.from(ids), ['a', 'b', 'c']);
assert.deepEqual(Array.from(LLM.extractModelIdsFromPayload({ models: [{ id: 'm1' }] })), ['m1']);
assert.deepEqual(Array.from(LLM.extractModelIdsFromPayload({ result: { models: [{ model: 'm2' }] } })), ['m2']);
assert.deepEqual(Array.from(LLM.extractModelIdsFromPayload(['s2', 's1'])), ['s1', 's2']);

// 2) Base URL 候选：规范化失败时回退原始路径；# 强制原样
const cands = LLM.buildModelFetchCandidates('https://example.com/chat/completions');
assert.ok(cands.includes('https://example.com/v1'), '应有规范化 /v1 候选');
assert.ok(cands.includes('https://example.com'), '应有无 /v1 的原始候选');
assert.deepEqual(Array.from(LLM.buildModelFetchCandidates('https://example.com/v1/#')), ['https://example.com/v1']);

// 3) 直连 404 后回退原始路径；GET 不得带 Content-Type
const requests = [];
sandbox.fetch = async (url, opts = {}) => {
  requests.push({ url, opts });
  if (url === 'https://example.com/v1/models') return new Response('not found', { status: 404 });
  if (url === 'https://example.com/models') return new Response(JSON.stringify({ data: [{ id: 'model-x' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  return new Response('bad', { status: 500 });
};
const got = await LLM.fetchRelayModels('https://example.com/chat/completions', 'sk-test');
assert.deepEqual(Array.from(got), ['model-x']);
assert.equal(requests[0].opts.headers['Content-Type'], undefined, 'GET 请求不得附带 Content-Type');
assert.equal(requests[0].opts.headers.Accept, 'application/json');

// 4) 直连 CORS/网络失败时走酒馆后端代理
const calls = [];
sandbox.fetch = async (url, opts = {}) => {
  calls.push({ url, opts });
  if (url === '/api/backends/chat-completions/status') {
    return new Response(JSON.stringify({ models: [{ name: 'backend-model' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new TypeError('Failed to fetch');
};
const got2 = await LLM.fetchRelayModels('https://example.com/v1', 'sk-test');
assert.deepEqual(Array.from(got2), ['backend-model']);
const backendCall = calls.find((c) => c.url === '/api/backends/chat-completions/status');
assert.ok(backendCall, '应回退到酒馆后端');
const body = JSON.parse(backendCall.opts.body);
assert.equal(body.custom_url, 'https://example.com/v1');
assert.equal(body.custom_include_headers, 'Authorization: Bearer sk-test');
assert.equal(backendCall.opts.headers['X-CSRF-Token'], 'tok');

// 5) 空列表：返回 []，不抛错
sandbox.fetch = async (url) => {
  if (url === '/api/backends/chat-completions/status') return new Response(JSON.stringify({ data: [] }), { status: 200 });
  return new Response(JSON.stringify({ data: [] }), { status: 200 });
};
const got3 = await LLM.fetchRelayModels('https://example.com/v1', '');
assert.deepEqual(Array.from(got3), []);

// 6) Gemini 原生地址 401 后用 x-goog-api-key 重试
const geminiReqs = [];
sandbox.fetch = async (url, opts = {}) => {
  geminiReqs.push({ url, opts });
  if (opts.headers && opts.headers['x-goog-api-key']) {
    return new Response(JSON.stringify({ models: [{ name: 'models/gemini-x' }] }), { status: 200 });
  }
  return new Response('unauthorized', { status: 401 });
};
const got4 = await LLM.fetchRelayModels('https://generativelanguage.googleapis.com/v1beta/#', 'gem-key');
assert.deepEqual(Array.from(got4), ['gemini-x']);
const gemRetry = geminiReqs.find((r) => r.opts.headers && r.opts.headers['x-goog-api-key']);
assert.ok(gemRetry, '应使用 x-goog-api-key 重试');
assert.equal(gemRetry.opts.headers.Authorization, undefined);

console.log('PASS 2.8.2 model fetch: payload shapes + URL fallback + CORS backend + empty + Gemini key');
