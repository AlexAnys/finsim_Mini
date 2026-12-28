import { redirect } from "next/navigation";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/layout/topbar";
import { getSession } from "@/lib/auth/guards";
import type { UserRole } from "@/lib/types";

export default async function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();

  if (!session?.user) {
    redirect("/login");
  }

  const initialRole = session.user.role as UserRole | undefined;
  const initialName = session.user.name ?? null;

  return (
    <div className="min-h-screen">
      <Sidebar initialRole={initialRole} initialName={initialName} />
      {/* 固定顶栏单独占位，页面的内边距和通栏负边距都从顶栏下方算起。 */}
      <main className="flex min-h-screen flex-col pt-14 lg:pt-0 lg:pl-[232px]">
        <Topbar initialRole={initialRole} initialName={initialName} />
        <div className="flex-1 p-4 max-md:pt-2 md:p-6">{children}</div>
      </main>
    </div>
  );
}
