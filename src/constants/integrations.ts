/**
 * Human-facing terminology for the integrations subsystem. Identifiers stay
 * integration/integrations even when the product label changes.
 *
 * Every service a person connects is an app (Gmail, Slack, a custom MCP
 * server), the same word as the personal apps Ri builds and runs. Ri is the
 * app that brings them together. "Connectors" was the label until 2026-12-08
 * and "Plugins" is not a label at all (docs/integrations-naming.md).
 */
export const INTEGRATION_LABELS = {
  singular: 'App',
  plural: 'Apps',
} as const;
