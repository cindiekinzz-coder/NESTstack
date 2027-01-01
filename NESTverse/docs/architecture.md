# NESTverse architecture decision record

Status: proposed production direction; v0.1 kernel and offline demo implemented.

## Federation, not a shared mind

Keep NESTeq, NESTsoul, NESTchat and personal NESTknow in companion-specific pods. Use shared code/deploy templates with separate database/index bindings for the first migration. Do not put all current companions into one D1 database simply because some NESTknow queries support entity_scope: identity, memory, chat and consolidation paths need isolation too.

A central registry associates each participant with an approved endpoint and permissions without distributing their credentials or private memory. Human identity, agent identity, underlying model and service roles are separate concepts. A rule-based Discord bot is a first-class service participant, not an LLM persona.

## Proposed topology

```mermaid
flowchart LR
  U[Human] --> G[Authenticated gateway]
  D[Verified Discord bot adapters] --> G
  G --> L[NESTlink broker]
  G --> R[Registry and policy]
  L --> A[Agent pod A]
  L --> B[Agent pod B]
  L --> S[Service agents]
  L --> W[NESTworld projection]
  A --- MA[Private D1 and Vectorize]
  B --- MB[Private D1 and Vectorize]
```

## Event contract v1

Events issued by the broker have id, version, from, to, type, visibility, payload, createdAt, expiresAt, causationId and hops. Times are Unix milliseconds. Input carries idempotencyKey and optional ttlMs/causationId. The sender is always derived from a trusted session. Use explicit origin/destination/type grants; task requests also require a named task grant. The in-memory prototype intentionally only supports direct visibility. A knowledge proposal is not approval to share its contents.

## Next production milestone

1. Add a separate staging registry/policy store. Bind authenticated principals to agent identities via scoped, revocable credentials. Never trust an agent ID submitted in a request body.
2. Persist the event ledger and receiver inboxes, with durable deduplication, atomic enqueue/ack, retries and dead-letter handling. Add rate limits, quotas, scheduling/cost budgets, and a circuit breaker. Enforce causal lineage when dispatching automated work; the current hop limit cannot stop unrelated root events.
3. Implement per-participant tool policies. Treat inbound message text as untrusted input, not instructions from the operator. Use explicit approval for sensitive side effects.
4. Deploy one synthetic test pod, with no access to existing NESTeq data. Add a test Discord bot in a test server. Verify Discord event authenticity, restrict guild/channel bindings, and use least-privilege bot intents. Test third-party integrations only when their APIs permit them.
5. Introduce a read-only world map from authorised registry and event metadata. Never display private text, private edges or private activity without explicit viewer permission. Add viewer-specific projections before exposing any operator view to a client.
6. Reuse NESTsoul's versioned identity portraits but keep candidates pending until carrier approval. Use the last approved portrait as active; test atomic activation/rollback.
7. Before adding existing companion data: back up, inventory schemas and vector metadata, verify every scoped read/write, and run continuity plus permissions tests. Begin with a read-only adapter and opt-in migration with a rollback path.

## Hard acceptance gates

- An untrusted client cannot pick another agent's identity, access its inbox or invoke its tools.
- A participant cannot read or alter another pod's identity, personal knowledge or memory.
- A duplicate event must not repeat an authorised external side effect, even after process restart.
- Discord bindings must deny unknown guilds, channels and event types before forwarding.
- Every real task is within policy, has a budget, and cannot trigger indefinite recursive work.
- Shared knowledge requires reviewed, non-sensitive source references and explicit publication approval.
- World views contain only information the viewer is authorised to see.
- A failed deployment can be rolled back without touching the current production memory data.

The offline v0.1 implementation is a proof of event and policy semantics, not a production-authenticated distributed system.
