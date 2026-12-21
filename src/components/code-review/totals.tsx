export function Totals({ additions, deletions }: { additions: number; deletions: number }) {
  return <span className="flex shrink-0 gap-1 font-mono text-xs tabular-nums">
    <span className="text-[var(--success)]">+{additions.toLocaleString()}</span>
    <span className="text-[var(--danger)]">−{deletions.toLocaleString()}</span>
  </span>;
}
