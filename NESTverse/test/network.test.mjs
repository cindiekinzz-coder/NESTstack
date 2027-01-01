import test from "node:test";
import assert from "node:assert/strict";
import { createNetwork } from "../src/network.mjs";
import { createDiscordAdapter } from "../src/discord-adapter.mjs";

function fixture(config = {}) {
  let time = 1000;
  const net = createNetwork({
    agents: [
      { id: "fox", name: "Fox", kind: "human", realm: "commons" },
      { id: "alex", name: "Alex", kind: "companion", realm: "nest" },
      { id: "shadow", name: "Shadow", kind: "companion", realm: "woods" },
      { id: "bot", name: "Bot", kind: "service", realm: "arcade" }
    ],
    grants: [
      { from: "fox", to: "alex", type: "message.sent" },
      { from: "alex", to: "fox", type: "message.sent" },
      { from: "alex", to: "shadow", type: "task.requested", task: "review" },
      { from: "shadow", to: "alex", type: "task.completed" },
      { from: "bot", to: "alex", type: "discord.event" }
    ],
    now: () => time, defaultTtlMs: 50, maxTtlMs: 100, ...config
  });
  return {
    net, fox: net.openSession("fox"), alex: net.openSession("alex"), shadow: net.openSession("shadow"),
    bot: net.openSession("bot"), advance: ms => { time += ms; }
  };
}
const greeting = (key = "greet", overrides = {}) => ({
  to: "alex", type: "message.sent", payload: { text: "hello" }, idempotencyKey: key, ...overrides
});
const denied = (fn, code = "FORBIDDEN") => assert.throws(fn, e => e.code === code);

