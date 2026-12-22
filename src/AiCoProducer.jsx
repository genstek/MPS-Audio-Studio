import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { CAPABILITIES, CASES, PROVIDERS, buildChatContext, contextKey, providerById } from './ai/chat-contract.js';
import { createChatSession } from './ai/chat-session.js';
import { classifyIntent, respondLocally } from './ai/local-responder.js';
import { createCandidateAb } from './ai/candidate-ab.js';
import { OWNERS } from './ai/preview-coordinator.js';
import { createProposalSession } from './ai/proposal-session.js';
import { chainRevision } from './ai/eq-proposal.js';
import { startAnalysis } from './analysis-client.js';
import { startRender } from './render-client.js';

// LAS-120 (M1): AI Co-Producer chat drawer. Local analysis only: answers come from on-device
// measurements and the capability registry, never from a model, and nothing is sent anywhere.
// EQ changes require explicit Apply and use the same validated proposal path as Suggestions.

// Opaque media identity for this panel (never the file name or bytes).
const mediaIds = new WeakMap();
let mediaCounter = 0;
const mediaIdOf = file => {
  if (!file) return null;
  if (!mediaIds.has(file)) mediaIds.set(file, `chat-media-${++mediaCounter}`);
  return mediaIds.get(file);
};
const time = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const QUICK = ['What is loaded?', 'How loud is it?', 'Any peaks or clipping?', 'Is the stereo image mono-safe?', 'Tonal balance — any EQ suggestions?', 'Should I export at 96 kHz?', 'Show timeline markers'];
const STATUS_LABEL = { pending: 'Answering…', done: '', error: 'Error', cancelled: 'Cancelled', stale: 'Out of date — the track, project or settings changed' };

async function answerLocally(text, context, signal, file) {
  if (classifyIntent(text) !== 'timeline' || !context.track.loaded || context.analysis?.report.timeline) {
    return respondLocally(text, context);
  }
  const analysis = startAnalysis(file, () => {}, undefined, { timeline: { hopSeconds: 1 } });
  signal.addEventListener('abort', analysis.cancel, { once: true });
  try {
    return respondLocally(text, { ...context, analysis: { report: await analysis.result } });
  } finally {
    signal.removeEventListener('abort', analysis.cancel);
  }
}

