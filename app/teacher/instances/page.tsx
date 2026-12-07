import { redirect } from "next/navigation";

// D3：已发布的任务并进「任务」页，旧链接跳过去
export default function TeacherInstancesPage() {
  redirect("/teacher/tasks?tab=published");
}
