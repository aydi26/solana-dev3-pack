# ADR-0009 · Run the orchestrator in a TDX confidential VM, attested on Solana

**Status:** Accepted
**Date:** 2026-11-26

> Closes the gap [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) opened and
> [the privacy model](../02-privacy-model.md) names as the weakest link.

## Context

ADR-0008 made the orchestrator the component that receives the destination in the clear at
step 2 and holds the fresh wallet's key through step 7. It therefore knows exactly what the
chain does not: which depositor corresponds to which Hyperliquid account.

The design this project derives from did not have that problem. Its orchestrator was a
Docker container running inside an Intel SGX enclave, so **even its own operator could not
read the mapping.** Ours is a plain Node process on a server we control, and the mitigations
are policy — don't log it, no telemetry — rather than cryptography.

That earlier implementation had three structural properties worth naming, because they are
the yardstick for every option below:

|        | Property                                                                | How it was achieved                                             |
| ------ | ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| **P1** | The orchestrator is a container in a hardware enclave                   | SGX/SCONE wrapping of a Docker image                            |
| **P2** | Its long-lived operator key exists only inside the enclave              | the key was an _app-developer secret_, readable only in-enclave |
| **P3** | The user's destination is confidential **in transit**, not just at rest | per-request secret, encrypted to the enclave by the client      |

P3 is the one that is easy to miss and the one that matters most. If the destination
arrives in plaintext at a load balancer, putting the application in an enclave achieves
nothing.

## Decision

**Phala Cloud (dstack) for the enclave, plus the Solana Foundation's confidential-compute
verifier for the on-chain proof.**

### The evaluation

|                                        | Fidelity (P1/P2/P3)                                                                                                                                                                                           | Fits the project                                                                                                                                                           | Verdict                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **Phala Cloud / dstack**               | **P1** containers as-is on Intel TDX. **P2** app secrets + per-app key derivation. **P3** **per-app TLS certificates**, so HTTPS terminates _inside_ the CVM.                                                 | Free tier. 2–5 min deploys that do not expire. Open-source runtime (Phala + Flashbots). `dstack-cloud` also targets GCP CVM and AWS Nitro, so the host is swappable later. | **Chosen**                         |
| Marlin Oyster                          | **P1** ✓ AWS Nitro / TDX. **P2** ✓ Nautilus KMS derives **both `secp256k1` and `ed25519`** on `127.0.0.1:1100` — our exact two curves, in one place, better than anything else found. **P3** not established. | **Deployments are metered in minutes and expire.** A service that vanishes mid-presentation is a catastrophic demo risk.                                                   | Close second                       |
| Oasis ROFL                             | **P1** ✓. **P2** ✓ mature built-in KMS, built for "an agent holds a key and signs". **P3** ✓ via Sapphire confidential calls.                                                                                 | App management is tied to Oasis Sapphire: another chain, wallet, and faucet on the critical path of a **Solana** hackathon entry.                                          | Rejected                           |
| Raw AWS Nitro / GCP Confidential Space | **P1** ✓. **P2/P3** you build sealing, KMS and attestation yourself.                                                                                                                                          | No crypto vendor in the chain, and the Solana verifier supports both. But it is days of plumbing, not hours.                                                               | Right answer _after_ the hackathon |
| MagicBlock PER                         | **P1** partially — but PERs execute delegated Solana _programs_, not key-holding services.                                                                                                                    | Nothing in a PER can produce the secp256k1 EIP-712 signature step 7 needs. PDAs replace keys on Solana; there is no PDA equivalent for signing a Hyperliquid message.      | Not applicable                     |
| Do nothing                             | None                                                                                                                                                                                                          | Zero work, and already documented honestly.                                                                                                                                | Rejected — see below               |

**Why Phala wins on fidelity:** its three headline features map one-to-one onto P1/P2/P3.
Containers-as-is ↔ the iApp model. App secrets ↔ app-developer secrets. **Per-app TLS ↔
per-request encrypted input.** That last equivalence is the one that makes the INTENT
genuinely confidential rather than theatre, and it is why "just use TLS to a server in an
enclave" is sufficient here without inventing a bespoke client-side encryption scheme.

**Why Marlin loses despite a better KMS:** expiring deployments. Everything else about it
is arguably a better fit — it is the only option whose key service covers both of our
curves natively, and it already has a Solana integration. But a demo is a single
irreplaceable event, and `--duration-in-minutes` is a failure mode you cannot fix from the
stage. Revisit for production, where a long-lived paid deployment is normal.

