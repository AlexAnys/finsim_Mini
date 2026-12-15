from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from staging_gate import decide, resolve

SCRIPT = Path(__file__).resolve().parents[1] / "staging_gate.py"


def check(status, conclusion="", name="staging-deploy", app="github-actions"):
    return {"name": name, "status": status, "conclusion": conclusion, "app": {"slug": app}}


def scenario(event_draft, live, timeline):
    """Checks on the commit appear over time, as other runs of the workflow claim it."""
    sleeps = []
    mode = resolve(event_draft, lambda: live, lambda: timeline[min(len(sleeps), len(timeline) - 1)], sleeps.append)
    return mode, sleeps


class StagingGateTests(unittest.TestCase):
    def test_draft_never_reports_under_the_required_name(self):
        self.assertEqual(scenario(True, True, [[]]), ("draft", []))

    def test_pr_61_push_then_ready_without_a_ready_run_still_deploys(self):
        self.assertEqual(scenario(True, False, [[]]), ("deploy", [10] * 6))

    def test_push_run_defers_once_the_ready_run_claims_the_commit(self):
        self.assertEqual(scenario(True, False, [[], [], [check("queued")]]), ("covered", [10, 10]))

    def test_ready_run_deploys_at_once_unless_the_commit_is_covered(self):
        self.assertEqual(scenario(False, False, [[]]), ("deploy", []))
        for covering in [check("in_progress"), check("queued"), check("completed", "success")]:
            self.assertEqual(scenario(False, False, [[covering]]), ("covered", []))

    def test_skips_failures_other_names_and_apps_do_not_count(self):
        others = [check("completed", c) for c in ["skipped", "failure", "cancelled", "timed_out"]]
        others += [check("completed", "success", name="staging (draft PR, not deployed)"),
                   check("completed", "success", app="someone-else")]
        self.assertEqual(decide(False, others), "deploy")

    def test_unreadable_live_state_falls_back_to_the_event(self):
        self.assertEqual(scenario(True, None, [[]])[0], "draft")
        self.assertEqual(scenario(False, None, [[]])[0], "deploy")

    def test_command_reads_live_state_through_gh(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "gh").write_text('#!/bin/sh\ncase "$2" in *check-runs*) echo "$CHECKS";; *) echo "$PR";; esac\n')
            (root / "gh").chmod(0o755)
            event = root / "event.json"
            event.write_text(json.dumps({"pull_request": {"number": 7, "draft": True, "head": {"sha": "a" * 40}}}))
            for live, checks, expected in [(True, [], "draft"), (False, [check("in_progress")], "covered")]:
                output = root / "out"
                env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}",
                       "PR": json.dumps({"draft": live}), "CHECKS": json.dumps({"check_runs": checks})}
                subprocess.run([sys.executable, str(SCRIPT), "--event", str(event), "--repo", "o/r",
                                "--github-output", str(output)], env=env, check=True, capture_output=True)
                self.assertEqual(output.read_text(), f"mode={expected}\n")
                output.unlink()


if __name__ == "__main__":
    unittest.main()
