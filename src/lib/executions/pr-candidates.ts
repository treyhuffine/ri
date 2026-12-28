/** Small, deterministic pass over recent human/agent text, never tool output. */
export interface PrCandidate {
  number: number;
  /** A URL names its repository explicitly. A number belongs to this agent's repo. */
  repo: string | null;
}

export function extractPrCandidates(text: string): PrCandidate[] {
  const found: PrCandidate[] = [];
  // Consume other URLs too, so their fragments and paths cannot become bare refs.
  const refs = /https?:\/\/[^\s<>"']+|\b(?:pr|pull\s+request)\s*#?\s*(\d+)\b|(?<![\w/#])#(\d+)\b/gi;
  for (const match of text.matchAll(refs)) {
    if (/^https?:/i.test(match[0])) {
      const url = match[0].match(/^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?=[/?#).,\]]|$)/i);
      if (url && validNumber(url[2])) found.push({ number: Number(url[2]), repo: url[1].toLowerCase() });
    } else {
      const value = match[1] ?? match[2];
      if (validNumber(value)) found.push({ number: Number(value), repo: null });
    }
  }
  return found;
}

function validNumber(value: string): boolean {
  return Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

/**
 * Newest mentions first, at most three lookups, from the loaded transcript
 * tail. `links` keeps only GitHub links, which name their repository, so
 * bare `#12` mentions don't use up the three.
 */
export function recentPrCandidates(
  events: readonly { role: string; source: string; content: string | null }[],
  { links = false } = {},
): PrCandidate[] {
  const found = new Map<string, PrCandidate>();
  for (const event of events.slice(-200).reverse()) {
    if (!((event.role === 'user' && event.source === 'user') || (event.role === 'assistant' && event.source === 'agent'))) continue;
    for (const candidate of extractPrCandidates((event.content ?? '').slice(-16_000)).reverse()) {
      if (links && !candidate.repo) continue;
      const key = `${candidate.repo ?? ''}#${candidate.number}`;
      if (!found.has(key)) found.set(key, candidate);
      if (found.size === 3) return [...found.values()];
    }
  }
  return [...found.values()];
}
