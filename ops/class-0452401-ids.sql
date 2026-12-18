-- 只读：按邮箱指纹找两个账号的 id（结果加密输出）。
\pset footer off
BEGIN READ ONLY;
SELECT 'acct', u.id, u.name, u.email, coalesce(c.name, ''), u.role, u."updatedAt"
FROM "User" u LEFT JOIN "Class" c ON c.id = u."classId"
WHERE md5(u.email) IN ('461547d3f50c49d92fe43432061d918d', 'e1a136184dba2f904dacc582b0ae8708');
ROLLBACK;
