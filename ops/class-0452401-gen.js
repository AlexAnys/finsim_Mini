// 在正式站 app 容器里运行：读解密后的请求（stdin），生成改动 SQL / 核对用 SQL，或按登录同样的方式核对密码。
// 请求里只有账号 id、新邮箱和密码；密码只在服务器内存里出现，不写日志。
const bcrypt = require("bcryptjs");
let raw = "";
process.stdin.on("data", (d) => (raw += d)).on("end", async () => {
  const r = JSON.parse(raw);
  if (!/^[0-9a-f-]{36}$/.test(r.id)) throw new Error("bad id");
  const email = String(r.email).toLowerCase().trim(); // 与登录一致：小写 + 去空格
  if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]+$/.test(email)) throw new Error("bad email");
  const q = (x) => "'" + String(x).replace(/'/g, "''") + "'";
  const mode = process.argv[1];
  if (mode === "apply") {
    const hash = await bcrypt.hash(String(r.password), 12);
    const id = q(r.id);
    process.stdout.write(`\\pset footer off
BEGIN;
SELECT 'before', u.name, u.email, u.role, c.name FROM "User" u LEFT JOIN "Class" c ON c.id = u."classId" WHERE u.id = ${id};
DO $$
DECLARE n int; cls text;
BEGIN
  SELECT id INTO cls FROM "Class" WHERE name = '0452401';
  IF EXISTS (SELECT 1 FROM "User" WHERE lower(btrim(email)) = ${q(email)} AND id <> ${id}) THEN
    RAISE EXCEPTION 'email already used by another account';
  END IF;
  INSERT INTO "AuditLog" (id, action, "actorId", "targetId", "targetType", metadata, "createdAt")
  SELECT gen_random_uuid()::text, 'user.ops.account_fix', NULL, u.id, 'User',
         jsonb_build_object('changed', jsonb_build_array('email', 'password'), 'oldEmail', u.email, 'classId', u."classId",
                            'via', 'ops: Yangsen 2026-12-18 要求，原邮箱一直登不上，改用新邮箱并设他指定的初始密码'), now()
  FROM "User" u WHERE u.id = ${id} AND u.role = 'student' AND u."classId" = cls;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'audit rows %', n; END IF;
  UPDATE "User" SET email = ${q(email)}, "passwordHash" = ${q(hash)}, "updatedAt" = now()
  WHERE id = ${id} AND role = 'student' AND "classId" = cls;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'update rows %', n; END IF;
END $$;
COMMIT;
SELECT 'after', u.name, u.email, u.role, c.name, left(u."passwordHash", 7) FROM "User" u LEFT JOIN "Class" c ON c.id = u."classId" WHERE u.id = ${id};
`);
  } else if (mode === "lookup-sql") {
    process.stdout.write(`SELECT "passwordHash" FROM "User" WHERE email = ${q(email)};\n`);
  } else if (mode === "verify") {
    const ok = !!process.env.H && (await bcrypt.compare(String(r.password), process.env.H));
    console.log(ok ? "login-check: ok" : "login-check: FAILED");
    process.exit(ok ? 0 : 1);
  } else throw new Error("unknown mode");
});
