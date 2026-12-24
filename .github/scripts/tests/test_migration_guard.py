from pathlib import Path
import json
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from migration_guard import risks, review

SCRIPT = Path(__file__).resolve().parents[1] / "migration_guard.py"


class RiskTests(unittest.TestCase):
    def test_additive_changes_keep_the_previous_version_working(self):
        for sql in [
            'CREATE TABLE "Feature" ("id" TEXT NOT NULL, CONSTRAINT "Feature_pkey" PRIMARY KEY ("id"));',
            'ALTER TABLE "Task" ADD COLUMN "note" TEXT,\nADD COLUMN "flags" JSONB NOT NULL DEFAULT \'{}\';',
            'ALTER TABLE "Task" ADD COLUMN "score" DECIMAL(10,2) NOT NULL DEFAULT 0, ADD COLUMN "a" TEXT;',
            'CREATE INDEX "Task_note_idx" ON "Task"("note");\nALTER TYPE "Role" ADD VALUE \'guest\';',
            'ALTER TABLE "A" ADD CONSTRAINT "A_b_fkey" FOREIGN KEY ("b") REFERENCES "B"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
            '-- DROP TABLE "Old" is only mentioned in a comment\nALTER TABLE "Task" ADD COLUMN "type" TEXT, ADD COLUMN "renamed" TEXT;',
            'INSERT INTO "CourseClass" ("id") SELECT "id" FROM "Course" ON CONFLICT DO NOTHING;',
            'ALTER TABLE "A" DROP CONSTRAINT "A_b_fkey";\nDROP INDEX "A_b_idx";\nALTER TABLE "A" ALTER COLUMN "c" DROP DEFAULT;',
            # A unique rule on a table created in the same migration has no existing rows to conflict with.
            'CREATE TABLE "Card" ("id" TEXT NOT NULL);\nCREATE UNIQUE INDEX "Card_id_key" ON "Card"("id");',
            'CREATE TABLE "public"."Card" ("id" TEXT NOT NULL);\nALTER TABLE "Card" ADD CONSTRAINT "Card_id_key" UNIQUE ("id");',
        ]:
            with self.subTest(sql=sql): self.assertEqual(risks(sql), [])

    def test_changes_a_rollback_cannot_undo(self):
        cases = {
            'DROP TABLE "TaskInstanceAnalytics";': "删除表、列或类型",
            'ALTER TABLE "Task" DROP COLUMN "visibility";': "删除表、列或类型",
            'ALTER TYPE "Visibility" RENAME TO "Visibility_old";': "改名",
            'ALTER TABLE "Task" RENAME COLUMN "a" TO "b";': "改名",
            'ALTER TABLE "Task" ALTER COLUMN "score" SET DATA TYPE DECIMAL(10,2);': "改列的类型",
            'ALTER TABLE "Task" ALTER COLUMN "kind" TYPE "Kind_new" USING ("kind"::text::"Kind_new");': "改列的类型",
            'ALTER TABLE "Task" ALTER COLUMN "note" SET NOT NULL;': "把列改成必填",
            'ALTER TABLE "Task" ALTER "note" SET NOT NULL;': "把列改成必填",
            'ALTER TABLE "Task" ALTER "score" TYPE DECIMAL(10,2);': "改列的类型",
            'ALTER TABLE Task ALTER COLUMN score TYPE TEXT;': "改列的类型",
            'MERGE INTO "Task" USING "New" ON true WHEN MATCHED THEN DELETE;': "批量改写或删除已有数据",
            'ALTER TABLE "Course" ALTER COLUMN "classId" DROP NOT NULL;': "把必填列改成可空（退回后旧版本可能读到空值）",
            'ALTER TABLE "Task" ADD COLUMN "owner" TEXT NOT NULL;': "新增必填列但没有默认值（退回后旧版本写不进去）",
            'UPDATE "Task" SET "status" = \'draft\';': "批量改写或删除已有数据",
            'DELETE FROM "AiRun";': "批量改写或删除已有数据",
            'UPDATE "Task" AS t SET "status" = \'draft\';': "批量改写或删除已有数据",
            'UPDATE ONLY "Task" SET "status" = \'draft\';': "批量改写或删除已有数据",
            'INSERT INTO "A" ("id") VALUES (\'x\') ON CONFLICT ("id") DO UPDATE SET "n" = 1;': "批量改写或删除已有数据",
            'DROP SEQUENCE "Task_seq";': "删除表、列或类型",
            'ALTER TABLE "Task" DROP "visibility";': "删除表、列或类型",
            'ALTER TABLE "Task" ADD COLUMN "a" TEXT, DROP IF EXISTS "b";': "删除表、列或类型",
            'CREATE UNIQUE INDEX "Task_slug_key" ON "Task"("slug");': "新增唯一或检查约束（退回后旧版本的写入可能被拒绝）",
            'ALTER TABLE "Task" ADD CONSTRAINT "score_ok" CHECK ("score" >= 0);': "新增唯一或检查约束（退回后旧版本的写入可能被拒绝）",
            # IF NOT EXISTS may keep an existing table, so it does not prove the table is new and empty.
            'CREATE TABLE IF NOT EXISTS "Task" ("id" TEXT);\nALTER TABLE "Task" ADD CONSTRAINT "score_ok" CHECK ("score" >= 0);': "新增唯一或检查约束（退回后旧版本的写入可能被拒绝）",
            'CREATE TABLE "public"."Card" ("id" TEXT);\nALTER TABLE "public"."Task" ADD CONSTRAINT "score_ok" CHECK ("score" >= 0);': "新增唯一或检查约束（退回后旧版本的写入可能被拒绝）",
            'ALTER TABLE IF EXISTS "Task" ADD CONSTRAINT "slug_key" UNIQUE ("slug");': "新增唯一或检查约束（退回后旧版本的写入可能被拒绝）",
            # One column with a default must not hide another without one on the same line.
            'ALTER TABLE "Task" ADD COLUMN "flags" JSONB NOT NULL DEFAULT \'{}\', ADD COLUMN "owner" TEXT NOT NULL;': "新增必填列但没有默认值（退回后旧版本写不进去）",
        }
        for sql, label in cases.items():
            with self.subTest(sql=sql): self.assertIn(label, risks(sql))


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for name, sql in {"20990101000000_add_note": 'ALTER TABLE "Task" ADD COLUMN "note" TEXT;', "20990102000000_drop_note": 'ALTER TABLE "Task" DROP COLUMN "note";'}.items():
            (self.root / "prisma/migrations" / name).mkdir(parents=True)
            (self.root / "prisma/migrations" / name / "migration.sql").write_text(sql)

    def tearDown(self):
        self.tmp.cleanup()

    def changes(self, *items):
        return [{"status": status, "path": path} for status, path in items]

    def test_only_unapproved_risky_or_edited_migrations_are_held(self):
        changes = self.changes(("A", "prisma/migrations/20990101000000_add_note/migration.sql"), ("A", "prisma/migrations/20990102000000_drop_note/migration.sql"),
                               ("M", "prisma/migrations/20260221084930_init/migration.sql"), ("M", "prisma/schema.prisma"), ("A", "app/page.tsx"))
        self.assertEqual([name for name, _ in review(self.root, changes)], ["20990102000000_drop_note", "20260221084930_init"])
        (self.root / ".github").mkdir()
        (self.root / ".github/migration-approvals.txt").write_text("# 已获同意\n20990102000000_drop_note  # 2099-01-02 同意删除 note\n")
        self.assertEqual([name for name, _ in review(self.root, changes)], ["20260221084930_init"])

    def test_approval_in_the_same_change_cannot_vouch_for_it(self):
        def git(*args):
            subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True)
        git("init", "-q")
        git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base")
        (self.root / ".github").mkdir()
        (self.root / ".github/migration-approvals.txt").write_text("20990102000000_drop_note  # 同一个 PR 里自批\n")
        drop = ("A", "prisma/migrations/20990102000000_drop_note/migration.sql")
        same_change = self.changes(drop, ("M", ".github/migration-approvals.txt"))
        self.assertEqual([name for name, _ in review(self.root, same_change, "HEAD")], ["20990102000000_drop_note"])
        self.assertEqual([name for name, _ in review(self.root, same_change)], ["20990102000000_drop_note"])
        # Once the approval itself is on the base, the migration can follow, even with other edits to the list.
        git("add", ".github/migration-approvals.txt")
        git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "approve")
        self.assertEqual(review(self.root, same_change, "HEAD"), [])

    def test_command_fails_with_an_explanation(self):
        scope = self.root / "scope.json"
        scope.write_text(json.dumps({"head": "abc", "changes": self.changes(("A", "prisma/migrations/20990102000000_drop_note/migration.sql"))}))
        result = subprocess.run([sys.executable, str(SCRIPT), "--scope", str(scope), "--root", str(self.root)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("20990102000000_drop_note：删除表、列或类型", result.stdout)
        scope.write_text(json.dumps({"changes": self.changes(("A", "prisma/migrations/20990101000000_add_note/migration.sql"))}))
        self.assertEqual(subprocess.run([sys.executable, str(SCRIPT), "--scope", str(scope), "--root", str(self.root)]).returncode, 1)
        scope.write_text(json.dumps({"head": "abc", "changes": self.changes(("A", "prisma/migrations/20990101000000_add_note/migration.sql"))}))
        self.assertEqual(subprocess.run([sys.executable, str(SCRIPT), "--scope", str(scope), "--root", str(self.root)]).returncode, 0)

    def test_unknown_change_range_fails_closed(self):
        scope = self.root / "scope.json"
        scope.write_text(json.dumps({"base": None, "head": None, "changes": [], "reason": "event unavailable; full checks required"}))
        result = subprocess.run([sys.executable, str(SCRIPT), "--scope", str(scope), "--root", str(self.root)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("无法确定这次改动的范围", result.stdout)


if __name__ == "__main__":
    unittest.main()
