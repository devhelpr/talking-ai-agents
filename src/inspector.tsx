import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons';
import { nameOf, providerName, roundReplyCount, type Agent, type Conversation, type Discovery, type Provider, type Seat } from './model';

export type Tab = 'brief' | Seat;

export function Avatar({ provider, seat, small = false }: { provider: Provider; seat: Seat; small?: boolean }) {
  return <span class={`avatar seat-${seat} ${small ? 'small' : ''}`}>
    <Icon name={provider === 'codex' ? 'code' : 'sparkle'} size={small ? 15 : 20} />
  </span>;
}

export function Inspector({ chat, tab, setTab, update, close, locked }:
  { chat: Conversation; tab: Tab; setTab: (tab: Tab) => void; update: (patch: Partial<Conversation>) => void; close: () => void; locked: boolean }) {
  function setAgent(seat: Seat, patch: Partial<Agent>) {
    const agents: [Agent, Agent] = [...chat.agents];
    agents[seat] = { ...agents[seat], ...patch };
    update({ agents });
  }

  return <aside class="inspector" aria-label="Conversation setup">
    <div class="inspector-heading">
      <span class="setup-icon"><Icon name="sliders" size={18} /></span>
      <div><h2>Conversation setup</h2><p>Participants &amp; briefing</p></div>
      <button class="icon-button close-inspector" type="button" aria-label="Hide setup" onClick={close}><Icon name="close" size={17} /></button>
    </div>
    <div class="tabs" aria-label="Setup sections">
      <button class={tab === 0 ? 'selected' : ''} aria-pressed={tab === 0} onClick={() => setTab(0)}>Agent 1</button>
      <button class={tab === 1 ? 'selected' : ''} aria-pressed={tab === 1} onClick={() => setTab(1)}>Agent 2</button>
      <button class={tab === 'brief' ? 'selected' : ''} aria-pressed={tab === 'brief'} onClick={() => setTab('brief')}>Brief</button>
    </div>
    <div class="inspector-scroll">
      {tab === 'brief'
        ? <Brief chat={chat} update={update} locked={locked} />
        : <AgentForm key={`${chat.id}:${tab}`} seat={tab} agent={chat.agents[tab]} change={patch => setAgent(tab, patch)} locked={locked} />}
    </div>
    <div class="inspector-footer"><span class="dot" /> Agents use your local CLI installs</div>
  </aside>;
}

