/**
 * NESTverse v0.1 — transport-neutral network kernel.
 *
 * All data is in-memory. No LLM, Discord or private memory access.
 * openSession() is an INTERNAL trust boundary: the caller must authenticate
 * and authorise the principal before invoking it. Never expose it as an API.
 */
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
const SNOWFLAKE = /^\d{1,20}$/;
const KINDS = new Set(["companion", "service", "human"]);
const TYPES = new Set(["message.sent", "task.requested", "task.completed", "knowledge.proposed", "discord.event"]);
const DISCORD_KINDS = new Set(["message.created", "interaction.received", "event.created"]);

export class NetworkError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "NetworkError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new NetworkError(code, message);
}
function object(value, keys, required = keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail("INVALID_INPUT", "Expected a plain object");
  }
  for (const k of Object.keys(value)) if (!keys.includes(k)) fail("INVALID_INPUT", "Unexpected field: " + k);
  for (const k of required) if (!Object.hasOwn(value, k)) fail("INVALID_INPUT", "Missing field: " + k);
}
function str(value, name, max = 1000) {
  if (typeof value !== "string" || !value.trim() || value.length > max) fail("INVALID_INPUT", "Invalid " + name);
  return value;
}
function id(value, name = "id") {
  if (typeof value !== "string" || !ID.test(value)) fail("INVALID_INPUT", "Invalid " + name);
  return value;
}
function key(value, name = "key") {
  if (typeof value !== "string" || !KEY.test(value)) fail("INVALID_INPUT", "Invalid " + name);
  return value;
}
function boundedInt(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail("INVALID_INPUT", "Invalid " + name);
  return value;
}
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function payloadFor(type, p) {
  switch (type) {
    case "message.sent":
      object(p, ["text"]);
      return { text: str(p.text, "text", 2000) };
    case "task.requested":
      object(p, ["task", "description"]);
      return { task: id(p.task, "task"), description: str(p.description, "description", 1000) };
    case "task.completed":
      object(p, ["status", "summary"]);
      if (!["succeeded", "declined", "failed"].includes(p.status)) fail("INVALID_INPUT", "Invalid task status");
      return { status: p.status, summary: str(p.summary, "summary", 1000) };
    case "knowledge.proposed":
      object(p, ["title", "summary", "sourceRef"]);
      return { title: str(p.title, "title", 120), summary: str(p.summary, "summary", 1000), sourceRef: str(p.sourceRef, "sourceRef", 200) };
    case "discord.event":
      object(p, ["guildId", "channelId", "kind"]);
      if (typeof p.guildId !== "string" || !SNOWFLAKE.test(p.guildId) ||
          typeof p.channelId !== "string" || !SNOWFLAKE.test(p.channelId) ||
          !DISCORD_KINDS.has(p.kind)) fail("INVALID_INPUT", "Invalid Discord event metadata");
      return { guildId: p.guildId, channelId: p.channelId, kind: p.kind };
    default:
      fail("INVALID_INPUT", "Unsupported event type");
  }
}

/**
 * Fixed configuration is owned by a trusted operator, never by a model.
 * An explicit directed grant is required for every message. Grants are
 * transport-independent, and no agent can create or expand its own grants.
 */
