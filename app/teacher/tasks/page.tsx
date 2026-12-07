"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Loader2,
  AlertCircle,
  Plus,
  Eye,
  Pencil,
  Trash2,
  MessageSquare,
  HelpCircle,
  FileText,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { CourseInstancesTab } from "@/components/course/course-instances-tab";

interface Task {
  id: string;
  taskName: string;
  taskType: string;
  requirements: string | null;
  createdAt: string;
  _count?: {
    taskInstances: number;
    submissions: number;
  };
}

const taskTypeLabels: Record<string, string> = {
  simulation: "模拟对话",
  quiz: "测验",
  subjective: "主观题",
};

const taskTypeIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  simulation: MessageSquare,
  quiz: HelpCircle,
  subjective: FileText,
};

const taskTypeBadgeColors: Record<string, string> = {
  simulation: "bg-blue-100 text-blue-700",
  quiz: "bg-green-100 text-green-700",
  subjective: "bg-purple-100 text-purple-700",
};

// 「我建的任务」：任务本身（题目、评分标准、设置）
function MyTasks() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function fetchTasks() {
    try {
      const res = await fetch("/api/tasks");
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || "加载失败");
        return;
      }
      setTasks(json.data);
    } catch {
      setError("网络错误，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchTasks();
  }, []);

  async function handleDelete() {
    if (!deleteId) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/tasks/${deleteId}`, { method: "DELETE" });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "删除失败");
        return;
      }
      toast.success("任务已删除");
      setTasks((prev) => prev.filter((t) => t.id !== deleteId));
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setDeleting(false);
      setDeleteId(null);
    }
  }

  const filtered =
    filter === "all" ? tasks : tasks.filter((t) => t.taskType === filter);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">加载中...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-2">
        <AlertCircle className="size-8 text-destructive" />
        <p className="text-destructive">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Tabs value={filter} onValueChange={setFilter}>
        <TabsList>
          <TabsTrigger value="all">全部</TabsTrigger>
          <TabsTrigger value="simulation">模拟对话</TabsTrigger>
          <TabsTrigger value="quiz">测验</TabsTrigger>
          <TabsTrigger value="subjective">主观题</TabsTrigger>
        </TabsList>
      </Tabs>

      {filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <FileText className="size-12 text-muted-foreground" />
            <p className="mt-4 text-muted-foreground">暂无任务</p>
            <p className="text-sm text-muted-foreground">
              点击上方按钮创建第一个任务
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>任务名称</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>创建日期</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((task) => {
                const Icon = taskTypeIcons[task.taskType] || FileText;
                return (
                  <TableRow key={task.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Icon className="size-4 text-muted-foreground shrink-0" />
                        <span className="font-medium">{task.taskName}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="secondary"
                        className={taskTypeBadgeColors[task.taskType] || ""}
                      >
                        {taskTypeLabels[task.taskType] || task.taskType}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {new Date(task.createdAt).toLocaleDateString("zh-CN")}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="icon" asChild>
                          <Link href={`/teacher/tasks/${task.id}`}>
                            <Eye className="size-4" />
                          </Link>
                        </Button>
                        <Button variant="ghost" size="icon" asChild>
                          <Link href={`/teacher/tasks/${task.id}?edit=true`}>
                            <Pencil className="size-4" />
                          </Link>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setDeleteId(task.id)}
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>
              此操作不可恢复。已发布到班级的任务不能直接删除，请先在「已发布的任务」里删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? (
                <>
                  <Loader2 className="size-4 mr-2 animate-spin" />
                  删除中...
                </>
              ) : (
                "确认删除"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// D3：原来的「任务管理」和「任务实例列表」合成一个入口，分两栏
export default function TeacherTasksPage() {
  const router = useRouter();
  const view = useSearchParams().get("tab") === "published" ? "published" : "mine";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">任务</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            「我建的任务」是题目和设置；发布到班级后，在「已发布的任务」里看提交、批改和成绩。
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href="/teacher/courses">
            <Plus className="size-4 mr-2" />
            前往课程添加任务
          </Link>
        </Button>
      </div>

      <Tabs
        value={view}
        onValueChange={(next) =>
          router.replace(next === "published" ? "/teacher/tasks?tab=published" : "/teacher/tasks", { scroll: false })
        }
      >
        <TabsList variant="line">
          <TabsTrigger value="mine">我建的任务</TabsTrigger>
          <TabsTrigger value="published">已发布的任务</TabsTrigger>
        </TabsList>
      </Tabs>

      {view === "published" ? <CourseInstancesTab /> : <MyTasks />}
    </div>
  );
}
