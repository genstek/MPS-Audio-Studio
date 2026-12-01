import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CHAT_PROVIDERS, LOCAL_PROVIDER, MAX_INPUT } from './ai/chat-contract.js';
import { CAPABILITIES } from './ai/capabilities.js';
import { caseById } from './ai/case-library.js';
import { buildChatContext } from './ai/chat-context.js';
import { createChatSession } from './ai/chat-session.js';
import { clock, createLocalProvider } from './ai/local-responder.js';
import { createCandidateAb } from './ai/candidate-ab.js';
import { mediaIdOf } from './ai/media-id.js';
import { createProposalSession } from './ai/proposal-session.js';
import { OWNERS } from './ai/preview-coordinator.js';
import { chainRevision } from './ai/eq-proposal.js';
import { startRender } from './render-client.js';
import { startAnalysis } from './analysis-client.js';
import { readWavHeader } from './dsp/wav-decode.js';
import './ai-coproducer.css';

// LAS-120: AI Co-Producer M1 — an interactive, session-local chat over the studio. Local analysis mode
// only: deterministic answers from on-device measurements (no model listens, nothing is sent). EQ
// proposals reuse the validated contract, the single-owner preview (own owner `ai-chat-eq`) and an
// explicit Apply as one undo step; every other processor is shown as manual or planned, never as a
// fake Apply. Conversation and measurements live in memory only.

// A worker job (startRender / startAnalysis) that stops when the request is cancelled.
function untilAborted(job, signal) {
  if (signal?.aborted) job.cancel();
  signal?.addEventListener('abort', () => job.cancel(), { once: true });
  return job.result;
}

// Latest values for callbacks that outlive a render (worker jobs, proposal sessions): a plain closure,
// written after each render and read only from those callbacks.
function createBox(initial) {
  let value = initial;
  return { get: () => value, set: next => { value = next; } };
}

