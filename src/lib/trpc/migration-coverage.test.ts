import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}
const coreRoutes = new Set([
  '/tasks', '/tasks/[id]', '/tasks/[id]/complete', '/tasks/[id]/transition', '/tasks/[id]/reorder', '/tasks/[id]/executions',
  '/tasks/attention', '/tasks/counts', '/tasks/deadlines', '/notes', '/notes/[id]', '/areas', '/areas/[id]',
]);
// These are language-neutral, cookie, byte-stream, native-device or discovery protocols.
// A new application JSON route must have a typed procedure instead of joining this list.
const protocolRoutes = new Set([
  '/[transport]', '/attachments', '/attachments/[fileName]', '/attachments/[fileName]/[...name]', '/capture', '/integrations/[transport]', '/integrations/callback', '/integrations/managed/callback',
  '/integrations/mcp-oauth/[sid]', '/desktop/activity', '/desktop/notifications', '/desktop/oauth/complete', '/desktop/oauth/events',
  '/health', '/live', '/home/[transport]', '/home/actions/[name]', '/home/browser/[transport]', '/home/coordination/[transport]', '/home/results/[transport]', '/playground/chat',
  // Signed harness reports and reviewer completion keep their language-neutral wire contract.
  '/results/reports', '/results/review-reports',
  // Signed email-draft forwarding and the narrow harness MCP. UI uses emailRouter.
  '/email/action', '/home/email/[transport]',
  // Signed CLI forwarding.
  '/chat-sources/action',
  // OAuth for outside MCP apps (docs/mcp-oauth.md): RFC-defined form and JSON endpoints, and the consent form's POST.
  '/oauth/authorize', '/oauth/register', '/oauth/revoke', '/oauth/token',
  '/preview/settings/connect-device', '/session', '/sessions/[id]/html', '/sessions/[id]/pdf', '/sessions/[id]/pdf/[...name]', '/sessions/[id]/reply-image', '/sessions/[id]/stream', '/sessions/[id]/terminals/[terminalId]/stream', '/sessions/stream',
  // Native media and downloads stream original file bytes. Preview metadata uses filePreviews.read.
  '/sessions/[id]/download', '/sessions/[id]/media',
  // Picker and drag-and-drop uploads send a file's bytes as multipart form data, like /attachments.
  '/sessions/[id]/file/upload', '/workspaces/[id]/file/upload',
  // The desktop app's own process shares sign-ins here, which no page may read (src/lib/browser/sign-ins/serve.ts).
  '/browser/sign-ins', '/browser/sign-ins/key',
  // The Buzz ACP host's bridge, authenticated by its own bridge token (src/lib/integrations/conversations).
  '/integrations/conversations/acp/[connectionId]',
  '/stt-bench', '/trpc/[trpc]', '/version', '/webhooks/pebble', '/webhooks/pocket', '/webhooks/triggers/[public_id]',
  // A pairing link's code is its own credential, like enrollment, and native clients exchange it too (src/lib/devices/pairing.ts).
  '/devices/pair', '/devices/pair/preview',
  '/workers/enroll', '/workers/grants', '/workers/me/associations', '/workers/me/attachments/[fileName]', '/workers/me/commands/[id]/ack', '/workers/me/commands/[id]/admission',
  '/workers/me/events', '/workers/me/heartbeat', '/workers/me/requests/[id]/result', '/workers/me', '/workers/me/stream',
  '/workers/me/terminals/output', '/workspaces/[id]/html', '/workspaces/[id]/pdf', '/workspaces/[id]/pdf/[...name]', '/workspaces/[id]/terminals/[terminalId]/stream',
  // Signed short leases are part of the versioned worker transport, never a UI JSON call.
  '/workers/me/execution-scope',
  // A team's grants are their own credential, like enrollment, and its host's
  // installation administration takes only the host's key (src/lib/team/admission.ts).
  '/team/public/info', '/team/public/preview', '/team/public/join', '/team/public/sign-in', '/team/public/setup',
  '/team/host/owner', '/team/host/setup-link', '/team/host/status',
  // A member's own AI client speaks MCP to the team (src/lib/team/mcp/server.ts).
  '/team/mcp',
  // A team's space in My Ri forwards the team's own typed API and files to it,
  // as this person's member (src/app/api/space/[teamId]/[...path]/route.ts).
  '/space/[teamId]/[...path]',
  // The old addresses of Ri's tools, the same handlers as /home/* (src/lib/coordinator/legacy-names.ts).
  '/orchestrator/[transport]', '/orchestrator/actions/[name]', '/orchestrator/browser/[transport]',
  '/orchestrator/coordination/[transport]', '/orchestrator/email/[transport]', '/orchestrator/results/[transport]',
]);

describe('complete UI migration coverage', () => {
  it('accounts for every route with a typed procedure or an explicit protocol boundary', () => {
    const mapped = new Set<string>();
    for (const file of ['src/lib/trpc/operation-router.ts', 'src/lib/trpc/results-router.ts']) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(source) === 'operationContext'
          && node.arguments[2] && ts.isStringLiteral(node.arguments[2])) mapped.add(node.arguments[2].text);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    const uncovered = files('src/app/api').filter(file => file.endsWith('/route.ts'))
      .map(file => '/' + path.relative('src/app/api', path.dirname(file)))
      .filter(route => !mapped.has(route) && !coreRoutes.has(route) && !protocolRoutes.has(route));
    expect(uncovered).toEqual([]);
    expect(mapped.size).toBeGreaterThan(250);
  });

  it('keeps application JSON consumers on the typed client and query values out of transport options', () => {
    const failures: string[] = [];
    for (const file of ['src/app', 'src/components', 'src/hooks', 'src/lib/api'].flatMap(files)
      .filter(file => /\.tsx?$/.test(file) && !file.includes('.test.') && !file.startsWith('src/app/api/'))) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.expression.getText(source) === 'api' && ['get', 'post', 'put', 'patch', 'delete'].includes(node.expression.name.text)) {
          const versionDiscovery = file === 'src/components/desktop/service-connection.tsx' && node.arguments[0]?.getText(source) === "'/version'";
          if (!versionDiscovery) failures.push(`${file}: ${node.expression.getText(source)}`);
        }
        if (ts.isCallExpression(node) && node.expression.getText(source) === 'rpcOptions' && ts.isObjectLiteralExpression(node.arguments[0])) {
          if (node.arguments[0].properties.some(property => property.name?.getText(source) === 'query')) failures.push(`${file}: dropped query options`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(failures).toEqual([]);
  });

  it('keeps domain operations independent of HTTP handlers and raw database writes', () => {
    const failures: string[] = [];
    // A test may read the raw database, to pin a query plan with EXPLAIN QUERY PLAN as AGENTS.md asks.
    for (const file of files('src/lib/server/operations').filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))) {
      const source = fs.readFileSync(file, 'utf8');
      if (source.includes('@/app/api/') || /\bget(?:Raw)?Db\(|\.prepare\(/.test(source)) failures.push(file);
    }
    expect(failures).toEqual([]);
  });
});
