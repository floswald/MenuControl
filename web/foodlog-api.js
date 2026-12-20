// FoodLog client — talks to the Apps Script backend (backend/apps-script/).
// Plain script (no build step): defines globals FoodLogApi, FoodLogOutbox,
// FoodLogConfig in the browser, and module.exports in Node for tests.
//
// Requests are POSTs with Content-Type text/plain: Apps Script cannot answer
// a CORS preflight, and text/plain is a "simple" request that needs none.

(function (root) {
  const CONFIG_KEY = "foodlog.config.v1"; // {url, token}: entered once in settings
  const OUTBOX_KEY = "foodlog.outbox.v1"; // ops not yet confirmed by the server

  class FoodLogError extends Error {
    constructor(message, { network = false } = {}) {
      super(message);
      this.name = "FoodLogError";
      this.network = network; // true: retry later; false: server rejected it
    }
  }

  const FoodLogConfig = {
    load(storage) {
      try {
        const c = JSON.parse(storage.getItem(CONFIG_KEY) || "null");
        return c && c.url && c.token ? c : null;
      } catch {
        return null;
      }
    },
    save(storage, { url, token }) {
      storage.setItem(CONFIG_KEY, JSON.stringify({ url: url.trim(), token: token.trim() }));
    },
  };

  class FoodLogApi {
    constructor({ url, token, fetchImpl }) {
      if (!url || !token) throw new Error("FoodLogApi needs url and token");
      this.url = url;
      this.token = token;
      this.fetch = fetchImpl || root.fetch.bind(root);
    }

    async call(action, payload = {}) {
      let res;
      try {
        res = await this.fetch(this.url, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ token: this.token, action, ...payload }),
          redirect: "follow", // Apps Script answers via a 302 to googleusercontent.com
        });
      } catch (err) {
        throw new FoodLogError(`network: ${err.message}`, { network: true });
      }
      if (!res.ok) throw new FoodLogError(`HTTP ${res.status}`, { network: res.status >= 500 });
      let data;
      try {
        data = await res.json();
      } catch {
        // Usually a Google login/error HTML page: wrong URL or deployment access.
        throw new FoodLogError("response is not JSON (check the web app URL and that access is 'Anyone')");
      }
      if (!data.ok) throw new FoodLogError(data.error || "unknown error", { network: data.error === "busy, retry" });
      return data;
    }

    ping() {
      return this.call("ping");
    }
    async list() {
      return (await this.call("list")).entries;
    }
    async upsert(entry) {
      return (await this.call("upsert", { entry })).result;
    }
    async remove(id, updatedAt) {
      return (await this.call("delete", { id, updated_at: updatedAt })).result;
    }
  }

  // Durable queue of writes. Every save goes here first, then flush() sends
  // them in order. Survives offline use and app restarts.
  class FoodLogOutbox {
    constructor(storage) {
      this.storage = storage;
    }
    pending() {
      try {
        return JSON.parse(this.storage.getItem(OUTBOX_KEY) || "[]");
      } catch {
        return [];
      }
    }
    _write(ops) {
      this.storage.setItem(OUTBOX_KEY, JSON.stringify(ops));
    }
    enqueueUpsert(entry) {
      this._write([...this.pending(), { op: "upsert", entry }]);
    }
    enqueueDelete(id, updatedAt) {
      this._write([...this.pending(), { op: "delete", id, updated_at: updatedAt }]);
    }

    // Sends queued ops in order. Stops at the first network error (keeps the
    // rest for next time). An op the server rejects (e.g. invalid entry) is
    // moved to `failed` so it cannot block the queue forever.
    async flush(api) {
      const sent = [];
      const failed = [];
      let ops = this.pending();
      while (ops.length > 0) {
        const op = ops[0];
        try {
          if (op.op === "upsert") await api.upsert(op.entry);
          else await api.remove(op.id, op.updated_at);
          sent.push(op);
        } catch (err) {
          if (err.network) {
            this._write(ops);
            return { sent, failed, remaining: ops.length, error: err.message };
          }
          failed.push({ ...op, error: err.message });
        }
        ops = ops.slice(1);
        this._write(ops);
      }
      return { sent, failed, remaining: 0 };
    }
  }

  const exported = { FoodLogApi, FoodLogOutbox, FoodLogConfig, FoodLogError };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  else Object.assign(root, exported);
})(typeof globalThis !== "undefined" ? globalThis : this);
