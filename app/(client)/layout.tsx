/**
 * The unauthenticated half of the product.
 *
 * Nothing here calls `requireWorkspace()`, and nothing here may: a visitor holds a share token,
 * not a session. This layout deliberately has no workspace navigation, no account controls, and
 * no links back into the private application — the only thing a client can reach is the document
 * their token opens.
 */
export default function ClientLayout(props: LayoutProps<"/">) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-zinc-100 dark:bg-zinc-950">
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6">{props.children}</main>
    </div>
  );
}
