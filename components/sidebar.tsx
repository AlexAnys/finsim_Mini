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

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  /** 其他也算这一项的路径前缀（如已发布任务的详情页） */
  alsoActiveFor?: string[];
}

const studentNav: NavItem[] = [
  { label: "仪表盘", href: "/dashboard", icon: LayoutDashboard },
  { label: "任务中心", href: "/tasks", icon: ListChecks },
  { label: "我的课程", href: "/courses", icon: BookOpen },
  { label: "我的成绩", href: "/grades", icon: Trophy },
  { label: "课表", href: "/schedule", icon: CalendarDays },
];

const teacherNav: NavItem[] = [
  { label: "仪表盘", href: "/teacher/dashboard", icon: LayoutDashboard },
  { label: "课程管理", href: "/teacher/courses", icon: BookOpen },
  { label: "任务", href: "/teacher/tasks", icon: ListChecks, alsoActiveFor: ["/teacher/instances"] },
  { label: "数据洞察", href: "/teacher/analytics-v2", icon: BarChart3 },
  { label: "课表管理", href: "/teacher/schedule", icon: CalendarDays },
  { label: "班级管理", href: "/teacher/groups", icon: Users },
  { label: "AI 备课工具", href: "/teacher/ai-assistant", icon: Bot },
  { label: "AI 用量与设置", href: "/teacher/ai-workbench", icon: SlidersHorizontal },
];

const adminExtraNav: NavItem[] = [
  { label: "审计中心", href: "/admin/audit", icon: ShieldAlert },
  { label: "反馈收件箱", href: "/admin/feedback", icon: Inbox },
  { label: "试做功能", href: "/admin/features", icon: FlaskConical },
  { label: "功能使用", href: "/admin/usage", icon: ChartPie },
];

function getNavItems(role: UserRole | undefined): NavItem[] {
  if (role === "admin") return [...teacherNav, ...adminExtraNav];
  if (role === "teacher") return teacherNav;
  return studentNav;
}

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
  const navItems = getNavItems(role);

  const handleSignOut = () => {
    signOut({ callbackUrl: "/login" });
  };

  return (
    <div className="flex h-full flex-col bg-paper-alt">
      {/* Wordmark */}
      <div className="px-5 pt-[22px] pb-[18px]">
        <Wordmark size={28} />
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 pt-1">
        <div className="px-2.5 pb-2 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-5">
          {getSectionLabel(role)}
        </div>
        {navItems.map((item) => {
          const isActive = [item.href, ...(item.alsoActiveFor ?? [])].some(
            (href) => pathname === href || pathname.startsWith(`${href}/`),
          );
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              className={cn(
                "relative mb-0.5 flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors",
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
              <item.icon
                className={cn(
                  "size-[15px] shrink-0",
                  isActive ? "text-brand" : "text-ink-4"
                )}
              />
              {item.label}
            </Link>
          );
        })}
      </nav>

      {/* User card */}
      <div className="border-t border-line p-3">
        <div className="flex items-center gap-2.5 px-1 py-1">
          <Avatar size="default" className="size-8">
            <AvatarFallback className="bg-brand text-[13px] font-semibold text-brand-fg">
              {getInitials(displayName)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-semibold text-ink-2">
              {displayName || "用户"}
            </p>
            <p className="truncate text-[11px] text-ink-4">
              {getRoleLabel(role)}
            </p>
          </div>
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
            <Button variant="ghost" size="icon">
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
