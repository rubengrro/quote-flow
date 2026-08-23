import { renderContractVersionPdf } from "@/lib/data/document-pdfs";
import { privateFileHeaders } from "@/lib/private-file";
import {
  contractUnlockCookieName,
  openSharedContractForDownload,
} from "@/lib/data/contract-shares";

import { readUnlockProof } from "../../../share-unlock";

/**
 * The contract as a PDF: the copy to print and sign before signing, and the client's own record
 * after it.
 *
 * One route and one generator serve both, because they are the same document — the generated PDF
 * carries the in-product signing record once there is one, so nothing here needs to know which of
 * the two a visitor came for. The same share credential authorizes it either way: revocation,
 * expiry, and the access key are all re-checked, and a share downloads its own version and no
 * other.
 *
 * Generation reads only. The upload that follows, its validation, the freelancer's confirmation,
 * and the deal completion behind it are all untouched by this.
 */
export async function GET(
  _request: Request,
  context: RouteContext<"/c/[token]/download">,
): Promise<Response> {
  const { token } = await context.params;

  const opened = await openSharedContractForDownload(
    token,
    await readUnlockProof(await contractUnlockCookieName(token)),
  );
  if (!opened) return new Response("Not found", { status: 404 });

  const file = await renderContractVersionPdf(
    opened.workspaceId,
    opened.dealId,
    opened.versionNumber,
    opened.timezone,
  );
  if (!file) return new Response("Not found", { status: 404 });

  return new Response(file.bytes.buffer, {
    headers: privateFileHeaders("application/pdf", file.filename),
  });
}
