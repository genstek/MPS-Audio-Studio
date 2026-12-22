// One adapter per provider: where the request goes, its headers and body, and how to read the answer.
// Shapes were checked against the vendors' reference pages on 2026-12-22 (docs/ai/GATEWAY.md); no
// provider was called. Addresses are fixed here: nothing in a request or setting can change the host.
// No adapter ever sends a `tools` field, and an answer that asks for a tool is refused.
import { HttpError } from '../http.js';

const bad = (code, message) => { throw new HttpError(502, code, message); };
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = v => (Array.isArray(v) ? v : bad('invalid_response', 'The provider sent an answer in an unexpected format.'));
const count = v => (Number.isInteger(v) && v >= 0 ? v : null);
const usage = (input, output) => (count(input) === null || count(output) === null ? null : { inputTokens: input, outputTokens: output });
const truncated = () => bad('truncated_response', 'The answer was cut off at the length limit, so it was not used.');
const refused = () => bad('provider_refused', 'The provider declined to answer this request.');
const toolCall = () => bad('tool_call_refused', 'The provider asked to run a tool. Tools are disabled, so the answer was not used.');

// OpenAI and xAI share the Responses format.
const responsesBody = ({ model, system, user, maxOutputTokens }) => ({ model, instructions: system, input: user, max_output_tokens: maxOutputTokens, store: false });
function readResponses(json) {
  const output = list(json.output);
  if (output.some(item => !['message', 'reasoning'].includes(item?.type))) toolCall();
  if (json.status === 'incomplete') { if (json.incomplete_details?.reason === 'content_filter') refused(); truncated(); }
  if (json.status !== 'completed') bad('invalid_response', 'The provider did not complete the answer.');
  const parts = output.filter(item => item.type === 'message').flatMap(item => list(item.content));
  if (parts.some(part => part?.type === 'refusal')) refused();
  return { text: parts.filter(part => part?.type === 'output_text').map(part => part.text).join(''), usage: usage(json.usage?.input_tokens, json.usage?.output_tokens) };
}

export const ADAPTERS = Object.freeze({
  openai: {
    host: 'api.openai.com',
    path: () => '/v1/responses',
    headers: key => ({ Authorization: `Bearer ${key}` }),
    body: responsesBody,
    read: readResponses,
  },
  'xai-grok': {
    host: 'api.grok.com',
    path: () => '/v1/responses',
    headers: key => ({ Authorization: `Bearer ${key}` }),
    body: responsesBody,
    read: readResponses,
  },
  anthropic: {
    host: 'api.anthropic.com',
    path: () => '/v1/messages',
    headers: key => ({ Authorization: `Bearer ${key}`, 'anthropic-version': '2026-10-21' }),
    body: ({ model, system, user, maxOutputTokens }) => ({ model, system, max_tokens: maxOutputTokens, messages: [{ role: 'user', content: user }] }),
    read(json) {
      const content = list(json.content);
      if (json.stop_reason === 'refusal') refused();
      if (json.stop_reason === 'tool_use' || content.some(part => !['text', 'thinking', 'redacted_thinking'].includes(part?.type))) toolCall();
      if (['max_tokens', 'model_context_window_exceeded'].includes(json.stop_reason)) truncated();
      if (!['end_turn', 'stop_sequence'].includes(json.stop_reason)) bad('invalid_response', 'The provider did not complete the answer.');
      return { text: content.filter(part => part.type === 'text').map(part => part.text).join(''), usage: usage(json.usage?.input_tokens, json.usage?.output_tokens) };
    },
  },
  'google-gemini': {
    host: 'generativelanguage.googleapis.com',
    path: model => `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    // The key goes in the header, never in the address, so it cannot end up in an access log.
    headers: key => ({ 'x-goog-api-key': key }),
    body: ({ system, user, maxOutputTokens }) => ({
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens }, store: false,
    }),
    read(json) {
      if (json.promptFeedback?.blockReason) refused();
      const [candidate] = list(json.candidates);
      const parts = list(candidate?.content?.parts ?? []);
      if (parts.some(part => typeof part?.text !== 'string')) toolCall();
      if (candidate?.finishReason === 'MAX_TOKENS') truncated();
      if (['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'RECITATION'].includes(candidate?.finishReason)) refused();
      if (candidate?.finishReason !== 'STOP') bad('invalid_response', 'The provider did not complete the answer.');
      const u = json.usageMetadata;
      return { text: parts.filter(part => part.thought !== true).map(part => part.text).join(''), usage: usage(u?.promptTokenCount, count(u?.candidatesTokenCount) === null ? null : u.candidatesTokenCount + (count(u.thoughtsTokenCount) ?? 0)) };
    },
  },
});

export function readAnswer(providerId, json) {
  if (!isObj(json)) bad('invalid_response', 'The provider sent an answer in an unexpected format.');
  const answer = ADAPTERS[providerId].read(json);
  if (typeof answer.text !== 'string' || !answer.text.trim()) bad('invalid_response', 'The provider sent an empty answer.');
  return answer;
}
