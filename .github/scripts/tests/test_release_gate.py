from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import release_gate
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


def command_line(*args, env=None, cwd=None):
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "out"
        result = subprocess.run([sys.executable, str(SCRIPT), *args, "--github-output", str(out)],
                                capture_output=True, text=True, env=env, cwd=cwd)
        if result.returncode:
            raise AssertionError(result.stderr)
        return dict(line.split("=", 1) for line in out.read_text().splitlines())


class CommandLineTests(unittest.TestCase):
    def test_github_api_failure_holds_production(self):
        with tempfile.TemporaryDirectory() as bin_dir:
            fake = Path(bin_dir) / "gh"
            fake.write_text("#!/bin/sh\necho 'HTTP 502' >&2\nexit 1\n")
            fake.chmod(0o755)
            env = {**os.environ, "PATH": bin_dir + os.pathsep + os.environ["PATH"]}
            values = command_line("reuse", "--sha", "abc", "--repo", "o/r", env=env)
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
                self.assertEqual(command_line("forward", "--sha", old, "--url", url, env=env, cwd=repo)["proceed"], "false")
                self.assertEqual(command_line("forward", "--sha", new, "--url", url, env=env, cwd=repo)["proceed"], "true")
            finally:
                server.shutdown()
                server.server_close()
            # Production unreachable: a fix must still be deployable.
            self.assertEqual(command_line("forward", "--sha", old, "--url", "http://127.0.0.1:9", env=env, cwd=repo)["proceed"], "true")


