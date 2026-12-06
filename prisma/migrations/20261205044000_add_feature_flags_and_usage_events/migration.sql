-- CreateEnum
CREATE TYPE "FeatureRollout" AS ENUM ('off', 'users', 'all');

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "key" VARCHAR(80) NOT NULL,
    "rollout" "FeatureRollout" NOT NULL DEFAULT 'off',
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "FeatureGrant" (
    "id" TEXT NOT NULL,
    "flagKey" VARCHAR(80) NOT NULL,
    "userId" TEXT NOT NULL,
    "note" VARCHAR(200),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL,
    "feature" VARCHAR(80) NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "userId" TEXT,
    "role" VARCHAR(20),
    "targetType" VARCHAR(50),
    "targetId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FeatureGrant_userId_idx" ON "FeatureGrant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FeatureGrant_flagKey_userId_key" ON "FeatureGrant"("flagKey", "userId");

-- CreateIndex
CREATE INDEX "UsageEvent_feature_createdAt_idx" ON "UsageEvent"("feature", "createdAt");

-- CreateIndex
CREATE INDEX "UsageEvent_userId_feature_idx" ON "UsageEvent"("userId", "feature");

-- CreateIndex
CREATE INDEX "UsageEvent_createdAt_idx" ON "UsageEvent"("createdAt");

-- AddForeignKey
ALTER TABLE "FeatureGrant" ADD CONSTRAINT "FeatureGrant_flagKey_fkey" FOREIGN KEY ("flagKey") REFERENCES "FeatureFlag"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeatureGrant" ADD CONSTRAINT "FeatureGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
