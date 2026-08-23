import { renderSharedQuotePdf } from "@/lib/data/document-pdfs";
import { privateFileHeaders } from "@/lib/private-file";
import {
  openSharedQuoteForDownload,
  quoteUnlockCookieName,
} from "@/lib/data/quote-shares";

import { readUnlockProof } from "../../../share-unlock";

/**
 * The quote a client holds, as a PDF.
 *
 * Authorized exactly as the page is: the token is the credential, revocation and expiry are checked
 * on every request, and a protected link needs the same unlock proof. A share opens its own version
 * and no other, and neither the storage of the document nor any unrelated id is exposed.
 */
export async function GET(
  _request: Request,
  context: RouteContext<"/q/[token]/pdf">,
): Promise<Response> {
  const { token } = await context.params;

  const opened = await openSharedQuoteForDownload(
    token,
    await readUnlockProof(await quoteUnlockCookieName(token)),
  );
  if (!opened) return new Response("Not found", { status: 404 });

  const file = await renderSharedQuotePdf(
    opened.workspaceId,
    opened.quoteVersionId,
    opened.timezone,
  );
  if (!file) return new Response("Not found", { status: 404 });

  return new Response(file.bytes.buffer, {
    headers: privateFileHeaders("application/pdf", file.filename),
  });
}
