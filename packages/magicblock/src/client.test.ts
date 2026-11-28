import { describe, expect, it, vi } from "vitest";
import { MAGICBLOCK_HEALTH_PATH, MagicBlockClient, MagicBlockError } from "./client.js";
import type { DepositRequest, TransferRequest, WithdrawRequest } from "./types.js";

const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const A = "11111111111111111111111111111112";
const B = "11111111111111111111111111111113";

function stub(body: unknown, ok = true) {
  return vi.fn(
    async () => new Response(JSON.stringify(body), { status: ok ? 200 : 400 }),
  ) as unknown as typeof fetch;
}

function lastBody(fetchImpl: typeof fetch): Record<string, unknown> {
  const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
  const init = calls[calls.length - 1]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

function lastUrl(fetchImpl: typeof fetch): string {
  const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
  return calls[calls.length - 1]?.[0] as string;
}

const BUILT = {
  kind: "deposit",
  version: "legacy",
  transactionBase64: "AA==",
  sendTo: "base",
  requiredSigners: [A],
};

describe("cluster selection — the privacy switch", () => {
  it("defaults to the TEE-backed private cluster", () => {
    expect(new MagicBlockClient({ network: "devnet" }).activeCluster).toBe("devnet-private");
    expect(new MagicBlockClient({ network: "mainnet" }).activeCluster).toBe("mainnet-private");
    expect(new MagicBlockClient({ network: "devnet" }).isPrivate).toBe(true);
  });

  it("only uses a public cluster when explicitly asked", () => {
    const client = new MagicBlockClient({ network: "devnet", usePublicCluster: true });
    expect(client.activeCluster).toBe("devnet");
    expect(client.isPrivate).toBe(false);
  });

  it("tags every request with the active cluster", async () => {
    const fetchImpl = stub(BUILT);
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await client.buildDeposit({ owner: A, amount: 1_000_000, mint: MINT });
    expect(lastBody(fetchImpl).cluster).toBe("devnet-private");
  });
});

describe("buildPrivateTransfer — the HOP", () => {
  it("refuses to run on a public cluster", async () => {
    // A "private" transfer on a public cluster succeeds upstream but is fully
    // visible. Silent privacy downgrades are the failure mode we cannot ship.
    const client = new MagicBlockClient({
      network: "devnet",
      usePublicCluster: true,
      fetchImpl: stub(BUILT),
    });
    await expect(
      client.buildPrivateTransfer({ from: A, to: B, mint: MINT, amount: 1 }),
    ).rejects.toThrow(/do not execute in the TEE/);
  });

  it("keeps both sides ephemeral so the recipient is never published", async () => {
    const fetchImpl = stub(BUILT);
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await client.buildPrivateTransfer({ from: A, to: B, mint: MINT, amount: 1_000_000 });

    const body = lastBody(fetchImpl);
    expect(body.visibility).toBe("private");
    expect(body.fromBalance).toBe("ephemeral");
    expect(body.toBalance).toBe("ephemeral");
  });

  it("lets the caller override the defaults deliberately", async () => {
    const fetchImpl = stub(BUILT);
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await client.buildPrivateTransfer({
      from: A,
      to: B,
      mint: MINT,
      amount: 1_000_000,
      toBalance: "base",
    });
    expect(lastBody(fetchImpl).toBalance).toBe("base");
  });

  it("pins visibility and cluster even when the caller tries to override them", async () => {
    // The regression this guards: with `...request` spread LAST, a caller
    // passing visibility:"public" silently won and got a fully visible transfer
    // out of a method called buildPrivateTransfer. See privacy model §4.
    const fetchImpl = stub(BUILT);
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });

    // The cast is the only way to attempt the override at all now that
    // TransferRequest does not declare the fields — which is the point. This
    // asserts the runtime spread order behind the type-level guard.
    await client.buildPrivateTransfer({
      from: A,
      to: B,
      mint: MINT,
      amount: 1_000_000,
      visibility: "public",
      cluster: "devnet",
    } as unknown as TransferRequest);

    const body = lastBody(fetchImpl);
    expect(body.visibility).toBe("private");
    expect(body.cluster).toBe("devnet-private");
  });

  it("does not let TransferRequest carry visibility or cluster at all", () => {
    // These two @ts-expect-error directives ARE the test: re-adding either
    // field to TransferRequest makes them unused and fails `pnpm typecheck`.
    const withVisibility: TransferRequest = {
      from: A,
      to: B,
      mint: MINT,
      amount: 1,
      // @ts-expect-error `visibility` is the privacy switch, not a caller knob.
      visibility: "public",
    };
    const withCluster: TransferRequest = {
      from: A,
      to: B,
      mint: MINT,
      amount: 1,
      // @ts-expect-error `cluster` is the privacy switch, not a caller knob.
      cluster: "devnet",
    };
    expect(withVisibility.from).toBe(A);
    expect(withCluster.from).toBe(A);
  });
});

