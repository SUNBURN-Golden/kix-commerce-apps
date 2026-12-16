import { expect, it, vi } from "vitest";
import { StubProtocolAdapter } from "@kix/protocol-adapter";
import { FIXTURE_ACTOR } from "../../../packages/protocol-adapter/src/commerce-journey-command";
import { connectivity } from "../src/connectivity/store";
import { connectivityProtocol, fixtureStale } from "../src/connectivity/write-guard";

const call = { step: "resale-clock", operationId: "clock-1", idempotencyKey: "key-1", links: {} } as const;

it("does not grant a fixture write from unrelated reads after reconnect", async () => {
  const adapter = new StubProtocolAdapter();
  const send = vi.spyOn(adapter, "advanceCommerceJourney");
  const port = connectivityProtocol(adapter);
  expect(fixtureStale(port)).toBe(false);
  connectivity.setBrowserOnline(false);
  connectivity.setBrowserOnline(true);
  await port.listPerformances();
  await port.readResale({ query: "list_open_listings", input: { actor: "viewer" } });
  expect(fixtureStale(port)).toBe(true);
  await expect(port.advanceCommerceJourney(call)).rejects.toMatchObject({ code: "CONNECTIVITY_BLOCKED" });
  expect(send).not.toHaveBeenCalled();
});

it("retains UNKNOWN after response loss even with recovery evidence", async () => {
  const adapter = new StubProtocolAdapter();
  const advance = adapter.advanceCommerceJourney.bind(adapter);
  const send = vi.spyOn(adapter, "advanceCommerceJourney").mockImplementation(async input => {
    await advance(input);
    connectivity.setBrowserOnline(false);
    connectivity.setBrowserOnline(true);
    throw new Error("lost");
  });
  const port = connectivityProtocol(adapter);
  await expect(port.advanceCommerceJourney(call)).rejects.toThrow("UNKNOWN");
  const input = { actor: FIXTURE_ACTOR, operation_id: call.operationId,
    subject: { action: "resale_set_clock", field: "subject_id", id: "clock" } };
  const query = "get_operation_recovery";
  const cut = await port.readResale({ query, input: { ...input, request_cut: true } });
  if (cut.kind !== "FIXTURE_ONLY" || !("body" in cut.observation)) throw new Error("Missing cut");
  await expect(port.readResale({ query, input: { ...input, through: cut.observation.accepted_through } }))
    .resolves.toMatchObject({ observation: { body: { status: "ACCEPTED", retry_granted: false } } });
  await expect(port.advanceCommerceJourney(call)).rejects.toThrow("UNKNOWN");
  expect(send).toHaveBeenCalledOnce();
});
