#!/usr/bin/env python3
"""Database changes that an automatic rollback cannot undo need a person's approval before they ship.

Deployments restore the previous app version on failure, never the database. A migration that only adds
tables, nullable columns, columns with defaults or indexes leaves the previous version working; anything
that removes, renames, retypes or rewrites existing data does not. Such a migration, or any edit to a
migration already on main, fails this check until its folder name is listed in
.github/migration-approvals.txt (added only after the product owner agreed).
"""
import argparse
import json
import re
import sys
from pathlib import Path, PurePosixPath

APPROVALS = ".github/migration-approvals.txt"
RISKY = [
    (r"\bDROP\s+(TABLE|COLUMN|TYPE|SCHEMA|VIEW)\b", "删除表、列或类型"),
    (r"\bRENAME\b", "改名"),
    (r"\bALTER\s+COLUMN\b.*\b(SET\s+DATA\s+)?TYPE\b", "改列的类型"),
    (r"\bALTER\s+COLUMN\b.*\bSET\s+NOT\s+NULL\b", "把列改成必填"),
    (r"\bALTER\s+COLUMN\b.*\bDROP\s+NOT\s+NULL\b", "把必填列改成可空（退回后旧版本可能读到空值）"),
    (r"\b(TRUNCATE|DELETE\s+FROM)\b|\bUPDATE\s+\S+\s+SET\b", "批量改写或删除已有数据"),
]


def clauses(sql: str):
    """Statements split into their comma-separated ADD/DROP/ALTER/RENAME clauses, however they are laid out."""
    sql = re.sub(r"--[^\n]*", "", sql)
    sql = re.sub(r'"[^"]*"', "X", re.sub(r"'(?:[^']|'')*'", "''", sql))  # names and text values are not keywords
    for statement in sql.split(";"):
        for clause in re.split(r",\s*(?=(?:ADD|DROP|ALTER|RENAME)\b)", statement, flags=re.IGNORECASE):
            clause = " ".join(clause.split())
            if clause:
                yield clause


def risks(sql: str) -> list:
    found = []
    for clause in clauses(sql):
        upper = clause.upper()
        for pattern, label in RISKY:
            if re.search(pattern, upper) and label not in found:
                found.append(label)
        if re.search(r"\bADD\s+COLUMN\b", upper) and "NOT NULL" in upper and "DEFAULT" not in upper:
            label = "新增必填列但没有默认值（退回后旧版本写不进去）"
            if label not in found:
                found.append(label)
    return found


def approved(root: Path) -> set:
    path = root / APPROVALS
    if not path.exists():
        return set()
    return {line.split("#")[0].strip() for line in path.read_text(encoding="utf-8").splitlines()} - {""}


def review(root: Path, changes: list) -> list:
    """Return (migration, reasons) pairs that still need a person's approval."""
    allowed = approved(root)
    pending = []
    for change in changes:
        path = PurePosixPath(change["path"])
        if path.parts[:2] != ("prisma", "migrations") or len(path.parts) < 3:
            continue
        name = path.parts[2] if len(path.parts) > 3 else path.name
        if change["status"] != "A":
            reasons = ["修改或删除了已上线的迁移"]
        elif path.name == "migration.sql":
            reasons = risks((root / change["path"]).read_text(encoding="utf-8"))
        else:
            continue
        if reasons and name not in allowed:
            pending.append((name, reasons))
    return pending


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", required=True, help="change_policy.py result JSON")
    parser.add_argument("--root", default=".")
    args = parser.parse_args()
    scope = json.loads(Path(args.scope).read_text(encoding="utf-8"))
    if not scope.get("head"):
        # An unknown change range is not an empty one: fail closed rather than wave migrations through.
        print("::error::无法确定这次改动的范围，不能确认有没有需要批准的数据库改动；请修复变更分类后重跑。")
        sys.exit(1)
    pending = review(Path(args.root), scope.get("changes", []))
    if not pending:
        print("No database change needs approval.")
        return
    for name, reasons in pending:
        print(f"::error::数据库改动 {name}：{'、'.join(reasons)}。上线失败时自动退回只恢复代码、不恢复数据库，"
              f"需要产品负责人同意后把 {name} 写进 {APPROVALS} 再提交。")
    sys.exit(1)


if __name__ == "__main__":
    main()