describe("health — the doctor probe", () => {
  it("probes /health, not the 404 /v1/spl/health", async () => {
    // `/v1/spl/health` answers 404 live, so `cli doctor` could never go green —
    // and that check is the only automated guard against the public-cluster
    // privacy downgrade. Verified 2026-11-27: /health -> 200 {"status":"ok"}.
    const fetchImpl = stub({ status: "ok" });
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });

    expect(await client.health()).toEqual({ status: "ok" });
    expect(MAGICBLOCK_HEALTH_PATH).toBe("/health");
    expect(lastUrl(fetchImpl)).toBe("https://payments.magicblock.app/health");
    expect(lastUrl(fetchImpl)).not.toContain("/v1/spl/health");
  });
});

describe("buildDeposit — the SHIELD", () => {
  it("defaults to a private deposit", async () => {
    const fetchImpl = stub(BUILT);
    await new MagicBlockClient({ network: "devnet", fetchImpl }).buildDeposit({
      owner: A,
      amount: 1_000_000,
      mint: MINT,
    });
    expect(lastBody(fetchImpl).private).toBe(true);
  });

  it("forwards the mint verbatim", async () => {
    // The upstream default is the MAINNET mint even on devnet clusters, so the
    // mint is required by our types and must not be rewritten.
    const fetchImpl = stub(BUILT);
    await new MagicBlockClient({ network: "devnet", fetchImpl }).buildDeposit({
      owner: A,
      amount: 1_000_000,
      mint: MINT,
    });
    expect(lastBody(fetchImpl).mint).toBe(MINT);
  });

  it("pins private and cluster even when the caller tries to override them", async () => {
    // Same last-wins spread hole as buildPrivateTransfer, one step earlier in
    // the pipeline: `private: false` here deposits into a readable balance, so
    // the HOP that follows has nothing left to hide.
    const fetchImpl = stub(BUILT);
    await new MagicBlockClient({ network: "devnet", fetchImpl }).buildDeposit({
      owner: A,
      amount: 1_000_000,
      mint: MINT,
      private: false,
      cluster: "devnet",
    } as unknown as DepositRequest);

    const body = lastBody(fetchImpl);
    expect(body.private).toBe(true);
    expect(body.cluster).toBe("devnet-private");
  });

  it("does not let DepositRequest carry private or cluster at all", () => {
    // The @ts-expect-error directives ARE the test — re-adding either field
    // makes them unused and fails `pnpm typecheck`.
    const withPrivate: DepositRequest = {
      owner: A,
      amount: 1,
      mint: MINT,
      // @ts-expect-error `private` is the privacy switch, not a caller knob.
      private: false,
    };
    const withCluster: DepositRequest = {
      owner: A,
      amount: 1,
      mint: MINT,
      // @ts-expect-error `cluster` is the privacy switch, not a caller knob.
      cluster: "devnet",
    };
    expect(withPrivate.owner).toBe(A);
    expect(withCluster.owner).toBe(A);
  });
});

describe("buildWithdraw — the UNSHIELD", () => {
  it("pins the cluster even when the caller tries to override it", async () => {
    // An UNSHIELD aimed at the public `devnet` reads an empty balance instead
    // of erroring, which looks like lost funds rather than a wrong parameter.
    const fetchImpl = stub(BUILT);
    await new MagicBlockClient({ network: "devnet", fetchImpl }).buildWithdraw({
      owner: B,
      amount: 1_000_000,
      mint: MINT,
      cluster: "devnet",
    } as unknown as WithdrawRequest);

    expect(lastBody(fetchImpl).cluster).toBe("devnet-private");
  });

  it("does not let WithdrawRequest carry cluster at all", () => {
    const withCluster: WithdrawRequest = {
      owner: B,
      amount: 1,
      mint: MINT,
      // @ts-expect-error `cluster` is the privacy switch, not a caller knob.
      cluster: "devnet",
    };
    expect(withCluster.owner).toBe(B);
  });
});

describe("getPrivateBalance", () => {
  it("fails fast without a bearer token rather than reporting zero", async () => {
    const client = new MagicBlockClient({ network: "devnet", fetchImpl: stub({}) });
    await expect(client.getPrivateBalance(A, MINT)).rejects.toThrow(/requires a bearer token/);
  });

  it("sends the token when present", async () => {
    const fetchImpl = stub({ owner: A, mint: MINT, amount: "1000000" });
    const client = new MagicBlockClient({ network: "devnet", fetchImpl, bearerToken: "tok" });
    await client.getPrivateBalance(A, MINT);

    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const init = calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });
});

