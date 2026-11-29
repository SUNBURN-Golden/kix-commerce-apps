import type { CommandName } from "#kix-sdk-0/catalogue";
import { FIXTURE_PINNED_ACTIONS_LITERAL_V3 } from "./fixture-action-names.js";

/** Consumer metadata shown in fixture observations and handoff packets. */
export const OPENAPI_CONTRACT_DISPLAY = {
  protocolRepo: "SUNBURN-Golden/kix-protocol",
  protocolMainSha: "621f2e262ebb309e9c5534711a207007e3274aee",
  openApiFileSha256: "768aabd8e756d789a20d7b2fb65c20076017eadc8e8dfafe0b9d13ef7ae7f77d",
  infoVersion: "0.3-rc1+sha256:ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
  sourceProtocolContractSha256: "ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
} as const;

export const OPENAPI_INTEGRATION_GATE_DISPLAY = {
  protocolMergeSha: OPENAPI_CONTRACT_DISPLAY.protocolMainSha,
  protocolFeatureSha: "1969dd00b42feb8b6ab8b0c0c66d1a543ecc8dec",
  openApiFileSha256: "47bd95d249019adfe6cd04ccb52fd751e3279e5fa0fff658f1b8fd1bb66e3dbc",
  infoVersion:
    "0.3-rc1-integration-gate+sha256:ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
  sourceProtocolContractSha256: OPENAPI_CONTRACT_DISPLAY.sourceProtocolContractSha256,
  contractOnlyOpenApiFileSha256: OPENAPI_CONTRACT_DISPLAY.openApiFileSha256,
  liveHttpServerMode: "non-production-local-integration",
  requestTimeoutSeconds: 5,
  commandCount: 94,
} as const;

export const SDK_DISPLAY = {
  producerRepo: OPENAPI_CONTRACT_DISPLAY.protocolRepo,
  producerMergeSha: OPENAPI_CONTRACT_DISPLAY.protocolMainSha,
  manifestSha256: "3b4b8dafb0c9339f4a4e82866b1fb79d55fa61d4e73b0f9923a0e13aef6b2da8",
  profileKind: "SEMANTIC_CONFORMANCE",
  profileRevision: "read-model-reference-1",
  profileSha256: "a80f14f0a1ad12ca4c282f2ecf3f81822c567dd936ec20734e0733b3d5e82f00",
  grants: "none",
  catalogueSha256: "65cef827fa82b137e46b66f4302f2673f512ec26484910cf5de9d9f65f387b9a",
} as const;

export interface SdkConsumptionDigests {
  readonly sdkDigest: string;
  readonly manifestDigest: string;
  readonly vectorDigest: string;
}

export const KIX_SDK_0_CONSUMPTION_DIGESTS: SdkConsumptionDigests = Object.freeze({
  sdkDigest: SDK_DISPLAY.catalogueSha256,
  manifestDigest: SDK_DISPLAY.manifestSha256,
  vectorDigest: "canonical-encoding:3446c13847bb153df06c1d5d3b7f09cd3b1648ac10bb0cc76d7b65c7014e99c2 mixed-input:9e2441ddefc22a2f8c7be230436620908b735b128b9445b7a5a916e4d86a2e19",
});

export const FIXTURE_ACTION_NAMES: readonly CommandName[] = FIXTURE_PINNED_ACTIONS_LITERAL_V3;
const fixtureActions = new Set<string>(FIXTURE_ACTION_NAMES);
export function isFixtureAction(value: string): value is CommandName {
  return fixtureActions.has(value);
}

export const PINNED_PROTOCOL_DOMAIN = "kix:fixture:lifecycle:0.3" as const;

/** Single placeholder path. Not a published HTTP service. */
export const CONTRACT_ONLY_LOCAL_CALL_PATH = "/x-kix-contract-only/local-call" as const;

/** OpenAPI grammar slot on the placeholder path. Not a published protocol method. */
export const CONTRACT_ONLY_LOCAL_CALL_METHOD = "POST" as const;

export const LOCAL_CALL_PARAMETER_NAMES = ["operationId", "actor", "action", "body"] as const;

export const INTEGRATION_GATE_HEALTH_PATH = "/health" as const;
export const INTEGRATION_GATE_READY_PATH = "/ready" as const;
export const INTEGRATION_GATE_TRANSPORT = "integration-gate" as const;
export const INTEGRATION_GATE_LOOPBACK_HOST = "127.0.0.1" as const;

