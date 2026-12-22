import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildChatContext, contextKey, outboundPreview } from '../../src/ai/chat-contract.js';
import { aiConfigFromEnv } from '../../server/ai/config.js';
import { APPROVAL_MS } from '../../server/ai/gateway.js';
import { configFromEnv } from '../../server/config.js';
import { client, signedInUser, startTestServer } from './helpers.js';

// LAS-121/165: the AI gateway against a fake provider on this computer. No provider is contacted and
// the keys below are dummies that work nowhere.
const KEYS = { openai: 'dummy-openai-key-0001', anthropic: 'dummy-anthropic-key-0002', 'google-gemini': 'dummy-gemini-key-0003', 'xai-grok': 'dummy-xai-key-0004' };
const ENV = {
  MPS_AI_GATEWAY: '1', MPS_AI_MAX_OUTPUT_TOKENS: '512', MPS_AI_DAILY_REQUESTS_PER_USER: '20', MPS_AI_DAILY_TOKENS_PER_USER: '200000', MPS_AI_DAILY_TOKENS_TOTAL: '400000', MPS_AI_TIMEOUT_MS: '1500',
  MPS_AI_OPENAI_KEY: KEYS.openai, MPS_AI_OPENAI_MODELS: 'test-openai,test-openai-2', MPS_AI_ANTHROPIC_KEY: KEYS.anthropic, MPS_AI_ANTHROPIC_MODELS: 'test-claude',
  MPS_AI_GEMINI_KEY: KEYS['google-gemini'], MPS_AI_GEMINI_MODELS: 'test-gemini', MPS_AI_XAI_KEY: KEYS['xai-grok'], MPS_AI_XAI_MODELS: 'test-grok',
};
const MODEL = { openai: 'test-openai', anthropic: 'test-claude', 'google-gemini': 'test-gemini', 'xai-grok': 'test-grok' };
const HOST = { openai: 'api.openai.com', anthropic: 'api.anthropic.com', 'google-gemini': 'generativelanguage.googleapis.com', 'xai-grok': 'api.grok.com' };
const IDS = Object.keys(KEYS);
const PRIVATE = 'zebra-question-about-the-chorus';

const context = buildChatContext({ track: { sampleRate: 48000, channels: 2, duration: 10 }, file: { name: 'Secret Song.wav' }, chainRevision: 'abcd1234', projectId: 'p1', mediaId: 'chat-media-1' });
const request = outboundPreview(context, PRIVATE);
const input = (provider, extra = {}) => ({ provider, model: MODEL[provider], contextKey: contextKey(context), request, ...extra });

const GOOD = JSON.stringify({ explanation: 'Try a small cut.', risks: ['May thin the vocal.'], actions: [{ capability: 'master-eq', label: 'Low-mid cut', detail: 'Less build-up.', proposal: { schema: 'mps-ai-eq-proposal', version: 1, scope: 'master', edits: [{ channel: 'linked', index: null, enabled: true, type: 'bell', frequency: 250, gain: -2, q: 1 }], reason: 'Build-up', limitations: 'Whole file' } }] });
const responses = (text, extra = {}) => ({ status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 100, output_tokens: 20 }, ...extra });
const ANSWER = {
  openai: responses, 'xai-grok': responses,
  anthropic: (text, extra) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 }, ...extra }),
  'google-gemini': (text, extra = {}) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP', ...extra }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }),
};

let fake, server, seen, reply;
beforeEach(async () => {
  seen = [];
  reply = (req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(ANSWER[seen.at(-1).provider](GOOD)));
  fake = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; }).on('end', () => { Object.assign(seen.at(-1), { path: req.url, method: req.method, headers: req.headers, body: JSON.parse(body) }); reply(req, res); });
  });
  await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  await server?.stop();
  server = null;
  fake.closeAllConnections();
  await new Promise(resolve => fake.close(resolve));
});

