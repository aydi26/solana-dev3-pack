/**
 * SPIKE 03 — Is the testnet CctpForwarder address correct?
 *
 * Question:  Is 0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2 the CctpForwarder
 *            on HyperEVM testnet?
 * Answers:   OQ-3
 * Cost:      free
 * Needs:     nothing
 *
 * Success:   the address has deployed bytecode on HyperEVM testnet, and we have
 *            independently corroborated it from a Circle reference page.
 *
 * WHY THIS MATTERS OUT OF PROPORTION TO ITS SIZE
 *
 * `mintRecipient` and `destinationCaller` both point at this address. Circle's
 * documentation warns verbatim that incorrect values result in PERMANENTLY
 * STUCK FUNDS. There is no revert and no recovery.
 *
 * Our testnet address came from Circle's *Arbitrum Sepolia* how-to, not from a
 * reference page. It is probably right. "Probably" is not a standard we apply to
 * an address that can eat the demo budget.
 *
 * Two minutes here prevents an unrecoverable loss. Run it before any testnet
 * bridge.
 *
 * Run: pnpm spike spikes/03-verify-forwarder.ts
 */

import { CCTP_FORWARDER_HYPEREVM } from "@silentrail/config";

/**
 * HyperEVM RPC endpoints.
 *
 * Also unverified — if these are wrong the script reports "cannot reach" rather
 * than a wrong answer, which is the safe failure direction. Cross-check against
 * Hyperliquid's docs if both fail.
 */
const HYPEREVM_RPC = {
  mainnet: "https://rpc.hyperliquid.xyz/evm",
  testnet: "https://rpc.hyperliquid-testnet.xyz/evm",
};

async function ethCall(rpc: string, method: string, params: unknown[]): Promise<unknown> {
  const response = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(JSON.stringify(body.error));
  return body.result;
}

for (const [label, rpc, address] of [
  ["mainnet", HYPEREVM_RPC.mainnet, CCTP_FORWARDER_HYPEREVM.mainnet],
  ["testnet", HYPEREVM_RPC.testnet, CCTP_FORWARDER_HYPEREVM.devnet],
] as const) {
  console.log(`\n${"=".repeat(78)}`);
  console.log(`HyperEVM ${label} · CctpForwarder ${address}`);
  console.log(rpc);
  console.log("=".repeat(78));

  try {
    const chainId = await ethCall(rpc, "eth_chainId", []);
    console.log(`chainId:       ${chainId}`);

    const code = (await ethCall(rpc, "eth_getCode", [address, "latest"])) as string;

    if (!code || code === "0x") {
      console.log("bytecode:      NONE");
      console.log();
      console.log(">>> ✗ NO CONTRACT AT THIS ADDRESS.");
      console.log(">>> Do NOT bridge. Sending here would strand funds permanently.");
      console.log(">>> Find the correct address on Circle's CCTP reference pages.");
      continue;
    }

    console.log(`bytecode:      ${code.length - 2} hex chars (${(code.length - 2) / 2} bytes)`);
    console.log(`               ${code.slice(0, 66)}...`);
    console.log();
    console.log(">>> ✓ A contract is deployed here.");
    console.log(">>> NOT YET SUFFICIENT. Bytecode existing does not prove it is the");
    console.log(">>> forwarder. Still required:");
    console.log(">>>   1. Find this address on a Circle REFERENCE page (not a how-to).");
    console.log(">>>   2. Confirm it on a HyperEVM explorer — is it labelled/verified?");
    console.log(">>>   3. Ideally, find a prior successful deposit through it.");
  } catch (error) {
    console.log(`cannot reach:  ${error instanceof Error ? error.message : error}`);
    console.log();
    console.log(">>> RPC unreachable. This says nothing about the address.");
    console.log(">>> Check the endpoint against Hyperliquid's docs and retry.");
  }
}

console.log(`\n${"=".repeat(78)}`);
console.log("Manual steps to finish OQ-3:");
console.log("  1. https://developers.circle.com/cctp/references — find the forwarder table");
console.log("  2. Compare both addresses against it");
console.log("  3. Update packages/config/src/addresses.ts: UNVERIFIED -> VERIFIED");
console.log("  4. Update docs/03-open-questions.md with the reference URL");
console.log("=".repeat(78));
