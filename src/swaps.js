// Read swaps straight from Solana transactions (jsonParsed via RPC).
// Used to (1) confirm each swap on-chain and add the network fee and priority/tip spend,
// and (2) find swaps when Coingecko has no wallet trades for the address.

import { DEX_PROGRAMS, WSOL } from "./known.js";

// Opening a token account costs ~0.00204 SOL of rent. SOL moves this small next to a
// token-for-token swap are rent or tips, not the trade itself.
const SOL_NOISE = 0.01;

const keyOf = (k) => (typeof k === "string" ? k : k.pubkey);

function dexOf(tx) {
  const ids = new Set();
  for (const ix of tx.transaction?.message?.instructions ?? []) ids.add(ix.programId);
  for (const inner of tx.meta?.innerInstructions ?? []) for (const ix of inner.instructions ?? []) ids.add(ix.programId);
  const names = [...ids].map((id) => DEX_PROGRAMS[id]).filter(Boolean);
  // Jupiter routes through other DEXes; report the aggregator first.
  return names.length ? [...new Set(names)].join(" → ") : null;
}

// Net change per asset for `owner`, with native SOL and wrapped SOL merged and the fee added back.
export function ownerDeltas(tx, owner) {
  const keys = (tx.transaction?.message?.accountKeys ?? []).map(keyOf);
  const idx = keys.indexOf(owner);
  const fee = Number(tx.meta?.fee ?? 0);
  const deltas = new Map();
  const add = (mint, v) => deltas.set(mint, (deltas.get(mint) ?? 0) + v);
  if (idx >= 0) {
    let lamports = Number(tx.meta.postBalances[idx]) - Number(tx.meta.preBalances[idx]);
    if (idx === 0) lamports += fee;
    if (lamports) add(WSOL, lamports / 1e9);
  }
  const tok = new Map();
  const collect = (list, sign) => {
    for (const b of list ?? []) {
      if (b.owner !== owner) continue;
      const amt = Number(b.uiTokenAmount?.uiAmountString ?? b.uiTokenAmount?.uiAmount ?? 0);
      tok.set(b.mint, (tok.get(b.mint) ?? 0) + sign * amt);
    }
  };
  collect(tx.meta?.preTokenBalances, -1);
  collect(tx.meta?.postTokenBalances, +1);
  for (const [mint, v] of tok) if (Math.abs(v) > 0) add(mint, v);

  // Token-account rent is a refundable deposit, not a trading cost: add back rent paid to open
  // the owner's token accounts in this transaction, and take out rent refunded by closing them.
  let rentLamports = 0;
  const rentOf = (b, balances) => {
    const lamports = Number(balances?.[b.accountIndex] ?? 0);
    const wrapped = b.mint === WSOL ? Number(b.uiTokenAmount?.amount ?? 0) : 0;
    return Math.max(0, lamports - wrapped);
  };
  const pre = (tx.meta?.preTokenBalances ?? []).filter((b) => b.owner === owner);
  const post = (tx.meta?.postTokenBalances ?? []).filter((b) => b.owner === owner);
  const preIdx = new Set(pre.map((b) => b.accountIndex));
  const postIdx = new Set(post.map((b) => b.accountIndex));
  for (const b of post) if (b.accountIndex !== undefined && !preIdx.has(b.accountIndex)) rentLamports += rentOf(b, tx.meta.postBalances);
  for (const b of pre) if (b.accountIndex !== undefined && !postIdx.has(b.accountIndex)) rentLamports -= rentOf(b, tx.meta.preBalances);
  if (rentLamports) add(WSOL, rentLamports / 1e9);
  return { deltas, feeLamports: fee, feePayer: keys[0], rentLamports };
}

// Turn a transaction into one swap for `owner`, or null if it isn't a clean one-for-one swap.
export function swapFromTransaction(tx, owner, signature) {
  if (!tx || tx.meta?.err) return null;
  const { deltas, feeLamports, feePayer, rentLamports } = ownerDeltas(tx, owner);
  let legs = [...deltas.entries()].filter(([, v]) => Math.abs(v) > 1e-12);
  // Drop a small SOL leg when two token legs exist (rent or tip next to a token-for-token swap).
  const tokenLegs = legs.filter(([m]) => m !== WSOL);
  let solSide = 0;
  if (tokenLegs.length === 2) {
    const sol = legs.find(([m]) => m === WSOL);
    if (sol && Math.abs(sol[1]) < SOL_NOISE) {
      solSide = sol[1];
      legs = tokenLegs;
    }
  }
  const neg = legs.filter(([, v]) => v < 0);
  const pos = legs.filter(([, v]) => v > 0);
  if (neg.length !== 1 || pos.length !== 1) return null;
  return {
    source: "rpc",
    signature,
    time: tx.blockTime ?? null,
    pool: null,
    dex: dexOf(tx),
    signer: feePayer,
    sold: { mint: neg[0][0], amount: -neg[0][1] },
    bought: { mint: pos[0][0], amount: pos[0][1] },
    feeLamports: feePayer === owner ? feeLamports : 0,
    otherSol: solSide, // tip SOL moved alongside a token-for-token swap
    rentLamports, // refundable token-account rent, excluded from the swap amounts
  };
}

// Network fee details for a swap already found by Coingecko.
export function feeFromTransaction(tx) {
  if (!tx) return null;
  return {
    feeLamports: Number(tx.meta?.fee ?? 0),
    computeUnits: tx.meta?.computeUnitsConsumed ?? null,
    ok: tx.meta?.err == null,
  };
}

// Find recent swaps for a wallet from its own transaction history.
export async function swapsFromRpc(rpc, wallet, { sinceSec, max = 40, concurrency = 4 } = {}) {
  const sigs = await rpc.getSignaturesForAddress(wallet, Math.min(1000, max * 3));
  const wanted = (sigs ?? []).filter((s) => !s.err && (!sinceSec || (s.blockTime ?? 0) >= sinceSec));
  const out = [];
  let i = 0;
  async function worker() {
    while (i < wanted.length && out.length < max) {
      const s = wanted[i++];
      try {
        const tx = await rpc.getTransaction(s.signature);
        const swap = swapFromTransaction(tx, wallet, s.signature);
        if (swap) out.push(swap);
      } catch {
        // skip transactions the node can't return
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return out.sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).slice(0, max);
}
