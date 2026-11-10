// Minimal markdown renderer for AI-generated text (Analyst briefings, GM
// narration, turn summaries). Escapes HTML first, then supports the small
// subset the models actually emit: **bold**, *italic*, `code`, # headings,
// and -/* bullet lists. Anything fancier renders as plain text.

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const renderInline = (s: string): string =>
  s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');

/** Render a single line (no block structure) — for narrative feed items. */
export const renderInlineMarkdown = (text: string): string =>
  renderInline(escapeHtml(text));

/** Render a multi-line message with paragraphs, headings, and bullet lists. */
export const renderMarkdownLite = (text: string): string => {
  const lines = escapeHtml(text.trim()).split(/\r?\n/);
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
      paragraph = [];
    }
  };
  const flushList = (): void => {
    if (listItems.length > 0) {
      blocks.push(`<ul>${listItems.map(i => `<li>${renderInline(i)}</li>`).join('')}</ul>`);
      listItems = [];
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push(`<p class="md-heading"><strong>${renderInline(heading[1])}</strong></p>`);
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      listItems.push(bullet[1]);
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();

  return blocks.join('');
};
