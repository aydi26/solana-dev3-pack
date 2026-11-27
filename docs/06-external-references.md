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
| [`circlefin/solana-cctp-contracts`](https://github.com/circlefin/solana-cctp-contracts)                                        | Source and the `examples/v2/solana.ts` reference implementation. Step 5's instruction, its 18-account layout and the Borsh payload were **ported from here, not re-derived** — keep it that way.                                                    |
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

| Page                                                                                                                                        | What we took from it                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [Hyperliquid API docs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api)                                                  | Info endpoint. Mainnet and testnet base URLs.                                                                                               |
| [`preTransferCheck` reference](https://www.quicknode.com/docs/hyperliquid/info-endpoints/preTransferCheck)                                  | Response fields: `userExists`, `isSanctioned`, `fee`, `userHasSentTx`. **The basis of PREFLIGHT.**                                         |
| [Withdraw USDC from HyperCore to Solana](https://developers.circle.com/cctp/howtos/withdraw-usdc-from-hypercore-to-solana)                  | The reverse direction, for reference. Confirms HyperCore→Solana withdrawals are **not** supported by the forwarder.                        |
| [Exchange endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint)                                   | `usdSend` as a user-signed action: EIP-712 typed data POSTed to `/exchange`. Step 7.                                                       |
| [`hyperliquid-python-sdk` `signing.py`](https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py) | `USD_SEND_SIGN_TYPES` field order, and the published `test_sign_usd_transfer_action` vector our digest reproduces.                         |
| [Bridge2](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/bridge2)                                                       | Hyperliquid's own legacy USDC bridge. Its **5 USDC minimum deposit**, and the fact that the legacy bridge is deprecated in favour of CCTP. |

| Fact                                    | Value                                      | Confidence                                  |
| --------------------------------------- | ------------------------------------------ | ------------------------------------------- |
| Info API mainnet                        | `https://api.hyperliquid.xyz/info`         | VERIFIED                                    |
| Info API testnet                        | `https://api.hyperliquid-testnet.xyz/info` | VERIFIED                                    |
| `preTransferCheck` returns `userExists` | yes                                        | VERIFIED                                    |
| Activation fee                          | 1 USDC, one-time, new accounts             | VERIFIED                                    |
| `destinationDex` perps / spot           | `0` / `4294967295`                         | VERIFIED                                    |
| **Bridge2 minimum deposit**             | **5 USDC; below it the deposit is lost**   | VERIFIED as documented 2026-11-27, verbatim |
| **Legacy Bridge2 is deprecated**        | CCTP is the sanctioned deposit rail        | VERIFIED as documented 2026-11-27           |
| `usdSend` signature, server-recovered   | testnet `/exchange` named our own signer   | VERIFIED by probe (**OQ-5**)                |
| HyperEVM testnet RPC reachable          | `rpc.hyperliquid-testnet.xyz/evm`          | **NO — HTTP 000 on 2026-11-27**             |

**On Bridge2.** It is **not a route this project uses** — step 5 goes through CCTP, and
Hyperliquid's legacy bridge is deprecated in favour of it. Two reasons it is recorded
anyway. First, it is the hardest floor in the ecosystem and therefore bounds any mainnet
path:

> The minimum deposit amount is 5 USDC. If you send an amount less than this, it will not
> be credited and be lost forever.

That is why "test it with 1 USDC first" is the wrong instinct anywhere near a Hyperliquid
*bridge* deposit, and it is quoted in [funding and credentials](09-funding.md). Second,
having one rail and no fallback matters most on **mainnet**: if Circle stalls or refuses,
the flow waits — it does not reroute. The consequences for the privacy model, and for
what to say when asked, are in [privacy model §2](02-privacy-model.md), "Circle is not
swappable".

**On the unreachable RPC.** The row above is evidence of an _absence_ and it is here
deliberately: **OQ-3** needs a HyperEVM testnet JSON-RPC and this endpoint returned no
response at all (no status line — a connection or DNS failure, not a node error). Anyone
picking up OQ-3 should start by finding a different endpoint rather than retrying this
one, and add whatever works to this table.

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

| Page                                                                                                               | What we took from it                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [SPL Token](https://spl.solana.com/token)                                                                          | Token program ID, the `Account` layout and its 165-byte size, the `TokenInstruction` enum including `TransferChecked`.                                                            |
| [`solana-program/associated-token-account`](https://github.com/solana-program/associated-token-account)            | ATA program ID, the `(owner, token program, mint)` seed order, and the `CreateIdempotent` discriminator.                                                                          |
| [Solana fees](https://solana.com/docs/core/fees)                                                                   | 5 000 lamports base fee per signature.                                                                                                                                            |
| [Solana accounts and rent](https://solana.com/docs/core/accounts)                                                  | Rent-exemption formula, from which the 2 039 280 lamport minimum for a 165-byte token account follows.                                                                            |
| [Faucets: how to get devnet SOL](https://solana.com/developers/guides/getstarted/solana-token-airdrop-and-faucets) | **"RPC Providers can opt in to distributing devnet SOL via their devnet Validators"** — Helius, QuickNode, Triton. Rate-limit note.                                               |
| [faucet.solana.com](https://faucet.solana.com)                                                                     | Web faucet. "Maximum of 2 requests every 8 hours"; a GitHub sign-in unlocks a higher limit.                                                                                       |
| [faucet.circle.com](https://faucet.circle.com)                                                                     | The **web** source of devnet USDC. Amount and cooldown; dispenses no native SOL. Points to Circle's Discord for higher limits. The authenticated API is a separate section below. |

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

The first quote is why the faucet treasury needs seeding at all, and why at
10 USDC per claim one faucet request buys two claims. The other two are why the
faucet's SOL leg is best-effort rather than required: on `api.devnet.solana.com`
it does not work at all, which is what `LETHE_FAUCET_SOL_FALLBACK` exists to
answer.

---

## Circle's testnet faucet API

Behind `packages/config`'s `CIRCLE_FAUCET` and `FAUCET_TOPUP`, and
`apps/orchestrator/src/faucet-topup.ts`.

**Read the confidence column carefully.** The wire contract is solidly
documented. The _amounts_ and the _rate limit_ are not: Circle published them
once, on a page they have since deleted, and the live documentation now states
neither. Every number in this section that is not part of the request or
response schema is therefore VERIFIED-as-published-2026-03 and
**UNVERIFIED-as-current**.

### Primary sources

| Page                                                                                                                                                                     | What we took from it                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Request testnet tokens](https://developers.circle.com/api-reference/wallets/programmable-wallets/request-testnet-tokens)                                                | **The canonical page for the top-up bot.** `POST /v1/faucet/drips`, the `FaucetRequest` body, the `TestnetBlockchain` enum, 204 on success, 400 `{ code, message }`, and the mainnet-upgrade sentence. |
| [`configurations_1.yaml`](https://developers.circle.com/openapi/configurations_1.yaml)                                                                                   | The machine-readable spec the page renders. `bearerFormat: PREFIX:ID:SECRET`; `X-Request-Id` defined as both a request parameter and a response header; **no 429 declared** on this operation.         |
| [Idempotent requests](https://developers.circle.com/api-reference/idempotent-requests)                                                                                   | Idempotency is a body field (`idempotencyKey`), not a header — and `FaucetRequest` has no such field. `X-Request-Id` is tracing, not idempotency.                                                      |
| [Wallets rate limits](https://developers.circle.com/api-reference/wallets/rate-limits)                                                                                   | The generic "GET: 20 requests per second, POST: 5 requests per second" and HTTP 429. The faucet is **not** named there and is not under `/v1/w3s/`.                                                    |
| [API errors](https://developers.circle.com/api-reference/errors)                                                                                                         | The three general error codes. Code 3 / HTTP 403 is "The API key does not have access to the requested endpoint".                                                                                      |
| Developer Console Faucet — **deleted**, last snapshot [2026-03-11](http://web.archive.org/web/20260311002456/https://developers.circle.com/w3s/developer-console-faucet) | The only place Circle ever published the API faucet's **amounts** and **request limit**, and the only page tying `/v1/faucet/drips` to the Console faucet.                                             |
| Testnet vs. Mainnet — **deleted**, last snapshot [2025-12-08](http://web.archive.org/web/20251208102955/https://developers.circle.com/w3s/sandbox-vs-production)         | What "upgrading to mainnet" actually involves: UPGRADE TO PROD, individual or business, payment details, "within minutes".                                                                             |
| [Circle Wallets pricing](https://www.circle.com/wallets)                                                                                                                 | "Free to launch, pay-as-you-go"; 0–1000 monthly active wallets free. Why the upgrade costs nothing in practice.                                                                                        |

### Extracted facts

| Fact                                        | Value                                                                                             | Confidence                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Endpoint                                    | `POST https://api.circle.com/v1/faucet/drips`                                                     | VERIFIED 2026-11-27                                           |
| Auth                                        | `Authorization: Bearer <PREFIX:ID:SECRET>`                                                        | VERIFIED 2026-11-27                                           |
| Required body fields                        | `address`, `blockchain`                                                                           | VERIFIED 2026-11-27                                           |
| Optional body fields                        | `native`, `usdc`, `eurc` — all boolean, all default `false`                                       | VERIFIED 2026-11-27                                           |
| `blockchain` for Solana devnet              | `SOL-DEVNET` (1 of 11 enum values)                                                                | VERIFIED 2026-11-27                                           |
| Success                                     | **204 No Content**, empty body                                                                    | VERIFIED 2026-11-27                                           |
| Documented failure                          | **400** `{ "code": <int>, "message": "<string>" }`                                                | VERIFIED 2026-11-27                                           |
| `X-Request-Id`                              | **both** a request header (must be a UUID to appear in logs) and a response header on 204 and 400 | VERIFIED 2026-11-27                                           |
| 429 declared for this operation             | **no**                                                                                            | VERIFIED 2026-11-27 (negative)                                |
| `Retry-After` anywhere in Circle's docs     | **zero occurrences** across the whole published corpus                                            | VERIFIED 2026-11-27 (negative)                                |
| Prerequisite                                | **"Calling the /v1/faucet/drips API requires upgrading to mainnet."**                             | VERIFIED 2026-11-27, verbatim                                 |
| Status a non-upgraded account actually gets | **403**, with any key or none — not the documented 400                                            | UNVERIFIED by us; reported by a third party                   |
| USDC per drip                               | 20 USDC                                                                                           | VERIFIED as published 2026-03; **UNVERIFIED as current**      |
| Native SOL per drip                         | 0.01 SOL                                                                                          | VERIFIED as published 2026-03; **UNVERIFIED as current**      |
| Request limit                               | **ten requests per developer account or team every 24 hours**                                     | VERIFIED as published 2026-03; **UNVERIFIED as current**      |
| EURC on `SOL-DEVNET`                        | the API exposes a `eurc` flag; the Console faucet never listed EURC                               | an inconsistency in Circle's own docs; we do not use it       |
| Web faucet dispenses native SOL             | **no** — its Solana entry lists USDC and EURC only                                                | VERIFIED 2026-11-27                                           |
| Mainnet upgrade: entity required            | **no** — "as an individual or a business"                                                         | VERIFIED as published 2025-12                                 |
| Mainnet upgrade: review period              | **none** — "access to Circle's Production environment within minutes"                             | VERIFIED as published 2025-12                                 |
| Mainnet upgrade: payment details            | **yes** — a "Pricing and payment" screen is part of the flow                                      | VERIFIED as published 2025-12                                 |
| Mainnet upgrade: cost                       | free below 1000 monthly active wallets                                                            | VERIFIED from Circle's pricing page                           |
| "5–10 claims per day per key"               | **hearsay** — no first-party or identifiable third-party source                                   | REJECTED; plausibly a garbled echo of the real 10/day/account |

### Quotes worth keeping verbatim

> Calling the /v1/faucet/drips API requires upgrading to mainnet.

> Developer-provided header parameter or Circle-generated universally unique
> identifier (UUID v4). Useful for identifying a specific request when
> communicating with Circle Support.

> Must be a UUID to appear in logs. Non-UUID values are accepted by the API but
> are ignored by logging and tracing systems.

And, from the deleted Console-faucet page, the only published request limit:

> Ten requests per developer account or team every 24 hours.

And, from the deleted upgrade page, what the prerequisite actually costs:

> Within your Circle Developer Account, click UPGRADE TO PROD. You'll be
> directed to select whether you want to upgrade as an individual or a business.
> […] Once your information is submitted, you'll receive access to Circle's
> Production environment within minutes!

The first quote is the gate: without the account upgrade, no key works and the
bot reports and stops. The next three are why the bot sends its own UUIDv4
`X-Request-Id` rather than only reading one back — an id Circle cannot look up is
worse than useless when you need support. The fifth is where
`FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS` (`86 400 / 10 = 8 640`) comes from. The
last is why the upgrade is worth mentioning as "mildly annoying" rather than
"blocking".

### What is deliberately NOT here

**Nothing about `faucet.circle.com`'s captcha.** It is an anti-abuse control on
a shared free resource. There is no entry here for how it works, what solves it,
or what its HTML looks like, because nothing in this repository is allowed to
care — see `apps/orchestrator/src/faucet-topup.ts`. When the authenticated API is
unavailable, the bot reports and stops.

---

## Reclaiming devnet USDC

Behind `packages/config`'s `SYSTEM_ACCOUNT_RENT_LAMPORTS` and
`SPL_TOKEN_IX.CLOSE_ACCOUNT`, and `apps/orchestrator/src/faucet-reclaim.ts`.

### Primary sources

| Page                                                                                                                 | What we took from it                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [`solana-program/token`](https://github.com/solana-program/token)                                                    | The `TokenInstruction` enum: `CloseAccount` is discriminator **9**, and the program refuses it unless the balance is zero. |
| [Solana accounts and rent](https://solana.com/docs/core/accounts)                                                    | The rent-exemption formula, from which 890 880 lamports for a 0-byte account follows.                                      |
| [`Connection.getMinimumBalanceForRentExemption`](https://solana.com/docs/rpc/http/getminimumbalanceforrentexemption) | The RPC the sweep actually asks, rather than trusting the constant.                                                        |

### Extracted facts

| Fact                                   | Value                              | Confidence                                     |
| -------------------------------------- | ---------------------------------- | ---------------------------------------------- |
| `CloseAccount` discriminator           | 9, data `[9]`                      | VERIFIED                                       |
| `CloseAccount` requires a zero balance | yes, enforced by the program       | VERIFIED                                       |
| Rent-exempt minimum, 0-byte account    | 890 880 lamports (0.00089088 SOL)  | VERIFIED at the current rent rate              |
| Devnet USDC consumed by steps 1–4      | **none** — it is moved, not burned | VERIFIED by reading the pipeline; step 5 burns |

The last row is the one that matters, and it is the whole reason
`pnpm faucet:reclaim` exists: only `depositForBurnWithHook` at step 5 destroys
devnet USDC. Every test run that stops before it leaves its USDC recoverable in a
wallet whose keypair is already on disk.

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
