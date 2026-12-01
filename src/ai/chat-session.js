import { ChatContractError, LOCAL_PROVIDER, buildChatRequest, providerById, sanitizeUserText, validateChatResponse } from './chat-contract.js';
import { contextFingerprint, describeChange } from './chat-context.js';

// LAS-120: session-local conversation state of the AI Co-Producer, independent of React. Messages live
// only in memory (never in storage, the project or a request log) and Clear removes them.
//
// Freshness: every reply records the context fingerprint (project, track, stems, settings revision)
// it was asked in. When the context changes, a pending reply is cancelled and marked stale, and every
// earlier reply is marked outdated for good — its actions can no longer preview or apply, even if the
// settings later return to the same revision. A reply that arrives after a cancel or a context change
// is dropped, so no stale answer can reach a new project or track.
export const MAX_MESSAGES = 200;

const NOTICE = {
  project: 'The project changed. Earlier answers refer to the previous project and can no longer be applied.',
  media: 'The track changed. Earlier answers refer to the previous track and can no longer be applied.',
  stems: 'The stems changed. Earlier answers were made for the previous stems.',
};
// A track appearing or disappearing reads differently from one track replacing another.
function noticeFor(change, previous, next) {
  if (change !== 'media') return NOTICE[change];
  if (!previous.mediaId) return 'A track was loaded. Earlier answers were made without it.';
  if (!next.mediaId) return 'The track was removed. Earlier answers refer to it and can no longer be applied.';
  return NOTICE.media;
}
const STALE = {
  project: 'Cancelled: the project changed while this answer was being prepared.',
  media: 'Cancelled: the track changed while this answer was being prepared.',
  stems: 'Cancelled: the stems changed while this answer was being prepared.',
  settings: 'Cancelled: your settings changed while this answer was being prepared, so its measurements would be out of date.',
};

