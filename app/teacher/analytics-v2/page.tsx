import { Suspense } from "react";
import { AnalyticsV2Dashboard } from "@/components/analytics-v2/analytics-v2-dashboard";
import { StudentQuestionsPanel } from "@/components/analytics-v2/student-questions-panel";

export default async function TeacherAnalyticsV2Page({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const { view } = await searchParams;
  if (view === "questions") return <StudentQuestionsPanel />;
  return (
    <Suspense fallback={null}>
      <AnalyticsV2Dashboard />
    </Suspense>
  );
}
