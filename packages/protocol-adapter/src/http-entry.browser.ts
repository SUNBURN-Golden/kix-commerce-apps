import { HttpProtocolAdapter } from "./http-adapter.js";

export function createVerifiedHttpProtocol(options: { baseUrl: string; fetchImpl?: typeof fetch }) {
  return new HttpProtocolAdapter(options.baseUrl, options.fetchImpl);
}