test("directory contains only the intentional public registry fields", () => {
  const { fox } = fixture();
  assert.deepEqual(Object.keys(fox.directory()[0]).sort(), ["id", "kind", "name", "realm"]);
  const d = fox.directory(); d[0].name = "mutated";
  assert.equal(fox.directory()[0].name, "Fox");
});
test("reject duplicate identities and unknown participants", () => {
  const { net } = fixture();
  denied(() => net.openSession("unknown"));
  denied(() => createNetwork({ agents: [
    { id: "fox", name: "A", kind: "human", realm: "a" },
    { id: "fox", name: "B", kind: "human", realm: "b" }
  ] }), "INVALID_INPUT");
});
test("only the destination can read or acknowledge a direct event", () => {
  const { fox, alex, shadow } = fixture();
  const e = fox.publish(greeting());
  assert.deepEqual(alex.inbox(), [e]);
  assert.deepEqual(shadow.inbox(), []);
  assert.deepEqual(fox.inbox(), []);
  denied(() => shadow.acknowledge(e.id));
  alex.acknowledge(e.id);
  assert.deepEqual(alex.inbox(), []);
});
test("sender spoofing is rejected rather than silently accepted", () => {
  const { shadow } = fixture();
  denied(() => shadow.publish({ ...greeting(), from: "fox" }), "INVALID_INPUT");
  denied(() => shadow.publish(greeting()));
});
test("unexpected payload properties and oversized payloads are rejected", () => {
  const { fox } = fixture();
  denied(() => fox.publish(greeting("one", { payload: { text: "ok", privateMemory: "no" } })), "INVALID_INPUT");
  denied(() => fox.publish(greeting("two", { payload: { text: "x".repeat(2001) } })), "INVALID_INPUT");
});
test("idempotency returns original event, even after acknowledgement", () => {
  const { fox, alex } = fixture();
  const first = fox.publish(greeting());
  alex.acknowledge(first.id);
  assert.deepEqual(fox.publish(greeting()), first);
  assert.equal(alex.inbox().length, 0);
  denied(() => fox.publish(greeting("greet", { payload: { text: "changed" } })), "CONFLICT");
});
test("returned events cannot mutate the stored payload", () => {
  const { fox, alex } = fixture();
  const e = fox.publish(greeting()); e.payload.text = "tampered";
  assert.equal(alex.inbox()[0].payload.text, "hello");
  alex.inbox()[0].payload.text = "also tampered";
  assert.equal(alex.inbox()[0].payload.text, "hello");
});
test("expiry removes events and releases bounded capacity", () => {
  const { net, fox, alex, advance } = fixture({ maxEvents: 1, maxInbox: 1 });
  fox.publish(greeting("one"));
  denied(() => fox.publish(greeting("two")), "CAPACITY");
  advance(50);
  assert.equal(alex.inbox().length, 0);
  assert.equal(net.inspect().retainedEvents, 0);
  fox.publish(greeting("two"));
  assert.equal(alex.inbox().length, 1);
});
test("inbox capacity is bounded separately from ledger capacity", () => {
  const { fox, alex } = fixture({ maxEvents: 3, maxInbox: 1 });
  const first = fox.publish(greeting("one"));
  denied(() => fox.publish(greeting("two")), "CAPACITY");
  alex.acknowledge(first.id);
  fox.publish(greeting("two"));
  assert.equal(alex.inbox().length, 1);
});
test("hop budget and parent TTL cap causal chains", () => {
  const { fox, alex, advance } = fixture({ maxHops: 1 });
  const root = fox.publish(greeting("root", { ttlMs: 20 }));
  advance(10);
  const response = alex.publish({ to: "fox", type: "message.sent", payload: { text: "reply" },
    causationId: root.id, idempotencyKey: "reply", ttlMs: 100 });
  assert.equal(response.hops, 1);
  assert.equal(response.expiresAt, root.expiresAt);
  denied(() => fox.publish(greeting("bad", { causationId: response.id })), "HOP_LIMIT");
  advance(10);
  assert.deepEqual(fox.inbox(), []);
});
test("a participant cannot claim a cause belonging to another inbox", () => {
  const { fox, alex, shadow } = fixture();
  const e = fox.publish(greeting());
  denied(() => shadow.publish({ to: "alex", type: "task.completed", payload: { status: "succeeded", summary: "no" },
    idempotencyKey: "bad", causationId: e.id }));
  denied(() => alex.publish({ to: "fox", type: "message.sent", payload: { text: "no" },
    idempotencyKey: "missing", causationId: "event-999" }));
});
test("task grants are limited to named tasks and completions must match", () => {
  const { alex, shadow } = fixture();
  const req = { to: "shadow", type: "task.requested", payload: { task: "review", description: "Review a design" },
    idempotencyKey: "task-1" };
  denied(() => alex.publish({ ...req, payload: { task: "delete-files", description: "Not permitted" } }));
  const task = alex.publish(req);
  const completed = { to: "alex", type: "task.completed", payload: { status: "succeeded", summary: "reviewed" },
    idempotencyKey: "done" };
  denied(() => shadow.publish(completed));
  const result = shadow.publish({ ...completed, causationId: task.id });
  assert.equal(result.causationId, task.id);
  assert.deepEqual(shadow.publish({ ...completed, causationId: task.id }), result);
  denied(() => shadow.publish({ ...completed, idempotencyKey: "again", causationId: task.id }), "CONFLICT");
});
test("no implicit knowledge publication or cross-realm access", () => {
  const { alex, shadow } = fixture();
  denied(() => alex.publish({ to: "shadow", type: "knowledge.proposed",
    payload: { title: "A lesson", summary: "A general insight", sourceRef: "source-1" }, idempotencyKey: "knowledge" }));
  assert.deepEqual(shadow.inbox(), []);
});
test("Discord integration routes only allowed guild/channel/event and strips raw data", () => {
  const { bot, alex } = fixture();
  const adapter = createDiscordAdapter(bot, [{ guildId: "100", channelId: "200", kind: "message.created", to: "alex" }]);
  const data = { guildId: "100", channelId: "200", kind: "message.created", eventId: "300", text: "never exported", authorId: "123" };
  const e = adapter.ingestVerified(data);
  assert.deepEqual(e.payload, { guildId: "100", channelId: "200", kind: "message.created" });
  assert.deepEqual(adapter.ingestVerified(data), e);
  assert.equal(alex.inbox().length, 1);
  denied(() => adapter.ingestVerified({ ...data, channelId: "999" }));
  denied(() => adapter.ingestVerified({ ...data, guildId: "999" }));
  denied(() => adapter.ingestVerified({ ...data, kind: "event.created" }));
});
test("Discord adapter binding cannot override core grants", () => {
  const { bot } = fixture();
  const adapter = createDiscordAdapter(bot, [{ guildId: "100", channelId: "200", kind: "message.created", to: "shadow" }]);
  denied(() => adapter.ingestVerified({ guildId: "100", channelId: "200", kind: "message.created", eventId: "300" }));
});
test("operator inspection contains no payload or private credentials", () => {
  const { fox, net } = fixture();
  fox.publish(greeting("s", { payload: { text: "secret-message-content" } }));
  assert(!JSON.stringify(net.inspect()).includes("secret-message-content"));
  assert.equal(net.inspect().pendingByParticipant.find(x => x.agentId === "alex").pending, 1);
});