export function AiCoProducer({ track, file, analysis, chain, projectId, stemCount, engine, onSeek, intents = [] }) {
  const [open, setOpen] = useState(false);
  const [source] = useState(() => {
    let current = null;
    return { get: () => current, set: next => { current = next; } };
  });
  useEffect(() => { source.set(file); }, [source, file]);
  const [session] = useState(() => createChatSession({
    responder: (text, context, { signal }) => answerLocally(text, context, signal, source.get()),
  }));
  const chat = useSyncExternalStore(session.subscribe, session.getState);
  const [provider, setProvider] = useState('local');
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [measurement, setMeasurement] = useState(null); // { mediaId, revision, report }
  const [measuring, setMeasuring] = useState(null); // { progress } while rendering
  const job = useRef(null);
  const toggle = useRef(null);
  const input = useRef(null);
  const log = useRef(null);
  const titleId = useId();

  const mediaId = mediaIdOf(file);
  const revision = chainRevision(chain.params);
  const context = buildChatContext({ track, file, analysis, measurement, chainParams: chain.params, chainRevision: revision, projectId: projectId ?? null, mediaId, stemCount, intents });

  // Context change (track replaced, project switched, settings edited) cancels pending work and
  // marks earlier answers stale.
  const key = contextKey(context);
  const [applied, setApplied] = useState(null);
  const [rejected, setRejected] = useState({}); // proposal id -> true; explicit Reject, session only
  const [ab] = useState(() => createCandidateAb({
    coordinator: chain.previews,
    owner: OWNERS.chat,
    setTrim: db => engine.current?.setPreviewTrim(db, OWNERS.chat),
    measureLevels(a, b, current) {
      const jobs = [a, b].map(params => startRender(current, { mode: 'match', params }));
      return {
        result: Promise.all(jobs.map(job => job.result)).then(([x, y]) => ({ aLufs: x.report.processedLufs, bLufs: y.report.processedLufs })),
        cancel: () => jobs.forEach(job => job.cancel()),
      };
    },
    onError: setNotice,
  }));
  const compare = useSyncExternalStore(ab.subscribe, ab.getSnapshot);
  useEffect(() => chain.previews.subscribe(holder => ab.holderChanged(holder)), [ab, chain.previews]);
  useEffect(() => () => ab.end(), [ab, key]);

  function runEq(action, apply) {
    const proposal = createProposalSession(action.proposal, {
      getChain: () => chain.params,
      getContext: () => ({ projectId, mediaId, sampleRate: track.sampleRate }),
      coordinator: chain.previews,
      commit: chain.replace,
      owner: OWNERS.chat,
    });
    try {
      if (apply) {
        ab.end();
        const next = proposal.apply();
        setApplied({ id: action.proposal.id, key: contextKey({ projectId, mediaId, chainRevision: chainRevision(next) }) });
      } else {
        ab.preview(action.proposal.id, proposal, chain.params, file);
      }
    } catch (error) {
      setNotice(error.message);
    }
  }

  function rejectCard(action) {
    if (compare?.key === action.proposal.id) ab.end();
    setRejected(r => ({ ...r, [action.proposal.id]: true }));
    setNotice(`Rejected “${action.label}”. Your settings are unchanged.`);
  }

  function renderReply(message) {
    const current = message.status === 'done' && message.contextKey === key;
    return <Reply reply={message.reply} canSeek={current && Boolean(track)} onSeek={onSeek} controls={action => {
      const comparing = compare?.key === action.proposal.id;
      const isRejected = Boolean(rejected[action.proposal.id]);
      const isApplied = applied?.id === action.proposal.id && applied.key === key;
      const usable = current && !isRejected;
      const state = isRejected ? 'Rejected' : isApplied ? 'Applied' : !current ? 'Out of date' : comparing ? 'Previewing' : 'Proposed';
      return <>
        <p className="coproducer-card-state" data-testid="card-state" data-state={state.toLowerCase().replace(/ /g, '-')}>Status: {state}</p>
        <button type="button" disabled={!usable} aria-pressed={comparing && compare.side === 'B'} onClick={() => runEq(action, false)}>Preview (B)</button>
        {comparing && <>
          <button type="button" onClick={ab.showA} aria-pressed={compare.side === 'A'}>Current (A)</button>
          <button type="button" onClick={ab.end}>End comparison</button>
          <p role="status">{compare.level === 'measuring' ? 'Measuring loudness…' : compare.level === 'ready' ? 'Level matched' : 'Level match unavailable'}</p>
        </>}
        <button type="button" disabled={!usable || isApplied} onClick={() => runEq(action, true)}>Apply</button>
        <button type="button" disabled={!usable || isApplied} onClick={() => rejectCard(action)}>Reject</button>
        {applied?.id === action.proposal.id && applied.key === key && <button type="button" disabled={!chain.canUndo} onClick={() => { chain.undo(); setApplied(null); }}>Undo</button>}
      </>;
    }} />;
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (session.setContext(context)) setNotice('The track, project or settings changed; earlier answers are marked out of date.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, session]);
  // A measurement belongs to one file: replacing it cancels a running render.
  useEffect(() => () => { job.current?.cancel(); job.current = null; setMeasuring(null); }, [mediaId]);
  useEffect(() => () => { job.current?.cancel(); session.dispose(); }, [session]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [chat.messages]);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  function close() {
    ab.end();
    setOpen(false);
    toggle.current?.focus();
  }

  async function send(text) {
    setNotice('');
    const result = await session.send(text, context, provider);
    if (result.ok) setDraft(current => (current === text ? '' : current));
    else if (result.reason === 'not-connected') setNotice(`${providerById(provider).label} is not connected. Choose Local analysis to ask on this device.`);
    else if (result.reason === 'too-long') setNotice('The message is too long (2000 characters at most).');
  }

  async function measure() {
    if (!file) return;
    job.current?.cancel();
    const params = chain.params;
    const at = { mediaId, revision: chainRevision(params) };
    setNotice('');
    setMeasuring({ progress: 0 });
    const current = startRender(file, { mode: 'suggest', params }, p => setMeasuring({ progress: p?.fraction ?? 0 }));
    job.current = current;
    try {
      const { report } = await current.result;
      if (job.current !== current) return;
      setMeasurement({ ...at, report });
      setNotice('Measured the original and the processed render of your current settings.');
    } catch (failure) {
      if (failure.name !== 'AbortError' && job.current === current) setNotice(`Measurement failed: ${failure.message}`);
    } finally {
      if (job.current === current) { job.current = null; setMeasuring(null); }
    }
  }

  function cancelMeasure() {
    job.current?.cancel();
    job.current = null;
    setMeasuring(null);
    setNotice('Measurement cancelled.');
  }

  const selected = providerById(provider);
  const busy = Boolean(chat.pending);
  return (
    <>
      <button ref={toggle} type="button" className="coproducer-toggle" aria-expanded={open} aria-controls="coproducer-drawer" onClick={() => (open ? close() : setOpen(true))}>AI Co-Producer</button>
      {open && createPortal(
        <aside id="coproducer-drawer" className="coproducer panel" aria-labelledby={titleId} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
          <div className="coproducer-head">
            <h2 id={titleId}>AI Co-Producer</h2>
            <span className="badge" data-testid="coproducer-mode">LOCAL ANALYSIS · NO AI MODEL</span>
            <button type="button" className="coproducer-close" aria-label="Close AI Co-Producer" onClick={close}>×</button>
          </div>
          <div className="coproducer-provider">
            <label>Provider <select value={provider} onChange={e => setProvider(e.target.value)}>
              {PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.connected ? p.label : `${p.label} — not connected`}</option>)}
            </select></label>
            <p className={`coproducer-provider-status${selected.connected ? '' : ' is-off'}`} data-testid="provider-status">{selected.status}</p>
          </div>
          <dl className="coproducer-context" aria-label="Chat context">
            <div><dt>Track</dt><dd>{track ? `${track.sampleRate.toLocaleString('en-US')} Hz · ${track.channels === 1 ? 'mono' : track.channels === 2 ? 'stereo' : `${track.channels} ch`} · ${track.duration.toFixed(1)} s` : 'None loaded'}</dd></div>
            <div><dt>Stems</dt><dd>{stemCount}</dd></div>
            <div><dt>Chain</dt><dd>rev {revision}</dd></div>
            <div><dt>Original</dt><dd data-testid="original-state">{context.analysis ? (context.analysis.provenance.timeline ? 'Analyzed · with timeline' : 'Analyzed') : 'Not analyzed'}</dd></div>
            <div><dt>Processed</dt><dd data-testid="processed-state">{context.measurement ? 'Measured (this chain)' : context.measurementStale ? 'Out of date' : 'Not measured'}</dd></div>
          </dl>
          <div className="coproducer-measure">
            {measuring
              ? <><span role="status">Measuring… {Math.round(measuring.progress * 100)}%</span><button type="button" onClick={cancelMeasure}>Cancel measurement</button></>
              : <button type="button" onClick={measure} disabled={!file}>Measure original vs processed</button>}
          </div>
          <ol ref={log} className="coproducer-log" role="log" aria-label="Conversation" aria-live="polite" tabIndex={0}>
            {chat.messages.length === 0 && <li className="coproducer-empty">Ask about loudness, peaks, stereo, tonal balance or sample rate. Answers use only what this app measured on your device.</li>}
            {chat.messages.map(m => <Message key={m.id} message={m} renderReply={renderReply} onRetry={() => session.retry(m.id, context, provider)} retryDisabled={busy || !selected.connected} />)}
          </ol>
          {notice && <p className="coproducer-notice" role="status">{notice}</p>}
          <div className="coproducer-quick" role="group" aria-label="Suggested questions">
            {QUICK.map(q => <button key={q} type="button" onClick={() => send(q)} disabled={busy || !selected.connected}>{q}</button>)}
          </div>
          <form className="coproducer-compose" onSubmit={e => { e.preventDefault(); send(draft); }}>
            <label htmlFor="coproducer-input" className="visually-hidden">Message to AI Co-Producer</label>
            <textarea id="coproducer-input" ref={input} rows={2} value={draft} maxLength={2000} placeholder={selected.connected ? 'Ask a question (Enter sends, Shift+Enter new line)' : `${selected.label} is not connected`}
              onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }} />
            <div className="coproducer-actions">
              <button type="submit" className="primary" disabled={busy || !draft.trim() || !selected.connected}>Send</button>
              {busy && <button type="button" onClick={() => session.cancel()}>Cancel</button>}
              <button type="button" onClick={() => { ab.end(); session.clear(); setRejected({}); setNotice('Chat cleared.'); input.current?.focus(); }} disabled={!chat.messages.length}>Clear chat</button>
            </div>
          </form>
          <p className="fine-print">Session only · nothing is sent or saved.</p>
        </aside>,
        document.body,
      )}
    </>
  );
}

