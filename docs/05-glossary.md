# Glossary

Terms as **this project** uses them. Where a word is overloaded in the wider ecosystem,
the entry says which meaning we mean.

## Our vocabulary

Seven words appear in every doc, commit, branch and function name. Use them.

**DEPOSIT** — Step 1. The user deposits USDC from Solana into the private rollup. Public.

**INTENT** — Step 2. The user tells the orchestrator `{ destination, amount }`. Off-chain,
over TLS. The destination never enters a transaction. No counterpart in the four-step
design this replaced, and the reason the destination stays off the public record.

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

**Orchestrator** — The service that performs steps 2 and 4–7. Generates and holds the
fresh wallet, pays its fees, drives the bridge and the forward. **The user signs only
steps 1 and 3.** It is also the trust weak point: unlike the design this derives from, it
does not run in an enclave.

**Fresh wallet** — A Solana keypair generated per flow by the orchestrator, which holds
its key. Receives the redistribute, performs UNSHIELD and the bridge burn. Discarded
afterwards. The user never sees it.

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
The mechanism behind the HOP.

**Intel TDX** (Trust Domain Extensions) — Hardware virtualisation-based confidential
computing. Creates a "trust domain" the host cannot read. The hardware root of our
privacy claim — and therefore the thing to be honest about. See
[privacy model §2](02-privacy-model.md).

**Cluster** — Which rollup an operation runs on: `mainnet`, `devnet`,
`mainnet-private`, `devnet-private`. **Only the `-private` variants execute in TDX.**
Picking a public one is a silent privacy downgrade, not an error.

**Private Payments API** — MagicBlock's hosted REST API at `payments.magicblock.app` for
confidential SPL transfers. Returns _unsigned_ transactions; you sign and submit.

**Gasless mode** — `gasless: true`. MagicBlock's sponsor pays the fee instead of the
wallet's SOL. Flat 0.2 USDC/USDT, minimum 0.5 tokens. Structural for us, not a
convenience: it is how wallet B operates without ever being funded.

**Stealth handle** — A handle-to-key mapping (`/v1/spl/stealth-pool`) so a sender never
names the recipient's key directly. Breaks linkability at the API layer as well as on
chain. Not yet wrapped — the highest-value stretch goal.

**Magic Actions** — Solana instructions scheduled to execute immediately after an ER
commit, using freshly committed state as input. Could in principle let the enclave
trigger the CCTP burn directly, collapsing legs 3 and 4. Interesting, unexplored, and
not on the critical path.

**Magic Router** — Transaction routing between base layer and rollups.

**`base` vs `ephemeral`** — Where a balance lives: on Solana, or inside the rollup. The
HOP is `ephemeral → ephemeral`; an `ephemeral → base` transfer would publish the
recipient and defeat the flow.

## Circle / CCTP

**CCTP** (Cross-Chain Transfer Protocol) — Circle's native USDC transfer protocol. Burns
on the source chain, mints on the destination. No wrapped assets, no liquidity pool.

**CCTP V2** — The current version. Adds Fast Transfer and hooks.

**Domain** — A protocol-level chain identifier, unrelated to EVM chain IDs. Solana is
**5**, HyperEVM is **19**, Arbitrum is 3, Ethereum is 0. Same values on testnet and
mainnet.

**`depositForBurnWithHook`** — The CCTP V2 instruction that burns USDC and attaches
arbitrary `hookData` to the attested message, for the destination to act on. Our leg 4.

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
account credits exactly zero.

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
signers** — the mechanism that lets wallet B transact with zero SOL.

**Devnet USDC** — `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. Not interchangeable
with the mainnet mint, and the MagicBlock API defaults to the _mainnet_ mint even on
devnet clusters.

## Anti-glossary

Words we do **not** use about this project, and why:

**"Anonymous"** — We break one on-chain link. Using the tool is public.

**"Untraceable"** — Three of four public legs are fully traceable.

**"Zero-knowledge"** — This is a TEE. Hardware isolation, not a mathematical proof. A
different and weaker guarantee, and conflating them is dishonest.

**"Mixer"** — Legally and technically loaded, and inaccurate: there is no pooling of
multiple users' funds by design, only a shared private execution environment.

**"Trustless"** — MagicBlock, Circle, and Intel are all inside the trust boundary.

See [privacy model §7](02-privacy-model.md) for what we are allowed to claim.
