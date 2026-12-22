// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { FixtureResaleRead, ResaleReadRequest, ResaleReadResult } from "../../../packages/protocol-adapter/src/resale-market-reads";
import { LocaleContext, stateFor } from "../src/i18n/locale-context";
import { ResaleFixtureReads } from "../src/pages/ResaleFixtureReads";
import * as market from "../src/resale-market";
import { observeNavigation } from "../src/shell/navigation-observers";
import { button, click, element, renderDom } from "./support/render-dom";

type Request = ResaleReadRequest<FixtureResaleRead>;
type Result = ResaleReadResult<FixtureResaleRead>;
const actor = "SECRET-actor";
const list = { query: "list_open_listings", input: { actor, limit: 2 } } as const;
const recovery = "get_operation_recovery";
const cut = { source: "resale", generation: "SECRET-gen", token: "SECRET-token", journal_entries: 7, logical_time_ms: 1000000 };
const empty: Result = { kind: "FIXTURE_ONLY", source: "stub", query: list.query,
  observation: { accepted_through: cut, body: { entries: [], truncated: false, next_cursor: null } } };
function deferred() {
  let resolve!: (result: Result) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Result>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function panel(lang: "ko" | "en", ...requests: Request[]) {
  return <LocaleContext.Provider value={stateFor(lang, () => {})}><ResaleFixtureReads requests={requests} /></LocaleContext.Provider>;
}

describe.each(["ko", "en"] as const)("fixture reads in %s", lang => {
  const ko = lang === "ko";
  const nextLabel = ko ? "다음 페이지" : "Next page";
  const receipt = ko ? "이 워터마크까지 영수증 조회" : "Read receipt through this cut";
  const unavailable = ko ? "fixture 조회를 사용할 수 없습니다" : "Fixture read unavailable";
  const noRetry = ko ? "재시도 권한 없음" : "Retry authority: none";
  it("pages only on demand and clears private cursor data on the empty page", async () => {
    const read = vi.spyOn(market, "readMarketFixture").mockResolvedValueOnce({
      ...empty, observation: { accepted_through: cut, body: { truncated: true, next_cursor: "SECRET-cursor",
        entries: [{ listing_id: "row", phase: "LISTED", show_id: "SECRET-show", amount: 1, currency: "KRW", expired: false, expires_ms: 2 }] } },
    }).mockResolvedValueOnce(empty);
    const { container } = await renderDom(panel(lang, list));
    const query = button(container, list.query);
    await click(element(container, "summary"));
    query.focus();
    await click(query);
    const status = element(container, '[role="status"]');
    expect(status.textContent).toContain("row · LISTED");
    expect(status.textContent).toContain(ko ? "관측 출처 · stub" : "Observation source · stub");
    expect(status.textContent).toContain("resale · ");
    expect(status.textContent).toContain("1000000 ms");
    expect(container.innerHTML).not.toContain("SECRET");
    expect(read).toHaveBeenCalledTimes(1);
    const next = button(container, nextLabel);
    expect(document.activeElement).toBe(next);
    await click(next);
    expect(read).toHaveBeenLastCalledWith({ query: list.query, input: { actor, limit: 2, cursor: "SECRET-cursor", minimum_watermark: cut } });
    expect(status.textContent).toContain(ko ? "열린 fixture 판매 목록이 없습니다" : "No open fixture listings");
    expect(document.activeElement).toBe(query);
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(container.innerHTML).not.toContain("SECRET");
  });

  it.each(["operation_id", "trace_id"])("preserves %s and the entire subject across two explicit reads", async identity => {
    const subject = { action: "SECRET-action", field: "SECRET-field", id: "SECRET-id" };
    const input = { actor, subject, ...(identity === "operation_id" ? { operation_id: "SECRET-op" } : { trace_id: "SECRET-trace" }) };
    const request = { query: recovery, input: { ...input, request_cut: true } } as const;
    const first = deferred(), second = deferred();
    const read = vi.spyOn(market, "readMarketFixture").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { container, rerender } = await renderDom(panel(lang, list, request));
    await click(element(container, "summary"));
    const query = button(container, recovery);
    const status = element(container, '[role="status"][aria-atomic="true"]');
    query.focus();
    await act(async () => { query.click(); query.click(); button(container, list.query).click(); });
    expect(status.textContent).toContain(ko ? "fixture 조회 중" : "Reading fixture");
    expect(status.textContent).toContain(recovery);
    expect(query.getAttribute("aria-describedby")).toBe(status.id);
    await rerender(panel(lang, list, { input: structuredClone(request.input), query: recovery }));
    subject.id = "SECRET-mutated";
    await act(async () => first.resolve({ kind: "FIXTURE_ONLY", query: recovery, source: "integration-gate",
      observation: { read_schema_version: "0.1", fixture_mode: "REFERENCE_IN_MEMORY", query_digest: "SECRET-digest",
        accepted_through: cut, body: { status: "CUT_AVAILABLE", retry_granted: false } } }));
    expect(status.textContent).toContain("integration-gate");
    expect(status.textContent).toContain("CUT_AVAILABLE");
    expect(container.innerHTML).not.toContain("SECRET");
    expect(read).toHaveBeenCalledTimes(1);
    const follow = button(container, receipt);
    expect(document.activeElement).toBe(follow);
    await click(follow);
    await click(follow);
    expect(document.activeElement).toBe(follow);
    expect(follow.getAttribute("aria-disabled")).toBe("true");
    expect(read).toHaveBeenLastCalledWith({ query: recovery, input: { ...input, subject: { ...subject, id: "SECRET-id" }, through: cut } });
    await act(async () => second.resolve({ kind: "FIXTURE_ONLY", query: recovery, source: "stub",
      observation: { accepted_through: cut, body: { status: "ACCEPTED", retry_granted: false, receipt: { payment_ref: "SECRET-pay" } } } }));
    expect(status.textContent).toContain("ACCEPTED");
    expect(status.textContent).toContain(ko ? "계속 차단" : "stays blocked");
    expect(status.textContent).toContain(noRetry);
    expect(container.innerHTML).not.toContain("SECRET");
    expect(document.activeElement).toBe(query);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("explains refusals, unavailable, unbound and bodyless unknown without disclosing payloads", async () => {
    const read = vi.spyOn(market, "readMarketFixture");
    const { container } = await renderDom(panel(lang, { query: recovery, input: { actor, operation_id: "SECRET-op",
      subject: { action: "accept", field: "id", id: "SECRET-id" }, request_cut: true } }));
    const query = button(container, recovery);
    const status = element(container, '[role="status"]');
    for (const [error, explanation] of [
      ["READ_REQUEST_INVALID", ko ? "올바르지" : "Invalid read"],
      ["NOT_FOUND", ko ? "접근이 제한" : "access is restricted"],
      ["READ_WATERMARK_UNMET", ko ? "도달하지" : "not reached"],
      ["READ_CURSOR_REFUSED", ko ? "커서" : "cursor"],
      ["CORE_BUSY", ko ? "사용 중" : "busy"],
      ["SECRET-error", ko ? "조회가 거부" : "read was refused"],
    ] as const) {
      read.mockResolvedValueOnce({ query: recovery, kind: "REFUSED", error, status: 404, retry_granted: false });
      await click(query);
      expect(status.textContent).toContain("REFUSED");
      expect(status.textContent).toContain(explanation);
      expect(container.innerHTML).not.toContain("SECRET");
    }
    read.mockRejectedValueOnce(new Error("SECRET-exception")).mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ query: recovery, kind: "NOT_BOUND", reason: "SECRET-detail" })
      .mockResolvedValueOnce({ query: recovery, kind: "FIXTURE_ONLY", source: "stub", observation: { status: "UNKNOWN", retry_granted: false } });
    for (const text of [unavailable, unavailable, ko ? "루프백" : "loopback", "FIXTURE_ONLY · UNKNOWN"]) {
      await click(query);
      expect(status.textContent).toContain(text);
      expect(status.textContent).toContain(noRetry);
      expect(container.innerHTML).not.toContain("SECRET");
      expect(container.querySelectorAll("button")).toHaveLength(1);
    }
    expect(read).toHaveBeenCalledTimes(10);
  });

  it("preserves deliberate focus movement and newer facts when an older read resolves last", async () => {
    const old = deferred(), page = deferred(), refused = deferred();
    const read = vi.spyOn(market, "readMarketFixture").mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(page.promise).mockReturnValueOnce(refused.promise);
    const { container, rerender } = await renderDom(panel(lang, list));
    await click(button(container, list.query));
    await rerender(panel(lang, { ...list, input: { actor, limit: 1 } }));
    const summary = element(container, "summary");
    await click(summary);
    const query = button(container, list.query);
    query.focus();
    await click(query);
    summary.focus();
    await act(async () => page.resolve({ ...empty, observation: { accepted_through: cut,
      body: { entries: [], truncated: true, next_cursor: "SECRET-cursor" } } }));
    expect(document.activeElement).toBe(summary);
    const next = button(container, nextLabel);
    next.focus();
    await click(next);
    summary.focus();
    await act(async () => refused.resolve({ query: list.query, kind: "REFUSED", status: 422,
      error: "READ_CURSOR_REFUSED", retry_granted: false }));
    await act(async () => old.resolve(empty));
    expect(document.activeElement).toBe(summary);
    expect(container.textContent).toContain("422 · READ_CURSOR_REFUSED");
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("ignores obsolete resolutions and rejections during context changes and departure", async () => {
    const old = deferred(), current = deferred(), late = deferred();
    const read = vi.spyOn(market, "readMarketFixture").mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise).mockReturnValueOnce(late.promise);
    const { container, rerender } = await renderDom(panel(lang, list));
    await click(button(container, list.query));
    await rerender(panel(lang, { ...list, input: { actor: "other" } }));
    const query = button(container, list.query);
    await click(query);
    await act(async () => old.reject(new Error("obsolete")));
    await click(query);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => current.resolve(empty));
    expect(container.textContent).toContain("FIXTURE_ONLY");
    await click(query);
    await act(async () => observeNavigation("/departed/" + lang));
    await act(async () => late.resolve(empty));
    expect(container.textContent).not.toContain("FIXTURE_ONLY");
    await click(query);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
