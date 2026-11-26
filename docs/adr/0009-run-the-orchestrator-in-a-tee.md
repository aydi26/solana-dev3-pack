# ADR-0009 · Run the orchestrator in a TEE, and attest it on Solana

**Status:** Proposed
**Date:** 2026-11-26

> Closes the gap [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) opened and
> [the privacy model](../02-privacy-model.md) names as the weakest link.

## Context

ADR-0008 made the orchestrator the component that receives the destination in the clear
at step 2 and holds the fresh wallet's key through step 7. It therefore knows exactly what
the chain does not: which depositor corresponds to which Hyperliquid account.

The design this project derives from did not have that problem. Its orchestrator ran
inside an Intel SGX enclave, so **even its own operator could not read the mapping.** Ours
is a plain Node process on a server we control, and the mitigations are policy — don't log
it, no telemetry — rather than cryptography.

That is the single largest remaining gap. The question is whether it can be closed on this
timeline, and the answer turns out to be yes.

## Decision

Two independent pieces, each useful alone.

### Piece 1 — run the orchestrator inside a confidential VM

Package the orchestrator as a Docker container and deploy it to a TEE that runs ordinary
containers under hardware isolation, with keys derived **inside** the enclave.

**Recommended: Phala Cloud / dstack.** Intel TDX (also AWS Nitro and GCP confidential
VMs via `dstack-cloud`), takes containers as-is, per-app key derivation, automatic
attestation, free tier, and deployment measured in minutes:

```bash
phala deploy -n silentrail-orchestrator -c docker-compose.yml -e .env --wait
phala cvms attestation          # fetch the attestation proof
phala verify <cvm-id>           # automated check
```

The attestation binds the running VM to its measured runtime and compose hash, so anyone
can verify that the deployed workload is the workload that was registered. dstack releases
keys only after verifying the machine — which is the property we need: **the keys exist
only for the measured code.**

Alternatives evaluated below.

### Piece 2 — prove it on Solana

