// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { useReservationDesk } from "../src/reservation-desk";
import { protocol } from "../src/connectivity/desk-protocol";
import { renderDom } from "./support/render-dom";

function Desk({ id }: { id: string }) {
  const desk = useReservationDesk(id);
  return <button onClick={() => void desk.run("register_show")}>{String(desk.showRegistered)}{desk.error}</button>;
}

it("ignores late reservation reads and commands across A-B-A", async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await protocol.registerReservationShow({ showId: "show_old", eventId: "evt_lanterns", slots: ["slot-0"], idempotencyKey: "old-show" });
  const prior = await protocol.viewReservationShow("show_old");
  const read = vi.spyOn(protocol, "viewReservationShow");
  read.mockImplementationOnce(async () => { await wait; return prior; });
  const { container, rerender } = await renderDom(<Desk id="A" />);
  await rerender(<Desk id="B" />);
  const write = vi.spyOn(protocol, "registerReservationShow").mockImplementationOnce(async () => { await wait; throw new Error("old B"); });
  await act(async () => container.querySelector("button")!.click());
  expect(write).toHaveBeenCalledOnce();
  await rerender(<Desk id="A" />);
  const before = container.textContent;
  expect(before).toBe("false");
  read.mockClear();
  await act(async () => release());
  expect(container.textContent).toBe(before);
  expect(read).not.toHaveBeenCalled();
});
