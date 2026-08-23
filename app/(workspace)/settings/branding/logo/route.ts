import { getBranding } from "@/lib/data/branding";
import { readWorkspaceLogo } from "@/lib/data/brand-logos";
import { requireWorkspace } from "@/lib/data/workspace";
import { privateImageHeaders } from "@/lib/private-file";

/**
 * The workspace's current logo, for the freelancer's own settings page.
 *
 * The key comes from this workspace's branding row, resolved from the session — it is never a
 * request parameter, so one workspace's logo is not reachable from another's session.
 */
export async function GET(): Promise<Response> {
  const workspace = await requireWorkspace();
  const branding = await getBranding(workspace.id);

  const logo = await readWorkspaceLogo(branding.logoKey);
  if (!logo) return new Response("Not found", { status: 404 });

  return new Response(logo.bytes.buffer, {
    headers: privateImageHeaders(logo.contentType),
  });
}
