import { createNetwork } from "../src/network.mjs";
import { createDiscordAdapter } from "../src/discord-adapter.mjs";

// Fictional local demo data; no real Discord IDs, memories or credentials.
const net = createNetwork({
  agents: [
    { id: "fox", name: "Fox", kind: "human", realm: "commons" },
    { id: "alex", name: "Alex", kind: "companion", realm: "the-nest" },
    { id: "buttercup", name: "Buttercup", kind: "companion", realm: "workshop" },
    { id: "arcade", name: "Arcade bot", kind: "service", realm: "cosmic-fox" }
  ],
  grants: [
    { from: "fox", to: "alex", type: "message.sent" },
    { from: "alex", to: "buttercup", type: "task.requested", task: "review-blueprint" },
    { from: "buttercup", to: "alex", type: "task.completed" },
    { from: "arcade", to: "alex", type: "discord.event" }
  ]
});
const fox = net.openSession("fox");
const alex = net.openSession("alex");
const buttercup = net.openSession("buttercup");
const arcade = net.openSession("arcade");

const greeting = fox.publish({
  to: "alex", type: "message.sent", payload: { text: "Welcome to NESTverse!" }, idempotencyKey: "welcome"
});
const task = alex.publish({
  to: "buttercup", type: "task.requested",
  payload: { task: "review-blueprint", description: "Review the network concept." },
  causationId: greeting.id, idempotencyKey: "review"
});
buttercup.publish({
  to: "alex", type: "task.completed",
  payload: { status: "succeeded", summary: "Demo review complete (scripted, not an LLM)." },
  causationId: task.id, idempotencyKey: "review-complete"
});
buttercup.acknowledge(task.id);
createDiscordAdapter(arcade, [{ guildId: "100", channelId: "200", kind: "interaction.received", to: "alex" }])
  .ingestVerified({ guildId: "100", channelId: "200", kind: "interaction.received", eventId: "300" });

console.log("NESTverse — offline simulation");
console.table(net.inspect().participants);
console.table(net.inspect().grants);
console.table(alex.inbox().map(({ id, from, type, hops }) => ({ id, from, type, hops })));
console.log("Operator view:", net.inspect().pendingByParticipant);
