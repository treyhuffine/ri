/** What the gate (`src/proxy.ts`) decided, as a test reads it: a refusal, or the headers a handler gets. */
export const passes = (gate: Response | Headers) => gate instanceof Headers;
/** 200 is the gate's yes. The handler would have its own answer. */
export const statusOf = (gate: Response | Headers) => (gate instanceof Headers ? 200 : gate.status);
export const forwarded = (gate: Response | Headers, name: string) => (gate instanceof Headers ? gate.get(name) : null);
export const refusal = (gate: Response | Headers): Response => {
  if (gate instanceof Headers) throw new Error('The gate let this request through');
  return gate;
};