function Message({ message: m, onRetry, retryDisabled, renderReply }) {
  const who = m.role === 'user' ? 'You' : 'Local analysis';
  return (
    <li className={`coproducer-msg is-${m.role} is-${m.status}`}>
      <article aria-label={`${who} ${time(m.at)}`}>
        <header><strong>{who}</strong> <time>{time(m.at)}</time>{STATUS_LABEL[m.status] && <span className="coproducer-state"> · {STATUS_LABEL[m.status]}</span>}</header>
        {m.status === 'pending' ? <p>Answering…</p> : <p className="coproducer-text">{m.text}</p>}
        {m.reply && renderReply(m)}
        {m.role === 'assistant' && ['error', 'cancelled', 'stale'].includes(m.status) && <button type="button" onClick={onRetry} disabled={retryDisabled}>Retry</button>}
      </article>
    </li>
  );
}

const KIND = { measured: 'MEASURED', capability: 'APP', case: 'CASE', unknown: 'UNKNOWN' };
function Reply({ reply, canSeek, onSeek, controls }) {
  return (
    <div className="coproducer-reply">
      {reply.evidence.length > 0 && (
        <ul className="coproducer-evidence" aria-label="Evidence">
          {reply.evidence.map((e, i) => (
            <li key={i} data-kind={e.kind}><span className="tag">{KIND[e.kind]}{e.provenance ? ` · ${e.provenance.source}` : ''}</span> {e.label}: {e.value}{e.provenance?.algorithm && e.kind === 'measured' ? <small> ({e.provenance.algorithm}, {e.provenance.scope})</small> : null}{e.atSeconds !== undefined && <button type="button" disabled={!canSeek} onClick={() => onSeek(e.atSeconds)}>Go to {e.positionLabel ?? e.value}</button>}</li>
          ))}
        </ul>
      )}
      {reply.actions.map((a, i) => (
        <section key={i} className="coproducer-card" aria-label={`Suggestion: ${a.label}`} data-executable={Boolean(a.executable)}>
          <h4>{a.label} <span className="tag">{CAPABILITIES[a.capability].label}</span></h4>
          {a.filters?.map((f, j) => <p key={j}>Bell {f.frequency >= 1000 ? `${f.frequency / 1000} kHz` : `${f.frequency} Hz`}, {f.gain.toFixed(1).replace('-', '−')} dB, Q {f.q}</p>)}
          <p>{a.detail}</p>
          {a.risk && <p className="risk">Risk: {a.risk}</p>}
          {a.executable ? controls(a) : <p className="handoff">Not offered for Apply.</p>}
        </section>
      ))}
      {reply.risks.length > 0 && <ul className="coproducer-risks" aria-label="Risks and limitations">{reply.risks.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      {reply.unsupported.length > 0 && <ul className="coproducer-unsupported" aria-label="Not available">{reply.unsupported.map((u, i) => <li key={i}>{u.label}: {u.status}</li>)}</ul>}
      {reply.cases.length > 0 && <p className="coproducer-cases">Case notes: {reply.cases.map(id => `${id} — ${CASES[id].lesson}`).join(' ')}</p>}
    </div>
  );
}
