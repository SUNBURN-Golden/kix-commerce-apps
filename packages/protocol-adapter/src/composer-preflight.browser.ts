import type { LocalCallEnvelope, LocalCallInput } from "./local-call.js";
import { isFixtureAction, PINNED_PROTOCOL_DOMAIN } from "./pin-display.js";
import { isRecord } from "./record.js";
import { ProtocolError } from "./types.js";

/** The browser composes local stub views. Dispatch and catalogue verification live on Node. */
export function buildLocalCallEnvelope(input: LocalCallInput): LocalCallEnvelope {
  for (const key of ["operationId", "actor"] as const) {
    const id = input[key];
    if (typeof id !== "string" || id.length === 0 || id.length > 100 || id.trim() !== id) {
      throw new ProtocolError(`Invalid fixture ${key}.`);
    }
  }
  if (!isFixtureAction(input.action) || !isRecord(input.body) || input.body.domain !== PINNED_PROTOCOL_DOMAIN) {
    throw new ProtocolError("Invalid local fixture envelope.");
  }
  return { operationId: input.operationId, actor: input.actor, action: input.action, body: input.body };
}
