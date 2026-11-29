# Glossary

Terms as **this project** uses them. Where a word is overloaded in the wider ecosystem,
the entry says which meaning we mean.

## Our vocabulary

Seven words appear in every doc, commit, branch and function name. Use them.

**DEPOSIT** — Step 1. The user deposits USDC from Solana into the private rollup. Public.

**INTENT** — Step 2. The user tells the orchestrator `{ destination, amount }` with the
destination ECIES-encrypted to an enclave-derived key. Off-chain; the destination never
enters a transaction. No counterpart in the retired four-leg flow, and the reason the
destination stays off the public record.

**REDISTRIBUTE** — Step 3. The user's private balance moves to the fresh wallet's private
balance, inside the enclave. Invisible on chain. The step that does the actual work.

**UNSHIELD** — Step 4. The orchestrator withdraws the fresh wallet's private balance to
the Solana base layer. A platform tax: a confidential balance must reach the base layer
before CCTP can burn it.

**BRIDGE** — Step 5. The fresh wallet burns USDC via CCTP V2 with a `cctp-forward` hook,
crediting the **relay**, not the user.

**POLL** — Step 6. Wait until HyperCore actually credits the relay. A successful burn is
not a successful deposit.

**FORWARD** — Step 7. `usdSend` from the relay to the user's own HyperCore account.
HyperCore-internal, so it never touches Solana.

**PREFLIGHT** — Not a step; the gate before the burn. Confirms the HyperCore recipient
exists. Since the destination is the user's own account, this is a typo catcher rather
than a product blocker — but a typo is exactly the input that triggers an unrecoverable
silent failure.

**Orchestrator** — The service that performs steps 2 and 4–7, and that _builds_ steps 1
and 3 for the browser to sign. Derives and holds the fresh wallet, pays its fees, drives
the bridge and the forward, and persists every flow before acting so a restart resumes
rather than guesses. **The user signs only steps 1 and 3, in one approval.** It is also
the trust weak point and holds custody between steps 3 and 7.
[ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) puts it in an Intel TDX enclave and
is accepted — **but not yet shipped**, so today it is a plainly trusted server, which is
weaker than the earlier implementation this derives from. `apps/orchestrator` exists, is
wired, and **has driven complete flows on the filler route**; `isHardwareBacked` is false
everywhere it runs, so the mapping is readable by whoever operates it.

**Filler** — A market maker that holds USDC on HyperCore, pays the user's destination from
its own inventory, and is repaid on Solana. The devnet settlement route
(`LETHE_SETTLEMENT=filler`), added because CCTP needs a hook recipient that exists on
Hyperliquid **mainnet** even when bridging on testnet. It sees both ends of the flow and
holds the user's USDC between settlement and payout, so **OQ-6** applies to it unchanged.
[ADR-0011](adr/0011-filler-settlement-route-for-devnet.md).

**Direct delivery** — The filler route without the fresh wallet: MagicBlock delivers
straight to the filler, so there is no SETTLE and no sponsor. Three transactions instead of
four, 6.5 s instead of 8.9 s. Costs concurrency — **one direct flow runs at a time**, so
the anonymity set during a demo is 1. `LETHE_FILLER_DIRECT=true`,
[ADR-0012](adr/0012-filler-direct-delivery.md).

**SETTLE** — Step 5 on the filler route, replacing BRIDGE: the fresh wallet pays the
filler on Solana, with the sponsor as fee payer so the fresh wallet still never holds SOL.
Absent under direct delivery.

**INVENTORY** — Step 6 on the filler route, replacing POLL: a read of the filler's
`withdrawable` balance, minus what other in-flight flows have reserved, confirming it can
pay. `withdrawable` rather than account value, because that is what a `usdSend` can move.

**Fresh wallet** — A Solana keypair derived per flow by the orchestrator at
`lethe/orchestrator/fresh-wallet/<flowId>`, which holds its key. Receives the
redistribute, performs UNSHIELD and the bridge burn. The user never sees it. Because
derivation is deterministic in `(measurement, flowId)`, a crashed orchestrator re-derives
the same key rather than losing the funds. Still called `walletB` in
`packages/core/src/wallet.ts` — a name the code has not caught up on.

