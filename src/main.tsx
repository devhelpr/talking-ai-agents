import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from './icons';
import { Avatar, Inspector, type Tab } from './inspector';
import {
  nameOf, newConversation, nextSeat, promptFor, providerName, roundReplyCount, titleOf, transcriptOf,
  type Conversation, type Progress, type Reply, type Seat, type TranscriptEntry, type TurnResult, type Workspace,
} from './model';
import { loadWorkspace, saveWorkspace } from './workspace';
import { SummaryDialog } from './summary';
import './style.css';

type Run = { chatId: string; turnId: string | null; pausing: boolean; progress: Progress; seat: Seat };
const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

function App({ initialWorkspace }: { initialWorkspace: Workspace }) {
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const workspaceRef = useRef(workspace);
  const [storage, setStorage] = useState<'saving' | 'saved' | 'error'>('saved');
  const pendingSave = useRef<Promise<boolean>>(Promise.resolve(true));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [run, setRun] = useState<Run | null>(null);
  const runRef = useRef<Run | null>(null);
  const [inspector, setInspector] = useState(true);
  const [tab, setTab] = useState<Tab>(0);
  const [search, setSearch] = useState('');
  const [summaryOpen, setSummaryOpen] = useState(false);
  const summaryButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  function save(snapshot: Workspace) {
    setStorage('saving');
    const request = pendingSave.current.then(() => saveWorkspace(snapshot)).then(
      () => {
        if (pendingSave.current === request) setStorage('saved');
        return true;
      },
      () => {
        if (pendingSave.current === request) setStorage('error');
        return false;
      },
    );
    pendingSave.current = request;
    return request;
  }

  function commit(change: (current: Workspace) => Workspace) {
    const next = change(workspaceRef.current);
    workspaceRef.current = next;
    setWorkspace(next);
    return save(next);
  }

  const chat = workspace.chats.find(item => item.id === workspace.active)!;
  const activeRun = run?.chatId === chat.id ? run : null;
  const transcript = useMemo(() => transcriptOf(chat), [chat]);
  const roundReplies = roundReplyCount(chat);
  const completed = roundReplies >= chat.limit;
  const error = errors[chat.id];
  const phase = activeRun ? activeRun.pausing ? 'Pausing' : 'Running' : completed ? 'Complete' : chat.started ? 'Paused' : 'Draft';

  function updateChat(id: string, change: (current: Conversation) => Conversation) {
    return commit(current => ({ ...current, chats: current.chats.map(item => item.id === id ? change(item) : item) }));
  }

  function showSetup(nextTab: Tab) {
    setTab(nextTab);
    setInspector(true);
  }

  function addChat() {
    const next = newConversation();
    setSearch('');
    commit(current => ({ chats: [next, ...current.chats], active: next.id }));
    showSetup('brief');
  }

  function selectChat(id: string) {
    commit(current => ({ ...current, active: id }));
  }

  function refreshRun(current: Run) {
    setRun({ ...current });
  }

  async function pause() {
    const current = runRef.current;
    if (!current || current.pausing) return;
    current.pausing = true;
    refreshRun(current);
    if (current.turnId) {
      await invoke('cancel_turn', { id: current.turnId }).catch(() => {});
    }
  }

  async function start(followUp?: string) {
    if (runRef.current) return;
    const chat = workspaceRef.current.chats.find(item => item.id === workspaceRef.current.active)!;
    const complete = roundReplyCount(chat) >= chat.limit;
    if (followUp ? !complete : complete) return;
    if (!chat.starter.trim()) {
      showSetup('brief');
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#starter')?.focus());
      return;
    }

    const id = chat.id;
    if (!isTauri()) {
      setErrors(current => ({ ...current, [id]: 'Open Colloquy as a desktop app to run your local agent CLIs.' }));
      return;
    }

    setErrors(current => ({ ...current, [id]: '' }));
    const current: Run = { chatId: id, turnId: null, pausing: false, progress: { text: '', model: null }, seat: nextSeat(chat) };
    runRef.current = current;
    refreshRun(current);
    follow.current = true;

    try {
      const saved = await updateChat(id, item => ({
        ...item,
        started: true,
        ...(followUp && {
          followUps: [...(item.followUps ?? []), { afterReplies: item.replies.length, text: followUp, time: Date.now() }],
        }),
      }));
      if (!saved) return;

      while (!current.pausing) {
        const latest = workspaceRef.current.chats.find(item => item.id === id)!;
        const repliesThisRound = roundReplyCount(latest);
        if (repliesThisRound >= latest.limit) break;

        const seat = nextSeat(latest);
        const agent = latest.agents[seat];
        const turnId = crypto.randomUUID();
        Object.assign(current, { turnId, seat, progress: { text: '', model: null } });
        refreshRun(current);

        const progress = new Channel<Progress>();
        progress.onmessage = update => {
          if (runRef.current === current && current.turnId === turnId && !current.pausing) {
            current.progress = update;
            refreshRun(current);
          }
        };
        const result = await invoke<TurnResult>('run_turn', { id: turnId, agent, prompt: promptFor(latest, seat), progress });
        current.turnId = null;

        if (result.kind === 'cancelled') break;
        const reply: Reply = {
          seat, name: nameOf(agent), provider: agent.provider, time: Date.now(),
          model: result.model || agent.model.trim() || 'Local default',
          text: result.text,
        };
        current.seat = nextSeat({ ...latest, replies: [...latest.replies, reply] });
        current.progress = { text: '', model: null };
        refreshRun(current);
        if (!await updateChat(id, item => ({ ...item, replies: [...item.replies, reply] }))) break;
        if (!current.pausing && repliesThisRound + 1 < latest.limit) await wait(350);
      }
    } catch (failure) {
      if (!current.pausing) setErrors(previous => ({ ...previous, [id]: String(failure) }));
    } finally {
      runRef.current = null;
      setRun(null);
    }
  }

  useEffect(() => {
    follow.current = true;
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [chat.id]);

  useEffect(() => {
    if (follow.current && scroll.current && (transcript.length || activeRun)) {
      scroll.current.scrollTop = scroll.current.scrollHeight;
    }
  }, [chat.id, transcript.length, activeRun?.progress.text, Boolean(activeRun)]);

  const shownChats = workspace.chats.filter(item => titleOf(item).toLowerCase().includes(search.trim().toLowerCase()));
  const headerControl = activeRun
    ? <button class="button pause-button" onClick={pause} disabled={activeRun.pausing}><Icon name="pause" size={15} />{activeRun.pausing ? 'Pausing…' : 'Pause'}</button>
    : completed
      ? <button class="button primary" onClick={() => document.getElementById('follow-up')?.focus()}>
        <Icon name="plus" size={15} /> Add a follow-up
      </button>
      : <button class="button primary" onClick={() => start()} disabled={Boolean(run)}>
        <Icon name="play" size={15} /> {chat.started ? 'Resume' : 'Start conversation'}
    </button>;

  return <div class="app-shell">
    <aside class="sidebar" aria-label="Conversation history">
      <div class="brand"><span class="brand-mark"><Icon name="dialogues" size={22} /></span><span>Colloquy</span></div>
      <button class="button new-button" onClick={addChat}><Icon name="plus" size={17} /> New conversation</button>
      <div class="nav-label"><span>Conversations</span><span>{workspace.chats.length}</span></div>
      <label class="search"><Icon name="search" size={15} /><input aria-label="Search conversations" placeholder="Find a conversation" value={search} onInput={e => setSearch(e.currentTarget.value)} /></label>
      <nav class="chat-list">
        {shownChats.map(item => {
          const running = run?.chatId === item.id;
          return <button key={item.id} class={`chat-link ${chat.id === item.id ? 'current' : ''}`}
            aria-current={chat.id === item.id ? 'page' : undefined} onClick={() => selectChat(item.id)}>
            <Icon name="chat" size={17} />
            <span><strong>{titleOf(item)}</strong><small>{item.agents.map(agent => providerName[agent.provider]).join(' ↔ ')}</small></span>
            {running && <span class="dot live" aria-label="Running" />}
          </button>;
        })}
        {!shownChats.length && <p class="no-results">No matching conversations.</p>}
      </nav>
      <div class="sidebar-footer"><Icon name="terminal" size={17} /><span>Local workspace</span><span class="dot" /></div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb"><Icon name="chat" size={17} /><span>Conversations</span><Icon name="chevron" size={13} /><strong>{titleOf(chat)}</strong></div>
        <div class="top-actions">
          <button ref={summaryButton} class="button secondary summary-button" type="button" aria-haspopup="dialog"
            disabled={!transcript.length} onClick={() => setSummaryOpen(true)}>
            <Icon name="document" size={16} /> Summary
          </button>
          <button class={`icon-button setup-button ${inspector ? 'visible' : ''}`} aria-label={inspector ? 'Hide conversation setup' : 'Show conversation setup'}
            title="Conversation setup" aria-expanded={inspector} onClick={() => setInspector(!inspector)}><Icon name="panels" size={18} /></button>
          {headerControl}
        </div>
      </header>
      <div class={`work-layout ${inspector ? 'show-inspector' : ''}`}>
        <main class="conversation">
          <div class="transcript-scroll" ref={scroll} role="region" aria-label="Transcript" tabIndex={0} onScroll={event => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            follow.current = scrollHeight - scrollTop - clientHeight < 110;
          }}>
            <div class="transcript-inner">
              <section class="conversation-heading">
                <div class="heading-top">
                  <span class={`status ${phase.toLowerCase()}`}><span class="dot" />{phase}</span>
                  <button class="text-button" onClick={() => showSetup('brief')}><Icon name="edit" size={15} /> Edit brief</button>
                </div>
                <h1>{titleOf(chat)}</h1>
                <div class="participants">
                  <AgentChip chat={chat} seat={0} edit={() => showSetup(0)} />
                  <Icon name="swap" size={16} />
                  <AgentChip chat={chat} seat={1} edit={() => showSetup(1)} />
                </div>
              </section>
              <div class="section-heading"><Icon name="dialogues" size={20} /><h2>Transcript</h2><span /> <small>{chat.replies.length} {chat.replies.length === 1 ? 'reply' : 'replies'}</small></div>
              {(chat.intro.trim() || chat.starter.trim()) && <section class="opening">
                {chat.intro.trim() && <div class="intro"><Icon name="bookmark" size={17} /><div><h3>Introduction</h3><p>{chat.intro}</p></div></div>}
                {chat.starter.trim() && <div class="starter"><Icon name="quote" size={20} /><div><h3>Conversation starter</h3><p>{chat.starter}</p></div></div>}
              </section>}
              {transcript.map((entry, index) => <Message key={index} entry={entry} />)}
              {activeRun && !completed && <Message
                pending={activeRun.pausing ? 'Pausing' : activeRun.progress.text ? 'Receiving reply' : 'Thinking'}
                entry={{
                  seat: activeRun.seat, name: nameOf(chat.agents[activeRun.seat]), provider: chat.agents[activeRun.seat].provider,
                  model: activeRun.progress.model || chat.agents[activeRun.seat].model, text: activeRun.progress.text, time: 0,
                }} />}
              {error && <div class="run-error" role="alert"><Icon name="info" size={19} /><div><strong>Conversation needs attention</strong><pre>{error}</pre></div></div>}
              {!chat.replies.length && !activeRun && !error && <div class="empty-thread">
                <div class="thread-art"><span class="art-echo"><Icon name="chat" size={31} /></span><span class="art-main"><Icon name="chat" size={33} /></span><i /><b /></div>
                <h3>{chat.starter.trim() ? chat.started ? 'Conversation paused' : 'Ready when you are' : 'Give them something to talk about'}</h3>
                <p>{chat.starter.trim() ? `${nameOf(chat.agents[chat.first])} will respond to the starter first.` : 'Add a conversation starter in the brief to begin.'}</p>
                {!chat.starter.trim() && <button class="text-button" onClick={() => showSetup('brief')}>Open brief <Icon name="arrow" size={14} /></button>}
              </div>}
            </div>
          </div>
          {completed && !activeRun && <FollowUpComposer key={chat.id} disabled={Boolean(run)} send={start} />}
          <footer class="conversation-footer">
            <span><Icon name="chat" size={16} /> <b>{roundReplies} / {chat.limit}</b> replies this round</span>
            {storage === 'error'
              ? <span role="status" class="storage-error">Unable to save locally <button class="text-button" onClick={() => save(workspaceRef.current)}>Retry save</button></span>
              : storage === 'saving' ? <span>Saving…</span> : <span><Icon name="check" size={15} /> Saved on this device</span>}
          </footer>
        </main>
        {inspector && <Inspector chat={chat} tab={tab} setTab={setTab} update={patch => updateChat(chat.id, item => ({ ...item, ...patch }))}
          close={() => setInspector(false)} locked={Boolean(activeRun)} />}
      </div>
    </div>
    {summaryOpen && <SummaryDialog chat={chat} conversationRunning={Boolean(run)} close={() => {
      setSummaryOpen(false);
      requestAnimationFrame(() => summaryButton.current?.focus());
    }} />}
  </div>;
}

