-- 一次性运维：把「学生作答卡（消费优化卡）」对所有老师打开（Yangsen 2026-12-07 要求）。
-- 管理员之后可在「试做功能」页改回或紧急停用。只改 FeatureFlag 一行并写一条审计。
-- 输出会出现在公开的 Actions 日志里：只打印开关状态、计数和打码后的账号。
\pset footer off
\echo == before
SELECT 'flag', key, rollout, paused FROM "FeatureFlag" WHERE key = 'student_card';
SELECT 'grants', count(*) FROM "FeatureGrant" WHERE "flagKey" = 'student_card';

BEGIN;
INSERT INTO "AuditLog" (id, action, "actorId", "targetId", "targetType", metadata, "createdAt")
SELECT gen_random_uuid()::text, 'feature_flag.update', NULL, 'student_card', 'FeatureFlag',
       jsonb_build_object(
         'before', (SELECT jsonb_build_object('rollout', rollout, 'paused', paused) FROM "FeatureFlag" WHERE key = 'student_card'),
         'after', jsonb_build_object('rollout', 'all', 'paused', false),
         'via', 'ops: Yangsen 2026-12-07 要求对所有老师打开，管理员可在试做功能页关闭'),
       now();
INSERT INTO "FeatureFlag" (key, rollout, paused, "updatedBy", "createdAt", "updatedAt")
VALUES ('student_card', 'all', false, NULL, now(), now())
ON CONFLICT (key) DO UPDATE SET rollout = 'all', paused = false, "updatedAt" = now();
COMMIT;

\echo == after
SELECT 'flag', key, rollout, paused FROM "FeatureFlag" WHERE key = 'student_card';

\echo == admin accounts (masked)
SELECT 'admins', count(*), coalesce(bool_or(lower(email) = 'admin@finsim.edu.cn'), false) AS demo_admin_exists FROM "User" WHERE role = 'admin';
SELECT 'admin', left(email, 1) || '***@' || split_part(email, '@', 2), "createdAt"::date FROM "User" WHERE role = 'admin' ORDER BY "createdAt";

\echo == molly (masked)
SELECT 'molly', role, left(email, 1) || '***@' || split_part(email, '@', 2) FROM "User" WHERE name ILIKE '%molly%' OR email ILIKE '%molly%';
SELECT 'teachers', count(*) FROM "User" WHERE role = 'teacher';
