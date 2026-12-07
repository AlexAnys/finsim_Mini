import { redirect } from "next/navigation";

// 体检 D1：「教学洞察」并进任务详情的「数据分析」标签，旧链接跳过去
export default async function InstanceInsightsRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/teacher/instances/${id}?tab=analytics`);
}
