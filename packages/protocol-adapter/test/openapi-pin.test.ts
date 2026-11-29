import { RESALE_READ_PATHS } from "../src/resale-read-paths.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COMMERCE_COMMAND_BINDINGS,
  COMMERCE_METHODS,
  INTEGRATION_GATE_HEALTH_PATH,
  INTEGRATION_GATE_READY_PATH,
  OPENAPI_CONTRACT_PIN,
  OPENAPI_INTEGRATION_GATE_PIN,
  PINNED_ACTIONS,
  ProtocolError,
  CREDIT_DEPTH_BASELINE,
  RESALE_DEPTH_BASELINE,
  RESERVATION_DEPTH_BASELINE,
  SETTLEMENT_DEPTH_BASELINE,
  assertIntegrationGateDocument,
  assertIntegrationGateRaw,
  assertOpenApiContractDocument,
  assertOpenApiContractRaw,
  isPinnedAction,
  readPinnedIntegrationGateDocument,
  readPinnedOpenApiDocument,
} from "../src/index.js";
import { sha256Hex } from "../src/sha256.js";
import { COMMANDS as GENERATED_COMMANDS } from "#kix-sdk-0/catalogue";

const vendorPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../vendor/kix-protocol.contract-only.openapi.json",
);

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object");
  }
  return value as Record<string, unknown>;
}

