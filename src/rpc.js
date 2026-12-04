// Read-only Solana JSON-RPC client with node fallback. Never signs or sends transactions.

export function createRpc(urls, { timeoutMs = 15000, fetchImpl = globalThis.fetch } = {}) {
  const list = (Array.isArray(urls) ? urls : String(urls).split(",")).map((u) => u.trim()).filter(Boolean);
  let id = 0;

  async function callOne(url, method, params) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const body = await res.json();
      if (body.error) throw new Error(body.error.message ?? "RPC error");
      return body.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(method, params = []) {
    let last;
    for (const url of list) {
      try {
        return await callOne(url, method, params);
      } catch (err) {
        last = err;
      }
    }
    throw last ?? new Error("No Solana RPC URL configured");
  }

  return {
    call,
    getTransaction: (sig) =>
      call("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]),
    getSignaturesForAddress: (addr, limit = 100, before) =>
      call("getSignaturesForAddress", [addr, { limit, commitment: "confirmed", ...(before ? { before } : {}) }]),
  };
}