// The gateway believes it talks to the vendor; the request really goes to the fake server.
const fetchImpl = (address, options) => {
  const url = new URL(address);
  seen.push({ provider: IDS.find(id => HOST[id] === url.host), protocol: url.protocol, host: url.host, redirect: options.redirect });
  return fetch(`http://127.0.0.1:${fake.address().port}${url.pathname}${url.search}`, options);
};
async function start(env = {}) {
  server = await startTestServer({ ai: aiConfigFromEnv({ ...ENV, ...env }) }, { aiTransport: { fetchImpl, retryBaseMs: 1 } });
  return signedInUser(server, 'user@example.test');
}
const post = (user, path, body, options) => user.request(`/api/ai/${path}`, { method: 'POST', body, ...options });
async function ask(user, provider, change = {}) {
  const ready = await post(user, 'prepare', input(provider));
  expect(ready.status).toBe(201);
  return post(user, 'send', { ...input(provider), approval: ready.data.approval, digest: ready.data.digest, ...change });
}

describe('configuration fails closed', () => {
  test('off by default; on needs every limit, a key with its models, and HTTPS on a public address', () => {
    expect(configFromEnv({}).ai).toBeNull();
    expect(aiConfigFromEnv({ ...ENV, MPS_AI_GATEWAY: 'yes' })).toBeNull();
    for (const name of ['MPS_AI_MAX_OUTPUT_TOKENS', 'MPS_AI_DAILY_REQUESTS_PER_USER', 'MPS_AI_DAILY_TOKENS_PER_USER', 'MPS_AI_DAILY_TOKENS_TOTAL', 'MPS_AI_TIMEOUT_MS']) {
      for (const value of [undefined, '', '0', '-1', '1.5', 'lots', '1e99']) expect(() => aiConfigFromEnv({ ...ENV, [name]: value }), `${name}=${value}`).toThrow(name);
    }
    expect(() => aiConfigFromEnv({ ...ENV, MPS_AI_OPENAI_MODELS: '' })).toThrow('MPS_AI_OPENAI_MODELS');
    expect(() => aiConfigFromEnv({ ...ENV, MPS_AI_OPENAI_MODELS: '../x' })).toThrow('MPS_AI_OPENAI_MODELS');
    expect(() => aiConfigFromEnv({ ...ENV, MPS_AI_OPENAI_KEY: undefined })).toThrow('MPS_AI_OPENAI_KEY');
    expect(() => aiConfigFromEnv({ ...ENV, MPS_HOST: '0.0.0.0' })).toThrow('MPS_COOKIE_SECURE');
    let message = '';
    try { aiConfigFromEnv({ ...ENV, MPS_AI_OPENAI_KEY: 'has a space in it' }); } catch (error) { message = error.message; }
    expect(message).toContain('MPS_AI_OPENAI_KEY');
    expect(message).not.toContain('has a space');
    expect(JSON.stringify(aiConfigFromEnv(ENV))).not.toContain('dummy');
  });

  test('switched off: nothing is configured and nothing can be prepared or sent', async () => {
    server = await startTestServer({}, { aiTransport: { fetchImpl } });
    const user = await signedInUser(server, 'user@example.test');
    const { data } = await user.request('/api/ai/capabilities');
    expect(data.enabled).toBe(false);
    expect(data.providers.map(p => p.status)).toEqual(Array(4).fill('Not configured'));
    expect((await post(user, 'prepare', input('openai'))).data.error).toBe('ai_disabled');
    expect((await post(user, 'send', input('openai'))).data.error).toBe('ai_disabled');
    expect(seen).toEqual([]);
  });

  test('a provider without a key is "Not configured" and there is no fallback to another one', async () => {
    const user = await start({ MPS_AI_XAI_KEY: undefined, MPS_AI_XAI_MODELS: undefined });
    const { data } = await user.request('/api/ai/capabilities');
    expect(data.providers.find(p => p.id === 'xai-grok')).toEqual({ id: 'xai-grok', label: 'Grok', configured: false, status: 'Not configured', models: [] });
    expect((await post(user, 'prepare', input('xai-grok'))).data.error).toBe('not_configured');
    expect(seen).toEqual([]);
  });
});