// The chat session lives with the studio (not with the panel), so closing and reopening the panel keeps
// the conversation. Measurements are cached per track and settings revision, in memory only.
export function useCoProducer({ file, track, chain, projectId, projectName = null, stems, analysis }) {
  const mediaId = track ? mediaIdOf(file) : null;
  const revision = chainRevision(chain.params);
  const [measuredKey, setMeasuredKey] = useState(null);
  const timeline = analysis && analysis.file === file && analysis.report?.timeline ? analysis.report.timeline : null;
  const hasOriginal = Boolean(track && analysis && analysis.file === file);
  const hasProcessed = Boolean(track) && measuredKey === `${mediaId}:${revision}`;
  const stemCount = stems.length;
  const context = useMemo(
    () => buildChatContext({ projectId, mediaId, track, chain: chain.params, stemCount, measurements: { original: hasOriginal || hasProcessed, processed: hasProcessed, timeline: Boolean(timeline) } }),
    [projectId, mediaId, track, chain.params, stemCount, hasOriginal, hasProcessed, timeline],
  );
  const [env] = useState(() => createBox({}));
  useEffect(() => {
    env.set({ file, mediaId, chain: chain.params, chainRevision: revision, context, timeline, privateNames: [file?.name, projectName, ...stems.map(stem => stem?.name)].filter(Boolean) });
  });
  const [session] = useState(() => {
    const getEnv = env.get;
    const cache = { processed: null, timeline: null };
    const respond = createLocalProvider({
      getEnv,
      async measureProcessed({ signal, onStage }) {
        const { file: source, mediaId: id, chain: params, chainRevision: rev } = getEnv();
        const key = `${id}:${rev}`;
        if (cache.processed?.key === key) return cache.processed.report;
        // LAS-174: the same 'suggest' render as Suggestions — the original and the file rendered through
        // the committed chain, both analysed with the same DSP as playback and export.
        const { report } = await untilAborted(startRender(source, { mode: 'suggest', params }, ({ stage }) => stage && onStage(stage)), signal);
        cache.processed = { key, report };
        setMeasuredKey(key);
        return report;
      },
      async measureTimeline({ signal, onStage }) {
        const { file: source, mediaId: id, timeline: existing } = getEnv();
        if (existing) return existing; // the Analyze dialog's report of this same file
        if (cache.timeline?.key === id) return cache.timeline.report;
        const report = await untilAborted(startAnalysis(source, stage => onStage(stage), undefined, { timeline: { hopSeconds: 1 } }), signal);
        if (!report.timeline) throw new Error('The timeline could not be measured for this file.');
        cache.timeline = { key: id, report: report.timeline };
        return report.timeline;
      },
      async readHeader() {
        const { file: source } = getEnv();
        return readWavHeader(await source.slice(0, 65536).arrayBuffer(), source.size);
      },
    });
    return createChatSession({ respond, getEnv });
  });
  useEffect(() => { session.setContext(context); }, [session, context]);
  useEffect(() => () => { session.cancel(); }, [session]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return { session, snapshot, context, revision };
}

// The masthead entry: available in Classic and every layout, never inside the small Master column.
export function CoProducerToggle({ open, onToggle, busy, buttonRef }) {
  return (
    <button ref={buttonRef} type="button" className="coproducer-toggle" aria-label="AI Co-Producer" aria-expanded={open} aria-controls={open ? 'ai-coproducer-panel' : undefined} onClick={onToggle}>
      AI<span className="coproducer-long"> Co-Producer</span>{busy && <span className="coproducer-busy" aria-hidden="true" />}
    </button>
  );
}

const PROMPTS = ['What do you know about this track?', 'How loud is it?', 'Any tonal problems?', 'How wide is the stereo image?', 'Should I export at 96 kHz?', 'What can you do?'];
const ROLE = { user: 'You', assistant: 'Co-Producer · Local analysis', system: 'Notice' };
const MEASURED_ON = { original: 'Original', processed: 'Processed', track: 'Track', settings: 'Settings', stems: 'Stems' };
const time = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const signed = v => `${v > 0 ? '+' : ''}${v.toFixed(1).replace('-', '−')}`;

function contextLine(context) {
  const stems = context.stemCount ? ` · ${context.stemCount} stem${context.stemCount === 1 ? '' : 's'}` : '';
  if (!context.mediaId) return `No track loaded${stems}. Import a WAV to discuss measurements.`;
  const measured = [context.measurements.processed && 'original + processed', context.measurements.timeline && 'timeline'].filter(Boolean).join(', ') || 'not yet';
  return `Track ${context.sampleRate.toLocaleString('en-US')} Hz decoded · ${context.channels === 1 ? 'mono' : 'stereo'} · ${context.durationSeconds.toFixed(1)} s${stems} · settings ${context.chainRevision} · measured: ${measured}`;
}

function provenance(item) {
  return [MEASURED_ON[item.measuredOn], item.sampleRate ? `${item.sampleRate.toLocaleString('en-US')} Hz` : null, item.algorithm].filter(Boolean).join(' · ');
}

export function CoProducerPanel({ coProducer, chain, engine, file, onSeek, onClose }) {
  const { session, snapshot, context, revision } = coProducer;
  const [text, setText] = useState('');
  const [provider, setProvider] = useState(LOCAL_PROVIDER);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [wide, setWide] = useState(false);
  const input = useRef(null);
  const log = useRef(null);
  const ids = { title: useId(), input: useId(), hint: useId() };
  const pending = snapshot.pending !== null;
  const last = snapshot.messages.at(-1);

  const [live] = useState(() => createBox({ chain, engine, file, context }));
  useEffect(() => { live.set({ chain, engine, file, context }); });

  // Panel-lifetime A/B over the shared preview slot; closing the panel ends it (nothing keeps sounding).
  const [ab] = useState(() => createCandidateAb({
    coordinator: chain.previews,
    owner: OWNERS.chat,
    setTrim: db => live.get().engine.current?.setPreviewTrim(db),
    measureLevels(aParams, bParams) {
      const a = startRender(live.get().file, { mode: 'match', params: aParams });
      const b = startRender(live.get().file, { mode: 'match', params: bParams });
      return {
        result: Promise.all([a.result, b.result]).then(([x, y]) => ({ aLufs: x.report.processedLufs, bLufs: y.report.processedLufs })),
        cancel: () => { a.cancel(); b.cancel(); },
      };
    },
    onError: message => setProblem(message),
  }));
  const compare = useSyncExternalStore(ab.subscribe, ab.getSnapshot);
  const proposals = useRef(new Map());
  useEffect(() => chain.previews.subscribe(holder => {
    if (ab.holderChanged(holder)) setNotice('The comparison ended because another preview started or stopped it. Your settings are unchanged.');
  }), [ab, chain.previews]);
  useEffect(() => {
    const sessions = proposals.current;
    return () => {
      ab.end();
      sessions.forEach(s => s.discard());
      sessions.clear();
    };
  }, [ab]);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [snapshot.messages.length, last?.status, last?.stage]);
  // A comparison of a reply that went out of date (settings, track or project changed) stops at once.
  useEffect(() => {
    if (!compare) return;
    const message = snapshot.messages.find(m => m.id === compare.key.split(':')[0]);
    if (!message || message.outdated) {
      ab.end();
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotice('The comparison ended because your settings, track or project changed. Nothing was applied.');
    }
  }, [snapshot.messages, compare, ab]);

  function proposalSession(message, action) {
    const key = `${message.id}:${action.id}`;
    if (!proposals.current.has(key)) {
      proposals.current.set(key, createProposalSession(action.proposal, {
        getChain: () => live.get().chain.params,
        getContext: () => ({ projectId: live.get().context.projectId, mediaId: live.get().context.mediaId, sampleRate: live.get().context.sampleRate ?? 48000 }),
        coordinator: live.get().chain.previews,
        commit: params => live.get().chain.replace(params),
        owner: OWNERS.chat,
      }));
    }
    return proposals.current.get(key);
  }

  async function send(value) {
    if (!value.trim() || pending) return;
    setProblem('');
    setNotice('');
    setText('');
    try {
      await session.send(value, { provider });
    } catch (failure) {
      setText(value);
      setProblem(failure.message);
    }
  }
  function onSubmit(event) { event.preventDefault(); send(text); }
  function onComposerKey(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send(text);
    }
  }
  function onPanelKey(event) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      onClose();
    }
  }
  function clear() {
    ab.end();
    proposals.current.forEach(s => s.discard());
    proposals.current.clear();
    session.clear();
    setProblem('');
    setNotice('Chat cleared. Your settings are unchanged.');
    input.current?.focus();
  }
  function retry(message) {
    setProblem('');
    session.retry(message.id).catch(failure => setProblem(failure.message));
  }

  function preview(message, action) {
    setProblem('');
    try {
      ab.preview(`${message.id}:${action.id}`, proposalSession(message, action), live.get().chain.params);
      setNotice(`Previewing “${action.title}” (B). Choose Current (A) to hear your own settings.`);
    } catch (failure) {
      setProblem(failure.message);
    }
  }
  function showA() {
    ab.showA();
    setNotice('Playing your current settings (A). Nothing has been applied.');
  }
  function endCompare() {
    ab.end();
    setNotice('Comparison ended. Your settings are unchanged.');
  }
  function apply(message, action) {
    setProblem('');
    try {
      ab.end();
      const params = proposalSession(message, action).apply(); // one chain.replace() = one undo step
      session.markAction(message.id, action.id, { state: 'applied', revision: chainRevision(params) });
      setNotice(`Applied “${action.title}” as one undo step. Undo restores your previous settings.`);
    } catch (failure) {
      setProblem(failure.message);
    }
  }
  function reject(message, action) {
    if (compare?.key === `${message.id}:${action.id}`) ab.end();
    proposalSession(message, action).discard();
    session.markAction(message.id, action.id, { state: 'rejected' });
    setNotice(`Rejected “${action.title}”. Your settings are unchanged.`);
  }

  function levelText() {
    if (!compare || compare.level === 'measuring') return 'Level match: measuring both versions…';
    if (compare.level === 'silent') return 'Level match unavailable: the audio is silent.';
    const amount = Math.abs(compare.differenceDb).toFixed(1);
    if (Math.abs(compare.differenceDb) < 0.05) return 'Level match: A and B are equally loud.';
    return compare.differenceDb > 0
      ? `Level match: B is ${amount} dB louder, so B plays ${amount} dB lower while comparing.`
      : `Level match: B is ${amount} dB quieter, so A plays ${amount} dB lower while comparing.`;
  }

  function actionCard(message, action) {
    const key = `${message.id}:${action.id}`;
    const outcome = message.actions?.[action.id];
    const comparing = compare?.key === key;
    const executable = action.status === 'available';
    let status = action.status === 'planned' ? 'Planned · no processor available' : 'Manual · set it yourself';
    if (executable) {
      if (outcome?.state === 'applied') status = revision === outcome.revision ? 'Applied' : 'Applied, then undone or changed';
      else if (outcome?.state === 'rejected') status = 'Rejected';
      else if (message.outdated) status = 'Out of date';
      else status = 'EQ · measured';
    }
    const usable = executable && !outcome && !message.outdated;
    const capability = CAPABILITIES[action.capability];
    const titleId = `ai-action-${key.replace(/[^a-z0-9-]/gi, '-')}`;
    return (
      <article key={action.id} className={`ai-action is-${action.status}`} aria-labelledby={titleId} data-capability={action.capability}>
        <h4 id={titleId}>{action.title} <span className="proposal-status">{status}</span></h4>
        <p>{action.detail}</p>
        {action.filters.length > 0 && <p className="ai-filters">Proposed EQ: {action.filters.map(f => `Bell ${f.frequency} Hz, ${signed(f.gain)} dB, Q ${f.q}`).join(' · ')}</p>}
        {action.risk && <p className="fine-print">Risk: {action.risk}</p>}
        {!executable && capability?.followUp && <p className="fine-print">Follow-up: {capability.followUp}</p>}
        {executable && (
          <div className="proposal-buttons" role="group" aria-label={`${action.title} actions`}>
            <button type="button" aria-pressed={comparing && compare.side === 'B'} onClick={() => preview(message, action)} disabled={!usable}>Preview (B)</button>
            <button type="button" aria-pressed={comparing && compare.side === 'A'} onClick={showA} disabled={!comparing}>Current (A)</button>
            <button type="button" onClick={endCompare} disabled={!comparing}>End comparison</button>
            <button type="button" className="primary" onClick={() => apply(message, action)} disabled={!usable}>Apply</button>
            <button type="button" onClick={() => reject(message, action)} disabled={!usable}>Reject</button>
            {outcome?.state === 'applied' && <button type="button" onClick={chain.undo} disabled={!chain.canUndo}>Undo</button>}
          </div>
        )}
        {comparing && <p className="fine-print">{levelText()}</p>}
      </article>
    );
  }

  function reply(message) {
    const { response } = message;
    const seekable = !message.outdated || message.outdatedBy === 'settings';
    return (
      <>
        <p className="ai-explanation">{response.explanation}</p>
        {response.evidence.length > 0 && (
          <section className="ai-section" aria-label="Measured evidence">
            <h3>Evidence</h3>
            <ul className="ai-evidence">
              {response.evidence.map(item => (
                <li key={item.id}>
                  <span className="ai-ev-label">{item.label}</span> <span className="ai-ev-value">{item.value}</span>
                  <span className="ai-prov">{provenance(item)}</span>
                  {item.atSeconds !== null && <button type="button" className="heading-button" onClick={() => onSeek(item.atSeconds)} disabled={!seekable}>Go to {clock(item.atSeconds)}</button>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {response.actions.length > 0 && <section className="ai-section" aria-label="Suggested actions"><h3>Actions</h3>{response.actions.map(action => actionCard(message, action))}</section>}
        {response.risks.length > 0 && <section className="ai-section" aria-label="Risks and alternatives"><h3>Risks and alternatives</h3><ul>{response.risks.map(text => <li key={text}>{text}</li>)}</ul></section>}
        {response.unsupported.length > 0 && (
          <section className="ai-section" aria-label="Not available yet">
            <h3>Not available yet</h3>
            <ul>{response.unsupported.map(u => <li key={u.capability}><strong>{CAPABILITIES[u.capability].label}:</strong> {u.reason}</li>)}</ul>
          </section>
        )}
        {response.cases.length > 0 && (
          <section className="ai-section" aria-label="Case references">
            <h3>Case references</h3>
            <ul>{response.cases.map(id => { const item = caseById(id); return <li key={id}><strong>{id}</strong> — {item.lesson} <span className="fine-print">Limit: {item.limitation}</span></li>; })}</ul>
          </section>
        )}
        <details className="ai-limits"><summary>Limits</summary><ul>{response.limitations.map(text => <li key={text}>{text}</li>)}</ul></details>
      </>
    );
  }

  function messageBody(message) {
    if (message.role !== 'assistant') return <p className="ai-text">{message.text}</p>;
    if (message.status === 'pending') return <p className="ai-pending">Preparing an answer… {message.stage}</p>;
    if (message.status === 'done') return reply(message);
    const reason = message.status === 'cancelled' ? 'Cancelled. Nothing was changed.' : message.error;
    return (
      <div className="ai-failed">
        <p>{reason}</p>
        <button type="button" className="heading-button" onClick={() => retry(message)} disabled={pending}>Retry</button>
      </div>
    );
  }

  const status = message => {
    if (message.role !== 'assistant') return null;
    if (message.status === 'done' && message.outdated) return 'out of date';
    return { pending: 'preparing', done: null, cancelled: 'cancelled', stale: 'cancelled · context changed', error: 'error' }[message.status];
  };

  return (
    <aside id="ai-coproducer-panel" className={`ai-panel${wide ? ' is-wide' : ''}`} aria-labelledby={ids.title} data-testid="ai-coproducer" onKeyDown={onPanelKey}>
      <div className="ai-head">
        <div className="ai-title">
          <h2 id={ids.title}>AI Co-Producer</h2>
          <span className="ai-mode" data-testid="ai-mode">Local analysis (no AI model)</span>
        </div>
        <div className="ai-head-tools">
          <button type="button" className="heading-button" aria-pressed={wide} onClick={() => setWide(w => !w)}>Wide</button>
          <button type="button" className="heading-button" onClick={clear} disabled={snapshot.messages.length === 0}>Clear chat</button>
          <button type="button" className="dialog-close" onClick={onClose} aria-label="Close AI Co-Producer">×</button>
        </div>
      </div>
      <div className="ai-provider-row">
        <label>Provider{' '}
          <select value={provider} onChange={event => setProvider(event.target.value)}>
            {CHAT_PROVIDERS.map(p => <option key={p.id} value={p.id} disabled={!p.connected}>{p.connected ? p.label : `${p.label} — Not connected (LAS-121)`}</option>)}
          </select>
        </label>
        <span className="fine-print" data-testid="ai-provider-status">OpenAI, Claude, Gemini, Grok: Not connected — integration in LAS-121. Nothing is sent over the network.</span>
      </div>
      <p className="ai-context fine-print" data-testid="ai-context">{contextLine(context)}</p>
      <div ref={log} className="ai-log" role="log" aria-label="Conversation" tabIndex={0}><ol className="ai-messages">
        {snapshot.messages.length === 0 && (
          <li className="ai-empty">
            <p>Ask about this track. Answers come from measurements made on this device; nothing changes until you press Apply on an EQ card.</p>
            <div className="ai-prompts" role="group" aria-label="Example questions">
              {PROMPTS.map(prompt => <button key={prompt} type="button" className="heading-button" onClick={() => send(prompt)}>{prompt}</button>)}
            </div>
          </li>
        )}
        {snapshot.messages.map(message => (
          <li key={message.id} className={`ai-message is-${message.role}${message.outdated ? ' is-outdated' : ''}`} data-status={message.status ?? 'sent'}>
            <p className="ai-meta">
              <span className="ai-role">{ROLE[message.role]}</span> <time dateTime={new Date(message.at).toISOString()}>{time(message.at)}</time>
              {status(message) && <span className="proposal-status"> · {status(message)}</span>}
            </p>
            {messageBody(message)}
            {message.outdated && message.status === 'done' && <p className="fine-print">Made for earlier settings, another track or project. Ask again for a current answer; its actions are disabled.</p>}
          </li>
        ))}
      </ol></div>
      <p className="fine-print ai-notice" role="status" aria-live="polite">{notice}</p>
      {problem && <p className="account-error" role="alert">{problem}</p>}
      <form className="ai-composer" onSubmit={onSubmit}>
        <label htmlFor={ids.input} className="visually-hidden">Message to the Co-Producer</label>
        <textarea id={ids.input} ref={input} rows={2} value={text} maxLength={MAX_INPUT} placeholder="Ask about this track…" aria-describedby={ids.hint}
          onChange={event => setText(event.target.value)} onKeyDown={onComposerKey} />
        <div className="ai-composer-buttons">
          {pending && <button type="button" onClick={() => session.cancel()}>Cancel</button>}
          <button type="submit" className="primary" disabled={pending || !text.trim()}>Send</button>
        </div>
        <p id={ids.hint} className="fine-print ai-hint">Enter sends · Shift+Enter adds a line · Esc closes</p>
      </form>
      <details className="ai-privacy">
        <summary>Privacy: what a provider would receive</summary>
        <p className="fine-print">Local mode sends nothing. Below is the checked request of your last message: opaque ids, settings revision, sample rate, counts and your text with file names replaced by [track]. No audio or file is ever included. The conversation is kept in memory only and Clear chat removes it.</p>
        <pre data-testid="ai-request-preview">{snapshot.lastRequest ? JSON.stringify(snapshot.lastRequest, null, 2) : 'No message sent yet.'}</pre>
      </details>
    </aside>
  );
}
