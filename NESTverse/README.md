# NESTverse v0.1 — Network foundation

One network. Many independent minds and services. This is an **offline, in-memory prototype** in its own directory inside NESTstack. It does not change or connect to NESTeq, the gateway, an existing database, Discord, or an LLM. No deployment or migration is required.

## Run the first test network

Requires Node.js 22+. There are no dependencies or credentials.

```sh
cd NESTverse
npm test
npm run demo
```

The demo simulates a human greeting Alex, Alex requesting a bounded task from Buttercup, Buttercup returning a scripted result, and a Discord service passing an interaction event. All data is fictional; Discord IDs are placeholders and no bot is connected.

## What's implemented

- A fixed registry of companion, service and human participants. Realm labels represent administrative groupings, not memory access.
- A transport-neutral NESTlink broker: direct events, default-deny directed grants, task-specific delegation, and isolated inboxes.
- An explicit **trusted** session-binding boundary, so the sender comes from the authenticated session, not the event payload.
- Event expiry, bounded retention and inboxes, per-sender idempotency, acknowledgements, causal hop limits and task completion correlation.
- A Discord adapter contract. It only accepts a configured guild/channel/event mapping and forwards metadata (no message body, attachment or author ID). Broker policy still applies.
- A payload-free server-side operator snapshot suitable for a future NESTworld projection.
- Automated tests for boundaries, event flow, replay, expiry and permission denial.

## Structure

```
NESTverse/
  src/network.mjs          Registry + NESTlink kernel
  src/discord-adapter.mjs  Metadata-only Discord ingress adapter
  demo/run.mjs             Offline simulated network
  test/network.test.mjs   Deterministic boundary and flow tests
  docs/architecture.md    Integration plan and production gates
```

## Trust boundary

`openSession(verifiedAgentId)` and `inspect()` are privileged **internal** functions, not endpoints. In production a gateway must authenticate a human or service, verify the agent identity/authorisation against its registry, and bind the result to a session before calling the broker. Never expose this method as a route that accepts a requested identity from an untrusted client. The local demo deliberately calls it directly with preconfigured identities.

`ingestVerified()` similarly requires a trusted bot wrapper that has authenticated the Discord gateway event or verified an interaction/webhook. It does not perform Discord signature verification itself. A task request is data, never permission to execute an action. External effects require a separate trusted tool executor with least-privilege policy and appropriate human approval.

## What isn't built yet

Durable storage, multi-process delivery, real agent/model invocation, persistent authenticated credentials, bot installation/connectivity, Discord signature verification, network-wide and per-agent scheduling budgets, automatic execution of tasks, human approval UX, live world rendering, and publishing shared knowledge. Restarting loses the in-memory events; idempotency only lasts until expiry. Hop limits constrain declared causal chains, not unrelated root events. No cross-agent memory access is provided by this kernel.

See [architecture](docs/architecture.md) for the migration plan. Do not point this demo at a production token or memory store.
