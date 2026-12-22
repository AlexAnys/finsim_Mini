"use client";

import { useEffect } from "react";
import { ServerErrorState } from "@/components/states/server-error";
import { useReportCrash } from "@/lib/usage/report-failure";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[root error boundary]", error);
  }, [error]);
  useReportCrash(error);

  return (
    <div className="min-h-screen bg-paper">
      <ServerErrorState
        primaryAction={{ label: "重新加载", onClick: reset }}
        secondaryAction={{ label: "返回首页", href: "/" }}
        errorDigest={error.digest}
      />
    </div>
  );
}
