import { readSubmissionFile } from "@/lib/data/contracts";
import { requireWorkspace } from "@/lib/data/workspace";
import { privateFileHeaders } from "@/lib/private-file";

/**
 * Serves one returned signed document to the freelancer who owns it.
 *
 * The submission id is a URL segment, so it is input: `readSubmissionFile` re-reads the row scoped
 * to the workspace from `requireWorkspace()` and only then uses the storage key it holds. A
 * submission in another workspace is a 404 that confirms nothing.
 *
 * The file is served as an attachment, with the type it was *accepted* as rather than anything
 * the client claimed later, and with sniffing disabled — an uploaded file is never rendered as a
 * page, and nothing about it is interpreted.
 */
export async function GET(
  _request: Request,
  context: RouteContext<"/deals/[dealId]/contract/document/[submissionId]">,
): Promise<Response> {
  const { submissionId } = await context.params;
  const workspace = await requireWorkspace();

  const file = await readSubmissionFile(workspace.id, submissionId);
  if (!file) return new Response("Not found", { status: 404 });

  // `readSignedDocument` returns an exactly-sized array, so its buffer is the file and nothing
  // else — Node's pooled read buffers never reach here.
  // The stored id names the file, not the client's own label: a name they chose must not decide
  // anything, here or on the freelancer's disk.
  return new Response(file.bytes.buffer, {
    headers: privateFileHeaders(file.contentType, `signed-contract-${submissionId}`),
  });
}
