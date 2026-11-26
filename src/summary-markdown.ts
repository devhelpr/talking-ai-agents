import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false }).disable(['link', 'autolink', 'image']);

export function normalizeSummaryMarkdown(text: string): string {
  const trimmed = text.trim();
  return trimmed.match(/^```(?:markdown|md)[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)?.[1].trim() ?? trimmed;
}

export function renderSummaryMarkdown(text: string): string {
  return markdown.render(text);
}
