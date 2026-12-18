-- 一次性只读核查（Yangsen 2026-12-18 要求把 hongchajinbian 同学加入 0452401 班）。
-- 结果含姓名和邮箱，只在加密段输出；整段在只读事务里，最后回滚。
\pset footer off
BEGIN READ ONLY;
\echo == classes matching 0452401
SELECT 'class', c.id, c.name, coalesce(c.code, ''), coalesce(c."academicYear", ''), c."createdAt", cr.role, cr.name, cr.email,
       (SELECT count(*) FROM "User" s WHERE s."classId" = c.id AND s.role = 'student') AS students
FROM "Class" c JOIN "User" cr ON cr.id = c."createdBy"
WHERE c.name ILIKE '%0452401%' OR c.code ILIKE '%0452401%';

\echo == all classes
SELECT 'allclass', c.name, coalesce(c.code, ''), c."createdAt"::date, cr.email,
       (SELECT count(*) FROM "User" s WHERE s."classId" = c.id)
FROM "Class" c JOIN "User" cr ON cr.id = c."createdBy" ORDER BY c."createdAt";

\echo == target account (email contains hongcha / jinbian)
SELECT 'target', u.id, '[' || u.email || ']', u.name, u.role, coalesce(cl.name, '(no class)'), u."createdAt", u."updatedAt",
       left(u."passwordHash", 4), length(u."passwordHash"),
       (SELECT count(*) FROM "UsageEvent" e WHERE e."userId" = u.id),
       (SELECT max(e."createdAt") FROM "UsageEvent" e WHERE e."userId" = u.id),
       (SELECT count(*) FROM "Submission" sb WHERE sb."studentId" = u.id)
FROM "User" u LEFT JOIN "Class" cl ON cl.id = u."classId"
WHERE u.email ILIKE '%hongcha%' OR u.email ILIKE '%jinbian%';

\echo == emails that login cannot match (login lowercases and trims)
SELECT 'unnormalized', count(*) FROM "User" WHERE email <> lower(btrim(email));
SELECT 'unnormalized-list', '[' || email || ']', role, coalesce((SELECT name FROM "Class" WHERE id = "classId"), '')
FROM "User" WHERE email <> lower(btrim(email));

\echo == class members
SELECT 'member', u.name, u.email, u."createdAt", u."updatedAt",
       extract(epoch FROM (u."updatedAt" - u."createdAt"))::int AS secs_between, left(u."passwordHash", 4),
       (SELECT count(*) FROM "UsageEvent" e WHERE e."userId" = u.id) AS usage,
       (SELECT max(e."createdAt") FROM "UsageEvent" e WHERE e."userId" = u.id) AS last_use
FROM "User" u JOIN "Class" c ON c.id = u."classId"
WHERE c.name ILIKE '%0452401%' OR c.code ILIKE '%0452401%'
ORDER BY u."createdAt";

\echo == audit for these classes
SELECT 'audit', a.action, date_trunc('minute', a."createdAt"), coalesce(act.email, '(none)'), coalesce(act.role::text, ''), count(*)
FROM "AuditLog" a LEFT JOIN "User" act ON act.id = a."actorId"
WHERE a.metadata->>'classId' IN (SELECT id FROM "Class" WHERE name ILIKE '%0452401%' OR code ILIKE '%0452401%')
   OR a."targetId" IN (SELECT id FROM "Class" WHERE name ILIKE '%0452401%' OR code ILIKE '%0452401%')
GROUP BY 1, 2, 3, 4, 5 ORDER BY 3;

\echo == audit for target account
SELECT 'audit-target', a.action, a."createdAt", coalesce(act.email, '(none)'), a.metadata
FROM "AuditLog" a LEFT JOIN "User" act ON act.id = a."actorId"
WHERE a."targetId" IN (SELECT id FROM "User" WHERE email ILIKE '%hongcha%' OR email ILIKE '%jinbian%');
ROLLBACK;
