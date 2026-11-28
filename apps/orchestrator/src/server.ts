/**
 * The HTTP surface. Six routes, `node:http`, no framework.
 *
 *   GET  /v1/health
 *   POST /v1/intent                        step 2
 *   POST /v1/flows/:flowId/transactions    build steps 1 and 3 for the browser
 *   POST /v1/flows/:flowId/submit          submit the two signed transactions
 *   POST /v1/flows/:flowId/start           kicks off steps 4–7
 *   POST /v1/flows/:flowId/resume          re-drives a failed flow at a repeatable step
 *   GET  /v1/flows/:flowId                 status, polled by the UI
 *
 * Plus an optional `POST /v1/faucet`, owned by another module — see
 * `registerFaucetRoutes` at the bottom.
 *
 * `node:http` rather than Fastify because six routes do not need a router, and
 * because every dependency in this service is a line in the enclave measurement
 * that someone has to be able to reproduce. The whole router is forty lines.
 *
 * ## What never appears in a response
 *
 * The flow status deliberately omits the destination. The flow id is
 * unguessable, so this is not the load-bearing control — but a status endpoint
 * that echoes the destination turns one leaked id into a leaked mapping, and
 * there is no reason for the UI to learn it back from us.
 */

import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { FlowEngine } from "./engine.js";
import { ApiError, type ApiErrorCode } from "./errors.js";
import type { OrchestratorConfig } from "./config.js";
import { createIntent } from "./intent.js";
import type { OrchestratorKeys } from "./keys.js";
import { describe, logger } from "./log.js";
import type { FlowRecord, FlowStore } from "./store.js";
import type { TeeClient } from "./tee.js";
import { buildUserTransactions, submitUserTransactions } from "./user-transactions.js";

export interface ServerDeps {
  config: OrchestratorConfig;
  tee: TeeClient;
  keys: OrchestratorKeys;
  store: FlowStore;
  engine: FlowEngine;
}

export interface RequestContext {
  params: Record<string, string>;
  body: unknown;
  url: URL;
}

export interface RouteResult {
  status: number;
  body: unknown;
}

export type RouteHandler = (ctx: RequestContext) => Promise<RouteResult> | RouteResult;

interface Route {
  method: string;
  /** Path split on "/", where a segment starting with ":" is a parameter. */
  segments: string[];
  handler: RouteHandler;
}

/**
 * The route table. Exposed so that other modules in this app can add a route
 * without editing this file — see `registerFaucetRoutes`.
 */
export class Router {
  private readonly routes: Route[] = [];

  add(method: string, path: string, handler: RouteHandler): void {
    this.routes.push({ method, segments: split(path), handler });
  }

  get(path: string, handler: RouteHandler): void {
    this.add("GET", path, handler);
  }

