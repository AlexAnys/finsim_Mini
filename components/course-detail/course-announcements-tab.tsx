"use client";

import { useEffect, useState } from "react";
import { Loader2, Megaphone } from "lucide-react";
import { AnnouncementCard } from "@/components/dashboard/announcement-card";

interface Announcement {
  id: string;
  title: string;
  body?: string;
  createdAt: string;
  creator?: { name: string };
}

/** 课程页「公告」：这门课老师发布的全部公告，显示全文（审计 D4）。 */
export function CourseAnnouncementsTab({ courseId }: { courseId: string }) {
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let aborted = false;
    fetch(`/api/lms/announcements?courseId=${encodeURIComponent(courseId)}`)
      .then((res) => res.json())
      .then((json) => {
        if (aborted) return;
        if (json.success) setItems(json.data ?? []);
        else setError(json.error?.message || "公告加载失败");
      })
      .catch(() => {
        if (!aborted) setError("网络错误，请稍后重试");
      });
    return () => {
      aborted = true;
    };
  }, [courseId]);

  if (error) return <p className="py-16 text-center text-sm text-danger">{error}</p>;
  if (!items) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-ink-4">
        <Loader2 className="mr-2 size-4 animate-spin" />
        加载公告…
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-sm text-ink-4">
        <Megaphone className="size-10 text-ink-5" />
        老师还没有在这门课发布公告
      </div>
    );
  }
  return (
    <div className="mt-7 max-w-[760px] space-y-3">
      {items.map((a) => (
        <AnnouncementCard key={a.id} announcement={a} role="student" full />
      ))}
    </div>
  );
}
