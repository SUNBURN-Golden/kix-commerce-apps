import { COMMAND_SCHEMAS, type CommandName } from "#kix-sdk-0/catalogue";
import { requireIntegrationGatePin } from "./integration-gate-pin.js";
import { buildLocalCallEnvelope } from "./local-call.js";
import { requireOpenApiContractPin } from "./openapi-contract-pin.js";

export { dispatchResaleRead, ResaleRecoveryAttempts } from "./resale-read-transport.node.js";
export { qualifiedFixtureCommand } from "./commerce-fixture-qualification.js";

export function requireHttpPins(): void {
  requireOpenApiContractPin();
  requireIntegrationGatePin();
}

export { buildLocalCallEnvelope };

export function isHttpLocalCallAction(action: string): boolean {
  return COMMAND_SCHEMAS[action as CommandName].required?.includes("domain") === true;
}
