import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { KIX_SDK_0_PIN, OPENAPI_CONTRACT_PIN, OPENAPI_INTEGRATION_GATE_PIN } from "../src/index.js";
import { assertReviewedRevision, gateRequired } from "./support/reviewed-gate.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("live gate requirement", () => {
  it("skips only on a local run with nothing configured", () => {
    expect(gateRequired({})).toBe(false);
    expect(gateRequired({ KIX_REQUIRE_GATE: "1" })).toBe(true);
    expect(gateRequired({ KIX_PROTOCOL_ROOT: "/wrong/path" })).toBe(true);
    expect(gateRequired({ CI: "true" })).toBe(true);
    expect(gateRequired({ CI: "true", KIX_REQUIRE_GATE: "0" })).toBe(false);
  });
});

it("requires the clean reviewed merge commit and tree even when the feature head is available", () => {
  const pin = OPENAPI_INTEGRATION_GATE_PIN;
  expect(() => assertReviewedRevision(pin.protocolMergeSha, pin.protocolMergeTree, "")).not.toThrow();
  expect(() => assertReviewedRevision(pin.protocolFeatureSha, pin.protocolMergeTree, "")).toThrow(/not the reviewed merge/);
  expect(() => assertReviewedRevision(pin.protocolMergeSha, "0".repeat(40), "")).toThrow(/tree does not match/);
  expect(() => assertReviewedRevision(pin.protocolMergeSha, pin.protocolMergeTree, "?? extra")).toThrow(/dirty/);
});

describe("CI workflow", () => {
  it("checks out the gate at the pinned protocol merge and requires it in that job only", () => {
    const workflow = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
    const pinned = workflow.match(/KIX_PROTOCOL_GATE_SHA: ([0-9a-f]{40})/);
    expect(pinned?.[1]).toBe(OPENAPI_INTEGRATION_GATE_PIN.protocolMergeSha);
    expect(pinned?.[1]).toBe(OPENAPI_CONTRACT_PIN.protocolMainSha);
    expect(pinned?.[1]).toBe(KIX_SDK_0_PIN.producerMergeSha);
    expect(OPENAPI_INTEGRATION_GATE_PIN.protocolFeatureSha).toBe(KIX_SDK_0_PIN.producerHeadSha);
    expect(workflow).toContain("repository: SUNBURN-Golden/kix-protocol");
    expect(workflow).toContain("KIX_REQUIRE_GATE: '1'");
    expect(workflow).toContain("KIX_REQUIRE_GATE: '0'");
  });
});
