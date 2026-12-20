const test = require("node:test");
const assert = require("node:assert/strict");
const { FoodLogApi, FoodLogOutbox, FoodLogConfig } = require("../../web/foodlog-api.js");

class MemStorage {
  constructor() {
    this.m = new Map();
  }
  getItem(k) {
    return this.m.has(k) ? this.m.get(k) : null;
  }
  setItem(k, v) {
    this.m.set(k, String(v));
  }
}

// Fake fetch: records calls, answers from a handler(body) -> {ok,...} | Error | "html"
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    const out = handler(body);
    if (out instanceof Error) throw out;
    if (out === "html") return { ok: true, status: 200, json: async () => { throw new SyntaxError("x"); } };
    return { ok: true, status: 200, json: async () => out };
  };
  f.calls = calls;
  return f;
}

const entry = (id, desc = "pasta") => ({
  id,
  meal_time: "2026-12-20T12:30",
  updated_at: "2026-12-20T11:31:00.000Z",
  description: desc,
});

test("call sends text/plain POST with token and action in body", async () => {
  const f = fakeFetch(() => ({ ok: true, now: "x" }));
  const api = new FoodLogApi({ url: "https://script.google.com/x/exec", token: "secret", fetchImpl: f });
  await api.ping();
  const c = f.calls[0];
  assert.equal(c.init.method, "POST");
  assert.match(c.init.headers["Content-Type"], /^text\/plain/);
  assert.deepEqual(c.body, { token: "secret", action: "ping" });
  assert.ok(!c.url.includes("secret"), "token must not be in URL");
});

test("server error -> non-network FoodLogError; HTML -> helpful error", async () => {
  const api = new FoodLogApi({ url: "u", token: "t", fetchImpl: fakeFetch(() => ({ ok: false, error: "unauthorized" })) });
  await assert.rejects(api.ping(), (e) => e.message === "unauthorized" && e.network === false);
  const api2 = new FoodLogApi({ url: "u", token: "t", fetchImpl: fakeFetch(() => "html") });
  await assert.rejects(api2.ping(), /not JSON/);
});

test("fetch rejection -> network error", async () => {
  const api = new FoodLogApi({ url: "u", token: "t", fetchImpl: fakeFetch(() => new TypeError("Load failed")) });
  await assert.rejects(api.ping(), (e) => e.network === true);
});

test("outbox flushes in order and empties", async () => {
  const s = new MemStorage();
  const box = new FoodLogOutbox(s);
  box.enqueueUpsert(entry("a1234567"));
  box.enqueueDelete("a1234567", "2026-12-21T00:00:00Z");
  const f = fakeFetch((b) => ({ ok: true, result: b.action === "upsert" ? "insert" : "update" }));
  const r = await box.flush(new FoodLogApi({ url: "u", token: "t", fetchImpl: f }));
  assert.deepEqual(f.calls.map((c) => c.body.action), ["upsert", "delete"]);
  assert.equal(r.sent.length, 2);
  assert.equal(r.remaining, 0);
  assert.deepEqual(box.pending(), []);
});

test("outbox keeps everything on network error, survives reload", async () => {
  const s = new MemStorage();
  new FoodLogOutbox(s).enqueueUpsert(entry("a1234567"));
  new FoodLogOutbox(s).enqueueUpsert(entry("b1234567"));
  let n = 0;
  const f = fakeFetch(() => (n++ === 0 ? { ok: true, result: "insert" } : new TypeError("offline")));
  const r = await new FoodLogOutbox(s).flush(new FoodLogApi({ url: "u", token: "t", fetchImpl: f }));
  assert.equal(r.sent.length, 1);
  assert.equal(r.remaining, 1);
  assert.equal(new FoodLogOutbox(s).pending()[0].entry.id, "b1234567");
});

test("outbox moves rejected op to failed and continues", async () => {
  const s = new MemStorage();
  const box = new FoodLogOutbox(s);
  box.enqueueUpsert(entry("bad12345", ""));
  box.enqueueUpsert(entry("good1234"));
  const f = fakeFetch((b) =>
    b.entry.description ? { ok: true, result: "insert" } : { ok: false, error: "description required", rejected: true }
  );
  const r = await box.flush(new FoodLogApi({ url: "u", token: "t", fetchImpl: f }));
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].error, "description required");
  assert.equal(r.sent.length, 1);
  assert.deepEqual(box.pending(), []);
  // rejected entry is persisted, survives reload
  const reloaded = new FoodLogOutbox(s).failed();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].entry.id, "bad12345");
});

for (const [name, reply] of [
  ["unauthorized (wrong token)", { ok: false, error: "unauthorized" }],
  ["server not configured", { ok: false, error: "server not configured: set TOKEN script property" }],
  ["non-JSON reply (Google login/error page)", "html"],
]) {
  test(`outbox keeps whole queue on ${name}`, async () => {
    const s = new MemStorage();
    const box = new FoodLogOutbox(s);
    box.enqueueUpsert(entry("a1234567"));
    box.enqueueUpsert(entry("b1234567"));
    const r = await box.flush(new FoodLogApi({ url: "u", token: "t", fetchImpl: fakeFetch(() => reply) }));
    assert.equal(r.sent.length, 0);
    assert.equal(r.remaining, 2);
    assert.deepEqual(new FoodLogOutbox(s).pending().map((o) => o.entry.id), ["a1234567", "b1234567"]);
    assert.deepEqual(box.failed(), []);
  });
}

test("HTTP 4xx keeps queue", async () => {
  const s = new MemStorage();
  const box = new FoodLogOutbox(s);
  box.enqueueUpsert(entry("a1234567"));
  const f = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const r = await box.flush(new FoodLogApi({ url: "u", token: "t", fetchImpl: f }));
  assert.equal(r.remaining, 1);
  assert.equal(box.pending().length, 1);
});

test("config load/save trims and requires both fields", () => {
  const s = new MemStorage();
  assert.equal(FoodLogConfig.load(s), null);
  FoodLogConfig.save(s, { url: " https://x/exec ", token: " t " });
  assert.deepEqual(FoodLogConfig.load(s), { url: "https://x/exec", token: "t" });
  s.setItem("foodlog.config.v1", "{bad");
  assert.equal(FoodLogConfig.load(s), null);
});
