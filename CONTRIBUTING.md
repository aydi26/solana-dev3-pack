# Contributing to Lethe

This is a hackathon build with a hard deadline, moving real USDC. The process below is
deliberately light but non-optional: every rule here exists to prevent a specific class
of mistake that is easy to make at 3 a.m. on day two.

**The one rule that matters:** `main` is always green, always demoable. If `main` is
broken, fixing it is the highest-priority task for everyone.

---

## 1. Branching

Never commit to `main`. Branch for everything, including a one-line doc fix.

```
<type>/<scope>-<short-slug>
```

| Type       | Use for                                          | Example                             |
| ---------- | ------------------------------------------------ | ----------------------------------- |
| `feat`     | New capability                                   | `feat/cctp-hook-data`               |
| `fix`      | Bug fix                                          | `fix/core-unshield-amount-rounding` |
| `docs`     | Docs only                                        | `docs/privacy-model-side-channels`  |
| `spike`    | Throwaway experiment answering one open question | `spike/magicblock-devnet-roundtrip` |
| `chore`    | Tooling, CI, deps                                | `chore/ci-add-typecheck`            |
| `refactor` | No behaviour change                              | `refactor/core-extract-preflight`   |

Scope is the package or app the change lives in: `config`, `magicblock`, `cctp`,
`hyperliquid`, `core`, `cli`, `web`, `docs`, `ci`.

```bash
git switch main && git pull --ff-only
git switch -c feat/cctp-hook-data
```

Branches are short-lived. If a branch is more than a day old, it is too big — split it
or rebase it onto `main` now, not later.

---

## 2. Commits

