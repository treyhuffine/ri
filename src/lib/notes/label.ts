/** Markdown's marks taken off, for a line of plain text. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, '')       // headings
    .replace(/(\*\*|__)(.*?)\1/g, '$2') // bold
    .replace(/(\*|_)(.*?)\1/g, '$2')    // italic
    .replace(/~~(.*?)~~/g, '$1')        // strikethrough
    .replace(/`{1,3}[^`]*`{1,3}/g, (m) => m.replace(/`/g, '')) // inline code
    .replace(/^\s*[-*+]\s+/gm, '')      // unordered list markers
    .replace(/^\s*\d+\.\s+/gm, '')      // ordered list markers
    .replace(/^\s*>\s?/gm, '')          // blockquotes
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images
    .replace(/\n{2,}/g, ' ')            // collapse blank lines to space
    .trim();
}

/** What a list or a tab calls a note: its title, or its first words. */
export function noteLabel(title: string | null | undefined, body: string | null | undefined): string {
  const first = body?.trimStart().split('\n')[0] ?? '';
  return title?.trim() || stripMarkdown(first).slice(0, 80) || 'Untitled note';
}