describe("authenticate", () => {
  it("runs challenge -> sign -> login and stores the token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ challenge: "sign-me" })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "tok-123" })),
      ) as unknown as typeof fetch;

    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    const sign = vi.fn(() => "sig-base58");

    expect(await client.authenticate(A, sign)).toBe("tok-123");
    expect(sign).toHaveBeenCalledWith("sign-me");
    expect(lastBody(fetchImpl).signature).toBe("sig-base58");
  });
});

describe("transport", () => {
  it("wraps a non-2xx into MagicBlockError with the status and body", async () => {
    const fetchImpl = stub({ error: "nope" }, false);
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await expect(client.buildDeposit({ owner: A, amount: 1, mint: MINT })).rejects.toMatchObject({
      name: "MagicBlockError",
      status: 400,
    });
  });

  it("reports non-JSON bodies instead of throwing a parse error", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("<html>502</html>"),
    ) as unknown as typeof fetch;
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await expect(client.buildDeposit({ owner: A, amount: 1, mint: MINT })).rejects.toThrow(
      /returned non-JSON/,
    );
  });

  it("hits the documented base url", async () => {
    const fetchImpl = stub(BUILT);
    await new MagicBlockClient({ network: "devnet", fetchImpl }).buildDeposit({
      owner: A,
      amount: 1,
      mint: MINT,
    });
    expect(lastUrl(fetchImpl)).toBe("https://payments.magicblock.app/v1/spl/deposit");
  });

  it("strips a trailing slash from a custom base url", async () => {
    const fetchImpl = stub(BUILT);
    await new MagicBlockClient({
      network: "devnet",
      baseUrl: "http://localhost:3000/",
      fetchImpl,
    }).buildDeposit({ owner: A, amount: 1, mint: MINT });
    expect(lastUrl(fetchImpl)).toBe("http://localhost:3000/v1/spl/deposit");
  });
});

describe("MagicBlockError", () => {
  it("carries status and body for debugging", () => {
    const error = new MagicBlockError("boom", 503, "upstream down");
    expect(error.status).toBe(503);
    expect(error.body).toBe("upstream down");
  });
});

// Request shapes, pinned against the live API's own validator on 2026-11-28.
// Each of these was wrong before, and nothing caught it because no test looked
// at the body: every call answered 422 the first time it met the real API.
describe("request shapes the live API accepts", () => {
  it("sendTransaction posts transactionBase64 and sendTo, not `transaction`", async () => {
    const fetchImpl = stub({ signature: "sig" });
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await client.sendTransaction("AQID", "ephemeral");

    expect(lastUrl(fetchImpl)).toMatch(/\/v1\/transaction\/send$/);
    const body = lastBody(fetchImpl);
    expect(body.transactionBase64).toBe("AQID");
    expect(body.sendTo).toBe("ephemeral");
    expect(body).not.toHaveProperty("transaction");
  });

  it("login echoes the challenge alongside the signature (the OQ-1 422)", async () => {
    const fetchImpl = stub({ token: "tok" });
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await client.login(A, "Login to Query Filtering Service", "sig58");

    const body = lastBody(fetchImpl);
    expect(body).toMatchObject({
      pubkey: A,
      challenge: "Login to Query Filtering Service",
      signature: "sig58",
    });
  });

  it("authenticate passes the challenge it fetched through to login", async () => {
    const fetchImpl = vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(url.includes("/challenge") ? { challenge: "chal" } : { token: "tok" }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;
    const client = new MagicBlockClient({ network: "devnet", fetchImpl });
    await client.authenticate(A, () => "sig58");

    expect(lastBody(fetchImpl).challenge).toBe("chal");
  });

  it("balance reads query by `address`, not `owner`", async () => {
    const fetchImpl = stub({ address: A, mint: MINT, balance: "0" });
    const client = new MagicBlockClient({ network: "devnet", fetchImpl, bearerToken: "tok" });

    await client.getBalance(A, MINT);
    expect(lastUrl(fetchImpl)).toContain(`address=${A}`);
    expect(lastUrl(fetchImpl)).not.toContain("owner=");

    await client.getPrivateBalance(A, MINT);
    expect(lastUrl(fetchImpl)).toContain("/v1/spl/private-balance");
    expect(lastUrl(fetchImpl)).toContain(`address=${A}`);
  });
});
