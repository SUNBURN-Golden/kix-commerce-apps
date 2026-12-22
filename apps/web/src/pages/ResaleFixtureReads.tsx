import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FixtureResaleRead, ResaleReadRequest, ResaleReadResult } from "../../../../packages/protocol-adapter/src/resale-market-reads";
import { useT } from "../i18n/desk-context";
import { messages } from "../i18n/messages/resale-market";
import { readMarketFixture } from "../resale-market";
import { SafeText } from "../safe-text";
import { onNavigation } from "../shell/navigation-observers";

type Request = ResaleReadRequest<FixtureResaleRead>;
type Result = ResaleReadResult<FixtureResaleRead>;

function readFacts(result: Extract<Result, { kind: "FIXTURE_ONLY" }>): string {
  switch (result.query) {
    case "list_open_listings":
      return result.observation.body.entries.map(entry => `${entry.listing_id} · ${entry.phase}`).join(", ");
    case "get_listing": {
      const row = result.observation.body;
      return `${row.listing_id} · ${row.phase} · settlement_id ${row.settlement_id ?? "null"} · ${row.settlement_gate}`;
    }
    case "get_right": {
      const { right } = result.observation.body;
      return `${right.right_id} · ${right.holder_role} · version ${right.version}`;
    }
    case "get_presentation": {
      const { presentation } = result.observation.body;
      return `matches_current_right ${presentation.matches_current_right} · version ${presentation.current_version}`;
    }
    case "get_settlement": {
      const { settlement_id, phase } = result.observation.body;
      return `${settlement_id} · ${phase}`;
    }
    case "get_operation_recovery":
      return ("body" in result.observation ? result.observation.body : result.observation).status;
  }
}

type State =
  | { phase: "idle" }
  | { phase: "loading"; request: Request; continuing: boolean }
  | { phase: "unavailable"; request: Request }
  | { phase: "result"; request: Request; result: Result; next: Request | undefined; continuing: boolean };

const refusals = {
  READ_REQUEST_INVALID: "market.invalidRead",
  NOT_FOUND: "market.missingRead",
  READ_WATERMARK_UNMET: "market.unmetRead",
  READ_CURSOR_REFUSED: "market.cursorRead",
  CORE_BUSY: "market.busyRead",
} as const;

function continuation(request: Request, result: Result): Request | undefined {
  if (result.kind !== "FIXTURE_ONLY") return;
  if (request.query === "list_open_listings" && result.query === request.query) {
    const { body, accepted_through } = result.observation;
    if (body.truncated && body.next_cursor) return { query: request.query,
      input: { ...request.input, cursor: body.next_cursor, minimum_watermark: accepted_through } };
  }
  if (request.query === "get_operation_recovery" && result.query === request.query &&
      request.input.request_cut && "body" in result.observation && result.observation.body.status === "CUT_AVAILABLE") {
    const { actor, subject, operation_id, trace_id } = request.input;
    const identity = operation_id === undefined ? { trace_id } : { operation_id };
    return { query: request.query, input: { actor, subject, ...identity, through: result.observation.accepted_through } };
  }
}

function Observation({ result }: { result: Result }) {
  const t = useT(messages);
  if (result.kind === "NOT_BOUND") return <>{result.kind} · {t("market.browserUnavailable")}</>;
  if (result.kind === "REFUSED") {
    const code = Object.hasOwn(refusals, result.error) ? result.error as keyof typeof refusals : undefined;
    return <>{result.kind} · <span>{result.status}{code && <> · {code}</>}</span> · {t(code ? refusals[code] : "market.refusedRead")}</>;
  }
  const cut = "accepted_through" in result.observation ? result.observation.accepted_through : undefined;
  const facts = readFacts(result);
  return <>
    <div>{result.kind} · <SafeText value={facts || t("market.emptyFixtures")} /></div>
    {result.query === "get_operation_recovery" && <div>{t(facts === "ACCEPTED" ? "market.receiptSeen" :
      facts === "CUT_AVAILABLE" ? "market.cutReady" : "market.receiptUnknown")}</div>}
    {(result.source === "stub" || result.source === "integration-gate") && <div>{t("market.sourceRead", { source: result.source })}</div>}
    {cut && (cut.source === "resale" || cut.source === "settlement") && <div>
      {t("market.cutRead", { source: cut.source, count: cut.journal_entries })}
      {cut.logical_time_ms !== undefined && <> · {t("market.timeRead", { time: cut.logical_time_ms })}</>}
    </div>}
  </>;
}

