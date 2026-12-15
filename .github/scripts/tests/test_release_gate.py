from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from release_gate import git_is_ancestor, moves_backwards, reuse_decision

SCRIPT = Path(__file__).resolve().parents[1] / "release_gate.py"


def run(name, conclusion, run_id, status="completed", app="github-actions"):
    return {"id": run_id, "name": name, "status": status, "conclusion": conclusion, "app": {"slug": app}}


PASSED = [run("quality", "success", 1), run("staging-deploy", "success", 2)]


class ReuseDecisionTests(unittest.TestCase):
    def test_same_tree_and_both_latest_runs_passed(self):
        self.assertEqual(reuse_decision("t1", "t1", PASSED), (True, []))

    def test_pr_61_replay_skipped_staging_is_not_evidence(self):
        verified, reasons = reuse_decision("t1", "t1", [run("quality", "success", 1), run("staging-deploy", "skipped", 2)])
        self.assertFalse(verified)
        self.assertIn("staging-deploy", reasons[0])

    def test_different_tree_or_no_merged_pr(self):
        self.assertFalse(reuse_decision("t1", "t2", PASSED)[0])
        self.assertFalse(reuse_decision("t1", None, [])[0])

    def test_only_one_check_passed(self):
        self.assertFalse(reuse_decision("t1", "t1", PASSED[:1])[0])

    def test_success_then_later_failure_counts_as_failure(self):
        self.assertFalse(reuse_decision("t1", "t1", PASSED + [run("staging-deploy", "failure", 3)])[0])

    def test_failure_then_later_success_counts_as_success(self):
        self.assertTrue(reuse_decision("t1", "t1", [run("staging-deploy", "failure", 0)] + PASSED)[0])

    def test_latest_run_still_running_is_not_evidence(self):
        self.assertFalse(reuse_decision("t1", "t1", PASSED + [run("quality", None, 3, status="in_progress")])[0])

    def test_checks_from_other_apps_are_ignored(self):
        foreign = [run("quality", "success", 1, app="someone-else"), run("staging-deploy", "success", 2, app="someone-else")]
        self.assertFalse(reuse_decision("t1", "t1", foreign)[0])
        self.assertTrue(reuse_decision("t1", "t1", PASSED + [run("staging-deploy", "failure", 9, app="someone-else")])[0])


class MovesBackwardsTests(unittest.TestCase):
    def test_unknown_or_same_revision_proceeds(self):
        self.assertFalse(moves_backwards("a", None, lambda older, newer: True))
        self.assertFalse(moves_backwards("a", "a", lambda older, newer: True))

    def test_production_already_serves_a_descendant(self):
        self.assertTrue(moves_backwards("old", "new", lambda older, newer: (older, newer) == ("old", "new")))

    def test_production_serves_an_older_or_unrelated_revision(self):
        self.assertFalse(moves_backwards("new", "old", lambda older, newer: False))


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True, text=True).stdout.strip()


class GitAncestryTests(unittest.TestCase):
    def test_ancestry_and_unknown_commits(self):
        with tempfile.TemporaryDirectory() as repo:
            git(repo, "init", "-q")
            for message in ["one", "two"]:
                git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message)
            old, new = git(repo, "rev-parse", "HEAD~1"), git(repo, "rev-parse", "HEAD")
            cwd = os.getcwd()
            os.chdir(repo)
            try:
                self.assertTrue(git_is_ancestor(old, new))
                self.assertFalse(git_is_ancestor(new, old))
                self.assertFalse(git_is_ancestor(old, "0" * 40))
            finally:
                os.chdir(cwd)


class CommandLineTests(unittest.TestCase):
    def outputs(self, *args, env=None, cwd=None):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "out"
            result = subprocess.run([sys.executable, str(SCRIPT), *args, "--github-output", str(out)],
                                    capture_output=True, text=True, env=env, cwd=cwd)
            self.assertEqual(result.returncode, 0, result.stderr)
            return dict(line.split("=", 1) for line in out.read_text().splitlines())

    def test_github_api_failure_holds_production(self):
        with tempfile.TemporaryDirectory() as bin_dir:
            fake = Path(bin_dir) / "gh"
            fake.write_text("#!/bin/sh\necho 'HTTP 502' >&2\nexit 1\n")
            fake.chmod(0o755)
            env = {**os.environ, "PATH": bin_dir + os.pathsep + os.environ["PATH"]}
            values = self.outputs("reuse", "--sha", "abc", "--repo", "o/r", env=env)
        self.assertEqual(values["verified"], "false")
        self.assertIn("没有找到", values["detail"])

    def test_forward_reads_the_revision_production_reports(self):
        with tempfile.TemporaryDirectory() as repo:
            git(repo, "init", "-q")
            for message in ["one", "two"]:
                git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message)
            old, new = git(repo, "rev-parse", "HEAD~1"), git(repo, "rev-parse", "HEAD")
            env = {**os.environ, "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
            server = serve({"success": True, "data": {"ready": True, "gitSha": new}})
            try:
                url = f"http://127.0.0.1:{server.server_port}"
                self.assertEqual(self.outputs("forward", "--sha", old, "--url", url, env=env, cwd=repo)["proceed"], "false")
                self.assertEqual(self.outputs("forward", "--sha", new, "--url", url, env=env, cwd=repo)["proceed"], "true")
            finally:
                server.shutdown()
                server.server_close()
            # Production unreachable: a fix must still be deployable.
            self.assertEqual(self.outputs("forward", "--sha", old, "--url", "http://127.0.0.1:9", env=env, cwd=repo)["proceed"], "true")


def serve(payload):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps(payload).encode()
            self.send_response(200 if self.path == "/api/health/ready" else 404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


if __name__ == "__main__":
    unittest.main()
