import { describe, expect, test, vi } from 'vitest';
import { createChatSession } from '../../src/ai/chat-session.js';
import { buildChatContext } from '../../src/ai/chat-context.js';
import { respondLocally } from '../../src/ai/local-responder.js';
import { defaultChain } from '../../src/dsp/chain-params.js';

// LAS-120: session-local conversation, cancellation and invalidation. No stale reply may reach a new
// project, track or settings revision, and nothing private may enter a request.
const chain = defaultChain();
const otherChain = { ...chain, limiter: { ...chain.limiter, ceiling: -2 } };
const ctx = (extra = {}) => buildChatContext({ projectId: 'p1', mediaId: 'm1', track: { sampleRate: 48000, channels: 2, duration: 10 }, chain, ...extra });

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// A provider whose answers the test releases by hand; it records each request and signal.
function manualProvider() {
  const calls = [];
  const respond = vi.fn((request, { signal, onStage }) => {
    const gate = deferred();
    calls.push({ request, signal, onStage, gate });
    signal.addEventListener('abort', () => gate.reject(Object.assign(new Error('Cancelled.'), { name: 'AbortError' })));
    return gate.promise;
  });
  const answer = (i = calls.length - 1) => calls[i].gate.resolve(respondLocally(calls[i].request, { chain }));
  return { respond, calls, answer };
}

function setup({ context = ctx(), privateNames = [] } = {}) {
  const provider = manualProvider();
  const env = { context, privateNames };
  let t = 1000;
  const session = createChatSession({ respond: provider.respond, getEnv: () => env, now: () => ++t });
  session.setContext(env.context);
  const messages = () => session.getSnapshot().messages;
  return { session, provider, env, messages };
}

describe('conversation', () => {
  test('two sequential questions keep their order, roles, timestamps and the same context', async () => {
    const { session, provider, messages } = setup();
    const first = session.send('What can you do?');
    provider.answer();
    await first;
    const second = session.send('What do you know about this track?');
    expect(session.getSnapshot().pending).not.toBeNull();
    provider.answer();
    await second;
    expect(messages().map(m => [m.role, m.status ?? 'sent'])).toEqual([['user', 'sent'], ['assistant', 'done'], ['user', 'sent'], ['assistant', 'done']]);
    expect(messages().every(m => typeof m.at === 'number')).toBe(true);
    expect(messages()[3].response.intent).toBe('overview');
    expect(provider.calls[1].request.context).toEqual(provider.calls[0].request.context);
    expect(provider.calls[1].request.history.map(h => h.role)).toEqual(['user', 'assistant']);
  });

  test('a second message while one is pending is refused; nothing is appended', async () => {
    const { session, messages } = setup();
    session.send('How loud?');
    await expect(session.send('Again?')).rejects.toMatchObject({ code: 'busy' });
    expect(messages()).toHaveLength(2);
  });

  test('an empty message or a provider that is not connected sends nothing', async () => {
    const { session, provider, messages } = setup();
    await expect(session.send('   ')).rejects.toMatchObject({ code: 'empty' });
    for (const id of ['openai', 'anthropic', 'google-gemini', 'xai-grok']) {
      await expect(session.send('Hello', { provider: id })).rejects.toMatchObject({ code: 'not-connected', message: expect.stringMatching(/Not connected|not connected — integration in LAS-121\. Nothing was sent\./) });
    }
    expect(provider.respond).not.toHaveBeenCalled();
    expect(messages()).toEqual([]);
  });

  test('stage updates show while pending and disappear when done', async () => {
    const { session, provider, messages } = setup();
    const pending = session.send('How loud?');
    provider.calls[0].onStage('Measuring this track with your current settings…');
    expect(messages()[1]).toMatchObject({ status: 'pending', stage: 'Measuring this track with your current settings…' });
    provider.answer();
    await pending;
    expect(messages()[1]).toMatchObject({ status: 'done', stage: null });
  });

  test('clear removes the conversation and aborts pending work', async () => {
    const { session, provider, messages } = setup();
    const pending = session.send('How loud?');
    session.clear();
    expect(provider.calls[0].signal.aborted).toBe(true);
    await pending;
    expect(messages()).toEqual([]);
    expect(session.getSnapshot().lastRequest).toBeNull();
  });

  test('markAction records an outcome that survives later updates', async () => {
    const { session, provider, messages } = setup();
    const pending = session.send('What can you do?');
    provider.answer();
    await pending;
    session.markAction(messages()[1].id, 'a1', { state: 'rejected' });
    expect(messages()[1].actions).toEqual({ a1: { state: 'rejected' } });
  });
});

