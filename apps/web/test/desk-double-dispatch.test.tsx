// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { protocol } from "../src/connectivity/desk-protocol";
import { useAdmissionDesk } from "../src/admission-desk";
import { useReservationDesk } from "../src/reservation-desk";
import { renderDom } from "./support/render-dom";

it("dispatches once per desk for two calls before the next render", async () => {
  const adopt = vi.spyOn(protocol, "adoptAdmissionIssued").mockRejectedValue(new Error("declined"));
  const register = vi.spyOn(protocol, "registerReservationShow").mockRejectedValue(new Error("declined"));
  let run!: () => Promise<void>[];
  function Desk() {
    const admission = useAdmissionDesk("A", "gate");
    const reservation = useReservationDesk("A");
    run = () => [admission.run("adopt_issued"), reservation.run("register_show")];
    return null;
  }
  await renderDom(<Desk />);
  await act(async () => { await Promise.all([...run(), ...run()]); });
  expect(adopt).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledTimes(1);
});