export function ResaleFixtureReads({ requests }: { requests: readonly Request[] }) {
  // A selector change starts a new lifetime even when the parent stays mounted.
  const context = JSON.stringify(requests, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value);
  return <FixturePanel key={context} requests={requests} />;
}

function FixturePanel({ requests }: { requests: readonly Request[] }) {
  const t = useT(messages);
  const [state, setState] = useState<State>({ phase: "idle" });
  const pending = useRef<Request | null>(null);
  const departed = useRef(false);
  const origin = useRef<HTMLButtonElement | null>(null);
  const follow = useRef<HTMLButtonElement>(null);
  const status = useId();
  const loading = state.phase === "loading";
  const next = state.phase === "result" ? state.next : undefined;
  const action = loading && state.continuing ? state.request : next;

  // The shell announces arrival in a parent layout effect. Subscribe after that
  // announcement, but invalidate synchronously on unmount or selector change.
  useLayoutEffect(() => () => { pending.current = null; }, []);
  useEffect(() => onNavigation(() => {
    departed.current = true;
    pending.current = null;
    setState({ phase: "idle" });
  }), []);

  useLayoutEffect(() => {
    if (state.phase === "result" && !state.continuing && document.activeElement === origin.current) follow.current?.focus();
  }, [state]);

  async function read(input: Request, button: HTMLButtonElement, continuing = false) {
    if (pending.current || departed.current) return;
    const request = structuredClone(input);
    pending.current = request;
    if (!continuing) origin.current = button;
    setState({ phase: "loading", request, continuing });
    let completed: State = { phase: "unavailable", request };
    try {
      const result = await readMarketFixture<FixtureResaleRead>(structuredClone(request));
      if (result.query === request.query) completed = { phase: "result", request, result, next: continuation(request, result), continuing };
    } catch {
      // Never expose exception text or dispatch a replacement.
    }
    if (pending.current !== request) return;
    if (continuing && document.activeElement === button &&
        !(completed.phase === "result" && completed.next)) origin.current?.focus();
    pending.current = null;
    setState(completed);
  }

  const guard = { "aria-disabled": loading, "aria-describedby": loading ? status : undefined };
  return <details><summary>{t("market.fixtureReads")}</summary>
    <div className="actions">{requests.map(request => <button key={request.query} type="button" {...guard}
      onClick={event => { void read(request, event.currentTarget); }}>{request.query}</button>)}</div>
    <div id={status} role="status" aria-atomic="true">
      {state.phase !== "idle" && <div>{t("market.activeRead", { query: state.request.query })}</div>}
      {loading && t("market.loadingRead")}
      {state.phase === "unavailable" && t("market.fixtureReadFailed")}
      {state.phase === "result" && <Observation result={state.result} />}
      {(state.phase === "unavailable" || state.phase === "result") && <div>
        {!next && t("market.reviewRead")}
        {next?.query === "list_open_listings" && t("market.moreRead")}
        {state.request.query === "get_operation_recovery" && <> {t("market.noRetryAuthority")}</>}
      </div>}
    </div>
    <div aria-busy={loading}>{action && <button ref={follow} type="button" {...guard}
      onClick={event => { if (next) void read(next, event.currentTarget, true); }}>
      {t(action.query === "list_open_listings" ? "market.next" : "market.recoveryRead")}
    </button>}</div>
  </details>;
}
