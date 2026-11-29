import type { ResaleRecoveryAttempts as NodeAttempts } from "./resale-read-transport.node.js";
import type { CommerceJourneyCall, JourneyProof } from "./commerce-journey-command.js";
import type { FixtureResaleRead, ResaleReadRequest, ResaleReadResult } from "./resale-market-reads.js";
import { ProtocolError } from "./types.js";

export function requireHttpPins(): void {
  // Browser HTTP uses the transport observation boundary. Gate commands require Node.
}

export function buildLocalCallEnvelope(_input: unknown): never {
  throw new ProtocolError("HTTP local calls require Node loopback.", "NOT_BOUND");
}

export function isHttpLocalCallAction(_action: string): boolean {
  return false;
}

export function qualifiedFixtureCommand(_input: CommerceJourneyCall, _evidence: WeakMap<CommerceJourneyCall, JourneyProof>): never {
  throw new ProtocolError("Fixture HTTP writes require Node loopback.", "NOT_BOUND");
}

export async function dispatchResaleRead<Q extends FixtureResaleRead>(
  request: ResaleReadRequest<Q>, _exchange: unknown, _attempts?: NodeAttempts,
): Promise<ResaleReadResult<Q>> {
  return { kind: "NOT_BOUND", query: request.query, reason: "Fixture HTTP reads require Node loopback." } as ResaleReadResult<Q>;
}

export class ResaleRecoveryAttempts {
  begin(): never { throw new ProtocolError("Fixture HTTP writes require Node loopback.", "NOT_BOUND"); }
}
