import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // The production server (2 CPUs, 4 GB, shared with other services) compiles every release.
  // Measured 2026-12-09 on a 2-CPU runner: the default Turbopack build peaked near 2.5 GB and was
  // killed under a 1.5 GB cap; webpack with these memory settings peaked near 1.45 GB and finished
  // under it. Type errors are still blocked: CI runs `npm run typecheck` before anything reaches main.
  typescript: { ignoreBuildErrors: true },
  // agentUpgrade: 16.4 stops an agent's build once when an advisory covers the installed version.
  // The weekly health check already runs npm audit; a build must not fail for an unrelated reason.
  experimental: { webpackMemoryOptimizations: true, agentUpgrade: false },
  // Next 16.3 must not rewrite our tracked AGENTS.md on every dev start.
  agentRules: false,
  // serverExternalPackages: 这些库通过 dynamic require / 自带 worker / 包含大量子文件，
  // 让 Next.js 标准 tracer 试图把整个 project 拖进 NFT 列表（参考 staging-deploy
  // "Encountered unexpected file in NFT list" 失败）。声明为 external 后 Next.js
  // 在 server bundle 时直接 require()，跳过追踪。所有这些库都只在 server 上跑
  // (document-ingestion.service.ts)，无 client 侧使用，所以 external 安全。
  serverExternalPackages: ["bcryptjs", "pdf-parse", "pdfjs-dist", "mammoth", "jszip", "xlsx", "word-extractor"],
};

export default nextConfig;
