"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import {
  LayoutDashboard,
  BookOpen,
  BarChart3,
  Trophy,
  Bot,
  LogOut,
  Menu,
  CalendarDays,
  ListChecks,
  Users,
  SlidersHorizontal,
  ShieldAlert,
  Inbox,
  FlaskConical,
  MessageSquarePlus,
  ChartPie,
} from "lucide-react";
import { openFeedback } from "@/lib/feedback/open";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import { NotificationBell } from "@/components/layout/notification-bell";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Wordmark } from "@/components/ui/wordmark";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
  SheetTitle,
} from "@/components/ui/sheet";
import type { UserRole } from "@/lib/types";
import type { CatalogKey } from "@/lib/features/catalog";
import { featureEntries } from "@/lib/features/entries";
import { FeatureGate } from "@/components/features/feature-gate";

type Icon = React.ComponentType<{ className?: string }>;

// 侧边栏的项、顺序和文字来自功能目录（lib/features/catalog.ts 的 entries）；这里只配图标
const NAV_ICONS: Partial<Record<CatalogKey, Icon>> = {
  teacher_dashboard: LayoutDashboard,
  student_dashboard: LayoutDashboard,
  teacher_courses: BookOpen,
  student_courses: BookOpen,
  teacher_tasks: ListChecks,
  student_tasks: ListChecks,
  analytics_insights: BarChart3,
  teacher_schedule: CalendarDays,
  student_schedule: CalendarDays,
  groups: Users,
  ai_prep_tools: Bot,
  ai_workbench: SlidersHorizontal,
  student_grades: Trophy,
  admin_audit: ShieldAlert,
  admin_feedback: Inbox,
  admin_features: FlaskConical,
  admin_usage: ChartPie,
};

function getRoleLabel(role: UserRole | undefined): string {
  switch (role) {
    case "teacher":
      return "教师";
    case "admin":
      return "管理员";
    case "student":
      return "学生";
    default:
      return "";
  }
}

function getSectionLabel(role: UserRole | undefined): string {
  return role === "teacher" || role === "admin" ? "教师工作台" : "学习空间";
}

function getInitials(name: string | undefined | null): string {
  if (!name) return "U";
  return name.charAt(0).toUpperCase();
}

interface SidebarContentProps {
  onNavigate?: () => void;
  initialRole?: UserRole;
  initialName?: string | null;
}

function SidebarContent({
  onNavigate,
  initialRole,
  initialName,
}: SidebarContentProps) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const user = session?.user as
    | { name?: string; role?: UserRole; email?: string }
    | undefined;
  const role = (user?.role as UserRole | undefined) ?? initialRole;
  const displayName = user?.name ?? initialName ?? undefined;
  const navItems = featureEntries("sidebar", role).filter((e) => e.href);

  const handleSignOut = () => {
    signOut({ callbackUrl: "/login" });
  };

  return (
    <div className="flex h-full flex-col bg-paper-alt">
      {/* Wordmark */}
      <div className="px-5 pt-[22px] pb-[18px]">
        <Wordmark size={28} />
      </div>

      {/* 常驻侧栏在账户上方为固定的「反馈」留一行，菜单过长时只滚动菜单。 */}
      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 lg:mb-20">
        <div className="px-2.5 pb-2 text-xs font-semibold uppercase tracking-[0.1em] text-ink-4">
          {getSectionLabel(role)}
        </div>
        {navItems.map((item) => {
          const href = item.href!;
          const isActive = [href, ...item.alsoActiveFor].some(
            (h) => pathname === h || pathname.startsWith(`${h}/`),
          );
          const ItemIcon = NAV_ICONS[item.key] ?? LayoutDashboard;
          return (
            <FeatureGate key={item.key} flag={item.flag}>
              <Link
                href={href}
                onClick={onNavigate}
                className={cn(
                  "relative mb-0.5 flex items-center any-pointer-coarse:min-h-11 gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors",
                  isActive
                    ? "bg-brand-soft text-brand font-semibold"
                    : "text-ink-3 hover:bg-paper hover:text-ink-2"
                )}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute -left-3 top-1.5 bottom-1.5 w-[3px] rounded-sm bg-brand"
                  />
                )}
                <ItemIcon
                  className={cn(
                    "size-[15px] shrink-0",
                    isActive ? "text-brand" : "text-ink-4"
                  )}
                />
                {item.label}
              </Link>
            </FeatureGate>
          );
        })}
      </nav>

      {/* User card */}
      <div className="border-t border-line p-3">
        <div className="flex items-center gap-2.5 px-1 py-1">
          {/* 手机上没有右上角的用户菜单，账户设置（改名、改密码）从这里进 */}
          <Link
            href="/settings"
            onClick={onNavigate}
            title="账户设置"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md any-pointer-coarse:min-h-11 hover:bg-paper"
          >
            <Avatar size="default" className="size-8">
              <AvatarFallback className="bg-brand text-[13px] font-semibold text-brand-fg">
                {getInitials(displayName)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-semibold text-ink-2">
                {displayName || "用户"}
              </p>
              <p className="truncate text-xs text-ink-4">
                {getRoleLabel(role)} · 账户设置
              </p>
            </div>
          </Link>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleSignOut}
            className="size-7 shrink-0 text-ink-5 hover:text-destructive"
            title="登出"
          >
            <LogOut className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

interface SidebarProps {
  initialRole?: UserRole;
  initialName?: string | null;
}

export function Sidebar({ initialRole, initialName }: SidebarProps = {}) {
  const [open, setOpen] = useState(false);
  const isDesktop = useMediaQuery("(min-width: 1024px)");

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:flex lg:w-[232px] lg:flex-col border-r border-line">
        <SidebarContent initialRole={initialRole} initialName={initialName} />
      </aside>

      {/* Mobile trigger */}
      <div className="fixed top-0 left-0 right-0 z-40 flex h-14 items-center border-b border-line bg-paper px-4 lg:hidden">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="any-pointer-coarse:size-11" aria-label="打开菜单">
              <Menu className="size-5" />
            </Button>
          </SheetTrigger>
          <SheetContent
            side="left"
            className="w-[232px] p-0"
            showCloseButton={false}
          >
            <SheetTitle className="sr-only">导航菜单</SheetTitle>
            <SidebarContent
              onNavigate={() => setOpen(false)}
              initialRole={initialRole}
              initialName={initialName}
            />
          </SheetContent>
        </Sheet>
        <div className="ml-3">
          <Wordmark size={24} />
        </div>
        {/* 手机上「反馈」放在顶栏，不再悬浮在页面上挡住按钮（审计 2-4） */}
        {!isDesktop && <NotificationBell className="ml-auto" />}
        <Button
          variant="ghost"
          size="sm"
          className={cn("gap-1.5 text-ink-3", isDesktop && "ml-auto")}
          onClick={openFeedback}
          title="反馈：报告问题或提建议"
        >
          <MessageSquarePlus className="size-4" />
          反馈
        </Button>
      </div>
    </>
  );
}
