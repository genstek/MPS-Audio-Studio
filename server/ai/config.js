// Operator settings of the AI gateway (LAS-121/165). OFF unless MPS_AI_GATEWAY=1, and every limit that
// can cost money must then be set explicitly: a missing or malformed value stops the server at start
// instead of falling back to a default. Provider keys come from the environment (a deployment secret
// store); they are held in a closure and never appear in the config object, an answer or a log.
export const AI_PROVIDERS = Object.freeze({
  openai: { label: 'OpenAI', env: 'OPENAI' },
  anthropic: { label: 'Claude', env: 'ANTHROPIC' },
  'google-gemini': { label: 'Gemini', env: 'GEMINI' },
  'xai-grok': { label: 'Grok', env: 'XAI' },
});

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function whole(env, name, min, max) {
  const value = Number(env[name]);
  if (!env[name] || !Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max} when the AI gateway is on.`);
  return value;
}

export function aiConfigFromEnv(env = process.env) {
  if (env.MPS_AI_GATEWAY !== '1') return null;
  const host = env.MPS_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) && env.MPS_COOKIE_SECURE !== '1') throw new Error('The AI gateway on a public address needs HTTPS: set MPS_COOKIE_SECURE=1 behind TLS.');
  const keys = new Map();
  const models = {};
  for (const [id, { env: name }] of Object.entries(AI_PROVIDERS)) {
    const key = env[`MPS_AI_${name}_KEY`];
    const list = (env[`MPS_AI_${name}_MODELS`] ?? '').split(',').map(m => m.trim()).filter(Boolean);
    if (!key && !list.length) continue;
    // Messages name the variable, never its value.
    if (!key || !/^[\x21-\x7e]{8,512}$/.test(key)) throw new Error(`MPS_AI_${name}_KEY is missing or malformed, but MPS_AI_${name}_MODELS is set.`);
    if (!list.length || list.length > 10 || !list.every(m => MODEL.test(m))) throw new Error(`MPS_AI_${name}_MODELS must list 1 to 10 model ids when MPS_AI_${name}_KEY is set.`);
    keys.set(id, key);
    models[id] = Object.freeze([...new Set(list)]);
  }
  return Object.freeze({
    models: Object.freeze(models),
    maxOutputTokens: whole(env, 'MPS_AI_MAX_OUTPUT_TOKENS', 64, 4096),
    dailyRequestsPerUser: whole(env, 'MPS_AI_DAILY_REQUESTS_PER_USER', 1, 1000),
    dailyTokensPerUser: whole(env, 'MPS_AI_DAILY_TOKENS_PER_USER', 1000, 10_000_000),
    dailyTokensTotal: whole(env, 'MPS_AI_DAILY_TOKENS_TOTAL', 1000, 100_000_000),
    timeoutMs: whole(env, 'MPS_AI_TIMEOUT_MS', 1000, 60_000),
    keyFor: id => keys.get(id) ?? null,
  });
}
