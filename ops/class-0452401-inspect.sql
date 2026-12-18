-- 一次性只读核查第 2 次（Yangsen 2026-12-18）：没用过的账号的 id、作答数，使用记录从哪天开始。
-- 结果含姓名和邮箱，只在加密段输出；整段在只读事务里，最后回滚。
\pset footer off
BEGIN READ ONLY;
\echo == usage tracking starts
SELECT 'usage-start', min("createdAt"), count(*) FROM "UsageEvent";
\echo == members with no usage
SELECT 'idle', u.id, u.name, u.email,
       (SELECT count(*) FROM "Submission" sb WHERE sb."studentId" = u.id) AS submissions,
       (SELECT count(*) FROM "QuizAttempt" qa WHERE qa."studentId" = u.id) AS attempts,
       (SELECT count(*) FROM "StudentGroupMember" gm WHERE gm."studentId" = u.id) AS groups
FROM "User" u JOIN "Class" c ON c.id = u."classId"
WHERE c.name = '0452401' AND NOT EXISTS (SELECT 1 FROM "UsageEvent" e WHERE e."userId" = u.id)
ORDER BY u."createdAt";
\echo == new email is free
SELECT 'email-taken', count(*) FROM "User" WHERE md5(lower(btrim(email))) = '6cc9df63679baa45ed1880ae0a57755b';
ROLLBACK;