**Why "do nothing" loses:** the honest pitch without this is _"trust our server not to
log the mapping."_ For a privacy product in front of judges that is the weakest possible
answer, and closing it turns out to cost about a day. The gap is also the one thing
ADR-0008 gave up relative to the design it set out to be faithful to — leaving it open
would make the fidelity claim hollow.

### Which key goes where — this part can lose funds

TEE key-derivation binds keys to the enclave **measurement**. Marlin's docs say it
outright: change any part of the enclave and the image ID changes, breaking derivation.
Phala's per-app derivation works the same way by design.

For most workloads that is the desired behaviour. For us it is a hazard, because the relay
is a **pre-activated, funded HyperCore account**. Derive its key from the measurement and
every code change orphans the relay _and the USDC in it_ — you push a one-line fix and
lose an account that cost 1 USDC and a day of lead time.

| Key                             | Needs                                                | Source                 | Why                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh Solana keypair (per flow) | nothing persisted                                    | **derived in-enclave** | Ephemeral by design. Derivation is ideal, and a new measurement simply yields new keys for new flows.                                              |
| Relay EVM key                   | must survive redeploys **and** stay out of our hands | **sealed app secret**  | A sealed secret is encrypted _to the enclave_ and supplied at deploy time. It survives redeploys by construction, and is still unreadable outside. |

The sealed secret resolves what looks like a dilemma. Derivation gives
confidentiality but not persistence; a key in an env var gives persistence but not
confidentiality. **A sealed secret gives both**, which is exactly why the earlier
implementation used an app-developer secret for its long-lived key rather than deriving
one.

Consequence for liveness: a new enclave deployment can be handed the same sealed relay
secret, so a crash or a redeploy is recoverable without draining the relay first. That
materially improves **OQ-6** rather than worsening it.

### The on-chain proof

