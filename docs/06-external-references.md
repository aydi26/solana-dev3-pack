# External references

Where every claim in this repository comes from.

**The rule:** if a number in this repo has no entry here, treat it as a guess. Adding a
constant to [`packages/config`](../packages/config/src/addresses.ts) means adding it
here first.

Last reviewed: **2026-11-26**. Vendor documentation moves; re-check before a mainnet run.

---

## Circle CCTP

### Primary sources

| Page                                                                                                                           | What we took from it                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Transfer USDC from Solana to HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore)     | **The canonical page for leg 4.** The route exists and is supported. Fees endpoint, `hookData` encoder, `mintRecipient`/`destinationCaller` warning, `maxFee` worked example, `minFinalityThreshold` 1000.                                          |
| [CCTP on HyperCore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore)                                             | Two-hop architecture via `CctpForwarder` → `CoreDepositWallet`. **"The recipient address must already exist on HyperCore mainnet."** **Transfers to non-existent addresses "fail silently."** Testnet cap of $1000. One-time 1 USDC activation fee. |
| [Transfer USDC from Arbitrum to HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore) | Full `hookData` byte layout table. Testnet `CctpForwarder` address (the UNVERIFIED one). The `forward=true&hyperCoreDeposit=true` query parameters.                                                                                                 |
| [CCTP Solana programs and interfaces](https://developers.circle.com/cctp/references/solana-programs)                           | `MessageTransmitterV2` and `TokenMessengerMinterV2` program IDs, identical on mainnet and devnet. Domain IDs. `depositForBurnWithHook` parameters. Base58 ↔ hex address conversion.                                                                 |
| [`circlefin/solana-cctp-contracts`](https://github.com/circlefin/solana-cctp-contracts)                                        | Source and the `examples/v2/solana.ts` reference implementation. **Port leg 4's instruction from here; do not re-derive the PDAs.**                                                                                                                 |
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
| Forward fee, Solana → HyperCore       | ~0.216109 USDC in Circle's example, dynamic                             | VERIFIED as an example         |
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
| [Magic Actions](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/magic-actions/implementation)                | Post-commit scheduled instructions. Relevant to a possible collapse of legs 3 and 4; unexplored.                                        |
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

1. [Circle: Solana → HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore) — the canonical page for leg 4.
2. [Circle: CCTP on HyperCore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore) — the constraints that shape the product.
3. [MagicBlock: private payments](https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments) — legs 1–3.
4. [`magicblock-labs/one`](https://github.com/magicblock-labs/one) — what a working private-payments app looks like.
5. [`circlefin/solana-cctp-contracts/examples/v2/solana.ts`](https://github.com/circlefin/solana-cctp-contracts) — the code to port for leg 4.

Then [open questions](03-open-questions.md), to see what the documentation does _not_
tell us.