describe("contract-only OpenAPI pin", () => {
  it("hashes the vendored file to the published sha256", () => {
    const bytes = readFileSync(vendorPath);
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(digest).toBe(OPENAPI_CONTRACT_PIN.openApiFileSha256);
    expect(sha256Hex(bytes)).toBe(digest);
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
    expect(() => assertOpenApiContractRaw(bytes.toString("utf8"))).not.toThrow();
  });

  it("records the merged protocol tip and contract-only flags", () => {
    expect(OPENAPI_CONTRACT_PIN.protocolRepo).toBe("SUNBURN-Golden/kix-protocol");
    expect(OPENAPI_CONTRACT_PIN.protocolMainSha).toBe("621f2e262ebb309e9c5534711a207007e3274aee");
    expect(OPENAPI_CONTRACT_PIN.openApiPath).toBe("docs/contracts/openapi/kix-protocol.contract-only.openapi.json");
    expect(OPENAPI_CONTRACT_PIN.infoVersion).toBe(
      "0.3-rc1+sha256:ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
    );
    expect(OPENAPI_CONTRACT_PIN.sourceProtocolContractSha256).toBe(
      "ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
    );
    expect(OPENAPI_CONTRACT_PIN.contractStatus).toBe("contract-only");
    expect(OPENAPI_CONTRACT_PIN.liveHttpServer).toBe(false);
    expect(OPENAPI_CONTRACT_PIN.productionEndpoint).toBe(false);
    expect(OPENAPI_CONTRACT_PIN.openApiFileSha256).toBe(
      "768aabd8e756d789a20d7b2fb65c20076017eadc8e8dfafe0b9d13ef7ae7f77d",
    );
    expect(SETTLEMENT_DEPTH_BASELINE.protocolRepo).toBe("SUNBURN-Golden/kix-protocol");
    expect(SETTLEMENT_DEPTH_BASELINE.protocolMainSha).toBe("85145eb33799a7c712890ff81708def8a7d61ee5");
    expect(SETTLEMENT_DEPTH_BASELINE.featureCommit).toBe("838370d9ce8e8aeeceeb94f3b4d212204e7ecf19");
    expect(SETTLEMENT_DEPTH_BASELINE.fsmPath).toBe("reference/settlement_f01_f03/settlement_fsm.py");
    expect(SETTLEMENT_DEPTH_BASELINE.provenance).toBe("MOCK_SETTLEMENT_ONLY");
    expect(RESERVATION_DEPTH_BASELINE.protocolRepo).toBe("SUNBURN-Golden/kix-protocol");
    expect(RESERVATION_DEPTH_BASELINE.protocolMainSha).toBe("a47828dd4517c5a7397e09eb6b563a64e4265c82");
    expect(RESERVATION_DEPTH_BASELINE.featureCommit).toBe("2183d0b5b5010ec2692c43c277e99926ad9250db");
    expect(RESERVATION_DEPTH_BASELINE.fsmPath).toBe("reference/booking_resale_admission/reservation_fsm.py");
    expect(RESERVATION_DEPTH_BASELINE.provenance).toBe("MOCK_GATE_ONLY");
    expect(RESALE_DEPTH_BASELINE.protocolRepo).toBe("SUNBURN-Golden/kix-protocol");
    expect(RESALE_DEPTH_BASELINE.protocolMainSha).toBe("ef942b7713c7468e8851c6b372b64d42b5333ad8");
    expect(RESALE_DEPTH_BASELINE.featureCommit).toBe("70c6d52d4289e23d0d4141b7f3a6b310eea236f2");
    expect(RESALE_DEPTH_BASELINE.fsmPath).toBe("reference/booking_resale_admission/resale_fsm.py");
    expect(RESALE_DEPTH_BASELINE.provenance).toBe("MOCK_GATE_ONLY");
    expect(CREDIT_DEPTH_BASELINE.protocolRepo).toBe("SUNBURN-Golden/kix-protocol");
    expect(CREDIT_DEPTH_BASELINE.protocolMainSha).toBe("8c1a4db7cfe70b0e772a2ef0f24492967c84f7f1");
    expect(CREDIT_DEPTH_BASELINE.featureCommit).toBe("4608460ba1fe57165e88e74f6e8d8c23e8e53277");
    expect(CREDIT_DEPTH_BASELINE.fsmPath).toBe("reference/credit_advance_f04/credit_fsm.py");
    expect(CREDIT_DEPTH_BASELINE.provenance).toBe("MOCK_CREDIT_F04_ONLY");
    expect(isPinnedAction("initiate")).toBe(false);
    expect(isPinnedAction("offer")).toBe(false);
    expect(isPinnedAction("draw")).toBe(false);
    expect(isPinnedAction("repay")).toBe(false);
    expect(isPinnedAction("default")).toBe(false);
    expect(isPinnedAction("reconcile")).toBe(false);
    expect(isPinnedAction("reject_external")).toBe(false);
    expect(PINNED_ACTIONS).toHaveLength(94);
    expect(PINNED_ACTIONS).toBe(GENERATED_COMMANDS);
    expect(isPinnedAction("admit")).toBe(true);
    expect(isPinnedAction("invokeLocalCall")).toBe(false);
    expect(isPinnedAction("list_performances")).toBe(false);
  });

  it("rejects a wrong OpenAPI file sha256", () => {
    const raw = readFileSync(vendorPath, "utf8").replace("contract-only", "draft-status");
    expect(() => assertOpenApiContractRaw(raw)).toThrow(/OpenAPI file sha256 mismatch/);
    expect(() => assertOpenApiContractRaw(raw)).toThrow(ProtocolError);
  });

  it("rejects a wrong info.version", () => {
    const doc = asRecord(readPinnedOpenApiDocument());
    const info = asRecord(doc.info);
    info.version = "0.3-rc1+sha256:0000000000000000000000000000000000000000000000000000000000000000";
    expect(() => assertOpenApiContractDocument(doc)).toThrow(/info\.version mismatch/);
  });

  it("rejects a wrong contract status", () => {
    const doc = asRecord(readPinnedOpenApiDocument());
    doc["x-kix-contract-status"] = "live";
    expect(() => assertOpenApiContractDocument(doc)).toThrow(/contract status mismatch/);
  });

  it("rejects a pin that claims a live HTTP server or a production endpoint", () => {
    const live = asRecord(readPinnedOpenApiDocument());
    live["x-kix-live-http-server"] = true;
    expect(() => assertOpenApiContractDocument(live)).toThrow(/x-kix-live-http-server false/);

    const production = asRecord(readPinnedOpenApiDocument());
    production["x-kix-production-endpoint"] = true;
    expect(() => assertOpenApiContractDocument(production)).toThrow(/x-kix-production-endpoint false/);

    const servers = asRecord(readPinnedOpenApiDocument());
    servers.servers = [{ url: "https://protocol.example.test" }];
    expect(() => assertOpenApiContractDocument(servers)).toThrow(/must not publish servers/);
  });

  it("rejects a wrong source protocol_contract sha256", () => {
    const doc = asRecord(readPinnedOpenApiDocument());
    const source = asRecord(doc["x-kix-source"]);
    source.sha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    expect(() => assertOpenApiContractDocument(doc)).toThrow(/protocol_contract sha256 mismatch/);
  });

  it("keeps every desk method not-bound to a real command body", () => {
    expect(Object.keys(COMMERCE_COMMAND_BINDINGS)).toEqual([...COMMERCE_METHODS]);
    for (const binding of Object.values(COMMERCE_COMMAND_BINDINGS)) {
      expect(binding.status).toBe("not-bound");
      if (binding.consideredAction) {
        expect(isPinnedAction(binding.consideredAction)).toBe(true);
      }
    }
  });

  it("rejects an integration-gate status on the contract-only catalogue", () => {
    const doc = asRecord(readPinnedOpenApiDocument());
    doc["x-kix-contract-status"] = "integration-gate";
    expect(() => assertOpenApiContractDocument(doc)).toThrow(/contract status mismatch/);
  });
});

const gateVendorPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../vendor/kix-protocol.integration-gate.openapi.json",
);

describe("integration-gate OpenAPI pin", () => {
  it("hashes the vendored gate file to the published sha256", () => {
    const bytes = readFileSync(gateVendorPath);
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(digest).toBe(OPENAPI_INTEGRATION_GATE_PIN.openApiFileSha256);
    expect(digest).not.toBe(OPENAPI_CONTRACT_PIN.openApiFileSha256);
    expect(() => assertIntegrationGateRaw(bytes.toString("utf8"))).not.toThrow();
  });

  it("records the merged protocol tip and non-production flags", () => {
    expect(OPENAPI_INTEGRATION_GATE_PIN.protocolRepo).toBe("SUNBURN-Golden/kix-protocol");
    expect(OPENAPI_INTEGRATION_GATE_PIN.protocolMergeSha).toBe("621f2e262ebb309e9c5534711a207007e3274aee");
    expect(OPENAPI_INTEGRATION_GATE_PIN.protocolFeatureSha).toBe("1969dd00b42feb8b6ab8b0c0c66d1a543ecc8dec");
    expect(OPENAPI_INTEGRATION_GATE_PIN.openApiPath).toBe(
      "docs/contracts/openapi/kix-protocol.integration-gate.openapi.json",
    );
    expect(OPENAPI_INTEGRATION_GATE_PIN.infoVersion).toBe(
      "0.3-rc1-integration-gate+sha256:ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
    );
    expect(OPENAPI_INTEGRATION_GATE_PIN.sourceProtocolContractSha256).toBe(
      "ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e",
    );
    expect(OPENAPI_INTEGRATION_GATE_PIN.sourceProtocolContractGitBlob).toBe(
      "619ae21c82ca3df5661bd3831613f15fa65225ff",
    );
    expect(OPENAPI_INTEGRATION_GATE_PIN.contractStatus).toBe("integration-gate");
    expect(OPENAPI_INTEGRATION_GATE_PIN.liveHttpServerMode).toBe("non-production-local-integration");
    expect(OPENAPI_INTEGRATION_GATE_PIN.liveHttpServerProduction).toBe(false);
    expect(OPENAPI_INTEGRATION_GATE_PIN.publicHost).toBe(false);
    expect(OPENAPI_INTEGRATION_GATE_PIN.loopbackOnly).toBe(true);
    expect(OPENAPI_INTEGRATION_GATE_PIN.defaultBindHost).toBe("127.0.0.1");
    expect(OPENAPI_INTEGRATION_GATE_PIN.productionEndpoint).toBe(false);
    expect(OPENAPI_INTEGRATION_GATE_PIN.protocolTruth).toBe(false);
    expect(OPENAPI_INTEGRATION_GATE_PIN.productionConformance).toBe(false);
    expect(OPENAPI_INTEGRATION_GATE_PIN.maxInFlight).toBe(8);
    expect(OPENAPI_INTEGRATION_GATE_PIN.readinessJournalDefaultEnabled).toBe(false);
    expect(OPENAPI_INTEGRATION_GATE_PIN.contractOnlyOpenApiFileSha256).toBe(
      "768aabd8e756d789a20d7b2fb65c20076017eadc8e8dfafe0b9d13ef7ae7f77d",
    );
    expect(OPENAPI_CONTRACT_PIN.liveHttpServer).toBe(false);
    expect(OPENAPI_CONTRACT_PIN.productionEndpoint).toBe(false);
    const doc = asRecord(readPinnedIntegrationGateDocument());
    expect(doc["x-kix-contract-status"]).toBe("integration-gate");
    expect(doc["x-kix-protocol-truth"]).toBe(false);
    expect(doc["x-kix-production-conformance"]).toBe(false);
    expect(asRecord(doc["x-kix-readiness-runtime"]).defaultEnabled).toBe(false);
    expect(asRecord(doc["x-kix-limits"]).maxInFlight).toBe(8);
    expect(asRecord(doc["x-kix-limits"]).durableAcrossRestart).toBe(false);
    expect(Object.keys(asRecord(doc.paths)).sort()).toEqual([
      "/x-kix-contract-only/local-call", ...Object.values(RESALE_READ_PATHS),
    ].sort());
    expect(INTEGRATION_GATE_HEALTH_PATH in asRecord(doc.paths)).toBe(false);
    expect(INTEGRATION_GATE_READY_PATH in asRecord(doc.paths)).toBe(false);
    expect(doc).not.toHaveProperty("servers");
  });

  it("rejects a wrong gate file sha256, status, or production claim", () => {
    const raw = readFileSync(gateVendorPath, "utf8").replace("integration-gate", "production");
    expect(() => assertIntegrationGateRaw(raw)).toThrow(/sha256 mismatch/);

    const status = asRecord(readPinnedIntegrationGateDocument());
    status["x-kix-contract-status"] = "contract-only";
    expect(() => assertIntegrationGateDocument(status)).toThrow(/contract status mismatch/);

    const production = asRecord(readPinnedIntegrationGateDocument());
    production["x-kix-production-endpoint"] = true;
    expect(() => assertIntegrationGateDocument(production)).toThrow(/x-kix-production-endpoint false/);

    const host = asRecord(readPinnedIntegrationGateDocument());
    host["x-kix-public-host"] = true;
    expect(() => assertIntegrationGateDocument(host)).toThrow(/x-kix-public-host false/);

    const truth = asRecord(readPinnedIntegrationGateDocument());
    truth["x-kix-protocol-truth"] = true;
    expect(() => assertIntegrationGateDocument(truth)).toThrow(/protocol truth/);

    const conformance = asRecord(readPinnedIntegrationGateDocument());
    conformance["x-kix-production-conformance"] = true;
    expect(() => assertIntegrationGateDocument(conformance)).toThrow(/production conformance/);

    const live = asRecord(readPinnedIntegrationGateDocument());
    asRecord(live["x-kix-live-http-server"]).production = true;
    expect(() => assertIntegrationGateDocument(live)).toThrow(/production false/);

    const servers = asRecord(readPinnedIntegrationGateDocument());
    servers.servers = [{ url: "https://protocol.example.test" }];
    expect(() => assertIntegrationGateDocument(servers)).toThrow(/must not publish servers/);
  });
});