// deps: respond(request, { signal, onStage }) → raw response (validated here); getEnv() → { context,
// privateNames } at the moment of sending; now() → ms timestamp.
export function createChatSession({ respond, getEnv = () => ({}), now = () => Date.now() }) {
  let state = Object.freeze({ messages: [], pending: null, context: null, fingerprint: null, lastRequest: null });
  let controller = null;
  let seq = 0;
  const listeners = new Set();
  const nextId = prefix => `${prefix}-${++seq}`;
  const set = patch => {
    state = Object.freeze({ ...state, ...patch });
    listeners.forEach(listener => listener());
  };
  const patched = (messages, id, patch) => messages.map(m => (m.id === id ? Object.freeze({ ...m, ...patch }) : m));
  const capped = messages => messages.slice(-MAX_MESSAGES);
  const abortPending = () => {
    const current = controller;
    controller = null;
    current?.abort();
  };

  // Keeps the session's view of the context current. Returns what changed ('project' | 'media' |
  // 'stems' | 'settings') or null.
  function setContext(context) {
    const fingerprint = contextFingerprint(context);
    if (state.context === null) {
      set({ context, fingerprint });
      return null;
    }
    if (fingerprint === state.fingerprint) {
      if (JSON.stringify(context) !== JSON.stringify(state.context)) set({ context });
      return null;
    }
    const change = describeChange(state.context, context) ?? 'settings';
    let messages = state.messages;
    if (state.pending) {
      abortPending();
      messages = patched(messages, state.pending.messageId, { status: 'stale', error: STALE[change], stage: null });
    }
    messages = messages.map(m => (m.role === 'assistant' && !m.outdated && m.fingerprint !== fingerprint ? Object.freeze({ ...m, outdated: true, outdatedBy: change }) : m));
    const notice = noticeFor(change, state.context, context);
    if (notice && messages.some(m => m.role !== 'system')) {
      messages = capped([...messages, Object.freeze({ id: nextId('msg'), role: 'system', text: notice, at: now() })]);
    }
    set({ messages, pending: null, context, fingerprint });
    return change;
  }

  // Sends one message. Resolves when the reply settles (done, error, cancelled or stale); rejects with
  // a ChatContractError when nothing was sent (empty, too long, busy, not connected, private data).
  async function send(text, { provider = LOCAL_PROVIDER } = {}) {
    if (state.pending) throw new ChatContractError('Wait for the current answer or cancel it first.', 'busy');
    const known = providerById(provider);
    if (!known) throw new ChatContractError(`Unknown provider “${String(provider)}”.`, 'invalid');
    if (!known.connected) throw new ChatContractError(`${known.label} is not connected — integration in LAS-121. Nothing was sent.`, 'not-connected');
    const env = getEnv() ?? {};
    if (env.context) setContext(env.context);
    const history = state.messages
      .filter(m => (m.role === 'user') || (m.role === 'assistant' && m.status === 'done'))
      .map(m => ({ role: m.role, text: m.role === 'user' ? m.text : m.response.explanation }));
    const request = buildChatRequest({ id: nextId('req'), text, provider, context: state.context ?? {}, history, privateNames: env.privateNames ?? [] });
    const user = Object.freeze({ id: nextId('msg'), role: 'user', text: sanitizeUserText(text), at: now() });
    const reply = Object.freeze({ id: nextId('msg'), role: 'assistant', status: 'pending', at: now(), provider, requestId: request.id, userMessageId: user.id, fingerprint: state.fingerprint, stage: null, outdated: false, actions: {} });
    const mine = new AbortController();
    controller = mine;
    set({ messages: capped([...state.messages, user, reply]), pending: { messageId: reply.id, requestId: request.id }, lastRequest: request });

    const current = () => state.pending?.requestId === request.id && !mine.signal.aborted;
    const finish = patch => {
      if (controller === mine) controller = null;
      set({ messages: patched(state.messages, reply.id, { stage: null, ...patch }), pending: null });
    };
    let raw;
    try {
      raw = await respond(request, {
        signal: mine.signal,
        onStage: stage => { if (current()) set({ messages: patched(state.messages, reply.id, { stage: String(stage).slice(0, 200) }) }); },
      });
    } catch (failure) {
      if (!current()) return; // cancelled or made stale meanwhile: already recorded
      finish(failure?.name === 'AbortError' ? { status: 'cancelled' } : { status: 'error', error: failure?.message || 'The answer could not be prepared.' });
      return;
    }
    if (!current()) return; // a late answer for a cancelled or outdated question is dropped
    let response;
    try {
      response = validateChatResponse(raw, { request });
    } catch (failure) {
      finish({ status: 'error', error: `The answer was refused by the contract check: ${failure.message}` });
      return;
    }
    finish({ status: 'done', response, answeredAt: now() });
  }

  function cancel() {
    const pending = state.pending;
    if (!pending) return false;
    abortPending();
    set({ messages: patched(state.messages, pending.messageId, { status: 'cancelled', stage: null }), pending: null });
    return true;
  }

  // Asks the question of a failed, cancelled or stale reply again, with the current context.
  function retry(messageId) {
    const reply = state.messages.find(m => m.id === messageId && m.role === 'assistant');
    const user = reply && state.messages.find(m => m.id === reply.userMessageId);
    if (!user) return Promise.reject(new ChatContractError('That question is no longer in the conversation.', 'invalid'));
    return send(user.text, { provider: reply.provider });
  }

  function clear() {
    abortPending();
    set({ messages: [], pending: null, lastRequest: null });
  }

  // Records what the user did with one action of a reply (applied, rejected), so it survives closing
  // and reopening the panel.
  function markAction(messageId, actionId, outcome) {
    const message = state.messages.find(m => m.id === messageId);
    if (!message) return;
    set({ messages: patched(state.messages, messageId, { actions: { ...message.actions, [actionId]: Object.freeze({ ...outcome }) } }) });
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    setContext,
    send,
    cancel,
    retry,
    clear,
    markAction,
  };
}