class CatchUpTests(unittest.TestCase):
    """A real repository, a fake production and a fake `gh`, replaying PR #118 and #140."""

    def setUp(self):
        self.repo = self.enterContext(tempfile.TemporaryDirectory())
        git(self.repo, "init", "-q")
        self.live = self.commit("lib/grading.ts", "one", "fix: 正式站在跑的 (#117)")
        self.missed = self.commit("lib/grading.ts", "two", "fix(quiz): 没启动上线的 (#118)")
        self.tests_only = self.commit("tests/grading.test.ts", "three", "test: 只改测试 (#140)")
        tree = git(self.repo, "rev-parse", f"{self.missed}^{{tree}}")
        self.answers = {
            "commits/main": {"sha": self.tests_only},
            f"commits/{self.missed}/pulls": [{"number": 118, "merged_at": "t", "head": {"sha": "head118"}}],
            "git/commits/head118": {"tree": {"sha": tree}},
            "commits/head118/check-runs?filter=all&per_page=100": {"check_runs": PASSED},
        }
        self.deploys(self.missed)
        self.deploys(self.tests_only, "skipped")

    def commit(self, name, text, title, age=3600):
        path = Path(self.repo) / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(text)
        git(self.repo, "add", ".")
        with mock.patch.dict(os.environ, {"GIT_COMMITTER_DATE": f"{int(time.time()) - age} +0000"}):
            git(self.repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", title)
        return git(self.repo, "rev-parse", "HEAD")

    def deploys(self, sha, *jobs, event="push", status="completed", conclusion="success", run_id=7):
        """The Deploy runs GitHub knows for sha, by how each one's deploy job ended (None: it has no such job yet)."""
        self.answers[f"actions/workflows/deploy.yml/runs?head_sha={sha}&per_page=100"] = {
            "total_count": len(jobs), "workflow_runs": [{"id": run_id, "event": event, "status": status, "conclusion": conclusion} for _ in jobs]}
        self.answers[f"commits/{sha}/check-runs?check_name=deploy&filter=all&per_page=100"] = {
            "total_count": len([job for job in jobs if job]),
            "check_runs": [run("deploy", job, 1, status=status) for job in jobs if job]}

    def state(self, live, sha, tip=None, retry=False):
        """Every question without an answer here fails, like GitHub's 502."""
        def gh(path, fallback):
            path = path.removeprefix("repos/o/r/")
            if path not in self.answers:
                release_gate.UNAVAILABLE.append(path)
            answer = self.answers.get(path)
            return fallback if answer is None else answer  # None: GitHub's 404

        if "commits/main" in self.answers:
            self.answers["commits/main"] = {"sha": tip or sha}
        cwd = os.getcwd()
        os.chdir(self.repo)
        try:
            with mock.patch.object(release_gate, "gh", gh), mock.patch.object(release_gate, "UNAVAILABLE", []), \
                    mock.patch.dict(os.environ, {"GITHUB_RUN_ID": "99"}):
                state, detail, pr = release_gate.catch_up("o/r", sha, live, retry)
        finally:
            os.chdir(cwd)
        if state in ("go", "stuck"):
            self.assertEqual(detail.split()[0], self.missed)  # deploy.yml reads it there
        self.pr = pr
        return state

    def test_from_the_command_line(self):
        with tempfile.TemporaryDirectory() as bin_dir:
            for path, answer in self.answers.items():
                (Path(bin_dir) / path.replace("/", "_")).write_text(json.dumps(answer))
            fake = Path(bin_dir) / "gh"
            fake.write_text('#!/bin/sh\ncat "$ANSWERS/$(echo "${2#repos/o/r/}" | tr / _)"\n')
            fake.chmod(0o755)
            env = {**os.environ, "PATH": bin_dir + os.pathsep + os.environ["PATH"], "ANSWERS": bin_dir,
                   "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
            server = serve({"data": {"gitSha": self.live}})
            args = ["catch-up", "--sha", self.tests_only, "--repo", "o/r", "--url", f"http://127.0.0.1:{server.server_port}"]
            try:
                answer = command_line(*args, env=env, cwd=self.repo)
                self.assertEqual((answer["state"], answer["pr"]), ("go", "118"))
                (Path(bin_dir) / "git_commits_head118").unlink()
                fake.write_text(fake.read_text() + "[ $? = 0 ] || { echo 'gh: Bad Gateway (HTTP 502)' >&2; exit 1; }\n")
                self.assertEqual(command_line(*args, env=env, cwd=self.repo)["state"], "wait")
                fake.write_text(fake.read_text().replace("Bad Gateway (HTTP 502)", "Not Found (HTTP 404)"))
                self.assertEqual(command_line(*args, env=env, cwd=self.repo)["state"], "stuck")
            finally:
                server.shutdown()
                server.server_close()

    def test_the_next_merge_brings_along_a_change_that_never_deployed(self):
        self.assertEqual((self.state(self.live, self.tests_only), self.pr), ("go", 118))  # not the PR of the run itself

    def test_the_schedule_brings_it_along_without_another_merge(self):
        self.deploys(self.missed, None, event="schedule", status="in_progress", run_id=99)  # this very run
        self.assertEqual(self.state(self.live, self.missed), "go")
        self.deploys(self.missed, "skipped", event="schedule")  # an earlier look that could not tell yet
        self.assertEqual(self.state(self.live, self.missed), "go")

    def test_a_merge_minutes_ago_may_still_start_its_own_deploy(self):
        for minutes, state in [(14, "wait"), (16, "go")]:
            with self.subTest(minutes=minutes):
                self.missed = self.commit("lib/grading.ts", str(minutes), "fix: 刚合并 (#150)", age=minutes * 60)
                tree = git(self.repo, "rev-parse", f"{self.missed}^{{tree}}")
                self.answers[f"commits/{self.missed}/pulls"] = [{"number": 150, "merged_at": "t", "head": {"sha": "head150"}}]
                self.answers["git/commits/head150"] = {"tree": {"sha": tree}}
                self.answers["commits/head150/check-runs?filter=all&per_page=100"] = {"check_runs": PASSED}
                self.deploys(self.missed)
                self.assertEqual(self.state(self.live, self.missed), state)

    def test_a_merge_commit_github_does_not_link_to_its_pr(self):
        self.answers[f"commits/{self.missed}/pulls"] = []
        self.answers["pulls/118"] = {"number": 118, "merged_at": "t", "merge_commit_sha": self.missed, "head": {"sha": "head118"}}
        self.assertEqual(self.state(self.live, self.tests_only), "go")
        # A title may claim any number; the PR has to name this commit.
        self.answers["pulls/118"]["merge_commit_sha"] = self.live
        self.assertEqual(self.state(self.live, self.tests_only), "stuck")
        self.answers["pulls/118"] = None
        self.assertEqual(self.state(self.live, self.tests_only), "stuck")

    def test_a_deploy_that_was_tried_is_never_repeated(self):
        for conclusion in ["failure", "cancelled", "success"]:
            for sha in [self.missed, self.tests_only]:  # tried by its own merge, or by an earlier catch-up
                with self.subTest(conclusion=conclusion, sha=sha):
                    self.deploys(self.missed)
                    self.deploys(self.tests_only, "skipped")
                    self.deploys(sha, "skipped", conclusion, event="schedule")
                    self.assertEqual(self.state(self.live, self.tests_only), "stuck")

    def test_an_agent_may_ask_for_two_more_tries(self):
        for tries, state in [(1, "go"), (2, "go"), (3, "stuck")]:
            with self.subTest(tries=tries):
                self.deploys(self.missed, *["failure"] * tries)
                self.assertEqual(self.state(self.live, self.tests_only), "stuck")
                self.assertEqual(self.state(self.live, self.tests_only, retry=True), state)
        self.deploys(self.missed, "failure")
        self.deploys(self.tests_only, "failure", "failure", event="repository_dispatch")  # each brought the same change along
        self.assertEqual(self.state(self.live, self.tests_only, retry=True), "stuck")

    def test_one_more_try_changes_nothing_else(self):
        self.assertEqual(self.state(self.missed, self.tests_only, retry=True), "current")
        self.assertEqual(self.state(self.live, self.missed, tip=self.tests_only, retry=True), "wait")
        self.deploys(self.missed, None, status="in_progress")
        self.assertEqual(self.state(self.live, self.tests_only, retry=True), "wait")
        self.deploys(self.missed, "failure")
        self.answers["commits/head118/check-runs?filter=all&per_page=100"] = {"check_runs": PASSED[:1]}
        self.assertEqual(self.state(self.live, self.tests_only, retry=True), "stuck")  # no evidence, no deploy

    def test_a_deploy_that_was_held_or_cancelled_early_stays_off(self):
        for job in ["skipped", None]:
            with self.subTest(job=job):
                self.deploys(self.missed, job)
                self.assertEqual(self.state(self.live, self.tests_only), "stuck")

    def test_a_manual_run_the_owner_stopped_stays_stopped(self):
        for sha in [self.missed, self.tests_only]:
            with self.subTest(sha=sha):
                self.deploys(self.missed)
                self.deploys(self.tests_only, "skipped")
                self.deploys(sha, "skipped", event="workflow_dispatch")
                self.assertEqual(self.state(self.live, self.tests_only), "stuck")

    def test_a_catch_up_somebody_cancelled_stays_cancelled(self):
        for event in ["schedule", "push"]:
            with self.subTest(event=event):
                self.deploys(self.tests_only, None, event=event, conclusion="cancelled")
                self.assertEqual(self.state(self.live, self.tests_only), "stuck")

    def test_only_the_tip_of_main_is_judged(self):
        # An old run started again must not bring back a version from before a newer one that was rolled back.
        self.assertEqual(self.state(self.live, self.missed, tip=self.tests_only), "wait")

    def test_an_incomplete_list_of_tries_is_no_answer(self):
        for sha in [self.missed, self.tests_only]:
            for path in [f"actions/workflows/deploy.yml/runs?head_sha={sha}&per_page=100",
                         f"commits/{sha}/check-runs?check_name=deploy&filter=all&per_page=100"]:
                # A page of later looks may push the failed try to the next page; a 404 is no list at all.
                for answer in [{**self.answers[path], "total_count": 101}, None]:
                    with self.subTest(path=path, answer=answer), mock.patch.dict(self.answers, {path: answer}):
                        self.assertEqual(self.state(self.live, self.tests_only), "wait")

    def test_documentation_neither_ships_nor_vouches_for_what_is_below_it(self):
        # `staging-deploy` reports success on a docs-only PR without deploying anything.
        for name in ["LICENSE", "docs/guide.md"]:
            with self.subTest(name=name):
                docs = self.commit(name, name, "docs: 说明 (#160)")
                self.answers[f"commits/{docs}/pulls"] = [{"number": 160, "merged_at": "t", "head": {"sha": "head160"}}]
                self.answers["git/commits/head160"] = {"tree": {"sha": git(self.repo, "rev-parse", f"{docs}^{{tree}}")}}
                self.answers["commits/head160/check-runs?filter=all&per_page=100"] = {"check_runs": PASSED}
                self.deploys(docs, "skipped")
                self.assertEqual(self.state(self.tests_only, docs), "current")
                self.deploys(self.missed)
                self.assertEqual(self.state(self.live, docs), "go")
                self.deploys(self.missed, "failure")
                self.assertEqual(self.state(self.live, docs), "stuck")

    def test_a_deploy_on_its_way_is_left_alone(self):
        self.deploys(self.missed, None, status="queued")
        self.assertEqual(self.state(self.live, self.tests_only), "wait")

    def test_a_change_without_evidence_stays_off(self):
        self.answers["commits/head118/check-runs?filter=all&per_page=100"] = {"check_runs": PASSED[:1] + [run("staging-deploy", "skipped", 2)]}
        self.assertEqual(self.state(self.live, self.tests_only), "stuck")

    def test_no_answer_is_not_an_answer(self):
        for path in list(self.answers):
            with self.subTest(path=path):
                kept = self.answers.pop(path)
                self.assertEqual(self.state(self.live, self.tests_only), "wait")
                self.answers[path] = kept
        self.assertEqual(self.state("", self.tests_only), "wait")
        self.assertEqual(self.state("0" * 40, self.tests_only), "wait")

    def test_nothing_is_missed_when_only_tests_are_newer(self):
        self.assertEqual(self.state(self.missed, self.tests_only), "current")
        self.assertEqual(self.state(self.tests_only, self.tests_only), "current")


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
