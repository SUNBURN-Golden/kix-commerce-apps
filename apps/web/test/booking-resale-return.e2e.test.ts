// @vitest-environment jsdom
import { createElement as h } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it } from "vitest";
import { BookingPage } from "../src/pages/Booking";
import { ResalePage } from "../src/pages/Resale";
import { AdmissionPage } from "../src/pages/Admission";
import { LocaleProvider } from "../src/i18n/LocaleProvider";
import { change, click, element, renderDom } from "./support/render-dom";

it("retires the seller ticket and opens admission with the new right and event", async () => {
  const path = "/booking/evt_lanterns";
  const { container } = await renderDom(h(LocaleProvider, { initial: "ko", children:
    h(MemoryRouter, { initialEntries: [path] },
      h(Link, { id: "back", to: path }, "Back"),
      h(Routes, null,
        h(Route, { path: "/booking/:eventId", element: h(BookingPage, {}) }),
        h(Route, { path: "/resale", element: h(ResalePage) }),
        h(Route, { path: "/admission", element: h(AdmissionPage) }))) }));
  const press = (selector: string) => click(element(container, selector));
  await press("#booking-place");
  await press("#booking-confirm");
  const old = element(container, ".ticket a").getAttribute("href");
  await press('.ticket a[href^="/resale"]');
  await change(element(container, "#resale-ask"), "Ask label");
  await press('#resale-form button[type="submit"]');
  expect(element(container, "li .row h3").textContent).toBe("Ask label");
  await press("li .row button");
  const link = element<HTMLAnchorElement>(container, ".ticket a");
  expect(link.getAttribute("href")).not.toBe(old);
  const params = new URL(link.href).searchParams;
  expect(params.get("eventId")).toBe("evt_lanterns");
  expect(params.get("rightsRef")).toBe(element(container, ".ticket dl div:last-child dd").textContent);
  await click(link);
  expect(element<HTMLInputElement>(container, "#admission-event").value).toBe("evt_lanterns");
  await press("#back");
  expect(element(container, ".ticket").textContent).toContain("예매 양도 완료");
  expect(container.querySelector(".ticket a")).toBeNull();
});
