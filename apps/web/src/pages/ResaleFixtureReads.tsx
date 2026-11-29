import { useEffect, useRef, useState } from "react";
import type { FixtureResaleRead, ResaleReadRequest, ResaleReadResult } from "../../../../packages/protocol-adapter/src/resale-market-reads";
import { useT } from "../i18n/desk-context";
import { messages } from "../i18n/messages/resale-market";
import { readMarketFixture } from "../resale-market";
import { SafeText } from "../safe-text";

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

export function ResaleFixtureReads({ requests }: { requests: readonly Request[] }) {
  const t = useT(messages);
  const [result, setResult] = useState<Result | null>(null);
  const [action, setAction] = useState<Request | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; pending.current = false; }, []);

  async function read(request: Request) {
    if (pending.current) return;
    const visit = generation.current;
    pending.current = true;
    setResult(null);
    setUnavailable(false);
    setAction(request);
    try {
      const observation = await readMarketFixture<FixtureResaleRead>(request);
      if (visit === generation.current) setResult(observation);
    } catch {
      if (visit === generation.current) setUnavailable(true);
    } finally {
      if (visit === generation.current) {
        pending.current = false;
        setAction(null);
      }
    }
  }

  const paging = result?.kind === "FIXTURE_ONLY" && result.query === "list_open_listings" ? result.observation : undefined;
  const list = requests.find(request => request.query === "list_open_listings");
  const recovery = requests.find(request => request.query === "get_operation_recovery");
  const resultCut = result?.kind === "FIXTURE_ONLY" && result.query === "get_operation_recovery" &&
    "body" in result.observation && result.observation.body.status === "CUT_AVAILABLE" ? result.observation.accepted_through : undefined;

  return <details><summary>{t("market.fixtureReads")}</summary>
    <div className="actions">{requests.map(request => <button key={request.query} type="button" disabled={!!action}
      onClick={() => { void read(request); }}>{request.query}</button>)}</div>
    <p role="status" aria-busy={!!action}>
      {unavailable && t("market.fixtureReadFailed")}
      {result?.kind === "NOT_BOUND" && <>{result.kind} · {t("market.browserUnavailable")}</>}
      {result?.kind === "REFUSED" && <SafeText value={`${result.status} · ${result.error}`} />}
      {result?.kind === "FIXTURE_ONLY" && <>{result.kind} · <SafeText value={readFacts(result) || t("market.emptyFixtures")} /></>}
      {result?.query === "get_operation_recovery" && result.kind !== "NOT_BOUND" && <> · {t("market.noRetryAuthority")}</>}
    </p>
    {paging?.body.next_cursor && list && <button type="button" onClick={() => {
      if (!paging.body.next_cursor) return;
      void read({ query: list.query, input: { ...list.input, cursor: paging.body.next_cursor, minimum_watermark: paging.accepted_through } });
    }}>{t("market.next")}</button>}
    {recovery && resultCut && <button type="button" onClick={() => {
      const { actor, operation_id, trace_id, subject } = recovery.input;
      const context = { actor, subject, through: resultCut };
      if (operation_id !== undefined) void read({ query: recovery.query, input: { ...context, operation_id } });
      else if (trace_id !== undefined) void read({ query: recovery.query, input: { ...context, trace_id } });
    }}>{t("market.recoveryRead")}</button>}
  </details>;
}