function AgentForm({ agent, seat, change, locked }:
  { agent: Agent; seat: Seat; change: (patch: Partial<Agent>) => void; locked: boolean }) {
  const [found, setFound] = useState<Discovery | null>(null);
  const [advanced, setAdvanced] = useState(Boolean(agent.executable || agent.configDir || agent.profile || agent.settingsFile));
  useEffect(() => {
    setFound(null);
    if (!isTauri()) return;
    let active = true;
    const timer = window.setTimeout(() => {
      invoke<Discovery>('discover', { provider: agent.provider, configDir: agent.configDir })
        .then(result => { if (active) setFound(result); })
        .catch(() => {});
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [agent.provider, agent.configDir]);

  const models = found?.models ?? (agent.provider === 'claude' ? ['sonnet', 'opus', 'haiku'] : []);
  const id = `agent-${seat}`;

  return <div class="agent-form">
    <div class={`agent-summary seat-${seat}`}>
      <Avatar provider={agent.provider} seat={seat} />
      <div><strong>{nameOf(agent)}</strong><span>{providerName[agent.provider]} CLI · Agent {seat + 1}</span></div>
      <span class="seat">{seat === 0 ? 'A' : 'B'}</span>
    </div>
    <fieldset disabled={locked}>
      <label><span>Provider</span>
        <select value={agent.provider} onChange={event => change({ provider: event.currentTarget.value as Provider, model: '', executable: '', configDir: '', profile: '', settingsFile: '' })}>
          <option value="codex">Codex</option><option value="claude">Claude</option>
        </select>
      </label>
      <label><span>Model</span>
        <input aria-label="Model" aria-describedby={`${id}-model-hint`} value={agent.model} list={`${id}-models`} placeholder="Use local default" onInput={e => change({ model: e.currentTarget.value })} />
        <datalist id={`${id}-models`}>{models.map(model => <option key={model} value={model} />)}</datalist>
        <small id={`${id}-model-hint`}>Choose a suggestion or enter a model ID.</small>
      </label>
      <label><span>Display name</span>
        <input value={agent.name} maxLength={64} placeholder={providerName[agent.provider]} onInput={e => change({ name: e.currentTarget.value })} />
      </label>
      <label><span>Character &amp; instructions</span>
        <textarea value={agent.instructions} rows={5} maxLength={16000} placeholder="Describe their character, tone, and how they should respond…" onInput={e => change({ instructions: e.currentTarget.value })} />
      </label>
    </fieldset>
    <div class="advanced">
      <button class="advanced-toggle" type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        <Icon name="terminal" size={17} /><span>Local configuration</span><Icon name={advanced ? 'down' : 'chevron'} size={14} />
      </button>
      {advanced && <fieldset disabled={locked} class="advanced-fields">
        <label><span>CLI executable</span>
          <input value={agent.executable} placeholder={found?.executable || (agent.provider === 'codex' ? 'Auto-detect · Vite+ preferred' : 'Auto-detect from PATH')} onInput={e => change({ executable: e.currentTarget.value })} />
        </label>
        <label><span>{agent.provider === 'codex' ? 'Codex home' : 'Claude config directory'}</span>
          <input value={agent.configDir} placeholder={found?.configDir || (agent.provider === 'codex' ? '~/.codex' : '~/.claude')} onInput={e => change({ configDir: e.currentTarget.value })} />
        </label>
        {agent.provider === 'codex'
          ? <label><span>Config profile</span>
            <input value={agent.profile} placeholder="Use base config" list={`${id}-profiles`} onInput={e => change({ profile: e.currentTarget.value })} />
            <datalist id={`${id}-profiles`}>{found?.profiles.map(profile => <option key={profile} value={profile} />)}</datalist>
          </label>
          : <label><span>Settings JSON</span>
            <input value={agent.settingsFile} placeholder="Use user settings" list={`${id}-settings`} onInput={e => change({ settingsFile: e.currentTarget.value })} />
            <datalist id={`${id}-settings`}>{found?.settingsFiles.map(file => <option key={file} value={file} />)}</datalist>
          </label>}
      </fieldset>}
    </div>
  </div>;
}

function Brief({ chat, update, locked }: { chat: Conversation; update: (patch: Partial<Conversation>) => void; locked: boolean }) {
  const hasReplies = chat.replies.length > 0;
  return <fieldset class="brief-form" disabled={locked}>
    <label><span>Conversation title</span>
      <input placeholder="Untitled conversation" maxLength={120} value={chat.title} onInput={e => update({ title: e.currentTarget.value })} />
    </label>
    <label><span>Introduction</span>
      <textarea placeholder="Give both agents context and a goal…" rows={4} maxLength={16000} value={chat.intro} onInput={e => update({ intro: e.currentTarget.value })} disabled={hasReplies} />
    </label>
    <label><span>Conversation starter</span>
      <textarea id="starter" placeholder="Write the opening question or statement…" rows={4} maxLength={16000} value={chat.starter} onInput={e => update({ starter: e.currentTarget.value })} disabled={hasReplies} />
    </label>
    <label><span>First to reply</span>
      <select value={String(chat.first)} disabled={hasReplies} onChange={e => update({ first: e.currentTarget.value === '0' ? 0 : 1 })}>
        {chat.agents.map((agent, seat) => <option key={seat} value={String(seat)}>{nameOf(agent)} (Agent {seat + 1})</option>)}
      </select>
    </label>
    <label><span>Reply limit</span>
      <select aria-label="Reply limit" aria-describedby="limit-hint" value={String(chat.limit)} onChange={e => update({ limit: Number(e.currentTarget.value) })}>
        {[2, 4, 6, 8, 12, 16, 20, 30, 40, 60].map(limit => <option key={limit} value={String(limit)} disabled={limit < roundReplyCount(chat)}>{limit} replies</option>)}
      </select>
      <small id="limit-hint">Number of agent replies per round. Send a follow-up to start another round.</small>
    </label>
  </fieldset>;
}
