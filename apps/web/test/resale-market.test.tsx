// @vitest-environment jsdom
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { MARKET_CLAIMS, createMockResaleMarket, resaleMarketPortFor } from "../../../packages/protocol-adapter/src/resale-market";
import { ResaleMarketController } from "../../../packages/protocol-adapter/src/resale-market-controller";
import { PriceChart, ProductPanels } from "../src/pages/ResaleMarketPanels";
import { LocaleContext, stateFor } from "../src/i18n/locale-context";
import { connectivityProtocol, connectivityController, connectivityPort, actionAllowed } from "../src/connectivity/write-guard";
import { connectivity } from "../src/connectivity/store";
function panels(c: ResaleMarketController, locale: "en" | "ko" = "en") {
  const detail = c.detail(); if (!detail) throw new Error("fixture");
  return <MemoryRouter><LocaleContext.Provider value={stateFor(locale, () => {})}><ProductPanels detail={detail} market={{ state: c.state(), controller: c, actions: { submit: i => c.submit(i) } }} /></LocaleContext.Provider></MemoryRouter>;
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const read = { kind: "detail", productId: "demo-001" } as const;
describe("resale market rendering", () => {
  it("renders fixtures, exact chart digits and bilingual no-funds labels", async () => {
    const c = new ResaleMarketController(createMockResaleMarket()); await c.read(read);
    for (const locale of ["en","ko"] as const) { const html = renderToStaticMarkup(panels(c,locale)); expect(html).toContain(locale === "en" ? "Simulated, no funds" : "모의 거래, 자금 이동 없음"); expect(html).toContain("120"); expect(html).toContain("110"); expect(html).toContain("<table>"); }
    for (const series of [[],[{ occurredAt: "2026-11-01T12:00:00Z", mockUnits: "900719925474099312345" }]]) { const html = renderToStaticMarkup(<PriceChart series={series} />); expect(html).not.toMatch(/NaN|Infinity/); if (series.length) expect(html).toContain("900719925474099312345"); }
  });
  it("renders empty, not-bound and UNKNOWN without clearing the fence", async () => {
    const p = createMockResaleMarket(); const c = new ResaleMarketController({ read: p.read, async submit(i) { await p.submit(i); throw new Error("lost"); } }); await c.read(read); await c.submit({ kind: "bid", productId: "demo-001", variantId: "standard", expectedVersion: 0, mockUnits: "115" }); await c.read(read);
    expect(renderToStaticMarkup(panels(c))).toContain("UNKNOWN"); expect(renderToStaticMarkup(panels(c,"ko"))).toContain("UNKNOWN"); expect(c.state().fenced).toBe(true);
    const http = new ResaleMarketController(resaleMarketPortFor("integration-http")); await http.read(read); expect(http.state().readState).toBe("not-bound");
    await c.read({ kind: "detail", productId: "absent" }); expect(c.state().readState).toBe("empty");
  });
  it("requires accepted current reads after reconnect and preserves UNKNOWN", async () => {
    connectivity.configure("stub"); connectivity.setBrowserOnline(true);
    const p = createMockResaleMarket(); const submit = vi.fn(async (i: Parameters<typeof p.submit>[0]) => { await p.submit(i); throw new Error("lost"); });
    const sourceRead = vi.fn(p.read);
    const port = connectivityPort({ read: sourceRead, submit }, "market-test"); const c = connectivityController(new ResaleMarketController(port),port);
    await c.read(read); expect(actionAllowed(port)).toBe(true); connectivity.setBrowserOnline(false); connectivity.setBrowserOnline(true); expect(actionAllowed(port)).toBe(false);
    sourceRead.mockResolvedValueOnce({ ...(await p.read(read)), protocolTruth: true } as never);
    await c.read(read); expect(actionAllowed(port)).toBe(false);
    await c.read(read); expect(c.state()).toMatchObject({ freshness: "CURRENT", readState: "ready" }); expect(actionAllowed(port)).toBe(true);
    await c.submit({ kind: "bid", productId: "demo-001", variantId: "standard", expectedVersion: 0, mockUnits: "115" }); connectivity.setBrowserOnline(false); connectivity.setBrowserOnline(true); await c.read(read); await c.submit({ kind: "ask", productId: "demo-001", variantId: "standard", expectedVersion: 1, mockUnits: "120" }); expect(submit).toHaveBeenCalledTimes(1); expect(c.state().fenced).toBe(true);
  });
  it("keeps a draft during locale changes and requires review before dispatch", async () => {
    const c = new ResaleMarketController(createMockResaleMarket()); await c.read(read); const send = vi.spyOn(c,"submit");
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    await act(async () => root.render(panels(c)));
    const select = host.querySelector<HTMLSelectElement>("#market-action")!;
    await act(async () => { select.value = "bid"; select.dispatchEvent(new Event("change",{ bubbles: true })); });
    await act(async () => root.render(panels(c,"ko")));
    expect(host.querySelector<HTMLSelectElement>("#market-action")?.value).toBe("bid");
    expect(send).not.toHaveBeenCalled(); await act(async () => root.unmount()); host.remove();
  });
});

import { renderDom, change, click, button, element, dispatch } from "./support/render-dom";
import { FORM_MESSAGES } from "../src/forms/catalogue";
import { formatUnits } from "../src/format";
import { ResaleMarketPage } from "../src/pages/ResaleMarket";
import { ResaleProductPage } from "../src/pages/ResaleProduct";
describe("mounted resale marketplace", () => {
  it.each((["en", "ko"] as const).flatMap(locale => (["bid", "ask"] as const).map(kind => ({ locale, kind }))))("preserves exact mock units through edit, review, one submission and offers ($locale/$kind)", async ({ locale, kind }) => {
    const p = createMockResaleMarket(); const submit = vi.fn(p.submit);
    const c = new ResaleMarketController({ read: p.read, submit }); await c.read(read);
    let language = locale;
    function Live() { useSyncExternalStore(c.subscribe, c.state, c.state); return panels(c, language); }
    const { container, rerender } = await renderDom(<Live />);
    await change(element(container, "#market-action"), kind);
    const reviewLabel = () => language === "ko" ? "모의 거래 검토" : "Review simulation";
    const values = ["0", "9007199254740993", "12345678901234567890123456789", "999999999999999999999999999999"];
    for (const [index, value] of values.entries()) {
      const input = element<HTMLInputElement>(container, "#market-units");
      expect(input.hasAttribute("maxlength")).toBe(false);
      await change(input, value); expect(input.value).toBe(value);
      language = language === "ko" ? "en" : "ko"; await rerender(<Live />);
      expect(input.value).toBe(value);
      await click(button(container, reviewLabel()));
      const label = language === "ko" ? "모의 단위" : "mock units";
      const exact = `${value} ${label}`;
      expect(formatUnits(value, label, language === "ko" ? "ko-KR" : "en-GB")).toBe(exact);
      expect(container.querySelector(".market-review p:nth-of-type(3)")?.textContent).toBe(exact);
      expect(document.activeElement).toBe(container.querySelector(".market-review h4"));
      expect(submit).toHaveBeenCalledTimes(index);
      await click(button(container, language === "ko" ? "입력으로 돌아가기" : "Back to edit"));
      expect(element<HTMLInputElement>(container, "#market-units").value).toBe(value);
      await click(button(container, reviewLabel()));
      await click(button(container, language === "ko" ? "모의 거래 한 번 기록" : "Record simulation once"));
      expect(submit).toHaveBeenCalledTimes(index + 1);
      expect(submit.mock.calls[index][0]).toEqual({ kind, productId: "demo-001", variantId: "standard", expectedVersion: index, mockUnits: value });
      expect(c.state()).toMatchObject({ outcome: "CONFIRMED", outcomeRequest: { mockUnits: value } });
      expect(c.detail()?.offers[index]).toMatchObject({ side: kind, mockUnits: value, state: "open" });
      expect(container.querySelectorAll("#market-offers-rows li")[index]?.textContent).toContain(exact);
    }
  });

  it.each(["ko", "en"] as const)("retains malformed drafts, links localized errors and focuses only deliberate refusal (%s)", async locale => {
    const p = createMockResaleMarket(); const submit = vi.fn(p.submit);
    const c = new ResaleMarketController({ read: p.read, submit }); await c.read(read);
    const snapshot = c.detail();
    const { container } = await renderDom(panels(c, locale));
    await change(element(container, "#market-action"), "ask");
    const input = element<HTMLInputElement>(container, "#market-units");
    const review = button(container, locale === "ko" ? "모의 거래 검토" : "Review simulation");
    for (const value of ["00", "01", "+1", "-1", "1.0", "1e3", "1,000", "1_000", "1 000", "１", " 0", "0 ", "9".repeat(31), "9".repeat(100)]) {
      await change(input, value); await act(async () => input.focus());
      await act(async () => review.focus());
      expect(document.activeElement).toBe(review);
      expect(input.value).toBe(value);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(input.getAttribute("aria-describedby")).toBe("market-units-format-error");
      expect(element(container, "#market-units-format-error").textContent).toBe(FORM_MESSAGES[locale]["validation.integer"]);
      await click(review);
      expect(document.activeElement).toBe(container.querySelector(".error-summary"));
      await click(element(container, '.error-summary a[href="#market-units"]'));
      expect(document.activeElement).toBe(input);
      expect(container.querySelector(".market-review")).toBeNull();
      expect(submit).not.toHaveBeenCalled(); expect(c.detail()).toBe(snapshot);
    }
    await dispatch(input, new CompositionEvent("compositionstart", { bubbles: true }));
    await change(input, "999999999999999999999999999999");
    await dispatch(input, new CompositionEvent("compositionend", { bubbles: true }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(input.getAttribute("aria-invalid")).toBe("false");
    await click(review); expect(container.querySelector(".market-review")).not.toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });
  it("publishes stable immutable snapshots to mounted controls and keeps UNKNOWN disabled", async () => {
    const p = createMockResaleMarket();
    const submit = vi.fn(async (i: Parameters<typeof p.submit>[0]) => { await p.submit(i); throw new Error("lost after effect"); });
    const c = new ResaleMarketController({ read: p.read, submit }); await c.read(read);
    const stable = c.state(); const detail = c.detail(); let renders = 0;
    function Live() { useSyncExternalStore(c.subscribe, c.state, c.state); ++renders; return panels(c); }
    const off = c.subscribe(() => {
      expect(Reflect.set(c.state(), "fenced", false)).toBe(false);
      expect(Reflect.set(c.state(), "outcome", null)).toBe(false);
      expect(Reflect.set(c.detail()!.quotes[0]!, "available", true)).toBe(false);
    });
    const { container, unmount } = await renderDom(<Live />);
    expect(c.state()).toBe(stable); expect(c.detail()).toBe(detail);
    expect(renders).toBe(1);
    expect(Reflect.set(c.state(), "freshness", "STALE")).toBe(false);
    expect(c.state()).toBe(stable); expect(renders).toBe(1);
    await click(button(container, "Review simulation"));
    await click(button(container, "Record simulation once"));
    expect(c.state()).toMatchObject({ outcome: "UNKNOWN", fenced: true });
    expect(container.textContent).toContain("UNKNOWN");
    expect(button(container, "Review simulation").disabled).toBe(true);
    const unknown = c.state();
    await click(button(container, "Read current fixtures"));
    expect(c.state()).not.toBe(unknown); expect(c.detail()).not.toBe(detail);
    expect(c.state()).toMatchObject({ outcome: "UNKNOWN", fenced: true, freshness: "CURRENT" });
    expect(button(container, "Review simulation").disabled).toBe(true);
    await c.submit({ kind: "bid", productId: "demo-001", variantId: "standard", expectedVersion: 1, mockUnits: "115" });
    expect(submit).toHaveBeenCalledTimes(1); expect(renders).toBeLessThan(12);
    expect(stable).toMatchObject({ outcome: null, fenced: false });
    off(); await unmount();
  });

  it("searches, paginates, renders missing products and enters product detail", async () => {
    const { container, unmount } = await renderDom(<MemoryRouter><ResaleMarketPage /></MemoryRouter>);
    expect(container.textContent).toContain("Orbit object");
    await click(button(container,"Next page")); expect(container.textContent).toContain("Arc object");
    await click(button(container,"Previous page"));
    await change(element(container,"#market-search"),"궤도"); await click(button(container,"Search")); expect(container.textContent).toContain("Orbit object");
    await change(element(container,"#market-search"),"absent"); await click(button(container,"Search")); expect(container.textContent).toContain("No synthetic products found"); await unmount();
    const missing = await renderDom(<MemoryRouter initialEntries={["/resale/market/absent"]}><Routes><Route path="/resale/market/:productId" element={<ResaleProductPage />} /></Routes></MemoryRouter>);
    expect(missing.container.textContent).toContain("Product unavailable");
  });
  it("edits, reviews, returns, submits each kind and displays unavailable quotes", async () => {
    const p = createMockResaleMarket(); const c = new ResaleMarketController(p); await c.read(read);
    function Live() { useSyncExternalStore(c.subscribe,c.state,c.state); return panels(c); }
    const { container } = await renderDom(<Live />);
    await change(element(container,"#market-variant"),"wide");
    for (const kind of ["bid","ask","instant-buy","instant-sell"]) {
      await change(element(container,"#market-action"),kind);
      if (kind === "bid" || kind === "ask") await change(element(container,"#market-units"),"119");
      await click(button(container,"Review simulation")); expect(container.textContent).toContain("Wide");
      await click(button(container,"Back to edit")); await click(button(container,"Review simulation"));
      await click(button(container,"Record simulation once")); expect(container.textContent).toContain("CONFIRMED");
    }
    expect(c.detail()?.trades.filter(x => x.variantId === "wide")).toHaveLength(2);
    await change(element(container,"#market-action"),"instant-buy"); expect(button(container,"Review simulation").disabled).toBe(true);
    await click(button(container,"Read current fixtures")); expect(c.detail()?.offers).toHaveLength(2);
  });
});

import { observeNavigation, onNavigation } from "../src/shell/navigation-observers";
describe("route departure before lazy cleanup", () => {
  it("fences an in-flight simulation before a replacement screen has mounted", async () => {
    const p = createMockResaleMarket(); let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    const c = new ResaleMarketController({ read: p.read, async submit(i) { const result = await p.submit(i); await held; return result; } });
    await c.read(read); const off = onNavigation(() => c.invalidate()); const pending = c.submit({ kind: "bid", productId: "demo-001", variantId: "standard", expectedVersion: 0, mockUnits: "117" });
    observeNavigation("/resale/market"); expect(c.state()).toMatchObject({ outcome: "UNKNOWN", fenced: true });
    release(); await pending; expect(c.state().outcome).toBe("UNKNOWN"); off();
    const unchanged = c.state(); observeNavigation("/resale/market"); observeNavigation("/elsewhere"); expect(c.state()).toBe(unchanged);
  });
});


describe("product-attributed resale outcomes", () => {
  it.each(["confirmed", "rejected", "unknown"] as const)("isolates %s from another product while retaining the global fence", async result => {
    const p = createMockResaleMarket();
    const submit = vi.fn(async (i: Parameters<typeof p.submit>[0]) => {
      if (result === "unknown") throw new Error("lost");
      if (result === "rejected") return { kind: "REJECTED", request: i, code: "STALE_VERSION", ...MARKET_CLAIMS } as const;
      return p.submit(i);
    });
    const c = new ResaleMarketController({ read: p.read, submit }); await c.read(read);
    function Live() { useSyncExternalStore(c.subscribe, c.state, c.state); return c.detail() ? panels(c) : null; }
    const { container, unmount } = await renderDom(<Live />);
    await click(button(container, "Review simulation")); await click(button(container, "Record simulation once"));
    expect(container.querySelector("#market-outcome")?.getAttribute("data-market-outcome")).toBe(result.toUpperCase());
    if (result === "rejected") expect(button(container, "Review simulation").disabled).toBe(true);
    await act(async () => { await c.read({ kind: "detail", productId: "demo-002" }); });
    const outcome = container.querySelector("#market-outcome")!;
    expect(outcome.getAttribute("data-market-outcome")).toBe(result === "unknown" ? "UNKNOWN" : "");
    expect(outcome.textContent).not.toMatch(/\bCONFIRMED\b/); expect(outcome.textContent).not.toMatch(/\bREJECTED\b/);
    expect(button(container, "Review simulation").disabled).toBe(result === "unknown");
    if (result === "unknown") {
      expect(container.querySelector('[data-async-state="unknown"]')).not.toBeNull();
      await c.submit({ kind: "bid", productId: "demo-002", variantId: "standard", expectedVersion: 0, mockUnits: "115" });
      expect(submit).toHaveBeenCalledTimes(1);
    }
    await unmount();
  });
  it("scopes variant/action rendering and focuses each new same-kind terminal result once", async () => {
    const c = new ResaleMarketController(createMockResaleMarket()); await c.read(read);
    function Live() { useSyncExternalStore(c.subscribe, c.state, c.state); return c.detail() ? panels(c) : null; }
    const { container, unmount } = await renderDom(<Live />);
    await change(element(container, "#market-action"), "bid");
    for (let i = 0; i < 2; i++) {
      await click(button(container, "Review simulation")); await click(button(container, "Record simulation once"));
      expect(document.activeElement).toBe(container.querySelector("#market-outcome"));
      expect(container.querySelector("#market-outcome")?.textContent).toContain("CONFIRMED");
    }
    element<HTMLElement>(container, "#market-variant").focus();
    await change(element(container, "#market-variant"), "wide");
    expect(container.querySelector("#market-outcome")?.textContent).toBe("");
    await change(element(container, "#market-variant"), "standard");
    await change(element(container, "#market-action"), "ask");
    expect(container.querySelector("#market-outcome")?.textContent).toBe("");
    expect(document.activeElement).not.toBe(container.querySelector("#market-outcome"));
    await unmount();
  });
  it("focuses and latches a new rejection even when the submitted fields are identical", async () => {
    const p = createMockResaleMarket();
    const submit = vi.fn(async (i: Parameters<typeof p.submit>[0]) => ({ ...MARKET_CLAIMS, kind: "REJECTED", request: i, code: "STALE_VERSION" } as const));
    const c = new ResaleMarketController({ read: p.read, submit }); await c.read(read);
    function Live() { useSyncExternalStore(c.subscribe, c.state, c.state); return panels(c); }
    const { container, unmount } = await renderDom(<Live />);
    await change(element(container, "#market-action"), "bid");
    let previous = c.state().outcomeRequest;
    for (let index = 0; index < 2; index++) {
      await click(button(container, "Review simulation")); await click(button(container, "Record simulation once"));
      expect(c.state().outcomeRequest).not.toBe(previous); previous = c.state().outcomeRequest;
      expect(document.activeElement).toBe(container.querySelector("#market-outcome"));
      expect(button(container, "Review simulation").disabled).toBe(true);
      element<HTMLElement>(container, "#market-units").focus();
      await change(element(container, "#market-units"), "116");
      await change(element(container, "#market-units"), "115");
      expect(button(container, "Review simulation").disabled).toBe(false);
    }
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
    await unmount();
  });

});

import { pinDigest } from "../src/booking-journey-intent";
import { memoryStore } from "./support/session-store";
import { MarketJourneySession } from "../src/resale-journey-session";
import { ResaleJourneyPanel } from "../src/pages/ResaleJourneyPanel";
import { StubProtocolAdapter } from "../../../packages/protocol-adapter/src/stub-adapter";
import { MARKET_STEPS } from "../../../packages/protocol-adapter/src/resale-journey-fixture";
import { MarketReadStatus } from "../src/pages/ResaleMarketPanels";
import { HttpProtocolAdapter } from "../../../packages/protocol-adapter/src/http-adapter";
import * as marketReads from "../src/resale-market";

describe("pinned fixture on the market", () => {
  it.each(["en", "ko"] as const)("lists, observes payment and accepts without settling, in %s", async lang => {
    const adapter = new StubProtocolAdapter(), send = vi.spyOn(adapter, "advanceCommerceJourney");
    const session = new MarketJourneySession(adapter, sessionStorage, "stub");
    const { container } = await renderDom(<LocaleContext.Provider value={stateFor(lang, () => {})}>
      <ResaleJourneyPanel session={session} /></LocaleContext.Provider>);
    expect(container.textContent).toContain(lang === "en" ? "requester-borne (B5)" : "요청자 부담 (B5)");
    expect(container.textContent).toContain("settle-1 · COMMITTED");
    for (const query of Array.from(container.querySelectorAll("details summary"))) await click(query as HTMLElement);
    expect(send).not.toHaveBeenCalled();
    for (const [index, step] of MARKET_STEPS.entries()) {
      await click(element(container, `[data-market-step="${step}"]`));
      expect(send).toHaveBeenCalledTimes(index);
      await click(element(container, `[data-market-send="${step}"]`));
      expect(send).toHaveBeenCalledTimes(index + 1);
      await act(async () => { await vi.waitFor(() => expect(session.journey.state().confirmed).toBe(step)); });
    }
    expect(element(container, '[data-market-fact="acceptedTransferred"]').textContent).toBe("TRANSFERRED");
    expect(element(container, '[data-market-fact="settled"]').textContent).toBe("NO_EVIDENCE");
    expect(container.textContent).toContain("list-1 · UNBOUND");
  });

  it("shows the product refusal and keeps the HTTP fixture read unavailable in a browser with zero sends", async () => {
    const http = new ResaleMarketController(resaleMarketPortFor("integration-http"));
    const fetchImpl = vi.fn<typeof fetch>();
    const port = new HttpProtocolAdapter("http://127.0.0.1:8765", fetchImpl);
    const reader = vi.spyOn(marketReads, "readMarketFixture").mockImplementation(port.readResale.bind(port));
    try {
      await http.read(read);
      const session = new MarketJourneySession(port, sessionStorage, "integration-http");
      const { container } = await renderDom(<>
        <MarketReadStatus market={{ state: http.state(), controller: http, actions: { submit: i => http.submit(i) } }} input={read} />
        <ResaleJourneyPanel session={session} />
      </>);
      expect(container.textContent).toContain("product detail · Product and Protocol decisions are pending.");
      await click(button(container, "get_listing"));
      expect(container.textContent).toContain("NOT_BOUND · Unavailable under the loopback browser policy");
      expect(element<HTMLButtonElement>(container, "[data-market-step]").disabled).toBe(true);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      reader.mockRestore();
    }
  });

  it.each(["market-list", "market-hold", "market-pay"] as const)("reads lost %s evidence after reconnect without replay", async step => {
    const adapter = new StubProtocolAdapter();
    const advance = adapter.advanceCommerceJourney.bind(adapter);
    const send = vi.spyOn(adapter, "advanceCommerceJourney").mockImplementation(async input => {
      const proof = await advance(input);
      if (input.step === step) {
        connectivity.setBrowserOnline(false);
        connectivity.setBrowserOnline(true);
      }
      return proof;
    });
    const port = connectivityProtocol(adapter);
    vi.spyOn(marketReads, "readMarketFixture").mockImplementation(port.readResale.bind(port));
    const session = new MarketJourneySession(port, sessionStorage, "stub");
    for (const prior of MARKET_STEPS.slice(0, MARKET_STEPS.indexOf(step))) await session.run(prior);
    const { container } = await renderDom(<ResaleJourneyPanel session={session} />);
    await click(element(container, `[data-market-step="${step}"]`));
    await click(element(container, "[data-market-send]"));
    expect(container.textContent).toContain("UNKNOWN");
    await click(button(container, "get_operation_recovery"));
    await click(button(container, "Read receipt through this cut"));
    expect(container.textContent).toContain("ACCEPTED");
    expect(session.journey.state()).toMatchObject({ fenced: true, last: { kind: "UNKNOWN" } });
    expect(send.mock.calls.filter(([input]) => input.step === step)).toHaveLength(1);
  });

  it("isolates pending acceptance on departure, re-entry, reconnect and reload", async () => {
    const adapter = new StubProtocolAdapter();
    const send = vi.spyOn(adapter, "advanceCommerceJourney");
    const session = new MarketJourneySession(adapter, sessionStorage, "stub");
    for (const step of MARKET_STEPS.slice(0, -1)) await session.run(step);
    const { container, rerender } = await renderDom(<ResaleJourneyPanel session={session} />);
    let release!: () => void;
    send.mockImplementationOnce(async input => {
      const receipt = await StubProtocolAdapter.prototype.advanceCommerceJourney.call(adapter, input);
      await new Promise<void>(resolve => { release = resolve; });
      return receipt;
    });
    await click(element(container, '[data-market-step="market-accept"]'));
    await click(element(container, "[data-market-send]"));
    await act(async () => observeNavigation("/resale/market/demo-002"));
    await rerender(<MemoryRouter initialEntries={["/resale/market/demo-002"]}><Routes>
      <Route path="/resale/market/:productId" element={<ResaleProductPage />} /></Routes></MemoryRouter>);
    await act(async () => release());
    expect(container.querySelector("#market-journey-title")).toBeNull();
    await rerender(<ResaleJourneyPanel session={session} />);
    expect(container.textContent).toContain("UNKNOWN");
    expect(container.textContent).toContain("Blocked action market-accept");
    expect(container.textContent).toContain("Last confirmed step market-pay");
    const reader = vi.spyOn(marketReads, "readMarketFixture").mockImplementation(adapter.readResale.bind(adapter));
    await click(button(container, "get_operation_recovery"));
    await click(button(container, "Read receipt through this cut"));
    expect(reader).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("FIXTURE_ONLY · ACCEPTED");
    expect(container.textContent).toContain("Blocked action market-accept");
    expect(session.journey.state()).toMatchObject({ confirmed: "market-pay", fenced: true, last: { kind: "UNKNOWN" } });
    expect(element<HTMLButtonElement>(container, "[data-market-step]").disabled).toBe(true);
    expect(send).toHaveBeenCalledTimes(12);
    const reloaded = new MarketJourneySession(adapter, sessionStorage, "stub");
    await rerender(<ResaleJourneyPanel session={reloaded} />);
    expect(container.textContent).toContain("Unresolved tab history market-accept");
    expect(container.textContent).toContain("Last confirmed step market-pay");
    expect(element(container, '[data-market-fact="listed"]').textContent).toBe("LISTED");
    expect(element(container, '[data-market-fact="paid"]').textContent).toBe("PAYMENT_NOTED");
    await act(async () => { connectivity.setBrowserOnline(false); connectivity.setBrowserOnline(true); });
    await click(element(container, "details summary"));
    await reloaded.run("reservation-clock");
    expect(send).toHaveBeenCalledTimes(12);
  });

  it("cancels the held listing through review and retains the separate listing fact", async () => {
    const session = new MarketJourneySession(new StubProtocolAdapter(), sessionStorage, "stub");
    for (const step of MARKET_STEPS.slice(0, -2)) await session.run(step);
    const { container } = await renderDom(<ResaleJourneyPanel session={session} />);
    await click(element(container, '[data-market-step="market-cancel"]'));
    await click(element(container, "[data-market-send]"));
    expect(container.textContent).toContain("CANCELLED");
    expect(element(container, '[data-market-fact="listed"]').textContent).toBe("LISTED");
    expect(container.querySelector("[data-market-step]")).toBeNull();
  });

  it.each([
    ["reservation-clock", null, "NO_EVIDENCE", "PAYMENT_NOTED"],
    ["market-list", "market-adopt", "LISTED", "NO_EVIDENCE"],
    ["market-hold", "market-list", "NO_EVIDENCE", "NO_EVIDENCE"],
    ["market-accept", "market-pay", "LISTED", "NO_EVIDENCE"],
    ["market-accept", "market-list", "LISTED", "NO_EVIDENCE"],
    ["market-cancel", "market-pay", "LISTED", "PAYMENT_NOTED"],
    ["reservation-clock", "market-cancel", "LISTED", "NO_EVIDENCE"],
  ])("quarantines an inconsistent tab intent (%s after %s, %s, %s)", async (step, confirmed, listed, paid) => {
    const port = { advanceCommerceJourney: vi.fn() };
    const key = "kix-resale-intent:stub";
    const raw = JSON.stringify({ v: 1, pinDigest, mode: "stub", operationId: `resale:${crypto.randomUUID()}`, step, confirmed, listed, paid });
    sessionStorage.setItem(key, raw);
    const session = new MarketJourneySession(port, sessionStorage, "stub");
    const { container } = await renderDom(<ResaleJourneyPanel session={session} />);
    expect(element(container, '[role="status"]').textContent).toContain("SESSION_EVIDENCE_LOST");
    expect(Array.from(container.querySelectorAll("[data-market-fact]"), cell => cell.textContent))
      .toEqual(Array(4).fill("NO_EVIDENCE"));
    expect(element<HTMLButtonElement>(container, "[data-market-step]").disabled).toBe(true);
    await session.run("reservation-clock");
    expect(port.advanceCommerceJourney).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(key)).toBe(raw);
  });

  it.each(["market-list", "market-hold"] as const)("restores the listed fact for a pending cancellation after %s", async confirmed => {
    const port = { advanceCommerceJourney: vi.fn() };
    const intent = { v: 1, pinDigest, mode: "stub", operationId: `resale:${crypto.randomUUID()}`, step: "market-cancel", confirmed, listed: "LISTED", paid: "NO_EVIDENCE" };
    sessionStorage.setItem("kix-resale-intent:stub", JSON.stringify(intent));
    const session = new MarketJourneySession(port, sessionStorage, "stub");
    expect(session.history).toEqual(intent);
    await session.run("market-cancel");
    expect(port.advanceCommerceJourney).not.toHaveBeenCalled();
  });
});

describe("market fixture write-ahead ownership", () => {
  it.each(["truncated", "replaced", "remove-refused", "deleted-with-response-loss"] as const)("fences a %s intent in the mounted panel and on reload", async fault => {
    const key = "kix-resale-intent:stub";
    const store = memoryStore();
    const adapter = new StubProtocolAdapter();
    const send = vi.spyOn(adapter, "advanceCommerceJourney").mockImplementationOnce(async input => {
      const result = await StubProtocolAdapter.prototype.advanceCommerceJourney.call(adapter, input);
      if (fault === "replaced") store.setItem(key, JSON.stringify({ replaced: true }));
      if (fault === "deleted-with-response-loss") {
        store.removeItem(key);
        throw new Error("result lost after apply");
      }
      return result;
    });
    if (fault === "truncated") {
      const set = store.setItem;
      store.setItem = (id, value) => set(id, value.slice(0, -1));
    } else if (fault === "remove-refused") {
      store.removeItem = () => {};
    }
    const session = new MarketJourneySession(adapter, store, "stub");
    const { container, rerender } = await renderDom(<ResaleJourneyPanel session={session} />);
    await click(element(container, "[data-market-step]"));
    await click(element(container, "[data-market-send]"));
    expect(container.textContent).toContain("SESSION_EVIDENCE_LOST");
    expect(element<HTMLButtonElement>(container, "[data-market-step]").disabled).toBe(true);
    const owned = store.getItem(key);
    expect(owned).not.toBeNull();
    if (fault === "replaced") expect(owned).toBe('{"replaced":true}');
    if (fault === "deleted-with-response-loss") expect(owned).toBe("SESSION_EVIDENCE_LOST");
    await session.run(session.journey.state().next!);
    const reopened = new MarketJourneySession(adapter, store, "stub");
    await rerender(<ResaleJourneyPanel session={reopened} />);
    expect(element<HTMLButtonElement>(container, "[data-market-step]").disabled).toBe(true);
    await reopened.run("reservation-clock");
    expect(send).toHaveBeenCalledTimes(fault === "truncated" ? 0 : 1);
    expect(store.getItem(key)).toBe(owned);
  });

  it.each([{}, { v: 1, pinDigest: "wrong", mode: "stub" }])("fences incompatible history %j", async version => {
    const store = memoryStore();
    store.setItem("kix-resale-intent:stub", JSON.stringify({ ...version,
      operationId: `resale:${crypto.randomUUID()}`, step: "reservation-clock", confirmed: null,
      listed: "NO_EVIDENCE", paid: "NO_EVIDENCE",
    }));
    const port = { advanceCommerceJourney: vi.fn() };
    const session = new MarketJourneySession(port, store, "stub");
    expect(session.history).toBe("SESSION_EVIDENCE_LOST");
    await session.run("reservation-clock");
    expect(port.advanceCommerceJourney).not.toHaveBeenCalled();
  });
});

it("suppresses listed and paid facts on repeated recovery of duplicate history", async () => {
  const store = memoryStore();
  const key = "kix-resale-intent:stub";
  const raw = JSON.stringify({ v: 1, pinDigest, mode: "stub", operationId: `resale:${crypto.randomUUID()}`,
    step: "market-accept", confirmed: "market-pay", listed: "LISTED", paid: "PAYMENT_NOTED",
  }).replace('{"v"', '{"paid":"NO_EVIDENCE","v"');
  store.setItem(key, raw);
  const port = { advanceCommerceJourney: vi.fn() };
  for (let reload = 0; reload < 2; reload++) {
    const session = new MarketJourneySession(port, store, "stub");
    const { container } = await renderDom(<ResaleJourneyPanel session={session} />);
    expect(container.textContent).toContain("SESSION_EVIDENCE_LOST");
    expect(Array.from(container.querySelectorAll("[data-market-fact]"), cell => cell.textContent))
      .toEqual(Array(4).fill("NO_EVIDENCE"));
    await session.run("reservation-clock");
    expect(port.advanceCommerceJourney).not.toHaveBeenCalled();
    expect(store.keys()).toEqual([key]);
    expect(store.getItem(key)).toBe(raw);
  }
});