function AgentChip({ chat, seat, edit }: { chat: Conversation; seat: Seat; edit: () => void }) {
  const agent = chat.agents[seat];
  return <button class="agent-chip" onClick={edit} title={`Configure agent ${seat + 1}`}>
    <Avatar provider={agent.provider} seat={seat} small /><span>{nameOf(agent)}</span><small>{agent.model.trim() || 'Local default'}</small>
  </button>;
}

function FollowUpComposer({ disabled, send }: { disabled: boolean; send: (text: string) => void }) {
  const [draft, setDraft] = useState('');
  return <form class="follow-up" onSubmit={event => {
    event.preventDefault();
    const text = draft.trim();
    if (text && !disabled) send(text);
  }}>
    <label for="follow-up">Your follow-up</label>
    <div class="follow-up-fields">
      <textarea id="follow-up" rows={2} maxLength={16000} value={draft} placeholder="Ask a question or steer the discussion…"
        onInput={event => setDraft(event.currentTarget.value)} />
      <button class="button primary" type="submit" disabled={disabled || !draft.trim()}>
        Send &amp; continue <Icon name="arrow" size={15} />
      </button>
    </div>
    {disabled && <small>Another conversation is running.</small>}
  </form>;
}

function Message({ entry, pending }: { entry: TranscriptEntry; pending?: string }) {
  const reply = 'seat' in entry ? entry : null;
  return <article class={`message ${reply ? `seat-${reply.seat}` : 'user-message'}`}>
    {reply ? <Avatar provider={reply.provider} seat={reply.seat} /> : <span class="avatar user-avatar"><Icon name="user" size={20} /></span>}
    <div>
      <div class="message-heading"><strong>{reply ? reply.name : 'You'}</strong>
        {reply && <small class="message-seat">Agent {reply.seat + 1}</small>}{reply?.model && <span>{reply.model}</span>}
        {pending
          ? <small class="message-pending"><span class="dot live" /> {pending}</small>
          : <time dateTime={new Date(entry.time).toISOString()}>{new Date(entry.time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>}
      </div>
      {entry.text && <div class="message-content">{entry.text}</div>}
    </div>
  </article>;
}

const root = document.getElementById('app')!;

async function openWorkspace() {
  render(<main class="transcript-inner"><p role="status">Opening workspace…</p></main>, root);
  try {
    const workspace = await loadWorkspace();
    render(<App initialWorkspace={workspace} />, root);
  } catch (error) {
    render(<main class="transcript-inner">
      <div role="alert"><h1>Could not open the workspace</h1><p>{String(error)}</p></div>
      <button class="button primary" onClick={openWorkspace}>Retry</button>
    </main>, root);
  }
}

void openWorkspace();
