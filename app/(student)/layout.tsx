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
      <main className="flex min-h-screen flex-col lg:pl-[232px]">
        <Topbar initialRole={initialRole} initialName={initialName} />
        {/* 窄于 1024px 时顶栏固定在最上面、高 56px，手机和平板都要让开它；电脑上不用 */}
        <div className="flex-1 p-4 pt-16 md:p-6 md:pt-20 lg:pt-6">{children}</div>
      </main>
    </div>
  );
}
