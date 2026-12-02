import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { planner } from "../server/planner/index.ts";

const realFetch = globalThis.fetch;
const realKey = process.env.GROQ_API_KEY;
const ctx = { path: "/payments", customers: ["Coral Foods"] };

beforeEach(() => {
  process.env.GROQ_API_KEY = "test-key";
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = realKey;
});

const answering = (reply: unknown) => async () =>
  Response.json({ choices: [{ message: { content: typeof reply === "string" ? reply : JSON.stringify(reply) } }] });

test("groq: a structured reply becomes a plan", async () => {
  const steps = [{ action: "payments.retry", params: { paymentId: 4821, gateway: null } }];
  globalThis.fetch = answering({ outcome: "plan", intent: "Retry", message: "", steps });
  assert.deepEqual(await planner("please charge 4821 again", ctx), { planner: "groq", plan: { kind: "plan", intent: "Retry", steps } });
});

test("groq: the request meets the strict schema rules", async () => {
  let schema: any;
  globalThis.fetch = async (_url, init) => {
    const format = JSON.parse(String(init?.body)).response_format;
    assert.equal(format.json_schema.strict, true);
    schema = format.json_schema.schema;
    return new Response("", { status: 500 });
  };
  await planner("x", ctx);
  const walk = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
    }
    assert.ok(!("const" in node) && !("minimum" in node));
    Object.values(node).forEach(walk);
  };
  walk(schema);
});

test("groq: errors and unusable replies fall back to the rules", async () => {
  const bad: [string, typeof fetch][] = [
    ["401", async () => new Response("", { status: 401 })],
    ["429", async () => new Response("", { status: 429 })],
    ["offline", async () => { throw new TypeError("fetch failed"); }],
    ["not json", answering("sorry")],
    ["unknown action", answering({ outcome: "plan", intent: "", message: "", steps: [{ action: "payments.deleteAll", params: {} }] })],
  ];
  for (const [name, fake] of bad) {
    globalThis.fetch = fake;
    const out = await planner("retry #4821", ctx);
    assert.equal(out.planner, "rules", name);
    assert.ok(out.fallbackReason, name);
    assert.equal(out.plan.kind, "plan", name);
  }
});

test("groq: without a key nothing is sent", async () => {
  process.env.GROQ_API_KEY = " ";
  globalThis.fetch = async () => assert.fail("should not call the network");
  assert.equal((await planner("retry #4821", ctx)).planner, "rules");
});
