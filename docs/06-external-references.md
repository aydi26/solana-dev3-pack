# External references

Where every claim in this repository comes from.

**The rule:** if a number in this repo has no entry here, treat it as a guess. Adding a
constant to [`packages/config`](../packages/config/src/addresses.ts) means adding it
here first.

Last reviewed: **2026-11-27**. Vendor documentation moves; re-check before a mainnet run.

---

## Circle CCTP

### Primary sources

| Page                                                                                                                           | What we took from it                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Transfer USDC from Solana to HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore)     | **The canonical page for step 5, BRIDGE.** The route exists and is supported. Fees endpoint, `hookData` encoder, `mintRecipient`/`destinationCaller` warning, `maxFee` worked example, `minFinalityThreshold` 1000.                                 |
| [CCTP on HyperCore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore)                                             | Two-hop architecture via `CctpForwarder` → `CoreDepositWallet`. **"The recipient address must already exist on HyperCore mainnet."** **Transfers to non-existent addresses "fail silently."** Testnet cap of $1000. One-time 1 USDC activation fee. |
| [Transfer USDC from Arbitrum to HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore) | Full `hookData` byte layout table. Testnet `CctpForwarder` address (the UNVERIFIED one). The `forward=true&hyperCoreDeposit=true` query parameters.                                                                                                 |
| [CCTP Solana programs and interfaces](https://developers.circle.com/cctp/references/solana-programs)                           | `MessageTransmitterV2` and `TokenMessengerMinterV2` program IDs, identical on mainnet and devnet. Domain IDs. `depositForBurnWithHook` parameters. Base58 ↔ hex address conversion.                                                                 |
| [`circlefin/solana-cctp-contracts`](https://github.com/circlefin/solana-cctp-contracts)                                        | Source and the `examples/v2/solana.ts` reference implementation. **Port step 5's instruction from here; do not re-derive the PDAs.**                                                                                                                |
| [`circlefin/hyperevm-circle-contracts`](https://github.com/circlefin/hyperevm-circle-contracts)                                | `CctpExtension` and forwarder contract source, for the Arbitrum fallback path.                                                                                                                                                                      |

### Extracted facts

| Fact                                  | Value                                                                   | Confidence                     |
| ------------------------------------- | ----------------------------------------------------------------------- | ------------------------------ |
| Solana CCTP domain                    | 5                                                                       | VERIFIED                       |
| HyperEVM CCTP domain                  | 19                                                                      | VERIFIED                       |
| `MessageTransmitterV2`                | `CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC`                          | VERIFIED                       |
| `TokenMessengerMinterV2`              | `CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe`                          | VERIFIED                       |
| `CctpForwarder` mainnet               | `0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757`                            | VERIFIED                       |
| `CctpForwarder` testnet               | `0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2`                            | **UNVERIFIED — OQ-3**          |
| Fast Transfer threshold               | 1000                                                                    | VERIFIED                       |
| Standard Transfer threshold           | 2000                                                                    | VERIFIED                       |
| Protocol fee, fast, Solana → HyperEVM | 1 bp (0.01%)                                                            | VERIFIED                       |
| Forward fee, Solana → HyperCore       | ~0.216109 USDC in Circle's example; **~0.236 USDC measured live**       | VERIFIED 2026-11-26 (spike 02) |
| Testnet transfer cap                  | 1000 USDC                                                               | VERIFIED                       |
| Iris production                       | `https://iris-api.circle.com`                                           | VERIFIED                       |
| Iris sandbox                          | `https://iris-api-sandbox.circle.com`                                   | VERIFIED                       |
| Fees endpoint                         | `GET /v2/burn/USDC/fees/{src}/{dst}?forward=true&hyperCoreDeposit=true` | VERIFIED                       |
| USDC mainnet mint (Solana)            | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`                          | VERIFIED                       |
| USDC devnet mint (Solana)             | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`                          | VERIFIED                       |
| Fee **response shape**                | array of entries; `minimumFee` in bps; `forwardFee` in base units       | VERIFIED 2026-11-26 (spike 02) |

### Quotes worth keeping verbatim

> `mintRecipient` and `destinationCaller` must both point to the CctpForwarder address
> on HyperEVM. Incorrect values result in permanently stuck funds.

> The recipient address must already exist on HyperCore mainnet.

> Transfers to non-existent addresses fail silently.

> New HyperCore accounts are subject to a one-time 1 USDC activation fee, managed
> entirely by the Hyperliquid protocol.

These four sentences are why this project is shaped the way it is.

### `hookData` layout

From the Arbitrum how-to, reproduced in `packages/cctp/src/hook-data.ts` and asserted
offset-by-offset in `hook-data.test.ts`:

| Field                     | Bytes | Hex offset | Value                                           |
| ------------------------- | ----: | ---------: | ----------------------------------------------- |
| `magicBytes`              |    24 |       0–47 | `"cctp-forward"` right-padded with zeros        |
| `version`                 |     4 |      48–55 | `00000000`                                      |
| `dataLength`              |     4 |      56–63 | `00000018` with a recipient, `00000000` without |
| `hyperCoreMintRecipient`  |    20 |     64–103 | the user's EVM address, lowercase               |
| `hyperCoreDestinationDex` |     4 |    104–111 | `0` perps, `ffffffff` spot                      |

---

## MagicBlock

### Primary sources

| Page                                                                                                                | What we took from it                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [Private Payments with Ephemeral SPL Tokens](https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments) | Endpoint list. Cluster names including the `-private` variants. The challenge → sign → login handshake. Fee structure. Privacy caveats. |
| [Deposit SPL Tokens](https://docs.magicblock.gg/pages/private-ephemeral-rollups-pers/api-reference/per/deposit)     | Full `POST /v1/spl/deposit` request and response schema. Base URL. **Devnet mint default.** The `gasless` flag.                         |
| [Withdraw SPL Tokens](https://docs.magicblock.gg/pages/private-ephemeral-rollups-pers/api-reference/per/withdraw)   | Full `POST /v1/spl/withdraw` schema. `escrowIndex`, `feeBalance`.                                                                       |
| [Private payments blog post](https://www.magicblock.xyz/blog/agentic-private-payments)                              | Worked `POST /v1/spl/transfer` example with `visibility: "private"` and `fromBalance`/`toBalance`.                                      |
| [Privacy on Solana with Ephemeral Rollups](https://www.magicblock.xyz/privacy)                                      | PER / Intel TDX architecture.                                                                                                           |
| [Magic Actions](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/magic-actions/implementation)                | Post-commit scheduled instructions. Relevant to a possible collapse of steps 4 and 5; unexplored.                                       |
| [`magicblock-labs/one`](https://github.com/magicblock-labs/one)                                                     | Reference implementation of a private-payments app. Read this before implementing anything in `packages/magicblock`.                    |
| [Docs index](https://docs.magicblock.gg/llms.txt)                                                                   | Machine-readable doc map — the fastest way to find a page.                                                                              |

### Extracted facts

| Fact                                                    | Value                                                                                                              | Confidence                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Base URL                                                | `https://payments.magicblock.app`                                                                                  | VERIFIED                                               |
| Clusters                                                | `mainnet`, `devnet`, `mainnet-private`, `devnet-private`                                                           | VERIFIED                                               |
| Only `-private` runs in TDX                             | yes                                                                                                                | VERIFIED                                               |
| Devnet mint default                                     | `4zMMC9…ncDU`                                                                                                      | VERIFIED                                               |
| **Mainnet mint is the default even on devnet clusters** | yes                                                                                                                | VERIFIED — the trap behind our required `mint`         |
| Privacy fee, private base→base                          | 0.1% in tokens                                                                                                     | VERIFIED                                               |
| Gasless relay fee                                       | flat 0.2 USDC/USDT                                                                                                 | VERIFIED                                               |
| Gasless minimum amount                                  | 0.5 tokens                                                                                                         | VERIFIED                                               |
| Setup charge per transfer                               | ~0.00204 SOL mainnet / ~0.00454 SOL devnet                                                                         | VERIFIED as documented, worth re-measuring in spike 01 |
| Private-balance reads need a bearer token               | yes                                                                                                                | VERIFIED                                               |
| Devnet + mainnet both in beta                           | yes                                                                                                                | VERIFIED                                               |
| Endpoints we use                                        | `/v1/spl/{deposit,transfer,withdraw,balance,private-balance,challenge,login,stealth-pool}`, `/v1/transaction/send` | VERIFIED                                               |

### Documented privacy limits

Worth quoting in full, because it is the vendor's own honest framing and it constrains
what we may claim:

> Stealth handles break sender-recipient linkability; however, amounts are visible on
> the base layer and timing may still be inferable.

That sentence is the source of [privacy model §3.2 and §3.3](02-privacy-model.md).

---

## Hyperliquid

| Page                                                                                                                       | What we took from it                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [Hyperliquid API docs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api)                                 | Info endpoint. Mainnet and testnet base URLs.                                                                       |
| [`preTransferCheck` reference](https://www.quicknode.com/docs/hyperliquid/info-endpoints/preTransferCheck)                 | Response fields: `userExists`, `isSanctioned`, `fee`, `userHasSentTx`. **The basis of PREFLIGHT.**                  |
| [Withdraw USDC from HyperCore to Solana](https://developers.circle.com/cctp/howtos/withdraw-usdc-from-hypercore-to-solana) | The reverse direction, for reference. Confirms HyperCore→Solana withdrawals are **not** supported by the forwarder. |

| Fact                                    | Value                                      | Confidence |
| --------------------------------------- | ------------------------------------------ | ---------- |
| Info API mainnet                        | `https://api.hyperliquid.xyz/info`         | VERIFIED   |
| Info API testnet                        | `https://api.hyperliquid-testnet.xyz/info` | VERIFIED   |
| `preTransferCheck` returns `userExists` | yes                                        | VERIFIED   |
| Activation fee                          | 1 USDC, one-time, new accounts             | VERIFIED   |
| `destinationDex` perps / spot           | `0` / `4294967295`                         | VERIFIED   |

---

## Orchestrator TEE

Sources behind [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md). **This section is
thinner than the others, and that is a finding, not a style choice** — none of these
constants are in `packages/config` yet, so by this repository's own rule they are not
yet usable in code.

| Source                                                                                                | What we took from it                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`solana-foundation/confidential-compute`](https://github.com/solana-foundation/confidential-compute) | On-chain attestation of an enclave measurement. Mode A vs Mode B, ~355 CU to verify, TDX / SEV-SNP / Nitro / GCP backends. Devnet only.                               |
| `@phala/dstack-sdk` (npm, pinned in `apps/orchestrator/package.json`)                                 | TDX quote retrieval and per-app key derivation. The API surface `apps/orchestrator/src/tee.ts` is written against.                                                    |
| `eciesjs` (npm)                                                                                       | ECIES over secp256k1 for the encrypted INTENT.                                                                                                                        |
| Marlin Oyster documentation                                                                           | The statement that changing any part of the enclave changes the image ID and breaks key derivation. The basis of **OQ-7** and of the never-derive-the-relay-key rule. |

| Fact                                         | Value                                                                           | Confidence                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Confidential-compute verifier, Solana devnet | `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`                                   | **UNVERIFIED** — quoted in ADR-0009 and the root README, not in `packages/config`, not confirmed against chain |
| Attestation Mode A verify cost               | ~355 CU                                                                         | **UNVERIFIED** — vendor figure, not measured                                                                   |
| dstack simulator endpoint                    | `127.0.0.1:8090`                                                                | VERIFIED in `apps/orchestrator/docker-compose.yml`                                                             |
| Derivation paths                             | `lethe/orchestrator/{fresh-wallet/<flowId>, intent-encryption, flow-id-secret}` | VERIFIED in `apps/orchestrator/src/tee.ts`                                                                     |
| Marlin deployments are metered and expire    | yes                                                                             | VERIFIED as documented — the reason Marlin lost                                                                |

**Before anything in this section is used on a network:** find the authoritative vendor
page, record it above, then add the constant to `packages/config` with a `@source`. The
verifier address in particular is currently a number with no entry in the config
package — which, per the rule at the top of this file, makes it a guess.

## Solana platform and devnet faucets

Behind `packages/config`'s SPL token constants and `apps/orchestrator`'s devnet
faucet.

### Primary sources

| Page                                                                                                               | What we took from it                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| [SPL Token](https://spl.solana.com/token)                                                                          | Token program ID, the `Account` layout and its 165-byte size, the `TokenInstruction` enum including `TransferChecked`.              |
| [`solana-program/associated-token-account`](https://github.com/solana-program/associated-token-account)            | ATA program ID, the `(owner, token program, mint)` seed order, and the `CreateIdempotent` discriminator.                            |
| [Solana fees](https://solana.com/docs/core/fees)                                                                   | 5 000 lamports base fee per signature.                                                                                              |
| [Solana accounts and rent](https://solana.com/docs/core/accounts)                                                  | Rent-exemption formula, from which the 2 039 280 lamport minimum for a 165-byte token account follows.                              |
| [Faucets: how to get devnet SOL](https://solana.com/developers/guides/getstarted/solana-token-airdrop-and-faucets) | **"RPC Providers can opt in to distributing devnet SOL via their devnet Validators"** — Helius, QuickNode, Triton. Rate-limit note. |
| [faucet.solana.com](https://faucet.solana.com)                                                                     | Web faucet. "Maximum of 2 requests every 8 hours"; a GitHub sign-in unlocks a higher limit.                                         |
| [faucet.circle.com](https://faucet.circle.com)                                                                     | **The only source of devnet USDC.** Amount and cooldown. Points to Circle's Discord for higher limits.                              |

### Extracted facts

| Fact                                    | Value                                                      | Confidence                                      |
| --------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------- |
| SPL Token program                       | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`              | VERIFIED                                        |
| Associated Token Account program        | `ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL`             | VERIFIED                                        |
| `TransferChecked` discriminator         | 12, data `[12, amount u64 LE, decimals u8]`                | VERIFIED                                        |
| ATA `CreateIdempotent` discriminator    | 1, data `[1]`                                              | VERIFIED                                        |
| SPL token account size                  | 165 bytes                                                  | VERIFIED                                        |
| Rent-exempt minimum for a token account | 2 039 280 lamports (0.00203928 SOL)                        | VERIFIED at the current rent rate               |
| Base fee per signature                  | 5 000 lamports                                             | VERIFIED                                        |
| Circle testnet faucet amount            | **20 USDC per request**                                    | VERIFIED 2026-11-27                             |
| Circle testnet faucet cooldown          | **one request every 2 hours, per address, per blockchain** | VERIFIED 2026-11-27                             |
| Public devnet RPC serves airdrops       | **no** — HTTP 410; providers opt in individually           | VERIFIED 2026-11-27 by direct call              |
| Providers that can serve devnet SOL     | Helius, QuickNode, Triton                                  | VERIFIED as documented; not tested per-provider |
| faucet.solana.com rate limit            | 2 requests per 8 hours, higher with a GitHub sign-in       | VERIFIED 2026-11-27                             |

### Quotes worth keeping verbatim

> Developers can request 20 USDC on testnet every 2 hours, per address, and per
> blockchain.

> RPC Providers can opt in to distributing devnet SOL via their devnet
> Validators.

And the response the public devnet endpoint actually returns, observed
2026-11-27 by calling `requestAirdrop` against `https://api.devnet.solana.com`:

```json
{
  "code": 410,
  "message": "The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com"
}
```

The first quote is why the faucet treasury is seeded by hand and why 25 USDC per
claim costs 1.25 faucet requests. The other two are why the faucet's SOL leg is
best-effort rather than required: on `api.devnet.solana.com` it does not work at
all, which is what `LETHE_FAUCET_SOL_FALLBACK` exists to answer.

---

## Hackathon

| Fact              | Value                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------- |
| Event             | [Dev3pack Global Hackathon](https://hack.dev3pack.xyz/) — Solana University Hackathon |
| Preparation phase | 2–27 November 2026                                                                    |
| **Main event**    | **27–29 November 2026**                                                               |
| Accelerator phase | from 7 December 2026                                                                  |
| Target track      | Best App Overall on Solana — $10,000+                                                 |
| Other tracks      | Best Mobile App on Solana Mobile (Seeker phones); local tracks                        |
| Format            | Hybrid, 40+ build stations worldwide                                                  |
| Sponsors          | Solana, Solana Mobile, Firecrawl, ElevenLabs, Supabase                                |
| AI-generated code | Allowed                                                                               |

---

## Reading order for a new contributor

1. [Circle: Solana → HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore) — the canonical page for step 5.
2. [Circle: CCTP on HyperCore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore) — the constraints that shape the product.
3. [MagicBlock: private payments](https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments) — steps 1, 3 and 4.
4. [`magicblock-labs/one`](https://github.com/magicblock-labs/one) — what a working private-payments app looks like.
5. [`circlefin/solana-cctp-contracts/examples/v2/solana.ts`](https://github.com/circlefin/solana-cctp-contracts) — the code to port for step 5.
6. [`solana-foundation/confidential-compute`](https://github.com/solana-foundation/confidential-compute)
   — the on-chain attestation primitive ADR-0009 consumes.

Then [open questions](03-open-questions.md), to see what the documentation does _not_
tell us.
