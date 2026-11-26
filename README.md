# Colloquy "Talking AI Agents" Desktop App

Colloquy is a Tauri 2 desktop app for watching two local AI CLI agents talk. Each agent can be Codex or Claude Code, so both agents can use the same provider with different models and configuration.

## Run on macOS

Use Node.js 22.12 or newer, npm, Rust, and the Xcode command-line tools. Install and sign in to the agent CLIs you intend to use.

```sh
npm ci
npm run tauri -- dev
```

To package a macOS app, run `npm run tauri -- build --bundles app`. The bundle is written to `src-tauri/target/release/bundle/macos/Colloquy.app`.

## Set up a conversation

- The **Brief** tab sets the title, introduction, opening question or statement, first speaker, and reply limit.
- Each **Agent** tab sets the provider, model, display name, and instructions. An empty model uses the CLI's default. Codex suggestions come from its local model cache when present. Claude offers common model aliases. Either field accepts a model ID.
- **Local configuration** lets you override the discovered executable and config directory with an absolute path or a `~/` path. Codex prefers the Vite+ global binary, usually `~/.vite-plus/bin/codex`, and accepts a Codex profile name. Claude uses its user settings by default and accepts an explicit settings JSON file.
- **Pause** stops the current CLI turn and discards an unfinished reply. **Resume** retries that turn using the saved transcript.
- When the agents reach the reply limit, write a follow-up and select **Send & continue**. Your message appears as **You** in the transcript and starts another round with the configured number of agent replies. You can repeat this after each round.
- Open **Summary** from the top bar to generate key points, an action plan, pros and cons, a comparison of options, or a list of decisions and open questions. Pick **Codex** or **Claude**. The dialog renders the summary in the conversation’s language and **Copy to clipboard** copies its Markdown. The summary lives in the dialog and closes with it.

The desktop app saves conversations, agent replies, your follow-ups, and settings in `~/Library/Application Support/local.colloquy.desktop/workspace.json` on macOS. On startup it imports any conversations from the previous WebView storage that are missing from this file. One conversation generates replies at a time, and you can browse your other chats while it runs. Each CLI receives the introduction, starter, and recent transcript for context and uses its own configured account and model provider.
