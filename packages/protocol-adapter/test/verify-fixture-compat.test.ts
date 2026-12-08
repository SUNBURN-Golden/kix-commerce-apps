import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { assertReviewedCheckout, findProtocolRoot, gateRequired, protocolRoot } from "./support/reviewed-gate.js";

const protocolSha = "621f2e262ebb309e9c5534711a207007e3274aee";
const vendor = new URL("../vendor/", import.meta.url);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const readRevision = "commerce-resale-read-transport-1";
const catalogueRevision = "read-model-reference-1";
const writeRevision = "commerce-fixture-8ba7f6c-1";
const archivedGate = "sdk/compat/inputs/integration-gate.read-model-reference-1.openapi.json";
const revisions = [
  { revision: readRevision, kind: "SEMANTIC_CONFORMANCE", sha: "a3fe9d4a96ee4d27881423f88de104aa77e44000c14890e75662e76f7d205bbe" },
  { revision: catalogueRevision, kind: "SEMANTIC_CONFORMANCE", sha: "3b4b8dafb0c9339f4a4e82866b1fb79d55fa61d4e73b0f9923a0e13aef6b2da8" },
  { revision: writeRevision, kind: "SEMANTIC_CONFORMANCE", sha: "76ea72c6249ec0f90cb426dfbb8efda8308610f79c4f0ac6ff0a2445cab59a4f" },
  { revision: "bootstrap-2", kind: "BOOTSTRAP", sha: "eec1750532d319ea06d8ae61bafa77316067088a84a9b70d20a1f6966dfba1e0" },
] as const;

const ledger = JSON.parse(readFileSync(new URL("commerce-journey/provenance.json", vendor), "utf8")) as {
  protocolMergeSha: string;
  files: Record<string, { sha256: string; gitBlob: string }>;
};
const openApiPaths = [
  "docs/contracts/openapi/kix-protocol.contract-only.openapi.json",
  "docs/contracts/openapi/kix-protocol.integration-gate.openapi.json",
];
const producerPaths = [...new Set([...openApiPaths, ...Object.keys(ledger.files)])];

function vendored(path: string): Buffer {
  if (path.startsWith("sdk/")) return readFileSync(new URL(path.replace("sdk/", "kix-sdk-0/"), vendor));
  return readFileSync(new URL(openApiPaths.includes(path) ? path.split("/").at(-1)! : `commerce-journey/${path}`, vendor));
}

function manifestPath(revision: string): string {
  return `sdk/compat/manifests/manifest.${revision}.json`;
}

it("verifies the published manifest digests, profiles and vendored Git identities on every Node version", () => {
  for (const { revision, kind, sha } of revisions) {
    const path = manifestPath(revision);
    const raw = vendored(path);
    expect(sha256(raw)).toBe(sha);
    expect(vendored(path + ".sha256").toString()).toBe(sha + "\n");
    const manifest = JSON.parse(raw.toString());
    expect(manifest.profile_kind).toBe(kind);
    expect(manifest.profile_revision).toBe(revision);
    expect(sha256(vendored(`sdk/compat/profiles/${revision}.profile.json`))).toBe(manifest.profile_sha256);
  }
  expect(ledger.protocolMergeSha).toBe(protocolSha);
  for (const [path, entry] of Object.entries(ledger.files)) {
    const bytes = vendored(path);
    expect(sha256(bytes), path).toBe(entry.sha256);
    expect(createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"), path).toBe(entry.gitBlob);
  }
});

const hasCheckout = process.env.KIX_REQUIRE_GATE !== "0" && (findProtocolRoot() !== null || gateRequired());
const node24 = process.versions.node.split(".")[0] === "24";
if (!node24) console.info("Producer verifier execution uses Node 24. Byte assertions run on this Node version.");

it.skipIf(!hasCheckout)("matches the clean pinned checkout byte for byte", () => {
  const root = protocolRoot();
  assertReviewedCheckout(root);
  for (const path of producerPaths) expect(vendored(path).equals(readFileSync(join(root, path))), path).toBe(true);
});

type Revision = (typeof revisions)[number];
function expectVerifierPass(root: string, { revision, kind, sha }: Revision, gate?: string) {
  const path = manifestPath(revision);
  expect(sha256(readFileSync(join(root, path)))).toBe(sha);
  const output = execFileSync(process.execPath, [
    "sdk/compat/verify_compat.mjs", "--manifest", path, "--expect-kind", kind, "--expect-revision", revision,
    ...(gate ? ["--integration-gate-input", gate] : []),
  ], { cwd: root, encoding: "utf8" });
  expect(JSON.parse(output)).toEqual({ ok: true, manifest_sha256: sha, profile_kind: kind, profile_revision: revision });
}

it.skipIf(!node24)("passes producer verification in vendored layout with each revision's own gate and catalogue", () => {
  const staging = mkdtempSync(join(tmpdir(), "kix-fixture-compat-"));
  try {
    for (const path of producerPaths) {
      const destination = join(staging, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, vendored(path));
    }
    expectVerifierPass(staging, revisions[0]);
    expectVerifierPass(staging, revisions[1], archivedGate);

    const archive = JSON.parse(gunzipSync(vendored("sdk/conformance/fixtures/bootstrap-2-inputs.json.gz")).toString()) as Record<string, string>;
    for (const [path, raw] of Object.entries(archive)) {
      const destination = join(staging, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, raw);
    }
    expectVerifierPass(staging, revisions[2]);
    expectVerifierPass(staging, revisions[3]);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});

it.skipIf(!node24 || !hasCheckout)("passes the read transport and catalogue verifiers in the pinned checkout", () => {
  const root = protocolRoot();
  assertReviewedCheckout(root);
  expectVerifierPass(root, revisions[0]);
  expectVerifierPass(root, revisions[1], archivedGate);
});
