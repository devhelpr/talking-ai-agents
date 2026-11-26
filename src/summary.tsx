import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from './icons';
import {
  defaultAgent, providerName, summaryFormats, summaryPromptFor, titleOf,
  type Conversation, type Progress, type Provider, type SummaryFormat, type TurnResult,
} from './model';
import { SummarySelect } from './summary-select';
import { normalizeSummaryMarkdown, renderSummaryMarkdown } from './summary-markdown';

type Summary = { text: string; provider: Provider; format: SummaryFormat; partial: boolean };
const formatOptions = (Object.keys(summaryFormats) as SummaryFormat[]).map(value => ({ value, label: summaryFormats[value].label }));
const providerOptions = [
  { value: 'codex', label: providerName.codex, icon: 'code' },
  { value: 'claude', label: providerName.claude, icon: 'sparkle' },
] as const;

export function SummaryDialog({ chat, conversationRunning, close }:
  { chat: Conversation; conversationRunning: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const turn = useRef<{ id: string; closeWhenDone: boolean; cancelling: boolean } | null>(null);
  const [provider, setProvider] = useState(chat.agents[0].provider);
  const [format, setFormat] = useState<SummaryFormat>('overview');
  const [phase, setPhase] = useState<'idle' | 'running' | 'cancelling'>('idle');
  const [result, setResult] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const rendered = useMemo(() => result ? renderSummaryMarkdown(result.text) : '', [result]);
  const busy = phase !== 'idle';
  const seat = chat.agents.findIndex(agent => agent.provider === provider);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function generate() {
    if (turn.current || conversationRunning) return;
    setError('');
    setCopyStatus('');
    if (!isTauri()) {
      setError('Open Colloquy as a desktop app to use the local agent CLIs.');
      return;
    }

    const agent = chat.agents[seat] ?? defaultAgent(provider);
    const current = { id: crypto.randomUUID(), closeWhenDone: false, cancelling: false };
    turn.current = current;
    setPhase('running');
    setResult(null);

    try {
      const { prompt, partial } = summaryPromptFor(chat, format);
      const response = await invoke<TurnResult>('run_turn', {
        id: current.id, agent, prompt, progress: new Channel<Progress>(),
      });
      if (response.kind === 'cancelled' || current.cancelling) return;
      const text = normalizeSummaryMarkdown(response.text);
      if (!text) throw new Error('The provider returned an empty summary.');
      setResult({ text, provider, format, partial });
    } catch (failure) {
      if (!current.cancelling) setError(String(failure));
    } finally {
      turn.current = null;
      setPhase('idle');
      if (current.closeWhenDone) close();
    }
  }

  async function stop(dismiss = false) {
    const current = turn.current;
    if (!current) {
      if (dismiss) close();
      return;
    }
    if (dismiss) current.closeWhenDone = true;
    if (current.cancelling) return;
    current.cancelling = true;
    setPhase('cancelling');
    try {
      await invoke('cancel_turn', { id: current.id });
    } catch {
      if (turn.current === current) {
        current.cancelling = false;
        current.closeWhenDone = false;
        setPhase('running');
        setError('Could not stop generation. Try again or wait for the provider to finish.');
      }
    }
  }

  async function copy(text: string) {
    try {
      try {
        await navigator.clipboard.writeText(text);
      } catch (error) {
        if (!isTauri()) throw error;
        await invoke('copy_text', { text });
      }
      setCopyStatus('Copied to clipboard.');
    } catch {
      const selection = window.getSelection();
      if (selection && output.current) {
        const range = document.createRange();
        range.selectNodeContents(output.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setCopyStatus('Could not copy automatically. The text is selected so you can copy it.');
    }
  }

  return <dialog ref={dialog} class="summary-dialog" aria-labelledby="summary-heading" aria-describedby="summary-conversation"
    onCancel={event => { event.preventDefault(); void stop(true); }}>
    <div class="summary-dialog-content">
      <header class="summary-heading">
        <span class="setup-icon"><Icon name="document" size={19} /></span>
        <div><h2 id="summary-heading">Conversation summary</h2><p id="summary-conversation">{titleOf(chat)}</p></div>
        <button class="icon-button" type="button" onClick={() => stop(true)} aria-label="Close summary"><Icon name="close" size={18} /></button>
      </header>
      <form onSubmit={event => { event.preventDefault(); void generate(); }}>
        <fieldset disabled={busy} class="summary-options">
          <SummarySelect label="Summary type" value={format} options={formatOptions} disabled={busy} onChange={setFormat} />
          <div class="summary-provider">
            <SummarySelect label="Provider" value={provider} options={providerOptions} disabled={busy} onChange={setProvider} />
            <small>{seat >= 0 ? `Uses Agent ${seat + 1}’s CLI configuration.` : 'Uses local CLI defaults.'}</small>
          </div>
        </fieldset>
        <div class="summary-actions">
          {busy
            ? <button type="button" class="button pause-button" disabled={phase === 'cancelling'} onClick={() => stop()}>Stop</button>
            : <button class="button primary" type="submit" disabled={conversationRunning}><Icon name="sparkle" size={15} /> Generate summary</button>}
        </div>
      </form>
      {conversationRunning && <p class="summary-note">Pause the conversation or wait for the agents to finish before generating a summary.</p>}
      {busy && <p class="summary-note" role="status">{phase === 'cancelling' ? 'Stopping…' : `Generating with ${providerName[provider]}…`}</p>}
      {error && <p class="summary-error" role="alert">{error}</p>}
      {result && <section class="summary-result" aria-labelledby="summary-result-title">
        <p id="summary-result-title"><strong>{summaryFormats[result.format].label}</strong> · {providerName[result.provider]}</p>
        {result.partial && <p class="summary-note">This conversation is long. The summary uses the latest portion of the transcript.</p>}
        <div class="summary-markdown" ref={output} tabIndex={0} dangerouslySetInnerHTML={{ __html: rendered }} />
        <div class="summary-actions">
          <span class="summary-note" role="status">{copyStatus}</span>
          <button class="button secondary" type="button" onClick={() => copy(result.text)}><Icon name="copy" size={15} /> Copy to clipboard</button>
        </div>
      </section>}
    </div>
  </dialog>;
}