  post(path: string, handler: RouteHandler): void {
    this.add("POST", path, handler);
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | null {
    const parts = split(path);
    for (const route of this.routes) {
      if (route.method !== method || route.segments.length !== parts.length) continue;

      const params: Record<string, string> = {};
      let matched = true;
      for (let index = 0; index < route.segments.length; index += 1) {
        const expected = route.segments[index] ?? "";
        const actual = parts[index] ?? "";
        if (expected.startsWith(":")) params[expected.slice(1)] = decodeURIComponent(actual);
        else if (expected !== actual) {
          matched = false;
          break;
        }
      }
      if (matched) return { route, params };
    }
    return null;
  }

  /** Every registered route, for the 404 body and for tests. */
  describeRoutes(): string[] {
    return this.routes.map((route) => `${route.method} /${route.segments.join("/")}`);
  }
}

function split(path: string): string[] {
  return path.split("/").filter((segment) => segment.length > 0);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function buildRouter(deps: ServerDeps): Router {
  const router = new Router();
  const { config, tee, keys, store, engine } = deps;

  /**
   * Health, and the honesty endpoint.
   *
   * `hardwareBacked` is here because ADR-0009 requires it to be surfaced: it is
   * `true` only in `dstack` mode, and in the other two the mapping is readable
   * by whoever runs the process. The UI must be able to say so. A privacy
   * product that is silently not private is the worst failure mode available.
   *
   * `intentEncryptionPublicKey` is the compressed secp256k1 key that clients
   * ECIES-encrypt destinations to. Publishing it is the point.
   */
  router.get("/v1/health", () => ({
    status: 200,
    body: {
      ok: true,
      network: config.network,
      teeMode: tee.mode,
      hardwareBacked: tee.isHardwareBacked,
      intentEncryptionPublicKey: tee.intentEncryptionPublicKey,
      /** How many pre-activated relays are available. 1 means "no rotation yet". */
      relayPoolSize: keys.relays.length,
      /** `cctp` or `filler`: which route carries the USDC to HyperCore. */
      settlement: config.settlement,
      // Filler route: "direct" skips the fresh wallet and SETTLE. The page
      // shows the steps accordingly and refuses a mismatch.
      ...(config.settlement === "filler"
        ? { fillerDelivery: config.fillerDirect ? "direct" : "fresh" }
        : {}),
    },
  }));

  router.post("/v1/intent", async (ctx) => ({
    status: 200,
    body: await createIntent(ctx.body, { config, tee, keys, store }),
  }));

  /**
   * Steps 1 and 3, built for a browser that cannot reach MagicBlock itself.
   *
   * Two routes rather than one because the signing happens in between, in the
   * user's wallet, and the orchestrator holds no key that could stand in for
   * it. See `user-transactions.ts` for why the browser is not allowed to call
   * `payments.magicblock.app` directly and why the DEPOSIT must land before the
   * REDISTRIBUTE is submitted.
   */
  router.post("/v1/flows/:flowId/transactions", async (ctx) => ({
    status: 200,
    body: await buildUserTransactions(ctx.params.flowId ?? "", ctx.body, { config, store }),
  }));

  router.post("/v1/flows/:flowId/submit", async (ctx) => ({
    status: 200,
    body: await submitUserTransactions(ctx.params.flowId ?? "", ctx.body, { config, store }),
  }));

  router.post("/v1/flows/:flowId/start", (ctx) => {
    const result = engine.start(ctx.params.flowId ?? "");
    return { status: 202, body: { flowId: result.flowId, step: result.step } };
  });

  // Re-drive a flow that FAILED at a step safe to repeat (a read): the filler
  // topped up, a late MagicBlock delivery, a slow attestation. Refuses a step
  // that submits something — see `FlowEngine.resume`.
  router.post("/v1/flows/:flowId/resume", async (ctx) => {
    const result = await engine.resume(ctx.params.flowId ?? "");
    return { status: 202, body: { flowId: result.flowId, step: result.step } };
  });

  router.get("/v1/flows/:flowId", (ctx) => {
    const flowId = ctx.params.flowId ?? "";
    const record = store.get(flowId);
    if (!record) throw new ApiError(404, "flow_not_found", `No flow with id ${flowId}.`, "intent");
    return { status: 200, body: toStatusBody(record) };
  });

  return router;
}

/**
 * The polled status body.
 *
 * Note what `fundsLocation` can and cannot say: the `FundsLocation` union in
 * `@lethe/core` ends at `relay`, because it was written to answer "where is the
 * money if the flow stopped?" and a finished flow has no intermediate location.
 * So a completed flow reads `step: "forward", status: "done", fundsLocation:
 * "relay"` — **`step === "forward" && status === "done"` is the signal that the
 * USDC reached the user**, not `fundsLocation`.
 */
export function toStatusBody(record: FlowRecord): Record<string, unknown> {
  return {
    flowId: record.flowId,
    step: record.step,
    status: record.status,
    fundsLocation: record.fundsLocation,
    signatures: record.signatures,
    error: record.error,
    // Additive, for the UI. The destination is deliberately absent.
    amount: record.amount,
    freshWallet: record.freshWallet,
    relay: record.relay,
    quote: { maxFee: record.quote.maxFee, estimatedCredited: record.quote.estimatedCredited },
    expiresAt: record.expiresAt,
    updatedAt: record.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/** A request body larger than this is not an intent, it is an attack. */
const MAX_BODY_BYTES = 64 * 1024;

export async function createServer(deps: ServerDeps): Promise<Server> {
  const router = buildRouter(deps);
  await registerFaucetRoutes(router, deps);

  return createHttpServer((request, response) => {
    void handle(router, deps, request, response);
  });
}

async function handle(
  router: Router,
  deps: ServerDeps,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

  // The judge-facing UI is served from a different origin in development.
  response.setHeader("access-control-allow-origin", deps.config.corsOrigin);
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");

  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }

  const matched = router.match(request.method ?? "GET", url.pathname);
  if (!matched) {
    send(response, 404, {
      error: "invalid_request" satisfies ApiErrorCode,
      reason:
        `No route for ${request.method ?? "GET"} ${url.pathname}. Available: ` +
        `${router.describeRoutes().join(", ")}.`,
    });
    return;
  }

  try {
    const body = request.method === "POST" ? await readJsonBody(request) : undefined;
    const result = await matched.route.handler({ params: matched.params, body, url });
    send(response, result.status, result.body);
  } catch (cause) {
    const { status, body } = toErrorResponse(cause);
    // The message may contain the user's own destination — fine in the response
    // they asked for, never in a log. `logger` strips it.
    logger.error(`${request.method ?? "GET"} ${url.pathname} -> ${status}`, {
      reason: body.reason,
    });
    send(response, status, body);
  }
}

export function toErrorResponse(cause: unknown): {
  status: number;
  body: { error: ApiErrorCode; reason: string };
} {
  if (cause instanceof ApiError) {
    const reason = cause.hint ? `${cause.message}\n\n${cause.hint}` : cause.message;
    return { status: cause.status, body: { error: cause.code, reason } };
  }
  return {
    status: 500,
    body: { error: "internal_error", reason: describe(cause) },
  };
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new ApiError(
        413,
        "invalid_request",
        `Request body exceeds ${MAX_BODY_BYTES} bytes.`,
        "intent",
      );
    }
    chunks.push(buffer);
  }

  const text = Buffer.concat(chunks).toString("utf-8").trim();
  if (text === "") return {};

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ApiError(
      400,
      "invalid_request",
      `Body is not valid JSON: ${describe(error)}`,
      "intent",
    );
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body, null, 2) ?? "null";
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    // Nothing here is cacheable and some of it is sensitive.
    "cache-control": "no-store",
  });
  response.end(text);
}

