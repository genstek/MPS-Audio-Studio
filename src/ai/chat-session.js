import { MAX_USER_TEXT, contextKey, providerById } from './chat-contract.js';

// LAS-120 (M1): session-only chat state (never stored or sent anywhere). One request at a time;
// every request is tied to the context key (project, media, chain revision) it was asked in. When
// the context changes, a pending request is cancelled and earlier answers are marked stale, so an
// answer about one track or chain can never appear as current for another. Cancel, Clear and
// dispose also drop the pending request; a late result is ignored.
//
// responder(text, context, { signal }) → reply | Promise<reply>. In M1 it is the local responder.
let ids = 0;
const nextId = prefix => `${prefix}-${++ids}`;

export function createChatSession({ responder, now = () => Date.now() }) {
  let state = { messages: [], pending: null, contextKey: null };
  const listeners = new Set();
  let controller = null;
  const set = next => { state = { ...state, ...next }; listeners.forEach(l => l()); };
  const update = (id, patch) => state.messages.map(m => (m.id === id ? { ...m, ...patch } : m));

  function stopPending(status, note) {
    if (!state.pending) return;
    controller?.abort();
    controller = null;
    const { assistantId } = state.pending;
    set({ pending: null, messages: update(assistantId, { status, text: note }) });
  }

  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },

    // Called whenever the app context changes. Returns true when it invalidated something.
    setContext(context) {
      const key = contextKey(context);
      if (key === state.contextKey) return false;
      const had = state.contextKey !== null;
      if (state.pending) stopPending('stale', 'Cancelled: the track, project or settings changed while answering.');
      const messages = had ? state.messages.map(m => (m.role === 'assistant' && m.status === 'done' && m.contextKey !== key ? { ...m, status: 'stale' } : m)) : state.messages;
      set({ contextKey: key, messages });
      return had;
    },

    async send(text, context, providerId = 'local') {
      const clean = String(text ?? '').trim();
      if (!clean) return { ok: false, reason: 'empty' };
      if (clean.length > MAX_USER_TEXT) return { ok: false, reason: 'too-long' };
      if (state.pending) return { ok: false, reason: 'busy' };
      const provider = providerById(providerId);
      if (!provider?.connected) return { ok: false, reason: 'not-connected' };
      this.setContext(context);
      const key = contextKey(context);
      const userId = nextId('u');
      const assistantId = nextId('a');
      const at = now();
      controller = new AbortController();
      const { signal } = controller;
      set({
        pending: { userId, assistantId },
        messages: [...state.messages,
          { id: userId, role: 'user', text: clean, at, status: 'sent', contextKey: key },
          { id: assistantId, role: 'assistant', text: '', at, status: 'pending', contextKey: key, provider: provider.id, reply: null }],
      });
      try {
        const reply = await responder(clean, context, { signal });
        if (signal.aborted || state.pending?.assistantId !== assistantId) return { ok: false, reason: 'cancelled' };
        controller = null;
        set({ pending: null, messages: update(assistantId, { status: 'done', text: reply.explanation, reply, at: now() }) });
        return { ok: true, reply };
      } catch (failure) {
        if (signal.aborted || state.pending?.assistantId !== assistantId) return { ok: false, reason: 'cancelled' };
        controller = null;
        set({ pending: null, messages: update(assistantId, { status: 'error', text: `The answer failed: ${failure.message}` }) });
        return { ok: false, reason: 'error' };
      }
    },

    cancel() { stopPending('cancelled', 'Cancelled.'); },

    // Re-asks the user message before a failed, cancelled or stale answer.
    async retry(assistantId, context, providerId) {
      const at = state.messages.findIndex(m => m.id === assistantId);
      const question = at > 0 ? state.messages[at - 1] : null;
      if (!question || question.role !== 'user') return { ok: false, reason: 'nothing-to-retry' };
      return this.send(question.text, context, providerId);
    },

    clear() {
      if (state.pending) { controller?.abort(); controller = null; }
      set({ messages: [], pending: null });
    },

    dispose() {
      controller?.abort();
      controller = null;
      listeners.clear();
    },
  };
}
