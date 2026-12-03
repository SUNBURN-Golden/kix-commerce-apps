import { FIXTURE_ACTION_NAMES, KIX_SDK_0_CONSUMPTION_DIGESTS } from "./pin-display.js";
import { OPENAPI_INTEGRATION_GATE_PIN } from "./integration-gate-pin.js";
import { OPENAPI_CONTRACT_PIN, PINNED_ACTIONS } from "./openapi-contract-pin.js";
import { requireSdkPin, VENDORED_SDK_PIN_INPUTS } from "./sdk-pin.js";
import { ProtocolError } from "./types.js";

export { KIX_SDK_0_CONSUMPTION_DIGESTS, type SdkConsumptionDigests } from "./pin-display.js";

const pin = requireSdkPin();
if (pin.producerMergeSha !== OPENAPI_CONTRACT_PIN.protocolMainSha ||
    pin.producerMergeSha !== OPENAPI_INTEGRATION_GATE_PIN.protocolMergeSha) {
  throw new ProtocolError("The SDK and OpenAPI pins must consume the same protocol merge.");
}
// requireSdkPin gates these bytes through the existing load-time assertSdkPin.
const manifest = JSON.parse(VENDORED_SDK_PIN_INPUTS.manifestRaw) as {
  vectors: readonly { name: string; sha256: string }[];
};

const vectorDigest = manifest.vectors.map((vector) => `${vector.name}:${vector.sha256}`).join(" ");
if (KIX_SDK_0_CONSUMPTION_DIGESTS.vectorDigest !== vectorDigest) {
  throw new ProtocolError("The displayed SDK vector digests must match the verified manifest.");
}
if (FIXTURE_ACTION_NAMES.length !== PINNED_ACTIONS.length ||
    FIXTURE_ACTION_NAMES.some((action, index) => action !== PINNED_ACTIONS[index])) {
  throw new ProtocolError("The displayed action names must match the verified catalogue.");
}
