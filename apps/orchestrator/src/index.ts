/**
 * Orchestrator entry point.
 *
 * Boot order matters and is not arbitrary:
 *
 *   1. config          — refuse to start on a bad environment, loudly
 *   2. TEE client      — keys come from here; nothing works without it
 *   3. safety guard    — requirement 7, before anything can be asked of us
 *   4. keys            — the one interface, called once (ADR-0009 req 2)
 *   5. flow store      — durable records loaded before we accept new work
 *   6. resume          — drive anything a previous process left mid-flight
 *   7. listen
 *   8. faucet top-up   — optional, devnet, off by default
 *
 * Resume happens *before* the socket opens so that a restart finishes what it
 * started rather than racing a fresh intent for the same relay.
 *
 * The top-up loop comes *last* on purpose: it is an operator convenience that
 * talks to a third party, and nothing about it should be able to delay the
 * moment the pipeline starts accepting work.
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { assertSafeToOperate, loadOrchestratorConfig } from "./config.js";
import { FlowEngine } from "./engine.js";
import { loadKeys } from "./keys.js";
import { describe, logger } from "./log.js";
import { startDevnetTopupBot } from "./faucet-topup.js";
import { createServer } from "./server.js";
import { FlowStore } from "./store.js";
import { TeeClient } from "./tee.js";

// The public surface of this app, for the faucet module and for anything that
// wants the HTTP contract as types rather than as prose.
export { loadOrchestratorConfig, assertSafeToOperate } from "./config.js";
export type { OrchestratorConfig } from "./config.js";
export { FlowEngine } from "./engine.js";
export type { EngineDeps, StartResult, UsdSendFn, UsdSendRequest } from "./engine.js";
export { ApiError, StepNotImplementedError } from "./errors.js";
export type { ApiErrorCode } from "./errors.js";
export { FlowStore } from "./store.js";
export type { FlowRecord, FlowStatus, StepClaim, StepRecord } from "./store.js";
export { loadKeys, selectRelay } from "./keys.js";
export type { KeyProvenance, OrchestratorKeys, RelaySigner } from "./keys.js";
export { createIntent } from "./intent.js";
export type { IntentResponse } from "./intent.js";
export { buildRouter, createServer, Router, toStatusBody } from "./server.js";
export {
  createDevnetTopupBot,
  createFaucetTopupBot,
  requestCircleDrip,
  startDevnetTopupBot,
} from "./faucet-topup.js";
export type {
  CircleDripOutcome,
  FaucetTopupBot,
  FaucetTopupState,
  TopupRunOutcome,
} from "./faucet-topup.js";
export { reclaimWallets, collectKeypairPaths, planReclaim } from "./faucet-reclaim.js";
export type { ReclaimSummary, ReclaimWalletResult } from "./faucet-reclaim.js";
export type {
  FaucetRegistrar,
  RequestContext,
  RouteHandler,
  RouteResult,
  ServerDeps,
} from "./server.js";

export async function main(): Promise<void> {
  loadDotenv();

  const config = loadOrchestratorConfig();

  const tee = await TeeClient.create({
    mode: config.teeMode,
    ...(config.teeEndpoint ? { endpoint: config.teeEndpoint } : {}),
    ...(config.teeMockSeed ? { mockSeed: config.teeMockSeed } : {}),
  });

  // Requirement 7 at the earliest possible moment: if this instance is pointed
  // at real funds without hardware-backed keys, it must not come up at all.
  assertSafeToOperate(config, tee);

  const keys = await loadKeys(config, tee);
  const store = await FlowStore.open(config.flowStoreDir);
  const engine = new FlowEngine({ config, keys, store });

  logger.info("Orchestrator starting.", {
    network: config.network,
    teeMode: tee.mode,
    hardwareBacked: tee.isHardwareBacked,
    relayPoolSize: keys.relays.length,
    sponsor: keys.provenance.sponsor,
    relayKeys: keys.provenance.relay,
    freshWallet: keys.provenance.freshWallet,
  });

  if (!tee.isHardwareBacked) {
    // Said plainly, every single boot. Two of the three TEE modes provide no
    // privacy whatsoever, and the failure is silent by nature: nothing breaks,
    // the mapping is simply readable by whoever runs this process.
    logger.warn(
      `LETHE_TEE_MODE=${tee.mode}: keys are NOT hardware-backed. The depositor-to-` +
        "destination mapping is readable by whoever runs this process. Devnet only.",
    );
  }
  if (keys.relays.length === 0) {
    logger.warn(
      "No relay configured. /v1/health works, /v1/intent will refuse. Set LETHE_RELAY_POOL " +
        "to one or more pre-activated HyperCore addresses.",
    );
  } else if (keys.relays.length === 1) {
    logger.info("One relay in the pool: rotation is next, it does not rotate yet.");
  }

  await engine.resumeAll();

  const server = await createServer({ config, tee, keys, store, engine });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, () => {
      logger.info(`Listening on :${config.port}`);
      resolve();
    });
  });

  // Optional, devnet-only, and off unless both LETHE_FAUCET_TOPUP_ENABLED and
  // CIRCLE_API_KEY are set. Returns null — with a logged reason — rather than
  // throwing, because a misconfigured faucet convenience must never be the thing
  // that stops this service from running the pipeline.
  const topupBot = startDevnetTopupBot({
    network: config.network,
    solanaRpcUrl: config.solanaRpcUrl,
  });

  const shutdown = (signal: string) => {
    logger.info(`${signal} received; closing the listener.`);
    // The top-up loop is the one thing worth stopping eagerly: its durable state
    // means a restart resumes the cooldown rather than re-requesting.
    topupBot?.stop();
    // In-flight flows keep running: the store knows where each one is, so a
    // hard stop is recoverable. Dropping the socket mid-burn is not.
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

// Only run when executed directly, so tests and the faucet module can import
// this file without starting a listener.
const entry = process.argv[1];
if (entry && resolve(entry) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((cause: unknown) => {
    logger.error(`Orchestrator failed to start: ${describe(cause)}`);
    process.exit(1);
  });
}
