import { readSharedContractLogo } from "@/lib/data/brand-logos";
import { privateImageHeaders } from "@/lib/private-file";

/**
 * The logo on a shared contract.
 *
 * The token is the whole credential, resolved the same way the page resolves it, so this route
 * reaches nothing the page could not. The stored key never appears in the URL, and a version with
 * no logo — or a token that opens nothing — is a 404 that says no more than that.
 *
 * Served with sniffing disabled, as its stored type and nothing the uploader claimed later.
 */
export async function GET(
  _request: Request,
  context: RouteContext<"/c/[token]/logo">,
): Promise<Response> {
  const { token } = await context.params;

  const logo = await readSharedContractLogo(token);
  if (!logo) return new Response("Not found", { status: 404 });

  return new Response(logo.bytes.buffer, {
    headers: privateImageHeaders(logo.contentType),
  });
}
