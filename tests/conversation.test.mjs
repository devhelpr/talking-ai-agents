import assert from 'node:assert/strict';
import test from 'node:test';
import { newConversation, nextSeat, promptFor, roundReplyCount, summaryFormats, summaryPromptFor, transcriptOf } from '../src/model.ts';
import { normalizeSummaryMarkdown, renderSummaryMarkdown } from '../src/summary-markdown.ts';

function reply(seat, text) {
  return { seat, text, name: `Agent ${seat + 1}`, provider: 'codex', model: '', time: 0 };
}

function promptContext(chat) {
  return JSON.parse(promptFor(chat, nextSeat(chat)).split('\n\n').at(-1));
}

test('an existing conversation without follow-ups keeps its original reply count and next speaker', () => {
  const chat = { ...newConversation(), first: 1, replies: [reply(1, 'Opening reply')] };
  assert.equal(roundReplyCount(chat), 1);
  assert.equal(nextSeat(chat), 0);
  assert.deepEqual(transcriptOf(chat), chat.replies);
});

test('follow-ups start fresh rounds, survive a workspace round trip and reach the agents in order', () => {
  const chat = {
    ...newConversation(),
    limit: 2,
    replies: [reply(0, 'First'), reply(1, 'Second'), reply(0, 'Third'), reply(1, 'Fourth')],
    followUps: [
      { afterReplies: 2, text: 'First follow-up', time: 1 },
      { afterReplies: 4, text: 'Second follow-up', time: 2 },
    ],
  };
  const stored = JSON.parse(JSON.stringify({ chats: [chat], active: chat.id })).chats[0];
  assert.equal(roundReplyCount(stored), 0);
  assert.equal(nextSeat(stored), 0);
  const context = promptContext(stored);
  assert.deepEqual(context.transcript.map(entry => [entry.role, entry.message]), [
    ['agent', 'First'], ['agent', 'Second'], ['user', 'First follow-up'],
    ['agent', 'Third'], ['agent', 'Fourth'], ['user', 'Second follow-up'],
  ]);
  stored.replies.push(reply(0, 'Fifth'));
  assert.equal(roundReplyCount(stored), 1);
  assert.equal(nextSeat(stored), 1);
});

test('very long histories retain the latest follow-up in a bounded prompt and preserve the full transcript', () => {
  const chat = newConversation();
  chat.replies = Array.from({ length: 20 }, (_, index) => reply(index % 2, '🙂'.repeat(20_000)));
  chat.followUps = [{ afterReplies: 20, text: 'What would you do next?', time: 1 }];
  const context = promptContext(chat);
  assert.ok(context.omittedEarlierMessages > 0);
  assert.deepEqual(context.transcript.at(-1), { role: 'user', message: 'What would you do next?' });
  assert.ok(Buffer.byteLength(promptFor(chat, 0)) < 1_000_000);
  assert.equal(transcriptOf(chat).length, 21);
  assert.equal(summaryPromptFor(chat, 'overview').partial, true);
});

test('summary styles include replies and user follow-ups without changing conversation history', () => {
  const chat = newConversation(true);
  chat.replies = [reply(0, 'An option from the agents')];
  chat.followUps = [{ afterReplies: 1, text: 'A decision from the user', time: 2 }];
  const original = structuredClone(chat);

  for (const [format, { instructions }] of Object.entries(summaryFormats)) {
    const { prompt, partial } = summaryPromptFor(chat, format);
    const context = JSON.parse(prompt.split('\n\n').at(-1));
    assert.ok(prompt.includes(instructions));
    assert.match(prompt, /Infer the output language from the actual dialogue/);
    assert.match(prompt, /Return only the summary as Markdown/);
    assert.equal(partial, false);
    assert.equal(context.participant, undefined);
    assert.deepEqual(context.transcript.map(({ role, message }) => [role, message]), [
      ['agent', 'An option from the agents'],
      ['user', 'A decision from the user'],
    ]);
  }
  assert.deepEqual(chat, original);
});

test('Markdown summaries render structure while leaving markup and remote content inert', () => {
  const markdown = normalizeSummaryMarkdown([
    '```markdown', '## Besluiten', '', '- **Eerste keuze**', '',
    '| Optie | Voordeel |', '| --- | --- |', '| A | Snel |', '',
    '<img src="https://example.com/file.png">', '![Image](https://example.com/image.png)',
    '<https://example.com>', '```',
  ].join('\n'));
  const html = renderSummaryMarkdown(markdown);
  assert.match(html, /<h2>Besluiten<\/h2>/);
  assert.match(html, /<li><strong>Eerste keuze<\/strong><\/li>/);
  assert.match(html, /<table>/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<(img|a)(\s|>)/);
  assert.match(normalizeSummaryMarkdown('```js\nalert(0)\n```'), /^```js/);
});