export function createNetwork({ agents, grants = [], now = Date.now,
  defaultTtlMs = 300_000, maxTtlMs = 3_600_000,
  maxHops = 4, maxEvents = 1000, maxInbox = 100 } = {}) {
  if (!Array.isArray(agents) || !agents.length || !Array.isArray(grants)) fail("INVALID_INPUT", "Invalid network configuration");
  boundedInt(maxTtlMs, "maxTtlMs", 1, 86_400_000);
  boundedInt(defaultTtlMs, "defaultTtlMs", 1, maxTtlMs);
  boundedInt(maxHops, "maxHops", 0, 32);
  boundedInt(maxEvents, "maxEvents", 1, 100_000);
  boundedInt(maxInbox, "maxInbox", 1, maxEvents);
  if (typeof now !== "function") fail("INVALID_INPUT", "Invalid clock");

  const registry = new Map();
  const rules = new Map();
  const events = new Map();
  const dedupe = new Map();
  let sequence = 0;

  for (const a of agents) {
    object(a, ["id", "name", "kind", "realm"]);
    const record = {
      id: id(a.id), name: str(a.name, "name", 100),
      kind: a.kind, realm: id(a.realm, "realm")
    };
    if (!KINDS.has(record.kind)) fail("INVALID_INPUT", "Invalid participant kind");
    if (registry.has(record.id)) fail("INVALID_INPUT", "Duplicate participant");
    registry.set(record.id, record);
  }
  for (const g of grants) {
    object(g, ["from", "to", "type", "task"], ["from", "to", "type"]);
    if (!registry.has(g.from) || !registry.has(g.to) || g.from === g.to || !TYPES.has(g.type)) {
      fail("INVALID_INPUT", "Invalid grant");
    }
    // Task requests require a specific named task; broad grants are forbidden.
    if (g.type === "task.requested") id(g.task, "grant task");
    else if (Object.hasOwn(g, "task")) fail("INVALID_INPUT", "Unexpected grant task");
    const grantKey = JSON.stringify([g.from, g.to, g.type, g.task ?? null]);
    rules.set(grantKey, { from: g.from, to: g.to, type: g.type, ...(g.task ? { task: g.task } : {}) });
  }

  function prune(t) {
    for (const [eventId, entry] of events) {
      if (entry.event.expiresAt <= t) {
        events.delete(eventId);
        dedupe.delete(entry.dedupeKey);
      }
    }
  }
  function currentTime() {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0) fail("INVALID_INPUT", "Invalid network clock");
    prune(t);
    return t;
  }
  function send(from, input) {
    object(input, ["to", "type", "payload", "idempotencyKey", "causationId", "ttlMs"],
      ["to", "type", "payload", "idempotencyKey"]);
    const to = id(input.to, "destination");
    if (!registry.has(to)) fail("FORBIDDEN", "Destination not permitted");
    const type = input.type;
    if (!TYPES.has(type)) fail("INVALID_INPUT", "Unsupported event type");
    const payload = payloadFor(type, input.payload);
    const grantKey = JSON.stringify([from, to, type, type === "task.requested" ? payload.task : null]);
    if (!rules.has(grantKey)) fail("FORBIDDEN", "No explicit grant for this event");
    const messageKey = key(input.idempotencyKey, "idempotency key");
    const dedupeKey = JSON.stringify([from, messageKey]);
    const ttlMs = input.ttlMs === undefined ? defaultTtlMs : boundedInt(input.ttlMs, "ttlMs", 1, maxTtlMs);
    const causeId = input.causationId === undefined ? null : key(input.causationId, "causationId");
    const t = currentTime();
    const signature = JSON.stringify({ to, type, payload, causeId, ttlMs });
    const old = dedupe.get(dedupeKey);
    if (old) {
      const existing = events.get(old);
      if (existing.signature !== signature) fail("CONFLICT", "Idempotency key already used for a different event");
      return copy(existing.event);
    }

    let hops = 0;
    let expiresAt = t + ttlMs;
    let parent = null;
    if (causeId !== null) {
      parent = events.get(causeId)?.event;
      // A sender may only continue an event actually delivered to them.
      if (!parent || parent.to !== from) fail("FORBIDDEN", "Causation event unavailable");
      hops = parent.hops + 1;
      if (hops > maxHops) fail("HOP_LIMIT", "Causation hop limit reached");
      expiresAt = Math.min(expiresAt, parent.expiresAt);
    }
    if (type === "task.completed" &&
        (!parent || parent.type !== "task.requested" || parent.from !== to)) {
      fail("FORBIDDEN", "Completion must reply to a task received from the destination");
    }
    if (type === "task.completed" && [...events.values()].some(e => e.event.type === "task.completed" && e.event.causationId === causeId)) {
      fail("CONFLICT", "Task already has a completion");
    }
    if (events.size >= maxEvents) fail("CAPACITY", "Network event capacity reached");
    const unread = [...events.values()].filter(e => e.event.to === to && !e.acked).length;
    if (unread >= maxInbox) fail("CAPACITY", "Destination inbox full");
    const event = {
      id: "event-" + (++sequence), version: 1, from, to, type,
      visibility: "direct", payload, createdAt: t, expiresAt,
      causationId: causeId, hops
    };
    events.set(event.id, { event, signature, dedupeKey, acked: false });
    dedupe.set(dedupeKey, event.id);
    return copy(event);
  }

  function openSession(verifiedAgentId) {
    if (!registry.has(verifiedAgentId)) fail("FORBIDDEN", "Unknown authenticated principal");
    // Bind identity server-side. Do not expose this constructor over transport.
    return Object.freeze({
      id: verifiedAgentId,
      publish: input => send(verifiedAgentId, input),
      inbox: () => {
        currentTime();
        return [...events.values()].filter(e => e.event.to === verifiedAgentId && !e.acked).map(e => copy(e.event));
      },
      acknowledge: eventId => {
        currentTime();
        const entry = events.get(eventId);
        if (!entry || entry.event.to !== verifiedAgentId) fail("FORBIDDEN", "Event unavailable");
        entry.acked = true; // retained until TTL for dedupe and causation
        return true;
      },
      directory: () => [...registry.values()].map(copy)
    });
  }

  // Server-side operator view, no message text, private memories or credentials.
  function inspect() {
    currentTime();
    return {
      participants: [...registry.values()].map(copy),
      grants: [...rules.values()].map(copy),
      retainedEvents: events.size,
      pendingByParticipant: [...registry.keys()].map(agentId => ({
        agentId, pending: [...events.values()].filter(e => e.event.to === agentId && !e.acked).length
      }))
    };
  }

  return Object.freeze({ openSession, inspect });
}