**Relay** — An EVM-keyed HyperCore account the orchestrator operates, drawn from a
pre-activated pool. Receives the CCTP deposit and forwards to the user. Pre-activated
because Circle refuses deposits to HyperCore accounts that do not exist on mainnet — the
one account in the pipeline that is genuinely new.

**Sponsor / fee payer** — The account that pays transaction fees so the fresh wallet never
needs SOL. In practice the orchestrator itself. Publicly linked to every fresh wallet it
serves, which is intentional: linked to all of them, informative about none.

**Spike** — A throwaway script that answers exactly one question from
[open questions](03-open-questions.md) by hitting a real network. First-class work.

## MagicBlock

**Ephemeral Rollup (ER)** — A short-lived, high-throughput rollup on Solana. State is
delegated to it, executed off the base layer, and committed back.

**Private Ephemeral Rollup (PER)** — An ER whose execution runs inside an **Intel TDX**
secure enclave, so transaction contents stay confidential while remaining verifiable.
The mechanism behind REDISTRIBUTE.

**Intel TDX** (Trust Domain Extensions) — Hardware virtualisation-based confidential
computing. Creates a "trust domain" the host cannot read. The hardware root of our
privacy claim — and therefore the thing to be honest about. Used twice in this design:
by MagicBlock for the rollup (live) and by us for the orchestrator (decided, not
deployed). See [privacy model §2](02-privacy-model.md).

**Cluster** — Which rollup an operation runs on: `mainnet`, `devnet`,
`mainnet-private`, `devnet-private`. **Only the `-private` variants execute in TDX.**
Picking a public one is a silent privacy downgrade, not an error.

**Private Payments API** — MagicBlock's hosted REST API at `payments.magicblock.app` for
confidential SPL transfers. Returns _unsigned_ transactions; you sign and submit.

**Gasless mode** — `gasless: true`. MagicBlock's sponsor pays the fee instead of the
wallet's SOL. Flat 0.2 USDC/USDT, minimum 0.5 tokens. Structural for us, not a
convenience: it is how the fresh wallet operates without ever being funded by the user.

**Stealth handle** — A handle-to-key mapping (`/v1/spl/stealth-pool`) so a sender never
names the recipient's key directly. Breaks linkability at the API layer as well as on
chain. Not yet wrapped — the highest-value stretch goal.

**Magic Actions** — Solana instructions scheduled to execute immediately after an ER
commit, using freshly committed state as input. Could in principle let the enclave
trigger the CCTP burn directly, collapsing UNSHIELD and BRIDGE (steps 4 and 5) and
removing the public UNSHIELD entirely. Interesting, unexplored, and not on the critical
path.

**Magic Router** — Transaction routing between base layer and rollups.

**`base` vs `ephemeral`** — Where a balance lives: on Solana, or inside the rollup.
REDISTRIBUTE is `ephemeral → ephemeral`; an `ephemeral → base` transfer would publish the
recipient and defeat the flow.

## Orchestrator TEE

Vocabulary from [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md). The decision is
accepted; the deployment is not done. Use these words carefully — several of them name
properties we do not have yet.

**CVM** (Confidential VM) — A virtual machine whose memory the host cannot read. Where
the orchestrator container is meant to run.

**dstack / Phala Cloud** — The open-source TDX runtime (Phala + Flashbots) and the
hosted service we chose to run it on. Containers as-is, app secrets, per-app key
derivation. `dstack-cloud` also targets GCP CVM and AWS Nitro, so the host is swappable.

**TEE mode** — `mock` | `simulator` | `dstack`. Mock derives keys from a seed for unit
tests; simulator talks to the local dstack simulator on `:8090` (real SDK, fake
hardware) and is where you develop; `dstack` is real Intel TDX. **Only `dstack` provides
any privacy.**

**`isHardwareBacked`** — True only in `dstack` mode. Gate anything touching real funds on
it, and surface it in the UI. A privacy product that is silently not private is the worst
failure mode available to us.

