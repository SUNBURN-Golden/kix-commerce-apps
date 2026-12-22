/**
 * Test-only wrapper of the protocol port, swapped in by buildShellFaultApp. While window.__kixShellFault is
 * "app" its describe() throws, which makes the shell itself fail to render. Everything else is the real port.
 */
import type {} from "../src/resale-fault-types";
import { protocol as real } from "../../web/src/protocol";
import { journeyInvokerFor } from "../../../packages/protocol-adapter/src/journey-invoker";

async function bookingResult<T>(step: string, dispatch: () => Promise<T>): Promise<T> {
  const probe = window.__kixBookingJourney;
  probe?.sends.push(step);
  const receipt = await dispatch();
  if (probe) probe.applied = step;
  if (probe?.lose === step) throw new Error("Test dropped the booking response after apply.");
  if (probe?.hold === step) await new Promise<void>(() => {});
  return receipt;
}

const source = journeyInvokerFor(real);
export const journeySource = source && {
  source: source.source,
  invoker: {
    invokeLocalCall: (input: Parameters<typeof source.invoker.invokeLocalCall>[0]) =>
      bookingResult(input.action, () => source.invoker.invokeLocalCall(input)),
  },
};

// Several desks read describe() while the module graph loads, and nothing can catch an error there. The wrapper
// arms itself in a microtask, after the graph is evaluated and before React renders, so the throw lands in the
// shell render, which is what the app boundary covers.
let armed = false;
queueMicrotask(() => {
  armed = true;
});

export const protocol = new Proxy(real, {
  get(target, key, receiver) {
    if (key === "describe" && armed && (window as unknown as { __kixShellFault?: string }).__kixShellFault === "app") {
      return () => {
        throw new Error("Bearer sk_live_FAKE0123456789abcdef shell describe failed");
      };
    }
    // Inert by default; this module is present only in the opt-in shell-fault build.
    const bookingProbe = (window as unknown as { __kixBookingFence?: {
      held: string[]; calls: Array<{ method: string; args: unknown[] }>; releases: Record<string, () => void>;
    } }).__kixBookingFence;
    if (bookingProbe && ["placeHold", "releaseHold", "confirmBooking", "listPerformances"].includes(String(key))) {
      return async (...args: unknown[]) => {
        const method = String(key);
        bookingProbe.calls.push({ method, args });
        if (bookingProbe.held.includes(method)) {
          await new Promise<void>((resolve) => { bookingProbe.releases[method] = resolve; });
        }
        return (Reflect.get(target, key) as (...input: unknown[]) => Promise<unknown>).apply(target, args);
      };
    }
    if (window.__kixBookingJourney && key === "advanceCommerceJourney") {
      return (call: Parameters<typeof real.advanceCommerceJourney>[0]) =>
        bookingResult(call.step, () => target.advanceCommerceJourney(call));
    }
    const resale = window.__kixResaleJourney;
    if (resale && key === "advanceCommerceJourney") {
      return async (call: Parameters<typeof real.advanceCommerceJourney>[0]) => {
        resale.sends++;
        const receipt = await target.advanceCommerceJourney(call);
        if (call.step === "market-accept") await new Promise<void>(resolve => { resale.release = resolve; });
        return receipt;
      };
    }
    if (key === "readResale") {
      return async (request: Parameters<typeof real.readResale>[0]) => {
        const probe = window.__kixFixtureRead;
        if (!probe) return target.readResale(request);
        probe.count++;
        await new Promise<void>(resolve => { probe.release = resolve; });
        const { query } = request;
        if (probe.mode === "unavailable") throw new Error("SECRET-error");
        if (probe.mode === "not-bound") return { query, kind: "NOT_BOUND", reason: "SECRET-reason" };
        if (probe.mode === "refused") return { query, kind: "REFUSED", status: 404, error: "NOT_FOUND", retry_granted: false };
        if (probe.mode === "page") return { query, kind: "FIXTURE_ONLY", source: "stub", observation: {
          accepted_through: { source: "resale", journal_entries: 5, token: "SECRET-token", generation: "SECRET-generation" },
          body: { entries: [{ listing_id: "row", phase: "LISTED" }], truncated: true, next_cursor: "SECRET-cursor" },
        } };
        if (probe.mode === "empty" && request.query === "list_open_listings") {
          if (request.input.cursor !== "SECRET-cursor" || request.input.minimum_watermark?.token !== "SECRET-token" ||
              request.input.limit !== 20) throw new Error("Wrong continuation");
          return target.readResale({ query: request.query, input: { actor: request.input.actor, limit: 20 } });
        }
        return target.readResale(request);
      };
    }
    if (key === "placeHold") {
      return async (input: Parameters<typeof real.placeHold>[0]) => {
        const probe = (window as unknown as { __kixFormDeferred?: { attempts: number; release?: () => void } }).__kixFormDeferred;
        if (probe) {
          probe.attempts += 1;
          await new Promise<void>((resolve) => { probe.release = resolve; });
        }
        return real.placeHold(input);
      };
    }
    if (key === "listPerformances") {
      const fixture = window as unknown as {
        __kixAsyncReadMode?: "held" | "error" | "empty" | "normal";
        __kixAsyncReads?: number;
        __kixAsyncReleaseRead?: () => void;
      };
      if (fixture.__kixAsyncReadMode) {
        return () => {
          fixture.__kixAsyncReads = (fixture.__kixAsyncReads ?? 0) + 1;
          if (fixture.__kixAsyncReadMode === "held") {
            return new Promise((_resolve, reject) => {
              fixture.__kixAsyncReleaseRead = () => reject(new Error("Synthetic catalogue read fault"));
            });
          }
          if (fixture.__kixAsyncReadMode === "error") return Promise.reject(new Error("Synthetic catalogue read fault"));
          if (fixture.__kixAsyncReadMode === "empty") return Promise.resolve([]);
          return target.listPerformances();
        };
      }
    }
    const value = Reflect.get(target, key, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
