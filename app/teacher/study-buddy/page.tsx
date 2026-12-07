import { redirect } from "next/navigation";

// 体检 D1：「学生提问」并进数据洞察，旧链接跳过去
export default function TeacherStudyBuddyPage() {
  redirect("/teacher/analytics-v2?view=questions");
}