[`solana-foundation/confidential-compute`](https://github.com/solana-foundation/confidential-compute)
binds an Ed25519 workload key to an enclave measurement and verifies the attestation
**on-chain**, so a program can require that a transaction was signed from inside specific
measured code. Backends include Intel TDX, AMD SEV-SNP, AWS Nitro and GCP Confidential
Space — covering our host and every fallback.

**Mode A** (attest once per deployment, then sign with the cached key, ~355 CU to verify)
is the right shape; Mode B's per-transaction attestation is overkill for us. Devnet
verifier: `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`.

This turns "trust us" into "check the measurement", and it does so with a **Solana
Foundation primitive** — which is also the honest answer to the weakness
[ADR-0005](0005-typescript-monorepo.md) admits, that a Solana hackathon entry writes no
Rust. We would not write a program; we would consume theirs.

**It is explicitly not production-ready**: no external audit, devnet only, specifications
may change, and the repository says "do not use this software in its current form." That
is acceptable for a devnet demo and must be stated. **It must never be presented as
securing a mainnet run.**

## Amendment — P3 is better served by ECIES than by TLS

**Supersedes the original requirement 1 below.**

The first version of this ADR satisfied P3 by terminating TLS inside the CVM. That works,
but the platform still sits in the transport path, and it makes the guarantee depend on
deployment topology — one load balancer added later and the destination is in plaintext
outside the enclave, with nothing in the code to notice.

The stronger construction, and the one we implement:

1. The enclave derives a **secp256k1 encryption key** at
   `lethe/orchestrator/intent-encryption`. It exists nowhere else.
2. It publishes the compressed public key from the intent endpoint.
3. The client **ECIES-encrypts the destination** to that key before sending it.

The ciphertext can now cross any number of untrusted hops. Not a proxy, not Phala, not us.
It is also closer to the original design, whose per-request secrets were encrypted _to the
enclave_ by the client rather than merely tunnelled to it.

TLS inside the CVM remains good practice. It is no longer what the privacy rests on.

Implemented in [`apps/orchestrator/src/tee.ts`](../../apps/orchestrator/src/tee.ts).

### Three modes, one code path

`mock` (no hardware, deterministic keys from a seed — unit tests),
`simulator` (the dstack simulator on `:8090` — real SDK calls, fake hardware, **where you
develop**), `dstack` (real Intel TDX — production).

`isHardwareBacked` is true only in `dstack`. **Gate anything touching real funds on it,
and surface it in the UI.** A privacy product that is silently not private is the worst
failure mode available to us, and two of these three modes provide no privacy at all.

### Per-flow derivation removes a persistence problem

The fresh wallet is derived at `lethe/orchestrator/fresh-wallet/<flowId>`, making it
deterministic in `(measurement, flowId)`. Two consequences, one good and one sharp:

**Good, and it improves OQ-6:** the fresh wallet's key **never needs to be persisted**. A
crash and restart re-derives the identical keypair, so resuming a half-finished flow needs
only the flow id and the destination — not a secret on disk, and not a backup file the user
could lose.

**Sharp:** a code change changes the measurement, which changes _every_ per-flow key.
**Do not redeploy while flows are in flight.** Drain first. The relay key is unaffected
because it is a sealed secret, not a derived one — which is the whole reason for that
distinction.

Derivation paths are namespaced per purpose, so compromising one key yields nothing about
the others and adding a fourth later perturbs none of the first three. **The path strings
are part of the enclave's identity — changing one changes the key it produces.**

## Non-negotiable requirements

1. ~~**TLS must terminate inside the CVM.**~~ Superseded by the amendment above: the
   destination is ECIES-encrypted to an enclave-derived key, so transport security is no
   longer load-bearing. Terminate TLS inside the CVM anyway; just do not rely on it.
2. **Keep key loading behind one interface.** Today env vars, tomorrow derived + sealed.
   One function means the migration is an afternoon; scattered loading means a rewrite.
3. **Publish the measurement with reproducible build instructions.** Attestation proves
   _which_ code runs, not that the code is _good_. Without a published, reproducible
   build, a verified measurement proves nothing a reader can act on.
4. **Never derive the relay key.** See the table above.
5. **Nothing in the enclave may log the mapping.** The enclave protects against the host,
   not against our own `console.log` writing to a collected stream.

## Sequencing — additive, not a rewrite

> **Progress note, 2026-11-27.** Step 1 below has landed: the orchestrator exists, drives
> steps 2 and 4–7, and loads every key through one interface
> (`apps/orchestrator/src/keys.ts`), so requirement 2 holds. Steps 2–4 have **not**
> happened — nothing has been deployed to a CVM, `isHardwareBacked` is false everywhere
> it runs today, and the engine refuses a mainnet burn unless
> `keys.provenance.freshWallet === "tee-derived"`. The paragraph below describes the
> situation at the time of the decision and is kept as written.

The orchestrator does not exist yet, which is the advantage. Build it TEE-ready and the
migration is nearly free.

|   # | Step                                                                                    | When         | Drop if short on time?          |
| --: | --------------------------------------------------------------------------------------- | ------------ | ------------------------------- |
|   1 | Orchestrator as a plain container, keys from env vars, key loading behind one interface | days 1–2     | No — it is the product          |
|   2 | Deploy that same container to Phala Cloud                                               | day 2, ~1h   | No — it is the privacy property |
|   3 | Fresh keypair → in-enclave derivation; relay key → sealed secret                        | day 2–3, ~2h | No                              |
|   4 | Solana attestation (Mode A) + published measurement                                     | day 3        | **Yes**                         |

**Steps 1–3 deliver the privacy. Step 4 delivers the pitch.** Do not let step 4 block
them, and do not start step 4 before the demo has succeeded end to end at least once.

## Consequences

**What it buys.** The mapping becomes hardware-protected rather than policy-protected; we
stop being able to read it, so we stop needing to be trusted not to. With step 4 the claim
becomes checkable by a sceptic instead of asserted by us. And it restores the one property
ADR-0008 gave up relative to the design it set out to follow.

**What it costs.**

- **A vendor in the trust chain.** Phala operates the host. TEEs protect against a curious
  host, not against one that refuses to run you. Mitigated structurally: dstack also
  targets GCP CVM and AWS Nitro, so the host is swappable without changing the container.
- **TEE privacy is hardware privacy.** TDX and SGX have published side-channel research.
  "Inside an enclave" means inside a boundary a well-resourced attacker has sometimes
  crossed. The caveat in [the privacy model](../02-privacy-model.md) applies here and must
  not be dropped.
- **Metadata still leaks.** The host sees that the enclave called Hyperliquid's API, and
  when. TLS hides the body; timing and size may not.
- **Attestation is only as good as the published build.** See requirement 3.

None of these is a reason to skip it. All of them belong in the privacy model, and they
bound what we are allowed to say — which is now considerably more than before, and still
not "anonymous".
