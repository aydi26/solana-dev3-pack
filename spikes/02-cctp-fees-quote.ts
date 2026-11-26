/**
 * SPIKE 02 — What does Circle's fee response actually look like?
 *
 * Question:  What is the exact JSON shape of
 *            GET /v2/burn/USDC/fees/5/19?forward=true&hyperCoreDeposit=true
 * Answers:   OQ-4
 * Cost:      free
 * Needs:     nothing — no wallet, no funds
 *
 * Success:   we can state definitively whether the response is an array or an
 *            object, whether `minimumFee` is basis points, whether `forwardFee`
 *            is absolute base units, and whether low/med/high exist on this
 *            route. Then `IrisFeeEntry` in packages/cctp/src/fees.ts is either
 *            confirmed or corrected.
 *
 * This is the cheapest open question on the list. Retire it first.
 *
 * Run: pnpm spike spikes/02-cctp-fees-quote.ts
 */

import { CCTP_DOMAIN, IRIS_API_URL } from "@silentrail/config";
import { computeMaxFee, selectFeeQuote } from "@silentrail/cctp";

const ROUTES = [
  { label: "Solana -> HyperEVM (our route)", src: CCTP_DOMAIN.SOLANA, dst: CCTP_DOMAIN.HYPEREVM },
  {
    label: "Arbitrum -> HyperEVM (documented)",
    src: CCTP_DOMAIN.ARBITRUM,
    dst: CCTP_DOMAIN.HYPEREVM,
  },
];

for (const network of ["devnet", "mainnet"] as const) {
  for (const route of ROUTES) {
    const url =
      `${IRIS_API_URL[network]}/v2/burn/USDC/fees/${route.src}/${route.dst}` +
      `?forward=true&hyperCoreDeposit=true`;

    console.log(`\n${"=".repeat(78)}`);
    console.log(`${network} · ${route.label}`);
    console.log(url);
    console.log("=".repeat(78));

    try {
      const response = await fetch(url, { headers: { accept: "application/json" } });
      console.log(`HTTP ${response.status} ${response.statusText}`);
      const text = await response.text();
      console.log("--- raw body ---");
      console.log(text);

      if (!response.ok) continue;

      const body = JSON.parse(text);

      // The three questions that matter for our code.
      console.log("--- shape ---");
      console.log(`Array?                ${Array.isArray(body)}`);
      const entries = Array.isArray(body) ? body : [body];
      console.log(`entries:              ${entries.length}`);
      for (const entry of entries) {
        console.log(
          `  finalityThreshold=${entry.finalityThreshold} ` +
            `minimumFee=${entry.minimumFee} ` +
            `forwardFee=${JSON.stringify(entry.forwardFee)}`,
        );
      }

      // Does our parser cope with what we actually got?
      console.log("--- selectFeeQuote (fast, med) ---");
      try {
        const quote = selectFeeQuote(body, 1000, "med");
        console.log(quote);

        // Cross-check against Circle's own worked example: 10 USDC should give
        // maxFee ~= 0.217109 if minimumFee is bps and forwardFee is base units.
        const maxFee = computeMaxFee(10_000_000n, quote);
        console.log(`maxFee for 10 USDC:   ${maxFee} base units (${Number(maxFee) / 1e6} USDC)`);
        console.log(
          `Circle's example:     217109 base units (0.217109 USDC) — ` +
            `${maxFee === 217_109n ? "MATCH" : "DIFFERENT (expected — fees are dynamic)"}`,
        );
      } catch (error) {
        console.log(`selectFeeQuote FAILED: ${error instanceof Error ? error.message : error}`);
        console.log(">>> IrisFeeEntry in packages/cctp/src/fees.ts needs correcting.");
      }
    } catch (error) {
      console.log(`request failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}

console.log(`\n${"=".repeat(78)}`);
console.log("Now update docs/03-open-questions.md — OQ-4 — with the raw body above.");
console.log("Check: is minimumFee basis points? Is forwardFee absolute base units?");
console.log("Does route 5->19 have low/med/high, or only a flat value?");
console.log("=".repeat(78));
