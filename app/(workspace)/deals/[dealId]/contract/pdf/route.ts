import { renderContractVersionPdf } from "@/lib/data/document-pdfs";
import { requireWorkspace } from "@/lib/data/workspace";

/**
 * The contract as a PDF, for the freelancer. `?v=N` selects a historical version.
 *
 * Includes the in-product signing record when the version has one, and the print-and-sign block
 * when it does not. A manually returned document is never merged in — that file stays exactly as
 * the client sent it, reachable through its own workspace-scoped route.
 */
export async function GET(
  request: Request,
  context: RouteContext<"/deals/[dealId]/contract/pdf">,
): Promise<Response> {
  const { dealId } = await context.params;
  const workspace = await requireWorkspace();

  const requested = new URL(request.url).searchParams.get("v");
  const versionNumber = requested !== null && /^\d{1,6}$/.test(requested) ? Number(requested) : null;

  const file = await renderContractVersionPdf(
    workspace.id,
    dealId,
    versionNumber,
    workspace.timezone,
  );
  if (!file) return new Response("Not found", { status: 404 });

  return new Response(file.bytes.buffer, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "x-content-type-options": "nosniff",
    },
  });
}
