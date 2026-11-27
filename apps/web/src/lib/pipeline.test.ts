/**
 * The copy on the judging surface, guarded.
 *
 * Two kinds of defect have already shipped to this bundle and both are the kind
 * a reviewer reads past:
 *
 *   1. A claim `docs/02-privacy-model.md` §7 forbids outright. "self-custody"
 *      reached `ResourcesPage.jsx` and sat there — the orchestrator holds the
 *      funds between steps 3 and 7, so the word is false as well as banned.
 *   2. A caveat the code outgrew. The diff used to warn that the user's
 *      HyperCore destination travelled in `hookData`. It does not: `intent.ts`
 *      and `engine.ts` both put the **relay** there. An over-warning is still a
 *      wrong statement about the system, and it is the half that drifted.
 *
 * Neither is catchable by a type. So the strings themselves are asserted, and
 * the whole of `apps/web/src` is scanned for the banned word, because the next
 * place it appears will not be the place it appeared last time.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DIFF_CAVEATS, DIFF_CONCLUSION, STEPS, buildDiffRows } from "./pipeline.js";

const WEB_SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every source and copy file in the browser bundle, as text. */
function webSourceFiles(dir: string = WEB_SRC): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // Fonts are binary and `css/` is vendored. Neither carries claims.
      if (entry.name === "fonts" || entry.name === "assets") continue;
      out.push(...webSourceFiles(path));
    } else if (/\.(ts|tsx|jsx|css|html)$/.test(entry.name)) {
      out.push({ path, text: readFileSync(path, "utf8") });
    }
  }
  return out;
}

describe("forbidden claims", () => {
  it("never describes Lethe as self-custodial anywhere in the bundle", () => {
    // docs/02-privacy-model.md:140 — "Nothing in this repo may describe Lethe as
    // self-custodial". docs/05-glossary.md anti-glossaries it. There is no
    // qualified use of the word that belongs in a UI string, so this is a flat
    // ban rather than an attempt to parse negation.
    const offenders = webSourceFiles()
      .filter(({ path }) => !path.endsWith("pipeline.test.ts"))
      .filter(({ text }) => /self[-\s]?custod/i.test(text))
      .map(({ path }) => path);

    expect(offenders).toEqual([]);
  });
});

describe("DIFF_CAVEATS", () => {
  it("does not claim the user's destination is on the Solana record", () => {
    // It is not, and has not been since the hook started naming the relay. The
    // relay rows in `buildDiffRows` are the current half; this caveat was the
    // stale one.
    const text = DIFF_CAVEATS.join(" ");
    expect(text).not.toMatch(/your .{0,30}destination is carried in the CCTP hook/i);
    expect(text).not.toMatch(/destination[^.]{0,60}public on Solana/i);
  });

  it("still says what Hyperliquid can see, because that part is true", () => {
    expect(DIFF_CAVEATS.join(" ")).toMatch(/Hyperliquid sees/i);
  });

  it("keeps the caveats that are not negotiable", () => {
    const text = DIFF_CAVEATS.join(" ");
    // Public deposit, public amounts, timing correlation, and us in the trust
    // boundary. Removing any of these turns the diff into an overclaim.
    expect(text).toMatch(/deposit into the pool is public/i);
    expect(text).toMatch(/amounts are public/i);
    expect(text).toMatch(/correlate/i);
    expect(text).toMatch(/orchestrator is told your destination/i);
  });
});

describe("buildDiffRows", () => {
  it("names the relay in the burn, never the user", () => {
    const bridge = buildDiffRows(null).find((row) => row.step === "bridge");
    expect(bridge?.reality.text).toMatch(/relay/i);
  });

  it("hides exactly the steps that have no on-chain counterpart", () => {
    // INTENT and REDISTRIBUTE are the hop. They are the product, and they are
    // the two rows an observer has nothing for.
    const hidden = buildDiffRows(null)
      .filter((row) => row.observer === null)
      .map((row) => row.step);
    expect(hidden).toEqual(["intent", "redistribute"]);
  });

  it("covers every pipeline step exactly once, in order", () => {
    expect(buildDiffRows(null).map((row) => row.step)).toEqual(STEPS.map((step) => step.key));
  });

  it("renders without numbers before an amount is typed", () => {
    for (const row of buildDiffRows(null)) {
      expect(row.observer?.amount).toBeUndefined();
      expect(row.reality.amount).toBeUndefined();
    }
  });
});

describe("STEPS", () => {
  it("makes the user sign exactly twice — DEPOSIT and REDISTRIBUTE", () => {
    // CONTEXT.md: a third user signature means the old four-leg design has crept
    // back in. The UI is where that would first be visible.
    const signed = STEPS.filter((step) => step.actor === "you").map((step) => step.label);
    expect(signed).toEqual(["DEPOSIT", "REDISTRIBUTE"]);
  });

  it("numbers the steps 1 to 7 in the repo's vocabulary", () => {
    expect(STEPS.map((step) => step.index)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(STEPS.map((step) => step.label)).toEqual([
      "DEPOSIT",
      "INTENT",
      "REDISTRIBUTE",
      "UNSHIELD",
      "BRIDGE",
      "POLL",
      "FORWARD",
    ]);
  });
});

describe("DIFF_CONCLUSION", () => {
  it("claims the removed link and nothing stronger", () => {
    const text = `${DIFF_CONCLUSION.observer} ${DIFF_CONCLUSION.reality}`;
    expect(text).not.toMatch(/anonymous|untraceable|zero[-\s]?knowledge|trustless/i);
  });
});
