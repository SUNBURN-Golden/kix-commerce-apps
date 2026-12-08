import { buildMarketHistoryPage } from "../resale-market-pagination";
import { ResaleMarketPagination } from "./ResaleMarketPagination";
import { StatusMark } from "../a11y/marks";
import { SafeText } from "../safe-text";
import { useEffect, useRef, useState } from "react";
import { messages } from "../i18n/messages/resale-market";
import { deskText } from "../i18n/desk-translate";
import { useT } from "../i18n/desk-context";
import { useLocale } from "../i18n/locale-context";
import { formatUnits, formatWhen } from "../format";
import { ValidatedForm } from "../forms/ValidatedForm";
import { field } from "../forms/validation";
import { ConnectivityWriteButton } from "../components/ConnectivityWriteButton";
import { AsyncState } from "../components/AsyncState";
import type { ResaleMarketRead, ResaleMarketIntent } from "../../../../packages/protocol-adapter/src/resale-market";
import type { ResaleMarketController } from "../../../../packages/protocol-adapter/src/resale-market-controller";
import type { useResaleMarket } from "../resale-market";
import { productResaleRead, type ProductResaleRead } from "../../../../packages/protocol-adapter/src/resale-market-reads";
export function MarketReadBoundary({ queries }: { queries: readonly ProductResaleRead[] }) {
  const t = useT(messages);
  return <details><summary>{t("market.liveRead")}</summary>{queries.map(query => {
    const refusal = productResaleRead(query);
    return <p key={query}>{refusal.kind} · {refusal.query} · {deskText(t, refusal.reason)}</p>;
  })}</details>;
}
type MarketDetail = NonNullable<ReturnType<ResaleMarketController["detail"]>>;
export function MarketNotice() { const t = useT(messages); return <p className="market-notice">{t("market.notice")}</p>; }
/** Shared read feedback keeps list/detail failure semantics and retry controls aligned. */
export function MarketReadStatus({ market, input, list = false }: { market: ReturnType<typeof useResaleMarket>; input: ResaleMarketRead; list?: boolean }) {
  const t = useT(messages);
  const kind = market.state.readState;
  if (kind === "loading" && (list || !market.controller.detail())) return <AsyncState label={t("market.title")} announcement={list ? "parent" : undefined} kind="loading" />;
  if (kind === "error" || (!list && kind === "stale")) return <AsyncState label={t("market.title")} kind={kind} read={{ label: t("market.read"), onRead: () => { void market.controller.read(input); } }} />;
  if (kind === "not-bound") return <AsyncState label={t("market.title")} kind="not-bound"><p>{t("market.result.NOT_BOUND")} {market.state.snapshot?.kind === "NOT_BOUND" && <>{market.state.snapshot.query} · {deskText(t, market.state.snapshot.reason)}</>}</p></AsyncState>;
  return null;
}
/** Original code-native artwork, decorative beside the product's textual name. */
export function MarketArt({ artwork }: { artwork: string }) {
  return <div className={`market-art market-art-${artwork}`} aria-hidden="true"><svg viewBox="0 0 320 240" focusable="false"><path d={artwork === "orbit" ? "M60 120a100 55 0 1 0 200 0a100 55 0 1 0-200 0M160 35v170" : artwork === "fold" ? "M65 170L160 45l95 125H65l95-45 95 45M160 45v80" : "M70 190V110a90 90 0 0 1 180 0v80h-45v-80a45 45 0 0 0-90 0v80Z"} /></svg></div>;
}
export function PriceChart({ series }: { series: MarketDetail["series"] }) {
  const t = useT(messages); const { clock } = useLocale();
  // Coordinate arithmetic is presentation only. Original exact digits stay in the equivalent table.
  const values = series.map(p => BigInt(p.mockUnits));
  const min = values.reduce((a,b) => a < b ? a : b, values[0] ?? 0n);
  const max = values.reduce((a,b) => a > b ? a : b, values[0] ?? 0n);
  const points = values.map((v,i) => `${20+i*560/Math.max(1,values.length-1)},${160-Number((v-min)*120n/(max-min || 1n))}`).join(" ");
  return <section className="panel"><h3>{t("market.chart")}</h3><MarketNotice />
    <svg className="market-chart" viewBox="0 0 600 190" role="img" aria-label={t("market.chart")}><path d="M20 20v150h560" /><polyline points={points} />{values.length === 1 ? <circle cx="20" cy="160" r="4" /> : null}</svg>
    <details><summary>{t("market.chart")}</summary><table><caption>{t("market.notice")}</caption><thead><tr><th scope="col">{t("market.date")}</th><th scope="col">{t("market.units")}</th></tr></thead><tbody>{series.map(p => <tr key={p.occurredAt}><td>{formatWhen(p.occurredAt,clock)}</td><td>{formatUnits(p.mockUnits,t("amount.mockUnits"),clock)}</td></tr>)}</tbody></table></details>
    {series.length === 0 ? <p>{t("market.noRows")}</p> : null}
  </section>;
}
export function ProductPanels({ detail: d, market }: { detail: MarketDetail; market: ReturnType<typeof useResaleMarket> }) {
  const t = useT(messages); const { clock } = useLocale();
  const [variant, setVariant] = useState<string>(d.product.variantIds[0] ?? "standard");
  const [kind, setKind] = useState<ResaleMarketIntent["kind"]>("instant-buy");
  const [units, setUnits] = useState("115");
  const [review, setReview] = useState<ResaleMarketIntent | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [refused, setRefused] = useState(false);
  const [announceSnapshots, setAnnounceSnapshots] = useState(true);
  const request = market.state.outcomeRequest;
  const matchesOutcome = request?.productId === d.product.productId && request.variantId === variant && request.kind === kind;
  const rejectionLatched = refused && matchesOutcome;
  const outcome = market.state.fenced ? "UNKNOWN" : matchesOutcome ? market.state.outcome : null;
  const seenResult = useRef<object | null>(null);
  useEffect(() => {
    if (matchesOutcome && request && outcome && outcome !== "IN_FLIGHT" && seenResult.current !== request) {
      seenResult.current = request;
      resultRef.current?.focus();
      if (outcome === "REJECTED") setRefused(true);
    }
  }, [matchesOutcome, request, outcome]);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const quote = d.quotes.find(q => q.variantId === variant && q.side === (kind === "instant-buy" ? "ask" : "bid"));
  const instant = kind === "instant-buy" || kind === "instant-sell";
  const unavailable = instant && !quote?.available;
  const blocked = market.state.fenced || market.state.outcome === "IN_FLIGHT" || market.state.freshness !== "CURRENT";
  const [tradesPage, setTradesPage] = useState(1);
  const [offersPage, setOffersPage] = useState(1);
  const trades = buildMarketHistoryPage(d.trades.filter(x => x.variantId === variant), tradesPage);
  const offers = buildMarketHistoryPage(d.offers.filter(x => x.variantId === variant), offersPage);
  // Commit clamps synchronously: subsequent growth cannot resurrect an obsolete request.
  if (tradesPage !== (trades.page || 1)) setTradesPage(trades.page || 1);
  if (offersPage !== (offers.page || 1)) setOffersPage(offers.page || 1);
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);
  function preview() {
    if (blocked || unavailable) return;
    const base = { productId: d.product.productId, variantId: variant, expectedVersion: d.version };
    setReview(kind === "bid" || kind === "ask" ? { ...base, kind, mockUnits: units } : { ...base, kind, quoteId: quote?.quoteId ?? "" });

  }
  async function submit() {
    if (!review || blocked) return;
    setAnnounceSnapshots(false);
    await market.actions.submit(review);
    setReview(null);
    if (market.controller.state().outcome === "CONFIRMED" || market.controller.state().outcome === "REJECTED") await market.controller.read({ kind: "detail", productId: d.product.productId });
  }
  return <>
    <div className="market-detail"><MarketArt artwork={d.product.artworkKey} /><div className="panel">
      <h3>{t(d.product.nameKey)}</h3><p>{t(d.product.descriptionKey)}</p>
      <p className="muted"><SafeText value={d.product.productId} /> · {d.version}</p>
      <dl className="market-quotes">{(["ask","bid"] as const).map(side => { const q = d.quotes.find(x => x.variantId === variant && x.side === side); return <div key={side}><dt>{t(side === "ask" ? "market.instant-buy" : "market.instant-sell")}</dt><dd>{q?.available ? formatUnits(q.mockUnits,t("amount.mockUnits"),clock) : t("market.unavailable")}</dd></div>; })}</dl>
      {review ? <div className="market-review"><StatusMark kind="review" /><h4 tabIndex={-1} ref={reviewHeading}>{t("market.review")}</h4><MarketNotice /><p>{t(`market.${review.kind}`)} · {t(review.variantId === "wide" ? "market.wide" : "market.standard")}</p><p>{formatUnits("mockUnits" in review ? review.mockUnits : d.quotes.find(q => q.quoteId === review.quoteId)?.mockUnits ?? "",t("amount.mockUnits"),clock)}</p><p className="muted">{review.expectedVersion}</p><div className="actions"><button type="button" disabled={blocked} onClick={() => setReview(null)}>{t("market.back")}</button><ConnectivityWriteButton type="button" disabled={blocked} onClick={() => void submit()}>{t("market.confirm")}</ConnectivityWriteButton></div></div> :
      <ValidatedForm id="market-trade-form" fields={instant ? [] : [field("market-units","validation.label.mockUnits", { kind: "mockUnits" })]} busy={blocked} onSubmit={preview}>
        <MarketNotice /><label htmlFor="market-variant">{t("market.variant")}</label><select id="market-variant" value={variant} onChange={e => { setVariant(e.target.value); setTradesPage(1); setOffersPage(1); setRefused(false); }}>{d.product.variantIds.map(v => <option key={v} value={v}>{t(`market.${v}`)}</option>)}</select>
        <label htmlFor="market-action">{t("market.action")}</label><select id="market-action" value={kind} onChange={e => { setKind(e.target.value as typeof kind); setRefused(false); }}>{(["instant-buy","instant-sell","bid","ask"] as const).map(k => <option key={k} value={k}>{t(`market.${k}`)}</option>)}</select>
        {!instant ? <label htmlFor="market-units">{t("market.units")}<input id="market-units" inputMode="numeric" value={units} onChange={e => { setUnits(e.target.value); setRefused(false); }} /></label> : null}
        {unavailable ? <p id="market-unavailable">{t("market.unavailable")}</p> : null}
        <ConnectivityWriteButton type="submit" disabled={blocked || unavailable || rejectionLatched} aria-describedby={unavailable ? "market-unavailable" : market.state.freshness !== "CURRENT" && !market.state.fenced ? "market-stale" : blocked || rejectionLatched ? "market-outcome" : undefined}>{t("market.review")}</ConnectivityWriteButton>
      </ValidatedForm>}
      <div id="market-outcome" ref={resultRef} tabIndex={-1} role="status" aria-busy={market.state.outcome === "IN_FLIGHT"} aria-atomic="true" data-market-outcome={outcome ?? ""}>{outcome ? <><p>{t(`market.result.${outcome}`)}</p><MarketNotice /><p><SafeText value={market.state.code} /></p></> : null}</div>
      {market.state.freshness !== "CURRENT" && !market.state.fenced ? <p id="market-stale">{t("market.stale")}</p> : null}
      {market.state.fenced ? <AsyncState label={t("market.title")} announcement="parent" kind="unknown" /> : null}
      <button type="button" disabled={market.state.outcome === "IN_FLIGHT"} onClick={() => { setReview(null); setAnnounceSnapshots(true); void market.controller.read({ kind: "detail", productId: d.product.productId }); }}>{t("market.read")}</button>
    </div></div>
    <MarketReadBoundary queries={["product detail", "variants", "quotes"]} />
    <PriceChart series={d.series} /><MarketReadBoundary queries={["price series"]} />
    <section className="panel"><h3>{t("market.history")}</h3><MarketReadBoundary queries={["trade history"]} /><MarketNotice /><div className="table-scroll"><table><caption>{t("market.history")}</caption><thead><tr><th scope="col">{t("market.date")}</th><th scope="col">{t("market.units")}</th><th scope="col">{t("market.state")}</th></tr></thead><tbody id="market-trades-rows">{trades.rows.map(x => <tr key={x.tradeId} data-trade-id={x.tradeId}><td>{formatWhen(x.occurredAt,clock)}</td><td>{formatUnits(x.mockUnits,t("amount.mockUnits"),clock)}</td><td>{t("market.simulated")}</td></tr>)}</tbody></table></div>{!trades.totalCount ? <p>{t("market.noRows")}</p> : null}<ResaleMarketPagination section="trades" variant={variant} projection={trades} snapshot={d.trades} announceSnapshots={announceSnapshots} onPage={setTradesPage} /></section>
    <section className="panel"><h3>{t("market.offers")}</h3><MarketReadBoundary queries={["offers"]} /><MarketNotice /><ul id="market-offers-rows">{offers.rows.map(x => <li key={x.offerId} data-offer-id={x.offerId}>{t(`market.${x.side}`)} · {formatUnits(x.mockUnits,t("amount.mockUnits"),clock)} · {t("market.open")}</li>)}</ul>{!offers.totalCount ? <p>{t("market.noRows")}</p> : null}<ResaleMarketPagination section="offers" variant={variant} projection={offers} snapshot={d.offers} announceSnapshots={announceSnapshots} onPage={setOffersPage} /></section>
  </>;
}