[Conventional Commits](https://www.conventionalcommits.org/), scoped, imperative mood,
lowercase subject, no trailing period.

```
feat(cctp): encode cctp-forward hook data for hypercore deposits
fix(core): refuse bridge when preflight has not run
docs(adr): record fresh-wallet gas-sponsorship decision
spike(hyperliquid): confirm info api reports fresh addresses as missing
chore(ci): run typecheck on pull requests
```

Body is optional but valuable when the _why_ is not obvious from the diff. Reference
issues with `Refs #12` or `Closes #12`.

Commit messages are documentation. `git log --oneline` should read as a build journal.

### Breaking changes

Prefix with `!` and explain the migration in the body:

```
feat(magicblock)!: require explicit mint on every call

The API silently defaults to the mainnet USDC mint even on devnet clusters,
which produced confusing empty-balance results. `mint` is now required.
```

---

## 3. Pull requests

Open a PR as soon as you have a first commit — draft is fine. It is the shared view of
what is in flight.

**Rules:**

- **One concern per PR.** A behaviour change and a cross-package refactor are two PRs.
- **Under ~400 changed lines** where you can manage it. Big PRs do not get reviewed
  properly under time pressure; they get rubber-stamped.
- **Fill in the template**, especially the privacy-impact box. "No privacy impact" is a
  perfectly good answer when true — but say it deliberately.
- **Green CI before review.** Don't make a reviewer discover your typecheck error.
- **One approval to merge.** During the main event, the review SLA is **15 minutes**.
  If nobody has reviewed in 15 minutes, ping in the team channel; if still nothing after
  30, self-merge and note it in the PR. Velocity beats ceremony — but the note is
  mandatory so we can audit later.
- **Squash merge.** `main` history is one commit per PR, with the PR number in the
  subject. Keeps the build journal readable.
- **Delete the branch after merge.**

**Documentation is part of the change.** If your PR alters a verified constant, a trust
assumption, a privacy claim, or the shape of the flow, the matching doc changes in the
_same_ PR. We will not survive three days of docs drifting from code.

### Reviewing

Be fast and be specific. Prefix comments so intent is unambiguous:

- **`blocking:`** — must change before merge. Reserve for correctness, fund safety,
  or privacy regressions.
- **`question:`** — I don't understand this; explain or clarify in code.
- **`nit:`** — take it or leave it, never blocks.

What to actually look for, in priority order:

1. Can this lose or strand funds?
2. Does this create an on-chain link between wallet A and the fresh wallet? Including by
   merging two transactions that are separate on purpose — see
   [ADR-0010](docs/adr/0010-four-on-chain-transactions-is-the-floor.md).
3. Is `preflight` still enforced on every path to a burn?
4. Are amounts integers in base units throughout?
5. Is an unverified claim being presented as verified? "The code landed" is not
   "it works".

Everything else is a nit.

---

## 4. Spikes

A spike is a throwaway script that answers exactly one question from
[`docs/03-open-questions.md`](docs/03-open-questions.md) by hitting a real network.

Spikes are first-class work, not cheating. The unknowns in that document are the
project's real risk; retiring one is worth more than a feature — and since every step of
the pipeline is now written and none has run against a live network, they are **the only
risk left**.

Workflow:

1. Branch `spike/<slug>`.
2. Write or extend the script in `spikes/`.
3. Run it. Capture the actual output — transaction signatures, response bodies, errors.
4. **Update `docs/03-open-questions.md`**: flip ❓ to ✅ / ❌ / ⏳, paste the evidence,
   date it. A spike that half-worked gets ⏳ and a precise statement of which half.
5. PR with the output in the description.

Spike code is held to a lower standard than package code — hardcoded values and
`console.log` are fine. It is excluded from lint and never runs in CI. What it is _not_
excused from is honest reporting. A spike that half-worked gets written up as
half-worked.

---

## 5. Local checks

Run before every push. CI runs the same three commands, so there are no surprises.

```bash
pnpm typecheck     # tsc --noEmit across the workspace
pnpm lint          # eslint
pnpm test          # vitest — offline only
```

Or all at once:

```bash
pnpm verify
```

### Tests

- **Unit tests must be offline.** Encoding, parsing, fee arithmetic, address derivation,
  validation. These run in CI and must be deterministic.
- **Anything that needs the network goes in `spikes/`.** We do not want a flaky Circle
  sandbox taking down CI the night before the demo.
- New pure logic arrives with tests. Especially hook-data encoding and fee math: both
  are byte-exact requirements where a wrong answer strands funds, and both are trivially
  testable.

---

## 6. Secrets and keys

- `.env` is gitignored. `.env.example` is committed and must stay in sync — adding an
  env var without documenting it there is an incomplete PR.
- **Never commit a keypair, seed phrase, private key, or bearer token.** Not even a
  devnet one, not even "temporarily".
- Keypairs live outside the repo tree. Point at them by path:
  `SOLANA_KEYPAIR_PATH=~/.config/solana/id.json`.
- The mainnet demo wallet is funded with ten dollars and nothing more. It is a demo
  wallet, not a treasury.
- If a secret does get committed: tell the team immediately, rotate the key, then worry
  about history. Rotation first, cleanup second.

---

## 7. Issues

Three templates, in `.github/ISSUE_TEMPLATE/`:

- **Bug** — something behaves wrong.
- **Task** — work to be done.
- **Spike** — an open question needing a network experiment.

Labels that carry meaning:

| Label                                              | Meaning                                         |
| -------------------------------------------------- | ----------------------------------------------- |
| `leg:shield` `leg:hop` `leg:unshield` `leg:bridge` | Which leg of the flow                           |
| `risk:funds`                                       | Could lose or strand money — highest review bar |
| `risk:privacy`                                     | Could leak the A↔B link                         |
| `blocked:unknown`                                  | Waiting on a spike result                       |
| `demo-critical`                                    | On the critical path for the 29 Nov demo        |

`demo-critical` beats everything else. If you are deciding what to pick up next, pick
the `demo-critical` item that is also `blocked:unknown` — that is the longest pole.

---

## 8. Definition of done

A change is done when:

- [ ] CI is green
- [ ] Reviewed and approved (or self-merged with a note, per §3)
- [ ] Docs updated if the change touched constants, assumptions, or the flow
- [ ] `.env.example` updated if a new env var was introduced
- [ ] New pure logic has tests
- [ ] No unverified claim presented as verified
- [ ] Branch deleted

---

## 9. Code style

Enforced by eslint and prettier; `pnpm lint --fix` resolves nearly everything. Beyond
the mechanical rules:

- **Name things after the domain.** `shield`, `hop`, `unshield`, `bridge`, `preflight`.
  Not `step1`, `transferB`, `doIt`.
- **Comment the _why_, never the _what_.** Good comment: `// Circle rejects testnet
recipients that don't exist on mainnet, so this check is not optional.` Bad comment:
  `// call the fees API`.
- **Cite sources for constants** inline, next to the value, with the URL.
- **Fail loudly and early.** Validate inputs at the package boundary. A thrown error
  beats a silently wrong transaction every single time — that is the entire lesson of
  the silent-failure problem at the heart of this project.
- **Prefer a flat, obvious function over a clever abstraction.** We have three days.