/**
 * Registration hook for `POST /v1/faucet`.
 *
 * That endpoint is a devnet convenience — it never touches the money path — and
 * it lives in `apps/orchestrator/src/faucet.ts`, which is owned by someone else.
 * Loading it dynamically means neither of us has to edit the other's file: drop
 * in a module exporting `registerFaucetRoutes(router, deps)` and it appears.
 *
 * Its absence must not stop the orchestrator from starting, which is why this
 * swallows the resolution failure rather than letting it propagate.
 */
export type FaucetRegistrar = (router: Router, deps: ServerDeps) => void | Promise<void>;

async function registerFaucetRoutes(router: Router, deps: ServerDeps): Promise<void> {
  // Non-literal so the compiler does not demand the module exist yet.
  const specifier = "./faucet.js";

  let module: Record<string, unknown>;
  try {
    module = (await import(specifier)) as Record<string, unknown>;
  } catch {
    logger.info("No devnet faucet module; POST /v1/faucet is not available.");
    return;
  }

  // Either name works, so the hook does not hinge on guessing one.
  const register = [module.registerFaucetRoutes, module.registerRoutes].find(
    (candidate): candidate is FaucetRegistrar => typeof candidate === "function",
  );

  if (!register) {
    logger.warn(
      "apps/orchestrator/src/faucet.ts exists but exports neither registerFaucetRoutes nor " +
        "registerRoutes. Expected signature: (router: Router, deps: ServerDeps) => void. " +
        "POST /v1/faucet is not available.",
    );
    return;
  }

  await register(router, deps);
  logger.info("Registered the devnet faucet routes.", { routes: router.describeRoutes().length });
}
