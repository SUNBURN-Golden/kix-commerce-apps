import type { FixtureResaleRead } from "./resale-market-reads.js";

/** Paths from the pinned integration OpenAPI. Local-call point queries are separate. */
export const RESALE_READ_PATHS = Object.freeze({
  list_open_listings: "/x-kix-contract-only/read/list_open_listings",
  get_listing: "/x-kix-contract-only/read/get_listing",
  get_right: "/x-kix-contract-only/read/get_right",
  get_presentation: "/x-kix-contract-only/read/get_presentation",
  get_settlement: "/x-kix-contract-only/read/get_settlement",
  get_operation_recovery: "/x-kix-contract-only/read/get_operation_recovery",
} as const satisfies Record<FixtureResaleRead, string>);
