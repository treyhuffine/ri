/**
 * Every MCP server Ri hosts over HTTP goes through here (docs/connected-mcp-apps.md, "Protocol").
 *
 * One handler serves both protocol eras from the same factory: 2026-07-28 natively (stateless, a
 * `_meta` envelope on every request, `server/discover`) and 2025-era clients such as current Claude
 * Code and Codex builds through the SDK's stateless Streamable HTTP fallback. A fresh server is built
 * per request, as before, so newly connected accounts and tool changes appear on the next call.
 *
 * Ri's tools describe their parameters as zod 3 shapes, and the v2 SDK needs Standard Schema with a
 * JSON Schema converter. `zodStandardSchema` adapts them with the same `zod-to-json-schema` options
 * SDK 1.x used, so `tools/list` publishes the same schemas it always did and zod still validates
 * (with its defaults and transforms) before a handler runs.
 */
import {
  createMcpHandler,
  McpServer,
  ResourceTemplate,
  type CallToolResult,
  type ServerContext,
  type StandardSchemaWithJSON,
  type ToolAnnotations,
} from '@modelcontextprotocol/server';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { z } from 'zod';

/** A tool result. Structural, so registrars elsewhere (the integration engine's serveMcp) need no SDK types. */
export interface RiMcpToolResult {
  content: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** What a tool handler learns about its request, the same on both eras. */
export interface RiMcpToolContext {
  /** Aborts when the client cancels or disconnects. */
  signal: AbortSignal;
  /** The HTTP request headers the proxy validated, or undefined off HTTP. */
  headers: Headers | undefined;
  /** `modern` for 2026-07-28, `legacy` for 2025-era clients. */
  era: 'legacy' | 'modern';
  /** The request's own `_meta`, as the client sent it. Never authority: optional context only. */
  meta?: Record<string, unknown>;
}

export interface RiMcpToolConfig {
  title?: string;
  description?: string;
  /** A zod 3 raw shape or object schema. Omitted means no parameters. */
  inputSchema?: z.ZodRawShape | z.ZodTypeAny;
  /** Registry dispatch validates unknown fields after destination routing. */
  preserveRawInput?: boolean;
  /**
   * An input schema already in JSON Schema, advertised as it is. The handler gets the raw object
   * and validates it itself (Ri's own services validate with zod 4). Wins over `inputSchema`.
   */
  inputJsonSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

export type RiMcpToolHandler = (args: Record<string, unknown>, context: RiMcpToolContext) => RiMcpToolResult | Promise<RiMcpToolResult>;

/** One resource's contents, such as an MCP Apps view's HTML. */
export interface RiMcpResourceContents {
  uri: string;
  mimeType?: string;
  text: string;
  _meta?: Record<string, unknown>;
}

export interface RiMcpResourceConfig {
  title?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}

/** The registrar every Ri MCP route builds its tools on. */
export interface RiMcpServer {
  readonly era: 'legacy' | 'modern';
  registerTool(name: string, config: RiMcpToolConfig, handler: RiMcpToolHandler): void;
  /** A fixed resource. Registering one is what makes the server offer resources. */
  registerResource(name: string, uri: string, config: RiMcpResourceConfig, read: () => { contents: RiMcpResourceContents[] }): void;
  /** Resources named by a URI template (`ri://task/{id}`), read by the variables it matched. Not listed one by one. */
  registerResourceTemplate(name: string, uriTemplate: string, config: RiMcpResourceConfig, read: (uri: URL, variables: Record<string, string | string[]>) => { contents: RiMcpResourceContents[] }): void;
}

export interface RiMcpServerOptions {
  name: string;
  version: string;
  title?: string;
  instructions?: string;
  /** Bytes a POST body may hold. Defaults to the SDK's 4 MiB. */
  maxRequestBodySize?: number;
  /**
   * Named extensions the server offers, such as OpenAI's `openai/mentions`.
   * Advertised under `extensions` and, for clients that read the older place,
   * `experimental` (OpenAI MCP extensions spec, "Server Capabilities").
   */
  extensions?: Record<string, Record<string, string>>;
}

const isZodType = (value: unknown): value is z.ZodTypeAny =>
  !!value && typeof value === 'object' && typeof (value as { safeParse?: unknown }).safeParse === 'function' && '_def' in value;

/**
 * A zod 3 schema as Standard Schema with JSON Schema conversion. The JSON Schema is the draft-07
 * document SDK 1.x published (`strictUnions`, input/output pipe strategy), whatever target the SDK
 * asks for, so the tool definitions clients cache do not change with the upgrade.
 */
/** A JSON Schema advertised as given. Only an object passes here; the handler validates the rest. */
function rawJsonSchema(schema: Record<string, unknown>): StandardSchemaWithJSON<Record<string, unknown>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'ri-json',
      validate: (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
        ? { value: value as Record<string, unknown> }
        : { issues: [{ message: 'Send the arguments as an object' }] },
      jsonSchema: { input: () => schema, output: () => schema },
    },
  };
}

