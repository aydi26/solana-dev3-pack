/** Terminal output helpers. Kept tiny — no dependency, no theming. */

import { createInterface } from "node:readline/promises";

const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";

export function heading(text: string): void {
  console.log(`\n${BOLD}${text}${RESET}`);
  console.log(`${DIM}${"─".repeat(text.length)}${RESET}`);
}

export function ok(text: string): void {
  console.log(`  ${GREEN}✓${RESET} ${text}`);
}

export function bad(text: string): void {
  console.log(`  ${RED}✗${RESET} ${text}`);
}

export function warn(text: string): void {
  console.log(`  ${YELLOW}!${RESET} ${text}`);
}

export function info(label: string, value: string): void {
  console.log(`  ${DIM}${label.padEnd(24)}${RESET}${value}`);
}

/** Print and exit non-zero. For argument errors, not for flow failures. */
export function fail(message: string): never {
  console.error(`${RED}✗${RESET} ${message}`);
  process.exit(1);
}

/**
 * Confirm before anything irreversible.
 *
 * Non-interactive stdin (CI, a piped script) answers "no", never "yes". A
 * default-yes here would eventually burn real USDC unattended.
 */
export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    warn("Not a TTY — refusing to assume consent. Pass --yes to proceed non-interactively.");
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`\n${BOLD}${question}${RESET} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/** Render a bigint of USDC base units for display. */
export function usdc(amount: bigint): string {
  const divisor = 1_000_000n;
  const whole = amount / divisor;
  const frac = (amount % divisor).toString().padStart(6, "0");
  return `${whole}.${frac} USDC`;
}
