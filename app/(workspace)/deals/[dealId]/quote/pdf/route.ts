import { renderQuoteVersionPdf } from "@/lib/data/document-pdfs";
import { requireWorkspace } from "@/lib/data/workspace";
import { privateFileHeaders } from "@/lib/private-file";

/**
 * The quote as a PDF, for the freelancer.
 *
 * `?v=N` asks for a historical version; without it, the current one. Both resolve through the
 * workspace-scoped loaders, so another workspace's deal is a 404 that confirms nothing.
 *
 * Generation reads; it never writes. Nothing about the quote changes by downloading it.
 */
export async function GET(
  request: Request,
  context: RouteContext<"/deals/[dealId]/quote/pdf">,
): Promise<Response> {
  const { dealId } = await context.params;
  const workspace = await requireWorkspace();

  const requested = new URL(request.url).searchParams.get("v");
  const versionNumber = requested !== null && /^\d{1,6}$/.test(requested) ? Number(requested) : null;

  const file = await renderQuoteVersionPdf(
    workspace.id,
    dealId,
    versionNumber,
    workspace.timezone,
  );
  if (!file) return new Response("Not found", { status: 404 });

  return new Response(file.bytes.buffer, {
    headers: privateFileHeaders("application/pdf", file.filename),
  });
}
