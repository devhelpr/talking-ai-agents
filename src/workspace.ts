import { invoke, isTauri } from '@tauri-apps/api/core';
import { newConversation, type Workspace } from './model';

const storageKey = 'colloquy:workspace:v1';

function parseWorkspace(raw: string): Workspace {
  const workspace = JSON.parse(raw) as Workspace;
  if (!Array.isArray(workspace?.chats) || !workspace.chats.length ||
      !workspace.chats.every(chat => typeof chat?.id === 'string')) {
    throw new Error('The saved workspace has an invalid conversation list.');
  }
  if (!workspace.chats.some(chat => chat.id === workspace.active)) {
    workspace.active = workspace.chats[0].id;
  }
  return workspace;
}

export async function loadWorkspace(): Promise<Workspace> {
  const desktop = isTauri();
  let workspace: Workspace | undefined;
  if (desktop) {
    const saved = await invoke<string | null>('load_workspace');
    if (saved !== null) workspace = parseWorkspace(saved);
  }

  // The desktop app previously kept its history in this WebView's local storage.
  let previous: Workspace | undefined;
  try {
    const legacy = localStorage.getItem(storageKey);
    if (legacy !== null) previous = parseWorkspace(legacy);
  } catch (error) {
    if (!workspace) throw error;
  }

  if (previous) {
    if (!workspace) {
      workspace = previous;
    } else {
      const savedIds = new Set(workspace.chats.map(chat => chat.id));
      const missing = previous.chats.filter(chat => !savedIds.has(chat.id));
      if (!missing.length) return workspace;
      workspace.chats.push(...missing);
    }
  } else if (workspace) {
    return workspace;
  } else {
    const chat = newConversation(true);
    workspace = { chats: [chat], active: chat.id };
  }

  await saveWorkspace(workspace);
  return workspace;
}

export async function saveWorkspace(workspace: Workspace): Promise<void> {
  const snapshot = JSON.stringify(workspace);
  if (isTauri()) {
    await invoke('save_workspace', { snapshot });
  } else {
    localStorage.setItem(storageKey, snapshot);
  }
}