describe('request to each provider', () => {
  const EXPECTED = {
    openai: { path: '/v1/responses', auth: ['authorization', `Bearer ${KEYS.openai}`], user: b => b.input, system: b => b.instructions, max: b => b.max_output_tokens, store: b => b.store },
    'xai-grok': { path: '/v1/responses', auth: ['authorization', `Bearer ${KEYS['xai-grok']}`], user: b => b.input, system: b => b.instructions, max: b => b.max_output_tokens, store: b => b.store },
    anthropic: { path: '/v1/messages', auth: ['authorization', `Bearer ${KEYS.anthropic}`], user: b => b.messages[0].content, system: b => b.system, max: b => b.max_tokens, store: () => false },
    'google-gemini': { path: '/v1beta/models/test-gemini:generateContent', auth: ['x-goog-api-key', KEYS['google-gemini']], user: b => b.contents[0].parts[0].text, system: b => b.systemInstruction.parts[0].text, max: b => b.generationConfig.maxOutputTokens, store: b => b.store },
  };
  test.each(IDS)('%s: documented shape, key only in its header, no tools, checked answer', async id => {
    const user = await start();
    const ready = await post(user, 'prepare', input(id));
    expect(ready.data.recipient).toMatchObject({ provider: id, host: HOST[id], model: MODEL[id] });
    expect(ready.data.payload.request).toEqual(request); // what is shown is what is sent
    expect(seen).toEqual([]); // preparing sends nothing
    const result = await post(user, 'send', { ...input(id), approval: ready.data.approval, digest: ready.data.digest });
    expect(result.status).toBe(200);
    expect(seen).toHaveLength(1);
    const [sent] = seen;
    const want = EXPECTED[id];
    expect(sent).toMatchObject({ protocol: 'https:', host: HOST[id], path: want.path, method: 'POST', redirect: 'manual' });
    expect(sent.headers[want.auth[0]]).toBe(want.auth[1]);
    expect(JSON.parse(want.user(sent.body))).toEqual(request);
    expect(want.system(sent.body)).toBe(ready.data.payload.instructions);
    expect(want.max(sent.body)).toBe(512);
    expect(want.store(sent.body)).toBe(false);
    expect(sent.body.tools).toBeUndefined();
    expect(JSON.stringify([sent.path, sent.body])).not.toMatch(/dummy|Secret Song/);
    if (id === 'anthropic') expect(sent.headers['anthropic-version']).toBe('2026-10-21');
    expect(result.data.reply).toMatchObject({ provider: id, explanation: 'Try a small cut.', evidence: [], actions: [{ capability: 'master-eq', executable: false }] });
    expect(result.data.proposals[0].edits[0]).toMatchObject({ frequency: 250, gain: -2 });
    expect(result.data).toMatchObject({ contextKey: contextKey(context), model: MODEL[id], usage: { inputTokens: 100, outputTokens: 20 } });
    expect(JSON.stringify(result.data)).not.toContain('dummy');
  });

  const UNUSABLE = {
    openai: [[responses(GOOD, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'truncated_response'], [responses(GOOD, { output: [{ type: 'function_call' }] }), 'tool_call_refused'], [responses(GOOD, { output: [{ type: 'message', content: [{ type: 'refusal' }] }] }), 'provider_refused'], [responses(GOOD, { status: 'failed' }), 'invalid_response']],
    'xai-grok': [[responses(GOOD, { status: 'incomplete' }), 'truncated_response'], [responses(GOOD, { output: [{ type: 'web_search_call' }] }), 'tool_call_refused']],
    anthropic: [[ANSWER.anthropic(GOOD, { stop_reason: 'max_tokens' }), 'truncated_response'], [ANSWER.anthropic(GOOD, { stop_reason: 'tool_use' }), 'tool_call_refused'], [ANSWER.anthropic(GOOD, { stop_reason: 'refusal' }), 'provider_refused'], [ANSWER.anthropic(GOOD, { stop_reason: 'pause_turn' }), 'invalid_response']],
    'google-gemini': [[ANSWER['google-gemini'](GOOD, { finishReason: 'MAX_TOKENS' }), 'truncated_response'], [ANSWER['google-gemini'](GOOD, { content: { parts: [{ functionCall: { name: 'x' } }] } }), 'tool_call_refused'], [ANSWER['google-gemini'](GOOD, { finishReason: 'SAFETY' }), 'provider_refused'], [{ promptFeedback: { blockReason: 'SAFETY' } }, 'provider_refused']],
  };
  test.each(IDS)('%s: cut-off, refused, tool-calling and malformed answers are never used', async id => {
    const user = await start();
    for (const [answer, code] of [...UNUSABLE[id], [{}, 'invalid_response'], [[], 'invalid_response'], [ANSWER[id](''), 'invalid_response']]) {
      reply = (req, res) => res.writeHead(200).end(JSON.stringify(answer));
      const result = await ask(user, id);
      expect([result.status, result.data.error], JSON.stringify(answer)).toEqual([502, code]);
      expect(result.data.reply).toBeUndefined();
      server.clock.now += 16 * 60_000;
    }
  });

  test('answers outside the agreed format are refused: prose, extra fields, claimed measurements, other actions, extreme EQ', async () => {
    const user = await start();
    const good = JSON.parse(GOOD);
    const [action] = good.actions;
    const edit = change => ({ ...good, actions: [{ ...action, proposal: { ...action.proposal, edits: [{ ...action.proposal.edits[0], ...change }] } }] });
    for (const text of ['Sure! Here you go', '[]', 'null', JSON.stringify({ ...good, evidence: [{ kind: 'measured', label: 'x', value: '1' }] }), JSON.stringify({ ...good, provider: 'local' }), JSON.stringify({ ...good, explanation: '' }),
      JSON.stringify({ ...good, actions: [{ ...action, executable: true }] }), JSON.stringify({ ...good, actions: [{ ...action, capability: 'master-limiter' }] }), JSON.stringify(edit({ gain: 99 })), JSON.stringify(edit({ run: 'x' }))]) {
      reply = (req, res) => res.writeHead(200).end(JSON.stringify(ANSWER.openai(text)));
      const result = await ask(user, 'openai');
      expect([result.status, result.data.error], text).toEqual([502, 'invalid_response']);
      server.clock.now += 16 * 60_000;
    }
  });
});

describe('approval', () => {
  test('one use, one user, one session, five minutes; a changed request is refused and burns it', async () => {
    const user = await start();
    const ready = async () => (await post(user, 'prepare', input('openai'))).data;
    const send = (who, approved, change = {}) => post(who, 'send', { ...input('openai'), approval: approved.approval, digest: approved.digest, ...change });

    expect((await post(user, 'send', input('openai'))).data.error).toBe('approval_required');
    const once = await ready();
    expect((await send(user, once)).status).toBe(200);
    expect((await send(user, once)).data.error).toBe('approval_required');
    expect(seen).toHaveLength(1);

    for (const change of [{ request: { ...request, userText: 'something else' } }, { model: 'test-openai-2' }, { provider: 'anthropic', model: 'test-claude' }, { contextKey: 'p1|chat-media-2|abcd1234' }, { contextKey: 'p1|chat-media-1|ffff0000' }, { digest: 'f'.repeat(64) }]) {
      const approved = await ready();
      expect((await send(user, approved, change)).data.error, JSON.stringify(change)).toBe('approval_mismatch');
      expect((await send(user, approved)).data.error).toBe('approval_required');
      server.clock.now += 16 * 60_000;
    }

    const other = await signedInUser(server, 'other@example.test');
    expect((await send(other, await ready())).data.error).toBe('approval_required');
    const sameUser = client(server);
    await sameUser.request('/api/auth/login', { method: 'POST', body: { email: 'user@example.test', password: 'correct horse battery' } });
    expect((await send(sameUser, await ready())).data.error).toBe('approval_required');

    const late = await ready();
    server.clock.now += APPROVAL_MS;
    expect((await send(user, late)).data.error).toBe('approval_required');
    expect(seen).toHaveLength(1);
  });

  test('signed-out, cross-site and header-less callers are refused, and so are unexpected contents', async () => {
    const user = await start();
    const anonymous = client(server);
    expect((await anonymous.request('/api/ai/capabilities')).status).toBe(401);
    for (const path of ['prepare', 'send']) {
      expect((await post(anonymous, path, input('openai'))).status).toBe(401);
      expect((await post(user, path, input('openai'), { headers: { Origin: 'http://evil.test' } })).data.error).toBe('csrf');
      const bare = client(server, { studioHeader: false });
      bare.cookie = user.cookie;
      expect((await post(bare, path, input('openai'))).data.error).toBe('csrf');
    }
    const with_ = change => input('openai', { request: { ...request, context: { ...request.context, ...change } } });
    for (const [body, error] of [
      [input('openai', { url: 'http://169.254.169.254/' }), 'unknown_field'], [input('openai', { baseUrl: 'x' }), 'unknown_field'],
      [input('openai', { model: 'other' }), 'unknown_model'], [input('openai', { model: '../../x' }), 'unknown_model'], [{ ...input('openai'), provider: 'evil.test' }, 'unknown_provider'], [{ ...input('openai'), provider: '__proto__' }, 'unknown_provider'],
      [input('openai', { request: { ...request, samples: [0.1] } }), 'invalid_request'], [with_({ fileName: 'Secret Song.wav' }), 'invalid_request'],
      [with_({ original: { integratedLufs: 'Secret Song.wav' } }), 'invalid_request'], [with_({ capabilities: [{ id: '/home/me', available: true, executable: false }] }), 'invalid_request'],
      [input('openai', { request: { ...request, userText: ' ' } }), 'invalid_request'], [input('openai', { request: { ...request, userText: 'x'.repeat(2001) } }), 'invalid_request'],
    ]) expect((await post(user, 'prepare', body)).data.error, JSON.stringify(body).slice(0, 120)).toBe(error);
    expect((await post(user, 'prepare', { padding: 'x'.repeat(40_000) })).status).toBe(413);
    expect(seen).toEqual([]);
  });
});

describe('provider failures', () => {
  test.each([[401, 502, 'provider_auth', 1], [403, 502, 'provider_auth', 1], [402, 502, 'provider_billing', 1], [404, 502, 'model_unavailable', 1], [400, 502, 'provider_rejected', 1],
    [429, 503, 'provider_rate_limited', 3], [500, 503, 'provider_unavailable', 1], [503, 503, 'provider_unavailable', 3], [529, 503, 'provider_unavailable', 3]])('HTTP %i → %i %s after %i attempt(s), without the provider\'s text', async (upstream, status, code, attempts) => {
    const user = await start();
    reply = (req, res) => res.writeHead(upstream).end(JSON.stringify({ error: { message: `leak ${KEYS.openai}` } }));
    const result = await ask(user, 'openai');
    expect([result.status, result.data.error, seen.length]).toEqual([status, code, attempts]);
    expect(JSON.stringify(result.data)).not.toMatch(/leak|dummy/);
  });

  test('a redirect is refused, not followed', async () => {
    const user = await start();
    reply = (req, res) => res.writeHead(307, { Location: '/elsewhere' }).end();
    expect((await ask(user, 'openai')).data.error).toBe('provider_redirect');
    expect(seen).toHaveLength(1);
  });

  test('a temporary refusal is retried under the same approval; a long Retry-After is not waited for', async () => {
    const user = await start();
    const answer = reply;
    reply = (req, res) => (seen.length < 2 ? res.writeHead(503).end() : answer(req, res));
    expect((await ask(user, 'openai')).status).toBe(200);
    expect(seen).toHaveLength(2);
    reply = (req, res) => res.writeHead(429, { 'Retry-After': '3600' }).end();
    expect((await ask(user, 'openai')).data.error).toBe('provider_rate_limited');
    expect(seen).toHaveLength(3);
  });

  test('timeout, cut connection, invalid JSON and an oversized answer each end once with their own error', async () => {
    const user = await start({ MPS_AI_TIMEOUT_MS: '1000' });
    for (const [answer, code] of [[() => {}, 'provider_timeout'], [(req, res) => res.destroy(), 'provider_unreachable'], [(req, res) => res.writeHead(200).end('<html>'), 'invalid_response'], [(req, res) => res.writeHead(200).end('x'.repeat(300 * 1024)), 'response_too_large']]) {
      const before = seen.length;
      reply = answer;
      expect((await ask(user, 'openai')).data.error).toBe(code);
      expect(seen.length - before, code).toBe(1);
    }
  });

  test('cancelling in the browser closes the provider connection and does not retry', async () => {
    const user = await start({ MPS_AI_TIMEOUT_MS: '60000' });
    const closed = new Promise(resolve => { reply = (req, res) => { res.on('close', resolve); started(); }; });
    let started;
    const arrived = new Promise(resolve => { started = resolve; });
    const { data } = await post(user, 'prepare', input('openai'));
    const cancel = new AbortController();
    const pending = fetch(`${server.url}/api/ai/send`, { method: 'POST', signal: cancel.signal, headers: { Cookie: user.cookie, 'X-MPS-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input('openai'), approval: data.approval, digest: data.digest }) }).catch(error => error.name);
    await arrived;
    cancel.abort();
    expect(await pending).toBe('AbortError');
    await closed;
    expect(seen).toHaveLength(1);
  });
});

describe('budget and privacy', () => {
  const usage = () => server.db.prepare('SELECT SUM(tokens) AS tokens, SUM(requests) AS requests FROM ai_usage').get();

  test('verified usage replaces the upper bound; without it the upper bound stays', async () => {
    const user = await start();
    await ask(user, 'openai');
    expect(usage()).toMatchObject({ tokens: 120, requests: 1 });
    reply = (req, res) => res.writeHead(200).end(JSON.stringify(ANSWER.openai(GOOD, { usage: undefined })));
    expect((await ask(user, 'openai')).data.usage).toBeNull();
    expect(usage().tokens).toBeGreaterThan(120 + 512);
    expect(server.db.prepare('SELECT tokens FROM ai_usage_total').get().tokens).toBe(usage().tokens);
  });

  test('the request, token and server budgets stop sending, and deleting an account does not refill the server budget', async () => {
    const user = await start({ MPS_AI_DAILY_REQUESTS_PER_USER: '1', MPS_AI_DAILY_TOKENS_TOTAL: '8000' });
    expect((await ask(user, 'openai')).status).toBe(200);
    expect((await post(user, 'prepare', input('openai'))).data.error).toBe('ai_quota');
    server.db.prepare('UPDATE ai_usage_total SET tokens = 7900').run();
    await user.request('/api/account', { method: 'DELETE', body: { password: 'correct horse battery' } });
    expect(server.db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get().n).toBe(0);
    const next = await signedInUser(server, 'next@example.test');
    expect((await post(next, 'prepare', input('openai'))).data.error).toBe('ai_budget');
    server.clock.now += 24 * 3600_000;
    const again = await signedInUser(server, 'again@example.test');
    expect((await post(again, 'prepare', input('openai'))).status).toBe(201);
    expect(seen).toHaveLength(1);
  });

  test('counts are kept for 90 days', async () => {
    const user = await start();
    await ask(user, 'openai');
    server.clock.now += 91 * 24 * 3600_000;
    const later = await signedInUser(server, 'later@example.test');
    await ask(later, 'openai');
    expect(server.db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get().n).toBe(1);
    expect(server.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_total').get().n).toBe(1);
  });

  test('retries stop when the budget would be exceeded', async () => {
    const user = await start();
    reply = (req, res) => { server.db.prepare('UPDATE ai_usage_total SET tokens = 400000').run(); res.writeHead(503).end(); };
    expect((await ask(user, 'openai')).data.error).toBe('ai_budget');
    expect(seen).toHaveLength(1);
  });

  test('no key, question, answer or approval code reaches the log or the data folder', async () => {
    const user = await start();
    const { data } = await post(user, 'prepare', input('anthropic'));
    await post(user, 'send', { ...input('anthropic'), approval: data.approval, digest: data.digest });
    reply = (req, res) => res.writeHead(500).end(`leak ${KEYS.anthropic}`);
    await ask(user, 'anthropic');
    const files = readdirSync(server.dataDir, { recursive: true }).map(name => join(server.dataDir, name)).filter(path => statSync(path).isFile()).map(path => readFileSync(path, 'latin1'));
    for (const secret of [...Object.values(KEYS), PRIVATE, 'Try a small cut.', data.approval, 'leak']) {
      expect(server.logs.join('\n')).not.toContain(secret);
      for (const text of files) expect(text).not.toContain(secret);
    }
  });
});
