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
            'ALTER TABLE "Course" ALTER COLUMN "classId" DROP NOT NULL;': "把必填列改成可空（退回后旧版本可能读到空值）",
            'ALTER TABLE "Task" ADD COLUMN "owner" TEXT NOT NULL;': "新增必填列但没有默认值（退回后旧版本写不进去）",
            'UPDATE "Task" SET "status" = \'draft\';': "批量改写或删除已有数据",
            'DELETE FROM "AiRun";': "批量改写或删除已有数据",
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