[`solana-foundation/confidential-compute`](https://github.com/solana-foundation/confidential-compute)
verifies TEE attestations **on-chain**. It binds an Ed25519 workload key to an enclave
measurement, so a Solana program can require that a transaction was signed from inside a
specific measured enclave rather than from an operator's laptop.

Supported backends cover everything in Piece 1: AMD SEV-SNP, AWS Nitro Enclaves, GCP
Confidential Space, Intel TDX.

|               | Mode A (stateful)                                     | Mode B (atomic)                   |
| ------------- | ----------------------------------------------------- | --------------------------------- |
| Shape         | attest once, then sign with the cached key            | fresh attestation per transaction |
| State         | `AttestedSignerAccount` PDA                           | `UsedNonceAccount` PDA per nonce  |
| Cost to check | ~355 CU                                               | ~1,950 CU                         |
| Fits us       | **yes** — one attestation per orchestrator deployment | overkill                          |

Devnet verifier program: `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`.

This turns "trust us" into "verify the measurement on chain", and it does so with a
**Solana Foundation primitive** — which is also the cleanest answer to ADR-0005's
acknowledged weakness that a Solana hackathon entry writes no Rust. We would not be
writing a program; we would be consuming the Foundation's.

## The trap: do not derive the relay key from the enclave measurement

This is the part that is easy to get wrong and expensive to discover late.

TEE key-derivation services bind keys to the enclave's **image ID / measurement**. Marlin's
documentation is explicit: change any part of the enclave and the image ID changes, which
breaks key derivation. Phala's per-app derivation works the same way by design.

For most workloads that is exactly what you want. For us it is a hazard, because the
**relay is a pre-activated, funded HyperCore account**. If its key is derived from the
measurement, then _every code change orphans the relay and the funds in it._ You would
redeploy a one-line fix and lose the account you spent 1 USDC and a day's lead time
activating.

The two keys have genuinely different requirements:

| Key                             | Lifetime               | Source                                                                                                          |
| ------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| Fresh Solana keypair (per flow) | ephemeral — one flow   | **derive in-enclave.** Nothing to persist; derivation is ideal.                                                 |
| Relay EVM key                   | must survive redeploys | **sealed secret**, not a derived key. Supply it encrypted to the enclave; it decrypts with an enclave-held key. |

Phala and Oasis both support app secrets for exactly this. Getting this distinction wrong
is the single most likely way to lose funds while adopting this ADR.

## Consequences

**What it buys.**

- **The mapping becomes hardware-protected.** The destination and the fresh wallet key live
  only in encrypted enclave memory. We stop being able to read them, which means we stop
  having to be trusted not to.
- **The claim becomes verifiable rather than asserted.** With Piece 2, a sceptic checks a
  measurement on chain instead of taking our word. That is a categorically different kind
  of statement to make to a judge.
- **It restores the original design's strongest property**, the one thing ADR-0008 gave up.
- **Policy mitigations become belt-and-braces** instead of load-bearing. "We don't log the
  mapping" stops being the defence.

**What it costs.**

- **Another vendor in the trust chain** — Phala or Marlin operates the host. TEEs protect
  against a curious host, not against a host that refuses to run you.
- **TEE privacy is hardware privacy.** Intel TDX and SGX have published side-channel
  research. "Inside an enclave" means inside a boundary a well-resourced attacker has
  sometimes crossed. The existing caveat in
  [the privacy model](../02-privacy-model.md) applies here too and must not be dropped.
- **Attestation only proves which code runs, not that the code is good.** If we deploy a
  malicious build, attestation faithfully proves we deployed it. The measurement must be
  published alongside reproducible build instructions or it proves nothing useful.
- **Piece 2 is explicitly not production-ready.** The repository says so in those words:
  no external audit, devnet only, specifications can change, "do not use this software in
  its current form." For a devnet demo that is acceptable and should be stated. **It must
  not be presented as securing a mainnet run.**
- **Metadata still leaks.** The host sees that the enclave called Hyperliquid's API and
  when. TLS hides the body; timing and size may not. Not a reason to skip this, but it
  bounds the claim.

## Sequencing — why this is additive, not a rewrite

The orchestrator does not exist yet, which is an advantage: build it TEE-ready from the
start and the migration is nearly free.

1. **Build the orchestrator as a plain container**, keys from env vars. Days 1–2, per
   [its spec](../../apps/orchestrator/README.md).
2. **Deploy that same container to Phala.** `docker-compose.yml`, one command, minutes.
3. **Switch the fresh-wallet key to in-enclave derivation**, and the relay key to a sealed
   secret. Small change if step 1 kept key loading behind one interface — so keep it behind
   one interface.
4. **Add the Solana attestation** (Mode A) and publish the measurement. This is the risky
   step and the one to drop if time runs out; steps 1–3 already deliver the privacy
   property, just without the on-chain proof.

**Steps 1–3 are the ADR. Step 4 is the pitch.** Do not let step 4 block steps 1–3.

Open question on key-derivation stability across redeploys: **OQ-7**.

## Alternatives considered

**Marlin Oyster.** AWS Nitro / Intel TDX, `oyster-cvm deploy --docker-compose`, and a
Nautilus KMS derive server at `127.0.0.1:1100` offering **both `secp256k1` and `ed25519`**
— precisely the two curves this pipeline needs, in one place, which is a better fit than
anything else found. Has an existing Solana agent integration. Rejected as the primary
only because of the image-ID key-binding hazard described above and duration-metered
deployments; **a close second, and the better choice if the two-curve derivation turns out
to matter more than redeploy stability.**

**Oasis ROFL.** Mature built-in KMS, containers, keys never leave the enclave, designed for
"an agent holds a key and signs". Rejected because app management is tied to Oasis Sapphire,
which puts another chain in a Solana project's critical path for no privacy gain.

**AWS Nitro Enclaves or GCP Confidential Space directly.** No crypto vendor in the chain,
and the Solana verifier supports both. Rejected on time: you build the KMS, the sealing,
and the attestation plumbing yourself. The right answer after the hackathon.

**Do nothing, keep the policy mitigations.** Honest, documented, and what the repo says
today. Rejected because it leaves the product's strongest claim resting on our own good
behaviour, and because closing it turns out to be a day of work rather than a project.

**Put the orchestrator logic inside a MagicBlock PER instead.** The enclave we already
depend on. Rejected: PERs execute delegated Solana _programs_, not arbitrary key-holding
services, and nothing in a PER can produce the secp256k1 EIP-712 signature step 7 needs.
Program-derived addresses replace keys on Solana, but there is no PDA equivalent for
signing a Hyperliquid message.