export function zodStandardSchema(schema: z.ZodRawShape | z.ZodTypeAny, preserveRawInput = false): StandardSchemaWithJSON<Record<string, unknown>> {
  const object = isZodType(schema) ? schema : z.object(schema as z.ZodRawShape);
  // SDK 1.x published a parameterless tool's empty shape as a bare object, with no
  // additionalProperties. Keep that, so a client's cached definition does not change.
  const empty = !isZodType(schema) && Object.keys(schema).length === 0;
  const convert = (pipeStrategy: 'input' | 'output') => empty
    ? { type: 'object', properties: {}, $schema: 'http://json-schema.org/draft-07/schema#' }
    : zodToJsonSchema(object, { strictUnions: true, pipeStrategy }) as Record<string, unknown>;
  return {
    '~standard': {
      version: 1,
      vendor: 'ri-zod3',
      validate: (value: unknown) => {
        // Registry dispatch owns alias normalization, destination admission and
        // schema validation together. Validating a required canonical field
        // here first would refuse the same alias accepted by CLI and HTTP.
        if (preserveRawInput && value && typeof value === 'object' && !Array.isArray(value)) return { value: value as Record<string, unknown> };
        const parsed = object.safeParse(value);
        if (parsed.success) return { value: parsed.data as Record<string, unknown> };
        return { issues: parsed.error.issues.map(issue => ({ message: issue.message, path: issue.path })) };
      },
      jsonSchema: { input: () => convert('input'), output: () => convert('output') },
    },
  };
}

/**
 * How often a tool call still in progress tells its client so. MCP clients
 * built on the TypeScript SDK give up on a request after 60 seconds unless
 * progress arrives, and Claude Code resets that timer on each notification.
 * A call that waits on a person (a server's form, an approval) can take
 * minutes, so it reports progress well inside that window.
 */
export const PROGRESS_KEEPALIVE_MS = 20_000;

/**
 * Run `work`, sending `notifications/progress` every `PROGRESS_KEEPALIVE_MS`
 * while it is in flight, when the client gave a `progressToken`. A client
 * that gave none asked for no progress, so none is sent, and one that
 * cancelled (or went away) hears no more: progress stops with its signal.
 */
export async function withProgressKeepalive<T>(ctx: Pick<ServerContext, 'mcpReq'>, work: () => Promise<T>, every = PROGRESS_KEEPALIVE_MS): Promise<T> {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  const signal = ctx.mcpReq.signal;
  if (progressToken === undefined || signal?.aborted) return work();
  let progress = 0;
  const timer = setInterval(() => {
    progress += 1;
    void ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress, message: 'Still working' } }).catch(() => {});
  }, every);
  const stop = () => clearInterval(timer);
  signal?.addEventListener('abort', stop, { once: true });
  try { return await work(); }
  finally { stop(); signal?.removeEventListener('abort', stop); }
}

/**
 * The SDK offers to tell a client when a list changes unless told not to. Ri
 * never sends that, and a client that's offered it keeps a stream open to
 * every endpoint it uses, waiting for nothing.
 */
const NO_NOTICES = { listChanged: false };

function registrar(server: McpServer, era: 'legacy' | 'modern'): RiMcpServer {
  return {
    era,
    registerTool(name, config, handler) {
      const { inputSchema, preserveRawInput, inputJsonSchema, ...rest } = config;
      const call = (args: Record<string, unknown>, ctx: ServerContext) => withProgressKeepalive(ctx, async () =>
        await handler(args, { signal: ctx.mcpReq.signal, headers: ctx.http?.req?.headers, era, meta: ctx.mcpReq._meta as Record<string, unknown> | undefined }) as CallToolResult);
      if (inputJsonSchema) {
        server.registerTool(name, { ...rest, inputSchema: rawJsonSchema(inputJsonSchema) }, (args, ctx) => call(args, ctx));
      } else if (inputSchema) {
        server.registerTool(name, { ...rest, inputSchema: zodStandardSchema(inputSchema, preserveRawInput) }, (args, ctx) => call(args, ctx));
      } else {
        server.registerTool(name, rest, ctx => call({}, ctx));
      }
    },
    registerResource(name, uri, config, read) {
      server.server.registerCapabilities({ resources: NO_NOTICES });
      server.registerResource(name, uri, config, () => read());
    },
    registerResourceTemplate(name, uriTemplate, config, read) {
      server.server.registerCapabilities({ resources: NO_NOTICES });
      server.registerResource(name, new ResourceTemplate(uriTemplate, { list: undefined }), config, (uri, variables) => read(uri, variables));
    },
  };
}

/**
 * A web-standard `(Request) => Response` MCP endpoint serving 2026-07-28 and 2025-era clients.
 * `build` registers the tools for one request. It runs per request, after any auth the route did.
 */
export function riMcpHandler(build: (server: RiMcpServer) => void | Promise<void>, options: RiMcpServerOptions): (request: Request) => Promise<Response> {
  const handler = createMcpHandler(async ({ era }) => {
    const server = new McpServer(
      { name: options.name, version: options.version, ...(options.title ? { title: options.title } : {}) },
      {
        capabilities: { tools: NO_NOTICES, ...(options.extensions ? { extensions: options.extensions, experimental: options.extensions } : {}) },
        ...(options.instructions ? { instructions: options.instructions } : {}),
      },
    );
    await build(registrar(server, era));
    return server;
  }, {
    legacy: 'stateless',
    ...(options.maxRequestBodySize ? { maxRequestBodySize: options.maxRequestBodySize } : {}),
    onerror: error => { if (process.env.NODE_ENV !== 'production') console.warn(`[mcp:${options.name}]`, error.message); },
  });
  return request => handler.fetch(request);
}

/**
 * The `[transport]` segment of a route that used to serve both `mcp` and the retired HTTP+SSE
 * transport. Only `mcp` is an endpoint now. Anything else is not found rather than silently
 * answering MCP on an arbitrary path under the route.
 */
export function isMcpTransport(transport: string | undefined): boolean {
  return transport === 'mcp';
}

export function mcpNotFound(): Response {
  return Response.json({ jsonrpc: '2.0', error: { code: -32601, message: 'Not found. This MCP endpoint is served at …/mcp.' }, id: null }, { status: 404 });
}
