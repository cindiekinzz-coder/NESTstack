/**
 * Adapter for a bot YOU control. Call only after you receive a verified
 * Discord gateway event or authenticate an interaction/webhook upstream.
 * No Discord token, network request or message content is handled here.
 */
import { NetworkError } from "./network.mjs";

const SNOWFLAKE = /^\d{1,20}$/;
const isSnowflake = x => typeof x === "string" && SNOWFLAKE.test(x);
const KINDS = new Set(["message.created", "interaction.received", "event.created"]);

export function createDiscordAdapter(session, bindings) {
  if (!session || typeof session.publish !== "function" || !Array.isArray(bindings)) {
    throw new NetworkError("INVALID_INPUT", "Invalid Discord adapter configuration");
  }
  const routes = new Map();
  for (const binding of bindings) {
    if (!isSnowflake(binding.guildId) || !isSnowflake(binding.channelId) || !KINDS.has(binding.kind) || typeof binding.to !== "string") {
      throw new NetworkError("INVALID_INPUT", "Invalid Discord binding");
    }
    const route = JSON.stringify([binding.guildId, binding.channelId, binding.kind]);
    if (routes.has(route)) throw new NetworkError("INVALID_INPUT", "Duplicate Discord route");
    routes.set(route, binding.to);
  }
  return Object.freeze({
    ingestVerified({ guildId, channelId, kind, eventId } = {}) {
      if (![guildId, channelId, eventId].every(isSnowflake) || !KINDS.has(kind)) {
        throw new NetworkError("INVALID_INPUT", "Invalid Discord event");
      }
      const route = JSON.stringify([guildId, channelId, kind]);
      const to = routes.get(route);
      if (!to) throw new NetworkError("FORBIDDEN", "No permitted Discord route");
      // No author ID, text, attachment, or data fetched from the Discord API.
      return session.publish({
        to, type: "discord.event", payload: { guildId, channelId, kind },
        idempotencyKey: "discord:" + kind + ":" + guildId + ":" + channelId + ":" + eventId
      });
    }
  });
}