describe('cancel, errors and retry', () => {
  test('cancel aborts the provider; a late answer is dropped; retry asks again', async () => {
    const { session, provider, messages } = setup();
    const pending = session.send('How loud?');
    expect(session.cancel()).toBe(true);
    expect(provider.calls[0].signal.aborted).toBe(true);
    await pending;
    expect(messages()[1].status).toBe('cancelled');
    const again = session.retry(messages()[1].id);
    provider.answer(1);
    await again;
    expect(messages().map(m => m.status ?? 'sent')).toEqual(['sent', 'cancelled', 'sent', 'done']);
    expect(session.cancel()).toBe(false);
  });

  test('a provider error and a reply that fails the contract are shown as errors, never as answers', async () => {
    const { session, provider, messages } = setup();
    let pending = session.send('How loud?');
    provider.calls[0].gate.reject(new Error('Rendering failed.'));
    await pending;
    expect(messages()[1]).toMatchObject({ status: 'error', error: 'Rendering failed.' });
    pending = session.send('How loud?');
    provider.calls[1].gate.resolve({ ...respondLocally(provider.calls[1].request, { chain }), intent: 'astrology' });
    await pending;
    expect(messages()[3].status).toBe('error');
    expect(messages()[3].error).toMatch(/refused by the contract check: The reply names an unknown topic/);
    expect(messages()[3].response).toBeUndefined();
  });
});

describe('stale context invalidation', () => {
  test('a settings change cancels the pending reply as stale and drops its late answer', async () => {
    const { session, provider, messages } = setup();
    const pending = session.send('How loud?');
    expect(session.setContext(ctx({ chain: otherChain }))).toBe('settings');
    expect(provider.calls[0].signal.aborted).toBe(true);
    provider.answer(); // too late: already aborted
    await pending;
    expect(messages()[1]).toMatchObject({ status: 'stale', error: expect.stringMatching(/settings changed while this answer was being prepared/) });
    expect(messages().filter(m => m.role === 'system')).toEqual([]); // no notice for a settings change
  });

  test('earlier replies become outdated for good; a project or track change adds a notice', async () => {
    const { session, provider, messages } = setup();
    const first = session.send('What can you do?');
    provider.answer();
    await first;
    session.setContext(ctx({ chain: otherChain }));
    expect(messages()[1]).toMatchObject({ outdated: true, outdatedBy: 'settings' });
    session.setContext(ctx()); // back to the same revision: still outdated (Undo does not revive a reply)
    expect(messages()[1].outdated).toBe(true);
    expect(session.setContext(ctx({ mediaId: 'm2' }))).toBe('media');
    expect(messages().at(-1)).toMatchObject({ role: 'system', text: expect.stringMatching(/The track changed/) });
    expect(session.setContext(ctx({ projectId: 'p2', mediaId: 'm2' }))).toBe('project');
    expect(messages().at(-1).text).toMatch(/The project changed/);
    session.setContext(ctx({ projectId: 'p2', mediaId: null, track: null }));
    expect(messages().at(-1).text).toBe('The track was removed. Earlier answers refer to it and can no longer be applied.');
    session.setContext(ctx({ projectId: 'p2', mediaId: 'm3' }));
    expect(messages().at(-1).text).toBe('A track was loaded. Earlier answers were made without it.');
  });

  test('a reply that arrives after a project replacement can never land', async () => {
    const { session, provider, messages, env } = setup();
    const pending = session.send('What do you know about this track?');
    const reply = respondLocally(provider.calls[0].request, { chain });
    env.context = ctx({ projectId: 'p2', mediaId: null, track: null });
    session.setContext(env.context);
    provider.calls[0].gate.resolve(reply);
    await pending;
    expect(messages()[1].status).toBe('stale');
    expect(messages()[1].response).toBeUndefined();
  });

  test('send picks up the latest context first', async () => {
    const { session, provider, env } = setup();
    env.context = ctx({ mediaId: 'm9' });
    session.send('How loud?');
    expect(provider.calls[0].request.context.mediaId).toBe('m9');
  });
});

describe('privacy', () => {
  test('file names never reach the provider, even when typed; raw audio has no field to travel in', async () => {
    const names = ['Mayak Master v5.wav', 'Bass Stem.wav'];
    const { session, provider, messages } = setup({ privateNames: names });
    const pending = session.send('Is Mayak Master v5 too loud compared with bass stem.wav?');
    const { request } = provider.calls[0];
    expect(request.text).toBe('Is [track] too loud compared with [track]?');
    const json = JSON.stringify(request).toLowerCase();
    for (const name of [...names, 'mayak master v5', 'bass stem']) expect(json).not.toContain(name.toLowerCase());
    expect(JSON.stringify(session.getSnapshot().lastRequest)).toBe(JSON.stringify(request));
    // The visible conversation keeps what the user typed; it never leaves this device.
    expect(messages()[0].text).toBe('Is Mayak Master v5 too loud compared with bass stem.wav?');
    provider.answer();
    await pending;
  });
});
