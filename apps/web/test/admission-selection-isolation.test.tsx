// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { useAdmissionDesk } from "../src/admission-desk";
import { protocol } from "../src/connectivity/desk-protocol";
import { renderDom } from "./support/render-dom";

function Desk({ id }: { id: string }) {
  const desk = useAdmissionDesk(id, "gate");
  return <button onClick={() => void desk.run("adopt_issued")}>{desk.presentation?.deskState}{desk.error}</button>;
}

it("ignores late admission reads and commands across A-B-A", async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const original = protocol.presentAdmission.bind(protocol);
  const read = vi.spyOn(protocol, "presentAdmission");
  read.mockImplementationOnce(async input => {
    const result = await original(input);
    await wait;
    return { ...result, deskState: "valid" as const };
  });
  const { container, rerender } = await renderDom(<Desk id="A" />);
  await rerender(<Desk id="B" />);
  const write = vi.spyOn(protocol, "adoptAdmissionIssued").mockImplementationOnce(async () => { await wait; throw new Error("old B"); });
  await act(async () => container.querySelector("button")!.click());
  expect(write).toHaveBeenCalledOnce();
  await rerender(<Desk id="A" />);
  const before = container.textContent;
  expect(before).toBe("invalid");
  read.mockClear();
  await act(async () => release());
  expect(container.textContent).toBe(before);
  expect(read).not.toHaveBeenCalled();
});
