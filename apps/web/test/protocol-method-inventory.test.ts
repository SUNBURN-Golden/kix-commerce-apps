import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { StubProtocolAdapter } from "@kix/protocol-adapter";
import { connectivity } from "../src/connectivity/store";
import { connectivityProtocol, PROTOCOL_READS } from "../src/connectivity/write-guard";

afterEach(() => { connectivity.setBrowserOnline(true); vi.restoreAllMocks(); });

it("blocks every CommerceProtocol write before its source is called", async () => {
  const path = fileURLToPath(new URL("../../../packages/protocol-adapter/src/protocol.ts", import.meta.url));
  const program = ts.createProgram([path], { module: ts.ModuleKind.NodeNext, noLib: true, types: [] });
  const parsed = program.getSourceFile(path)!;
  const contract = parsed.statements.find((node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === "CommerceProtocol");
  const members = program.getTypeChecker().getTypeAtLocation(contract!).getProperties().map(symbol => symbol.name);
  expect(members).toContain("readResale");
  expect(PROTOCOL_READS).toContain("readResale");
  const reads = new Set<string>([...PROTOCOL_READS, "describe", "observeTransport"]);
  const names = members.filter(name => !reads.has(name));
  expect(names.length).toBeGreaterThan(40);
  const adapter = new StubProtocolAdapter();
  const called = new Map(names.map((name) => [name, vi.spyOn(adapter, name as keyof typeof adapter)]));
  const guarded = connectivityProtocol(adapter);
  connectivity.setBrowserOnline(false);
  for (const name of names) {
    const method = Reflect.get(guarded, name) as () => Promise<unknown>;
    await expect(method(), name).rejects.toMatchObject({ code: "CONNECTIVITY_BLOCKED" });
    expect(called.get(name), name).not.toHaveBeenCalled();
  }
});