**Measurement** — The hash of the enclave's code and configuration. Key derivation is
bound to it, so **any code change produces different derived keys.** Hence: never derive
the relay key, and never redeploy while flows are in flight.

**Derivation path** — A namespaced string the enclave turns into a key:
`lethe/orchestrator/fresh-wallet/<flowId>`, `lethe/orchestrator/intent-encryption`,
`lethe/orchestrator/flow-id-secret`. **The strings are part of the enclave's identity** —
change one and it produces a different key.

**Sealed app secret** — A secret encrypted _to the enclave_ and supplied at deploy time.
Survives redeploys by construction while staying unreadable outside. How the **relay EVM
key** is supplied, and why a redeploy does not orphan a funded account.

**ECIES** — Elliptic-curve hybrid encryption (`eciesjs`). The client encrypts the
destination to the enclave's secp256k1 public key, so the ciphertext can cross any number
of untrusted hops. Replaced "terminate TLS inside the CVM" as the mechanism that makes
INTENT confidential; TLS remains good practice but is no longer load-bearing.

**Attestation quote** — A hardware-signed statement of the measurement. Null in
`simulator` and `mock` modes, because there is no hardware to ask.

**Mode A attestation** — Attest once per deployment, cache the workload key, then sign
with it (~355 CU to verify on Solana). The Solana Foundation's confidential-compute
verifier is **devnet-only and explicitly not production-ready**; it must never be
presented as securing a mainnet run.

**SGX** — The older Intel enclave technology, process-level rather than VM-level. What
the earlier implementation this derives from used. Named here only because the comparison
appears throughout the ADRs.

## Circle / CCTP

**CCTP** (Cross-Chain Transfer Protocol) — Circle's native USDC transfer protocol. Burns
on the source chain, mints on the destination. No wrapped assets, no liquidity pool.

**CCTP V2** — The current version. Adds Fast Transfer and hooks.

**Domain** — A protocol-level chain identifier, unrelated to EVM chain IDs. Solana is
**5**, HyperEVM is **19**, Arbitrum is 3, Ethereum is 0. Same values on testnet and
mainnet.

**`depositForBurnWithHook`** — The CCTP V2 instruction that burns USDC and attaches
arbitrary `hookData` to the attested message, for the destination to act on. Our step 5,
BRIDGE.

**`hookData`** — Opaque bytes carried with the CCTP message. For HyperCore it is a
fixed-offset `cctp-forward` payload. **Not ABI encoding** — see
[`packages/cctp`](../packages/cctp/README.md).

**`mintRecipient`** — Who receives the minted USDC on the destination domain. For
HyperCore deposits this is the **`CctpForwarder` contract**, _not the user_.

**`destinationCaller`** — Who is allowed to call the destination. Also the
`CctpForwarder`. Circle warns that incorrect values result in permanently stuck funds.

**`maxFee`** — The maximum fee the sender commits to. Under-commit and the transfer is
rejected or silently downgraded to the slow path.

**`minFinalityThreshold`** — 1000 = Fast Transfer (seconds, carries a protocol fee),
2000 = Standard (hard finality, slower, free).

**Fast Transfer** — Circle fronts liquidity before hard finality, for a fee. 1 bp out of
Solana. 15–30 seconds.

**`CctpForwarder`** — The HyperEVM contract that receives a CCTP mint and forwards it
into HyperCore via `CoreDepositWallet`. The reason the bridge is two hops.

**Forwarding Service** — Circle's relayer that performs the destination-side call so the
sender needs no gas token on the destination chain.

**Iris API** — Circle's attestation and fee-quote API. `iris-api.circle.com` for
production, `iris-api-sandbox.circle.com` for testnet.

## Hyperliquid

**Hyperliquid** — A perpetuals DEX with its own L1.

**HyperCore** — The trading engine and account layer. Where balances and positions
actually live. **Not an EVM chain** — which is why CCTP cannot mint to it directly.

