import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { baseUnitsToUsdc } from "@lethe/config";
import { FILLER_DIRECT, FILLER_FEE, SETTLEMENT } from "../lib/settlement";
import "./ResourcesPage.css";

const ChevronIcon = ({ open }) => (
  <svg
    viewBox="0 0 24 24"
    stroke="currentColor"
    fill="none"
    strokeWidth="2"
    className={`docs-chevron ${open ? "open" : ""}`}
  >
    <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/* ===== DOCS DATA =====
   Every privacy claim in here is bounded by docs/02-privacy-model.md §7.
   "Removes the on-chain link" is allowed. "Anonymous", "untraceable" and
   "zero-knowledge" are not, and "private" never stands unqualified. If you
   edit this file, re-read that section first. */
const cctpTree = [
  {
    id: "getting-started",
    label: "Getting Started",
    category: "Protocol",
    content: {
      title: "Getting Started",
      body:
        "Lethe removes the on-chain link between the wallet you fund from and the Hyperliquid " +
        "account you trade from. It does not make you anonymous, and it does not remove us from " +
        "the trust boundary. The mechanism is a confidential hop between two Solana wallets " +
        "inside a MagicBlock Private Ephemeral Rollup running on Intel TDX, followed by a Circle " +
        "CCTP V2 bridge with a cctp-forward hook.",
      subsections: [
        {
          title: "Prerequisites",
          items: [
            "A Solana wallet — Phantom or Solflare. Devnet only; there is no mainnet switcher in this build.",
            "Devnet SOL and USDC. The Faucet button in the header draws both from a shared treasury, so take only what you need.",
            "A Hyperliquid account you already trade from. The premise is that you are funding your own account, so the destination already exists.",
            "At least 5 USDC. Below that the fee stack eats most of the transfer and the result reads like a bug.",
          ],
        },
        {
          title: "Quick guide",
          items: [
            "1. Paste the HyperCore address you trade from. Leave the field and the destination is checked against Hyperliquid before anything else happens.",
            "2. Enter an amount. The fee breakdown updates live and the headline number is what will actually be credited.",
            "3. Read the two columns on the right. That is what the chain will show versus what will have happened.",
            "4. Connect a wallet and review the burn plan.",
          ],
        },
        {
          title: "What the screen will not let you do",
          items: [
            "Send to an address Hyperliquid has never seen. CCTP deposits to a non-existent HyperCore account fail silently — the USDC is burned on Solana and credited nowhere, with no revert and no refund path.",
            "See a gross number and be credited less. The headline is the credited amount, every time.",
            "Run without knowing which cluster is active. The badge in the header turns red if this build is not on a confidential cluster.",
          ],
        },
      ],
    },
  },
  {
    id: "how-it-works",
    label: "How It Works",
    category: "Protocol",
    children: [
      {
        id: "seven-steps",
        label: "The Seven Steps",
        content: {
          title: "The Seven Steps",
          body:
            "You sign once. DEPOSIT and REDISTRIBUTE are built together and presented in a " +
            "single wallet approval, so two transactions cost you one click. Everything after that is the " +
            "orchestrator's work. PREFLIGHT runs before any of it and gates the burn.",
          subsections: [
            {
              title: "Pipeline",
              items: [
                "PREFLIGHT — ask Hyperliquid whether the destination account exists and is not sanctioned. No burn happens without a passing check.",
                "1. DEPOSIT (you sign) — USDC moves from your wallet into the confidential rollup. Public on Solana.",
                "2. INTENT — your destination and amount go to the orchestrator over TLS. It returns a freshly generated wallet pubkey.",
                "3. REDISTRIBUTE (you sign) — your rollup balance transfers to the fresh wallet. This executes inside the enclave and is not published on chain. This is the step that removes the link.",
                "4. UNSHIELD — the orchestrator withdraws the fresh wallet's balance to the Solana base layer, because a confidential rollup balance cannot be burned by CCTP directly.",
                "5. BRIDGE — depositForBurnWithHook to CCTP domain 19 (HyperEVM). The hook names a relay account; mintRecipient and destinationCaller are both the forwarder contract, never your address.",
                "6. POLL — wait for the relay account to be credited on HyperCore.",
                "7. FORWARD — the relay sends the balance on to the account you trade from.",
              ],
            },
            {
              title: "Why UNSHIELD exists",
              items: [
                "It is a platform tax, not a design choice. A confidential rollup balance has to reach the Solana base layer before Circle can burn it, so the flow pays one extra relay fee and one extra public transaction for the privilege.",
              ],
            },
          ],
        },
      },
      {
        id: "preflight",
        label: "PREFLIGHT",
        content: {
          title: "PREFLIGHT — the gate before the burn",
          body:
            "CCTP deposits to a HyperCore account that does not exist fail silently. No revert, " +
            "no error event, no refund. The USDC is burned on Solana and credited nowhere. The " +
            "only defence is to ask Hyperliquid first, so every path to the burn passes through " +
            "this check and there is no flag to skip it.",
          subsections: [
            {
              title: "What it checks",
              items: [
                "userExists — whether the account is known to HyperCore at all. A refusal here is a hard stop.",
                "isSanctioned — Hyperliquid's own screening. Also a hard stop. This is a privacy tool, not regulatory cover.",
                "userHasSentTx — an account that exists but has never transacted still owes Hyperliquid a one-time 1 USDC activation fee, so the fee breakdown adds it.",
              ],
            },
            {
              title: "Why devnet asks the mainnet API",
              items: [
                "On testnet, Circle's quote endpoint refuses recipients it cannot find on Hyperliquid mainnet. Checking the testnet API would answer the wrong question — it would say 'exists' for an address Circle will still reject.",
                "So the transfer runs on devnet and the existence check runs against mainnet. It looks like a bug when you read the code. It is not.",
                "Consequence: a genuinely fresh address cannot be demoed on testnet at all. Use an address you have already activated on mainnet.",
              ],
            },
          ],
        },
      },
      {
        id: "privacy-model",
        label: "Privacy Model",
        content: {
          title: "What is hidden, and what is not",
          body:
            "The deposit into the pool and the withdrawal out of it are both public, by " +
            "necessity — they cross the boundary between Solana and the rollup. What is hidden is " +
            "the edge between them.",
          table: [
            {
              label: "Your wallet funded a Hyperliquid deposit",
              value: "Public before · public after",
            },
            {
              label: "A fresh wallet deposited to Hyperliquid",
              value: "Public before · public after",
            },
            { label: "The two wallets are the same person", value: "Public before · HIDDEN after" },
            { label: "Amount of the transfer between them", value: "Public before · hidden after" },
            { label: "Timing of the transfer between them", value: "Public before · hidden after" },
            {
              label: "That a transfer between them happened at all",
              value: "Public before · hidden after",
            },
          ],
          subsections: [
            {
              title: "What we explicitly do not provide",
              items: [
                "Not anonymity. Your wallet is still publicly known to have used a privacy tool.",
                "Not protection from Hyperliquid. They see the account, its balance, and every trade it makes.",
                "Not protection from MagicBlock. Both wallets appear in the API request that builds the hop, so the API operator is inside the trust boundary.",
                "Not plausible deniability about using Lethe. The deposit into the pool is public and identifiable as such.",
                "Not amount privacy end to end. Deposit and withdrawal amounts are public; only the hop between them is hidden.",
                "Not a zero-knowledge system. This is a trusted execution environment, which is a different and weaker guarantee, and we say so.",
                "Not regulatory cover. Hyperliquid's sanctions screening still applies and our preflight check refuses flagged addresses.",
              ],
            },
            {
              title: "Side channels — how this gets broken in practice",
              items: [
                "The gas leak. The fresh wallet holds no SOL and must still sign. If your wallet sends it SOL there is a permanent public link between the two and every other measure here is void. Mitigation: gasless relay for the rollup legs, a dedicated sponsor as fee payer for the bridge, and a guard that refuses to start if the fresh wallet has any SOL balance at all.",
                "Amount correlation. Deposit 487.23 and withdraw 487.23 eleven seconds later and the link is obvious to anyone looking. Status: not mitigated. Coarse denominations are the cheap fix and should ship.",
                "Timing correlation. A withdrawal eleven seconds after a deposit is a link. A live demo runs the whole flow in under a minute, which is the worst case for this. We say so out loud rather than let anyone assume otherwise.",
                "Anonymity-set size. The privacy of a shared pool is the number of other people in it. We have not measured ours, so we make no claim about it.",
                "Metadata at the API layer. The request that builds the hop names both wallets in plaintext HTTP from the same IP address. The enclave protects on-chain state, not the request that precedes it.",
              ],
            },
          ],
        },
      },
      {
        id: "trust",
        label: "Trust & Custody",
        content: {
          title: "Trust and custody",
          body:
            "We own the orchestration and the safety rails. We own none of the cryptography. " +
            "Every privacy property here rests on someone else's system behaving as documented — " +
            "and on our own orchestrator behaving.",
          table: [
            {
              label: "Our orchestrator",
              value:
                "Steps 2 and 4–7, holds the fresh wallet's key, is told your destination in the clear. If it misbehaves it can link every depositor to every destination, and it holds the funds between steps 3 and 7. This is the weakest link and it is ours.",
            },
            {
              label: "Intel TDX",
              value:
                "Hardware confidentiality of the enclave. TDX has published side-channel research against it. 'Inside an enclave' means inside a boundary a well-resourced attacker has sometimes crossed. Real and useful; not mathematical.",
            },
            {
              label: "MagicBlock",
              value:
                "Operates the rollup and sees both wallets in the API request. A trusted operator, not a trustless protocol.",
            },
            {
              label: "Circle",
              value:
                "Attestation and forwarding. If it fails, transfers stall. The link is unaffected.",
            },
            {
              label: "Hyperliquid",
              value:
                "Crediting the right account. If it fails, funds are misrouted. Privacy unaffected.",
            },
            { label: "Solana", value: "Settlement. If it fails, everything stops." },
          ],
          subsections: [
            {
              title: "Custody",
              items: [
                "Between steps 3 and 7 the funds sit in a wallet only the orchestrator holds. You cannot recover them alone. If the orchestrator dies mid-flow, you need us.",
                "The mitigations against the orchestrator reading the mapping are policy, not cryptography: no mapping in logs, no telemetry, no error-reporting service, a fresh keypair per flow that is discarded afterwards.",
                "The accepted fix is to run the orchestrator inside a confidential VM so that even its operator cannot read the mapping, with the measurement published on chain. Until that ships, the honest statement is: you are trusting us.",
              ],
            },
          ],
        },
      },
    ],
  },
  {
    id: "architecture",
    label: "Architecture",
    category: "Technical",
    content: {
      title: "Architecture",
      body:
        "A TypeScript monorepo. Each client package wraps exactly one external system and depends " +
        "only on the config package. Dependencies point inward; a client never imports the " +
        "orchestration layer.",
      table: [
        {
          label: "packages/config",
          value:
            "Verified constants and environment parsing. Depends on nothing. Every number carries a source comment.",
        },
        {
          label: "packages/magicblock",
          value:
            "Private Payments client. Steps 1, 3 and 4. Refuses to build a confidential transfer if the active cluster is public.",
        },
        {
          label: "packages/cctp",
          value: "Fee quotes, hook-data encoding, and the validated burn plan. Step 5.",
        },
        { label: "packages/hyperliquid", value: "PREFLIGHT and the credit poll. Steps 6 and 7." },
        {
          label: "packages/core",
          value: "Sequencing, retries and the safety rails. Owns the flow.",
        },
        {
          label: "apps/orchestrator",
          value:
            "Holds the per-flow keypair and runs steps 2 and 4–7. filler.ts is the devnet filler route: preflight, delivery wait, settlement, inventory, payout.",
        },
        { label: "apps/cli", value: "The human and demo entry point." },
        { label: "apps/web", value: "This UI. Vite + React, no backend of its own, no telemetry." },
      ],
    },
  },
  {
    id: "this-ui",
    label: "This Interface",
    category: "Technical",
    content: {
      title: "This interface",
      body:
        "Vite + React, Solana wallet adapter for Phantom and Solflare, and the Lethe packages for " +
        "every number on screen. There is no backend behind this page other than the orchestrator " +
        "faucet endpoint.",
      subsections: [
        {
          title: "Rules it is built to",
          items: [
            "No telemetry, no analytics, no error-reporting service. A privacy product that phones home with transfer amounts is a joke. Errors are rendered to you instead.",
            "No private key, seed or bearer token is ever logged or rendered — not to the console, not to an error boundary.",
            "All signing happens in your wallet. This page holds no key and there is no server that could.",
            "Amounts are integers in base units from the input parser to the renderer. Money is never a float.",
            "The active cluster is always visible in the header.",
          ],
        },
        {
          title: "What it reuses rather than reimplements",
          items: [
            "tryPreflightRecipient from the Hyperliquid package — the destination check.",
            "quoteFees, computeMaxFee and netAmountAfterFees from the CCTP package — the fee stack.",
            "buildBridgePlan from the CCTP package — the burn plan, including the invariant that refuses a transfer which would credit zero.",
            "usdcToBaseUnits and baseUnitsToUsdc from the config package — parsing and display.",
          ],
        },
      ],
    },
  },
  {
    id: "fees",
    label: "Fee Structure",
    category: "Reference",
    content: {
      title: "Fee structure",
      body:
        "Four charges, from three different parties. The headline number on the deposit screen is " +
        "what is left after all of them — never the gross.",
      table: [
        {
          label: "Rollup relay (MagicBlock)",
          value:
            "0.2 USDC per gasless leg, three legs: DEPOSIT, REDISTRIBUTE, UNSHIELD. Gasless is what keeps the fresh wallet from ever holding SOL.",
        },
        {
          label: "CCTP protocol fee (Circle)",
          value:
            "A basis-point rate on the amount, quoted live from Circle's fee API. 1 bp for fast transfers out of Solana.",
        },
        {
          label: "CCTP forwarding fee (Circle)",
          value:
            "A flat charge in USDC that pays for the HyperEVM-side gas. Dynamic, quoted live, low/medium/high tiers. We commit to medium.",
        },
        {
          label: "Activation fee (Hyperliquid)",
          value:
            "A one-time 1 USDC charge for a HyperCore account that has never transacted. Not included in any CCTP quote. Shown separately.",
        },
        {
          label: "Floor",
          value:
            "The stack bottoms out near 1.84 USDC, which is why the minimum transfer is 5 USDC.",
        },
        {
          label: "Who pays Solana gas",
          value:
            "You, for your two signatures. A dedicated sponsor is the fee payer on the fresh wallet's bridge transaction — it never sends SOL to that wallet.",
        },
      ],
    },
  },
  {
    id: "network",
    label: "Network Configuration",
    category: "Reference",
    content: {
      title: "Network configuration",
      body: "Devnet only in this build. Mainnet is deliberately out of scope and there is no switcher.",
      table: [
        { label: "Solana cluster", value: "devnet" },
        {
          label: "MagicBlock cluster",
          value:
            "devnet-private — the only devnet cluster that executes inside Intel TDX. The plain 'devnet' cluster has the same API and no confidentiality.",
        },
        {
          label: "Devnet USDC mint",
          value:
            "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU — not the mainnet mint, and the API defaults to the wrong one if you omit it.",
        },
        { label: "CCTP source domain", value: "5 — Solana" },
        { label: "CCTP destination domain", value: "19 — HyperEVM" },
        { label: "Finality threshold", value: "1000 — fast transfer" },
        { label: "HyperCore balance", value: "Perps (dex 0). Spot is 4294967295." },
        { label: "Testnet transfer cap", value: "1000 USDC, enforced by Circle." },
        {
          label: "Faucet",
          value:
            "POST /v1/faucet on the orchestrator. One shared devnet treasury; the header shows what is left.",
        },
      ],
    },
  },
  {
    id: "verify",
    label: "Verify It Yourself",
    category: "Reference",
    content: {
      title: "Verify it yourself",
      body: "Do not take the two columns on faith. Here is what to look up.",
      subsections: [
        {
          title: "What to check on chain",
          items: [
            "Solana: find your deposit into the pool. It is public, and it is identifiable as a Lethe deposit. That is expected.",
            "Solana: find the withdrawal out of the pool. It goes to a wallet with no prior history and no funding transaction from you. There is no transfer between your wallet and that one, because that transfer happened inside the enclave.",
            "Solana: open the burn transaction from that fresh wallet. mintRecipient and destinationCaller are both the forwarder contract on HyperEVM. The HyperCore address inside hookData is the orchestrator's relay account, not yours — your own destination never reaches Solana at all.",
            "Solana: check the fee payer on the burn. It is the sponsor, not your wallet, and the sponsor is linked to every fresh wallet it has ever sponsored — which is the point. Being linked to all of them reveals nothing about which one is yours.",
            "Hyperliquid: the relay account was credited, then sent the balance to your account. The relay is shared, so a credit into it says nothing about who deposited.",
          ],
        },
        {
          title: "What you will not find",
          items: [
            "A transaction between your funding wallet and the wallet that bridged. That edge is the thing this product removes.",
            "A SOL transfer from your wallet to the fresh wallet. If you ever find one, the privacy property is void and that is a bug worth reporting loudly.",
          ],
        },
      ],
    },
  },
  {
    id: "notes",
    label: "Important Notes",
    category: "Reference",
    content: {
      title: "Important notes",
      subsections: [
        {
          title: "Read these before demoing",
          items: [
            "One approval covers both transactions you sign. If the second one sits unsent long enough for its " +
              "blockhash to expire, the app asks again — that is the documented recovery path, not a defect.",
            "The premise is that you are funding an account you already trade from, so the destination already exists. PREFLIGHT is a typo catcher, not a product blocker.",
            "A fresh HyperCore account pays Hyperliquid 1 USDC to activate. A 1.00 USDC deposit to a new account credits zero.",
            "On testnet, Circle refuses recipients that do not exist on Hyperliquid mainnet, so a genuinely fresh address cannot be demoed on testnet at all.",
            "Minimum transfer is 5 USDC. Smaller transfers work and deliver crumbs, which reads as a bug.",
            "The demo runs the whole flow in under a minute. That is the worst case for timing correlation and we say so rather than let anyone assume otherwise.",
            "Every step is wired, including the burn and the HyperCore forward. What is not yet proven is a run " +
              "against a live network — see the open questions.",
          ],
        },
      ],
    },
  },
];

/* ===== THE FILLER ROUTE =====
   What this build actually runs when VITE_LETHE_SETTLEMENT=filler: ADR-0011,
   and with VITE_LETHE_FILLER_DIRECT=true, ADR-0012. Bounded by
   docs/02-privacy-model.md §8 as well as §7. Every number is a devnet
   measurement from 2026-11-28 — keep it that way or delete the number. */
const D = FILLER_DIRECT;
const RECIPIENT = D ? "the filler" : "a fresh wallet";
const TX_COUNT = D ? "three" : "four";

const fillerSteps = D
  ? [
      "PREFLIGHT — before you sign: your Hyperliquid testnet destination exists and is not sanctioned, the filler holds enough USDC on Hyperliquid to pay you, and your wallet holds the amount plus MagicBlock's fee, and enough SOL.",
      "1. DEPOSIT + 2. INTENT + 3. REDISTRIBUTE — one wallet approval, one transaction: a MagicBlock private transfer from your wallet. It pays MagicBlock's vault and does not name the filler.",
      "4. DELIVER — MagicBlock's validator pays the filler on Solana, in a transaction it pays for that does not name you. Measured: 3 seconds after yours.",
      "5. INVENTORY — the orchestrator re-reads the filler's Hyperliquid balance.",
      "6. FORWARD — the filler pays the amount to your account inside Hyperliquid (usdSend). Measured: 3.9 seconds after the delivery.",
    ]
  : [
      "PREFLIGHT — before you sign: your Hyperliquid testnet destination exists and is not sanctioned, the filler holds enough USDC on Hyperliquid to pay you, and your wallet holds the amount plus MagicBlock's fee, and enough SOL.",
      "1. DEPOSIT + 2. INTENT + 3. REDISTRIBUTE — one wallet approval, one transaction: a MagicBlock private transfer from your wallet to a fresh wallet the orchestrator issued. It pays MagicBlock's vault and does not name the fresh wallet.",
      "4. DELIVER — MagicBlock's validator pays the fresh wallet, in a transaction that does not name you. Measured: 3 seconds after yours.",
      "5. SETTLE — the fresh wallet pays the filler on Solana. Our sponsor pays the fee, so the fresh wallet never holds SOL.",
      "6. INVENTORY — the orchestrator re-reads the filler's Hyperliquid balance.",
      "7. FORWARD — the filler pays the amount to your account inside Hyperliquid (usdSend).",
    ];

const fillerOverrides = {
  "getting-started": {
    title: "Getting Started",
    body:
      "Lethe removes the on-chain link between the Solana wallet you fund from and the " +
      "Hyperliquid account you trade from. It does not make you anonymous, and it does not " +
      "remove us from the trust boundary. This build runs the devnet filler route: one " +
      `MagicBlock private transfer from your wallet to ${RECIPIENT}, and a filler that pays ` +
      "your account on Hyperliquid testnet out of its own balance. You sign once; " +
      `${TX_COUNT} transactions in all; under ten seconds from signature to credit, measured.`,
    subsections: [
      {
        title: "Prerequisites",
        items: [
          "A Solana wallet — Phantom or Solflare. Devnet only; there is no mainnet switcher in this build.",
          "Devnet USDC: the amount plus MagicBlock's 0.1% fee. And about 0.012 SOL — your first transaction costs about 0.0095 SOL (0.0045 after that), mostly rent for the accounts MagicBlock's transfer creates. The Faucet button in the header serves both.",
          "A Hyperliquid testnet account you trade from, that already exists there. Hyperliquid refuses a transfer to an account it has never seen, so the screen refuses it first.",
          "At least 5 USDC.",
        ],
      },
      {
        title: "Quick guide",
        items: [
          "1. Paste the Hyperliquid testnet address you trade from. Leave the field and it is checked against Hyperliquid testnet.",
          "2. Enter an amount. The headline number is what will be credited.",
          "3. Read the two columns: what the chain will show, versus what will have happened.",
          "4. Connect a wallet and approve one transaction. The page follows the flow to the credit.",
        ],
      },
      {
        title: "What the screen will not let you do",
        items: [
          "Sign a transfer the filler cannot pay. The filler's Hyperliquid balance is checked before you sign, net of every other transfer in flight.",
          "Sign a transfer your wallet cannot pay. The orchestrator checks your USDC and SOL first; a short wallet is refused with the exact shortfall, before any popup.",
          "Sign a transaction that names " +
            (D ? "the filler" : "the fresh wallet") +
            ". The orchestrator inspects MagicBlock's transaction, lookup tables included, and refuses one that would publish the link.",
          "Run against an orchestrator on a different route. The page asks the orchestrator which route it runs and refuses a mismatch.",
        ],
      },
    ],
  },
  "seven-steps": {
    title: D ? "The Six Steps" : "The Seven Steps",
    body:
      "You sign once, and only one transaction is yours. Everything after it is MagicBlock's " +
      `validator, then the orchestrator. ${TX_COUNT[0].toUpperCase() + TX_COUNT.slice(1)} ` +
      "transactions in all; the last one is on Hyperliquid, not Solana.",
    subsections: [
      { title: "Pipeline", items: fillerSteps },
      {
        title: "Measured, devnet and Hyperliquid testnet, 2026-11-28",
        items: D
          ? [
              "Your transaction → MagicBlock's delivery to the filler: 3 seconds (9 slots).",
              "Delivery → the filler's usdSend accepted on Hyperliquid: 3.9 seconds.",
              "Signature → credit, as the orchestrator records it: 6.5 seconds. One signature, three transactions.",
            ]
          : [
              "Your transaction → MagicBlock's delivery to the fresh wallet: 3 seconds (11 slots).",
              "Delivery → settlement: 2 seconds. Settlement → usdSend accepted on Hyperliquid: 2.4 seconds.",
              "Signature → credit, as the orchestrator records it: 8.9 seconds. One signature, four transactions.",
            ],
      },
      {
        title: "Why not fewer",
        items: [
          "Your transaction is the minimum: you move the funds. MagicBlock's delivery is how its private transfer separates you from the recipient. And the payout is on a different chain.",
          "Fewer would mean your transaction paying the filler directly — which names both, and is the link this product removes.",
        ],
      },
    ],
  },
  preflight: {
    title: "PREFLIGHT — the gate before you sign",
    body:
      "On this route nothing is burned, so a refusal costs nothing. It still runs before " +
      "your wallet is asked anything, because a transfer that cannot complete strands " +
      "your USDC with the filler on Solana.",
    subsections: [
      {
        title: "What it checks",
        items: [
          "Your destination exists on Hyperliquid testnet. usdSend refuses an account it has never seen, with no bypass.",
          "isSanctioned — Hyperliquid's own screening. A hard stop. This is a privacy tool, not regulatory cover.",
          "The filler's Hyperliquid balance covers your transfer and every other one already accepted.",
          "Your wallet holds the amount plus MagicBlock's 0.1% fee in USDC, and enough SOL for its transaction.",
        ],
      },
      {
        title: "Testnet, not mainnet",
        items: [
          "The CCTP route checks Hyperliquid mainnet, because that is what Circle checks. This route has no Circle: the filler pays on Hyperliquid testnet, so that is the network that is asked.",
        ],
      },
    ],
  },
  "privacy-model": {
    title: "What is hidden, and what is not",
    body:
      "Every transaction on this route is public. What is hidden is the edge between " +
      `your wallet and ${RECIPIENT}: no Solana transaction names both, and nothing on Solana ` +
      "names your Hyperliquid account. Measured on devnet, and checked in code before every signature.",
    table: [
      { label: "Your wallet paid MagicBlock's vault", value: "Public" },
      {
        label: D
          ? "The vault paid the filler"
          : "The vault paid a new wallet, which paid the filler",
        value: "Public",
      },
      {
        label: "The filler paid your Hyperliquid account",
        value: "Public, on Hyperliquid's ledger",
      },
      {
        label: "Those payments are the same transfer",
        value:
          "No transaction says so — but amount and timing match them. Known outright to MagicBlock, the orchestrator and the filler",
      },
      { label: "Amounts", value: "Public on every leg. The same number throughout" },
      { label: "Timing", value: "Public. Seconds apart" },
    ],
    subsections: [
      {
        title: "What we explicitly do not provide",
        items: [
          "Not anonymity. Your wallet is visibly a MagicBlock private-transfer user.",
          "Not amount privacy. Every leg carries the same amount, and the Hyperliquid leg is public.",
          "Not timing privacy. The whole flow takes seconds; a live demo is the worst case for correlation. A random delivery delay can be configured; it blurs one step only.",
          "Not protection from MagicBlock. The request that builds the transfer names your wallet and " +
            (D ? "the filler" : "the fresh wallet") +
            ".",
          "Not a zero-knowledge system, and not mainnet. Devnet and Hyperliquid testnet only.",
        ],
      },
    ],
  },
  trust: {
    title: "Trust and custody",
    body:
      "We own the orchestration and the safety rails, and in this build we also operate " +
      "the filler. Every privacy property rests on MagicBlock behaving as documented and " +
      "on us behaving.",
    table: [
      {
        label: "Our orchestrator",
        value:
          "Is told your destination and builds the transfer, so it knows the mapping. On devnet its keys are not in a real enclave.",
      },
      {
        label: "The filler",
        value: `Is paid by ${D ? "MagicBlock's vault" : "the fresh wallet"} and pays your account, so it can link them. It holds your USDC between the ${D ? "delivery" : "settlement"} and the payout. Operated by us in this build.`,
      },
      {
        label: "MagicBlock",
        value:
          "Matches your payment to the vault with its delivery. A trusted operator, not a trustless protocol.",
      },
      {
        label: "Hyperliquid",
        value: "Credits the right account. If it fails, the USDC stays with the filler.",
      },
      { label: "Solana", value: "Settlement. If it fails, everything stops." },
    ],
    subsections: [
      {
        title: "If something stops halfway",
        items: [
          "Before your transaction lands, nothing has moved. After, the flow records where the USDC is — MagicBlock's vault, " +
            (D ? "" : "the fresh wallet, ") +
            "the filler on Solana — and the steps that only read can be resumed.",
          D
            ? "Direct delivery runs one transfer at a time: the filler's account is shared, and the orchestrator tells deliveries apart by its balance. A second transfer is refused, before anything is signed, until the first is delivered."
            : "Each flow has its own fresh wallet, so deliveries never mix.",
        ],
      },
    ],
  },
  fees: {
    title: "Fee structure",
    body: "Three charges at most. The headline number is what is credited.",
    table: [
      {
        label: "Privacy fee (MagicBlock)",
        value: "0.1% of the amount, paid on top by your wallet. 5 USDC costs 5.005.",
      },
      {
        label: "Filler fee",
        value:
          "A flat amount set by the operator, taken from the payout. " +
          (FILLER_FEE > 0n
            ? `${baseUnitsToUsdc(FILLER_FEE)} USDC in this build.`
            : "None in this build."),
      },
      {
        label: "Activation (Hyperliquid)",
        value:
          "1 USDC, once, the first time an account is paid. Your account already exists, so you do not pay it.",
      },
      {
        label: "Solana gas",
        value:
          "About 0.0095 SOL for your first transaction, 0.0045 after that, measured. Nobody else's gas is yours.",
      },
    ],
  },
  network: {
    title: "Network configuration",
    body: "Devnet and Hyperliquid testnet only. The orchestrator refuses this route on mainnet.",
    table: [
      { label: "Solana cluster", value: "devnet" },
      {
        label: "MagicBlock",
        value:
          "Private Payments API, base → base private transfer. Your transaction and the delivery both settle on the Solana base layer.",
      },
      { label: "Devnet USDC mint", value: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" },
      {
        label: "Hyperliquid",
        value: "Testnet. The filler pays with usdSend from its perp balance.",
      },
      {
        label: "Delivery",
        value: D ? "Direct to the filler (ADR-0012)" : "Through a fresh wallet per flow (ADR-0011)",
      },
      {
        label: "Faucet",
        value: "POST /v1/faucet on the orchestrator. One shared devnet treasury.",
      },
    ],
  },
  verify: {
    title: "Verify it yourself",
    body: "Do not take the two columns on faith. The page links every transaction; here is what to look for.",
    subsections: [
      {
        title: "What to check",
        items: [
          "Solana: your transaction. It lists your wallet and MagicBlock's vault, and not " +
            (D ? "the filler" : "the fresh wallet") +
            ".",
          "Solana: the delivery, a few slots later. Its fee payer is MagicBlock's validator, and it does not list your wallet.",
          ...(D
            ? []
            : [
                "Solana: the settlement from the fresh wallet to the filler. The fee payer is our sponsor; the fresh wallet holds 0 SOL before and after.",
              ]),
          "Hyperliquid testnet: the filler's usdSend to your account, for the amount you sent.",
        ],
      },
      {
        title: "What you will not find",
        items: [
          "A Solana transaction that names both your wallet and " +
            (D ? "the filler" : "the fresh wallet") +
            ". If you ever find one, it is a bug worth reporting loudly.",
          "Your Hyperliquid address anywhere on Solana.",
        ],
      },
    ],
  },
  notes: {
    title: "Important notes",
    subsections: [
      {
        title: "Read these before demoing",
        items: [
          "One approval, one transaction. If it is refused, nothing has moved.",
          "The filler's Hyperliquid balance is finite. The screen refuses a transfer it cannot pay; top it up before a demo.",
          "The same amount appears on every leg, seconds apart. That is the worst case for correlation, and we say so rather than let anyone assume otherwise.",
          "Measured end to end on 2026-11-28, devnet to Hyperliquid testnet. Not run on mainnet, where this route is refused.",
          ...(D
            ? [
                "One transfer at a time. A second tab started mid-flow is refused until the first is delivered.",
              ]
            : []),
        ],
      },
    ],
  },
};

const cctpStepsContent = cctpTree
  .find((item) => item.id === "how-it-works")
  .children.find((item) => item.id === "seven-steps").content;

function withFillerRoute(tree) {
  const swap = (item) => {
    const next = fillerOverrides[item.id] ? { ...item, content: fillerOverrides[item.id] } : item;
    if (item.id === "seven-steps") next.label = D ? "The Six Steps" : "The Seven Steps";
    if (!item.children) return next;
    const children = item.children.map(swap);
    if (item.id === "how-it-works") {
      children.push({
        id: "cctp-route",
        label: "The CCTP Route",
        content: {
          ...cctpStepsContent,
          title: "The CCTP route — the mainnet design",
          body:
            "Not what this build runs. The mainnet design bridges with Circle CCTP V2 instead " +
            "of a filler; it is fully wired and has not landed a burn yet. " +
            cctpStepsContent.body,
        },
      });
    }
    return { ...next, children };
  };
  return tree.map(swap);
}

const docsTree = SETTLEMENT === "filler" ? withFillerRoute(cctpTree) : cctpTree;

/* ===== SIDEBAR NAV ITEM ===== */
function SidebarItem({ item, activeId, onSelect, depth = 0 }) {
  const [open, setOpen] = useState(false);
  const hasChildren = item.children && item.children.length > 0;
  const isActive = item.id === activeId;
  const hasActiveChild =
    hasChildren &&
    item.children.some(
      (c) => c.id === activeId || (c.children && c.children.some((cc) => cc.id === activeId)),
    );

  useEffect(() => {
    if (hasActiveChild) setOpen(true);
  }, [hasActiveChild]);

  if (hasChildren) {
    return (
      <li>
        <button
          className={`docs-sidebar-btn ${hasActiveChild ? "has-active" : ""}`}
          onClick={() => setOpen((o) => !o)}
          style={{ paddingLeft: `${12 + depth * 16}px` }}
        >
          <span>{item.label}</span>
          <ChevronIcon open={open} />
        </button>
        {open && (
          <ul className="docs-sidebar-children">
            {item.children.map((child) => (
              <SidebarItem
                key={child.id}
                item={child}
                activeId={activeId}
                onSelect={onSelect}
                depth={depth + 1}
              />
            ))}
          </ul>
        )}
      </li>
    );
  }

  return (
    <li>
      <button
        className={`docs-sidebar-link ${isActive ? "active" : ""}`}
        onClick={() => onSelect(item.id)}
        style={{ paddingLeft: `${12 + depth * 16}px` }}
      >
        {item.label}
      </button>
    </li>
  );
}

/* ===== CONTENT RENDERER ===== */
function DocContent({ content }) {
  if (!content) return null;

  return (
    <div className="docs-content">
      <h1 className="docs-content-title">{content.title}</h1>

      {content.body && <p className="docs-content-body">{content.body}</p>}

      {content.subsections &&
        content.subsections.map((sub, i) => (
          <div key={i} className="docs-subsection">
            <h3 className="docs-subsection-title">{sub.title}</h3>
            {sub.items && (
              <ul className="docs-subsection-list">
                {sub.items.map((item, j) => (
                  <li key={j} className="docs-subsection-item">
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}

      {content.table && (
        <div className="docs-table">
          {content.table.map((row, i) => (
            <div key={i} className="docs-table-row">
              <span className="docs-table-label">{row.label}</span>
              <span className="docs-table-value">{row.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ===== FIND CONTENT BY ID ===== */
function findContent(tree, id) {
  for (const item of tree) {
    if (item.id === id) return item.content;
    if (item.children) {
      const found = findContent(item.children, id);
      if (found) return found;
    }
  }
  return null;
}

/* ===== MAIN PAGE ===== */
export default function ResourcesPage() {
  const [activeId, setActiveId] = useState("getting-started");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const content = findContent(docsTree, activeId);

  const handleSelect = (id) => {
    setActiveId(id);
    setSidebarOpen(false);
  };

  // Group items by category
  const categories = {};
  docsTree.forEach((item) => {
    const cat = item.category || "General";
    if (!categories[cat]) categories[cat] = [];
    categories[cat].push(item);
  });

  return (
    <div className="docs-page">
      {/* Mobile sidebar toggle */}
      <button
        className="docs-mobile-toggle"
        onClick={() => setSidebarOpen((o) => !o)}
        aria-expanded={sidebarOpen}
        aria-controls="docs-sidebar"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
        </svg>
        Documentation
      </button>

      {/* Sidebar */}
      <aside id="docs-sidebar" className={`docs-sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="docs-sidebar-header">
          <span className="docs-sidebar-title">Documentation</span>
        </div>
        <nav className="docs-sidebar-nav" aria-label="Documentation sections">
          {Object.entries(categories).map(([category, items]) => (
            <div key={category} className="docs-sidebar-category">
              <span className="docs-sidebar-category-label">{category}</span>
              <ul className="docs-sidebar-list">
                {items.map((item) => (
                  <SidebarItem
                    key={item.id}
                    item={item}
                    activeId={activeId}
                    onSelect={handleSelect}
                  />
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="docs-sidebar-cta">
          <Link to="/" className="docs-sidebar-cta-btn">
            Start a deposit
          </Link>
        </div>
      </aside>

      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="docs-sidebar-overlay"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* A `div`, not a `main`. App.tsx already wraps every route in `<main>`,
          and nesting a second one is both invalid HTML and two conflicting
          `main` landmarks for a screen reader to choose between. */}
      <div className="docs-main">
        <DocContent content={content} />
      </div>
    </div>
  );
}
