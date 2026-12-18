// 在正式站 app 容器里运行：读解密后的请求（stdin），生成改动 SQL / 核对用 SQL，或按登录同样的方式核对密码。
// 请求：{"items":[{"id":账号id,"password":新密码,"email":新邮箱(可选)}]}；密码只在服务器内存里出现，不写日志。
const bcrypt = require("bcryptjs");
let raw = "";
process.stdin.on("data", (d) => (raw += d)).on("end", async () => {
  const items = JSON.parse(raw).items;
  if (!Array.isArray(items) || !items.length || items.length > 5) throw new Error("bad items");
  const q = (x) => "'" + String(x).replace(/'/g, "''") + "'";
  for (const it of items) {
    if (!/^[0-9a-f-]{36}$/.test(it.id)) throw new Error("bad id");
    if (it.email !== undefined) {
      it.email = String(it.email).toLowerCase().trim(); // 与登录一致：小写 + 去空格
      if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]+$/.test(it.email)) throw new Error("bad email");
    }
    if (String(it.password).length < 6) throw new Error("password too short");
  }
  // 登录按邮箱找账号：改邮箱的按新邮箱找，只改密码的按该账号现在的邮箱找。
  const loginEmail = (it) => (it.email !== undefined ? q(it.email) : `(SELECT email FROM "User" WHERE id = ${q(it.id)})`);
  const mode = process.argv[1];
  if (mode === "apply") {
    let sql = `\\pset footer off\nBEGIN;\n`;
    for (const it of items) {
      const id = q(it.id);
      const changed = it.email !== undefined ? `'email', 'password'` : `'password'`;
      const hash = await bcrypt.hash(String(it.password), 12);
      sql += `SELECT 'before', u.name, u.email, u.role, c.name FROM "User" u LEFT JOIN "Class" c ON c.id = u."classId" WHERE u.id = ${id};
DO $$
DECLARE n int; cls text;
BEGIN
  SELECT id INTO cls FROM "Class" WHERE name = '0452401';
  ${it.email !== undefined ? `IF EXISTS (SELECT 1 FROM "User" WHERE lower(btrim(email)) = ${q(it.email)} AND id <> ${id}) THEN
    RAISE EXCEPTION 'email already used by another account';
  END IF;` : ""}
  INSERT INTO "AuditLog" (id, action, "actorId", "targetId", "targetType", metadata, "createdAt")
  SELECT gen_random_uuid()::text, 'user.ops.account_fix', NULL, u.id, 'User',
         jsonb_build_object('changed', jsonb_build_array(${changed}), 'email', u.email, 'classId', u."classId",
                            'via', 'ops: Yangsen 2026-12-18 要求设为他指定的初始密码'), now()
  FROM "User" u WHERE u.id = ${id} AND u.role = 'student' AND u."classId" = cls;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'audit rows %', n; END IF;
  UPDATE "User" SET ${it.email !== undefined ? `email = ${q(it.email)}, ` : ""}"passwordHash" = ${q(hash)}, "updatedAt" = now()
  WHERE id = ${id} AND role = 'student' AND "classId" = cls;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'update rows %', n; END IF;
END $$;
`;
    }
    sql += `COMMIT;\n`;
    for (const it of items) {
      sql += `SELECT 'after', u.name, u.email, u.role, c.name, left(u."passwordHash", 7) FROM "User" u LEFT JOIN "Class" c ON c.id = u."classId" WHERE u.id = ${q(it.id)};\n`;
    }
    process.stdout.write(sql);
  } else if (mode === "lookup-sql") {
    process.stdout.write(items.map((it) => `SELECT "passwordHash" FROM "User" WHERE email = ${loginEmail(it)};\n`).join(""));
  } else if (mode === "verify") {
    const hashes = String(process.env.H || "").split("\n").filter(Boolean);
    let ok = hashes.length === items.length;
    for (let i = 0; i < items.length; i++) {
      const good = ok && (await bcrypt.compare(String(items[i].password), hashes[i]));
      console.log(good ? `login-check: ok #${i + 1}` : `login-check: FAILED #${i + 1}`);
      ok = ok && good;
    }
    process.exit(ok ? 0 : 1);
  } else throw new Error("unknown mode");
});
