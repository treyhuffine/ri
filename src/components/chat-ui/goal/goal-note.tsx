/** What Ri did with a goal command the agent never got (docs/goals.md): "Goal cleared." */
export function GoalNote({ raw }: { raw: unknown }) {
  const text = (raw as { text?: unknown } | null)?.text;
  if (typeof text !== 'string' || !text) return null;
  return <p className="whitespace-pre-line break-words text-center text-[11px] text-muted-foreground">{text}</p>;
}