**HyperEVM** — Hyperliquid's EVM-compatible execution layer. CCTP domain 19. The
intermediate hop.

**`CoreDepositWallet`** — The HyperEVM contract that credits a HyperCore balance.

**`destinationDex`** — Which HyperCore balance to credit: `0` = perps (the default),
`4294967295` (uint32 max) = spot.

**Activation fee** — A one-time **1 USDC** charge Hyperliquid levies on a brand-new
HyperCore account. Charged by Hyperliquid, in no CCTP quote. A 1 USDC deposit to a fresh
account credits exactly zero. The user's destination does not pay it (they already trade
from that account); the **relay** does, once, when it is pre-activated.

**`preTransferCheck`** — The info-API query that tells us whether an account exists
(`userExists`), is sanctioned (`isSanctioned`), and has ever transacted
(`userHasSentTx`). The basis of PREFLIGHT.

**"Fails silently"** — Circle's own phrase for what happens when you deposit to a
HyperCore account that does not exist. No revert, no event, no refund. The reason this
project has a preflight gate at all.

## Solana

**ATA** (Associated Token Account) — The deterministic per-owner, per-mint account that
holds an SPL token balance.

**Base units** — The smallest denomination. USDC has 6 decimals, so 1 USDC =
`1_000_000n`. **All amounts in this repo are `bigint` base units**; conversion happens
only at the edges.

**PDA** (Program Derived Address) — A deterministic address derived from seeds and a
program ID, with no private key.

**Fee payer** — The account that pays for a transaction. **Can be different from the
signers** — the mechanism that lets the fresh wallet transact with zero SOL. Confirmed for
the CCTP burn by a devnet simulation with a sponsor distinct from the burn authority
(**OQ-2**).

**`signAllTransactions`** — The wallet-adapter method that signs several transactions in
one approval. How steps 1 and 3 cost the user a single popup while remaining two separate
transactions on chain. Optional in the adapter interface, so the UI falls back to two
prompts and says so. See
[ADR-0010](adr/0010-four-on-chain-transactions-is-the-floor.md).

**Blockhash expiry** — A signed Solana transaction is only valid for a short window after
the blockhash it names. It is why the one-approval flow has a recovery path: step 3 can go
stale while step 1 confirms, which the orchestrator reports as `blockhash_expired` and the
UI fixes with exactly one more signature.

**Devnet USDC** — `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. Not interchangeable
with the mainnet mint, and the MagicBlock API defaults to the _mainnet_ mint even on
devnet clusters.

## Anti-glossary

Words we do **not** use about this project, and why:

**"Anonymous"** — We break one on-chain link. Using the tool is public.

**"Untraceable"** — Three of the seven steps are public on Solana (DEPOSIT, UNSHIELD,
BRIDGE) and fully traceable. Only the edge between them is hidden.

**"Zero-knowledge"** — This is a TEE. Hardware isolation, not a mathematical proof. A
different and weaker guarantee, and conflating them is dishonest.

**"Mixer"** — Legally and technically loaded, and inaccurate: there is no pooling of
multiple users' funds by design, only a shared private execution environment.

**"Trustless"** — MagicBlock, Circle, Intel, **our own orchestrator**, and (once
ADR-0009 ships) Phala are all inside the trust boundary.

**"Self-custodial"** — Retired with the four-leg flow. The orchestrator holds the funds
between steps 3 and 7; see [ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md).

**"Works end to end"** — **Only sayable with the route named.** True of the **filler**
route on devnet → Hyperliquid testnet, measured repeatedly. False of the **CCTP** route:
its `ephemeral → ephemeral` REDISTRIBUTE fails on devnet and no burn has landed. An
unqualified version invites a question about the burn, and there is no burn.

**"No transaction names both"** — True of **the transactions a flow creates**, verified on
chain. **Not** true of the rehearsal accounts' histories, where out-of-band recycling
wrote the edge directly ([privacy model §3.6](02-privacy-model.md)). Keep the scope in the
sentence, or sweep the accounts first.

See [privacy model §7](02-privacy-model.md) for what we are allowed to claim.
