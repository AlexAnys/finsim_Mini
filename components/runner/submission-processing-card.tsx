import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

interface SubmissionProcessingCardProps {
  title: string;
  /** 教师预览时换成预览的说法 */
  label?: string;
  description?: string;
  onBack: () => void;
  onViewGrades?: () => void;
}

/**
 * 交完作业看到的卡片。后台批到哪一步、批没批成都不在这里说：所有学生看到的都一样，
 * 都是交完了、等成绩公布（负责人 2026-12-18）。
 */
export function SubmissionProcessingCard({
  title,
  label = "已提交，等待成绩公布",
  description = "你的答案已经保存。成绩公布后，你可以在「我的成绩」中查看分数和反馈。",
  onBack,
  onViewGrades,
}: SubmissionProcessingCardProps) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-md border-line bg-surface shadow-fs">
        <CardContent className="space-y-5 pt-6 text-center">
          <div className="mx-auto grid size-14 place-items-center rounded-full bg-success-soft text-success">
            <CheckCircle2 className="size-7" />
          </div>

          <div className="space-y-1.5">
            <h3 className="text-lg font-semibold text-ink">{label}</h3>
            <p className="text-sm text-ink-4">{title}</p>
            <p className="text-sm leading-relaxed text-ink-4">{description}</p>
          </div>

          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" onClick={onBack}>
              返回任务
            </Button>
            {onViewGrades && (
              <Button onClick={onViewGrades}>
                查看成绩
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
