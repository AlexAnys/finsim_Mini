from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

WORKFLOWS = Path(__file__).resolve().parents[2] / "workflows"


def job(workflow, name):
    """Text of one job block (two-space key under jobs:)."""
    text = (WORKFLOWS / workflow).read_text()
    match = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  [\w-]+:\n|\Z)", text, re.S | re.M)
    if not match:
        raise AssertionError(f"{workflow} has no job {name}")
    return match.group(1)


def run_commands(block):
    return [line.strip()[len("run: "):] for line in block.splitlines() if line.strip().startswith("run: ")]


def runs_on(block):
    return re.search(r"^    runs-on: (\S+)", block, re.M).group(1)


def condition(block):
    return re.search(r"^    if: (.+)$", block, re.M).group(1)


class DeployWorkflowTests(unittest.TestCase):
    def test_fallback_quality_runs_every_pr_quality_command_on_the_same_runner(self):
        pr, main = job("ci.yml", "quality"), job("deploy.yml", "quality")
        self.assertEqual(runs_on(main), runs_on(pr))
        missing = [command for command in run_commands(pr) if command not in run_commands(main)]
        self.assertEqual(missing, [])
        self.assertIn("bash scripts/ops/pilot-ci.sh", run_commands(main))

    def test_push_deploys_only_with_staging_evidence(self):
        deploy = condition(job("deploy.yml", "deploy"))
        self.assertIn("needs.changes.outputs.verified == 'true'", deploy)
        # A dispatch may target any branch; only main may reach production that way.
        self.assertIn("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.confirm_unverified && needs.quality.result == 'success'", deploy)
        self.assertNotIn("skipped", deploy)
        self.assertIn("github.event_name == 'workflow_dispatch'", condition(job("deploy.yml", "quality")))

    def test_whatever_ships_is_tried_on_staging_first(self):
        # The line that decides it. Unknown or missing answers deploy; only "neither ships nor belongs to the staging run" does not.
        self.assertIn("deploy: ${{ steps.scope.outputs.docs_only != 'true' && "
                      "(steps.scope.outputs.shipped != 'false' || steps.scope.outputs.staging != 'false') }}", job("deploy-staging.yml", "changes"))

    def test_staging_reports_on_every_push_and_never_as_skipped(self):
        # GitHub counts a skipped required check as passing (PR #61 merged without staging).
        workflow = (WORKFLOWS / "deploy-staging.yml").read_text()
        self.assertIn("types: [opened, synchronize, reopened]\n", workflow)
        self.assertNotIn("draft ==", workflow)
        staging = job("deploy-staging.yml", "staging-deploy")
        self.assertEqual(condition(staging), "${{ always() }}")
        first = re.split(r"^      - ", staging, flags=re.M)[1]
        self.assertIn("if: needs.changes.result != 'success'\n        run: exit 1", first)

    def test_staging_releases_and_browses_or_fails(self):
        staging = job("deploy-staging.yml", "staging-deploy")
        steps = re.split(r"^      - ", staging, flags=re.M)[1:]
        for command in ["bash .github/scripts/rehearse-release.sh database", "bash .github/scripts/rehearse-release.sh release", "npx playwright test"]:
            step = next(step for step in steps if f"        run: {command}\n" in step)
            self.assertIn("        if: needs.changes.outputs.deploy == 'true'\n", step, command)
        # Only the upload of pictures may fail quietly.
        self.assertEqual([step.splitlines()[0] for step in steps if "continue-on-error" in step], ["name: Upload page pictures and failure evidence"])
        self.assertEqual(staging.count("continue-on-error"), 1)

    def test_staging_fails_when_the_release_script_does(self):
        """rehearse-release.sh itself, with fake git, python3 and sudo."""
        for outcome in [0, 1]:
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as directory:
                for name, body in {"git": "echo " + "a" * 40, "python3": "exit 0", "sudo": f'echo "$*" > "$CALLS"; exit {outcome}'}.items():
                    (Path(directory) / name).write_text(f"#!/bin/bash\n{body}\n")
                    (Path(directory) / name).chmod(0o755)
                calls = Path(directory) / "calls"
                env = {**os.environ, "PATH": f"{directory}:{os.environ['PATH']}", "GITHUB_ACTIONS": "true", "RUNNER_TEMP": directory, "CALLS": str(calls)}
                result = subprocess.run(["bash", str(WORKFLOWS.parent / "scripts/rehearse-release.sh"), "release"], env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, outcome, result.stderr)
                self.assertEqual(calls.read_text().split(), ["-E", "bash", "scripts/ops/deploy-release.sh", "/opt/finsim-staging", "staging",
                                                             f"{directory}/release.tar.gz", "a" * 40])

    def test_missing_evidence_fails_the_run_visibly(self):
        held = job("deploy.yml", "held")
        self.assertIn("needs.changes.outputs.verified != 'true'", condition(held))
        self.assertIn("exit 1", held)

    def test_reuse_decision_is_the_tested_script(self):
        changes = job("deploy.yml", "changes")
        self.assertIn("release_gate.py reuse", changes)
        self.assertNotIn("check-runs", changes)

    def test_every_production_step_waits_for_the_forward_check(self):
        deploy = job("deploy.yml", "deploy")
        self.assertIn("fetch-depth: 0", deploy)
        steps = re.split(r"^      - ", deploy, flags=re.M)[1:]
        forward = next(i for i, step in enumerate(steps) if "release_gate.py forward" in step)
        later = steps[forward + 1:]
        self.assertGreaterEqual(len(later), 4)
        for step in later:
            self.assertIn("if: steps.forward.outputs.proceed == 'true'", step, step.splitlines()[0])

    def runs(self, name, event, **outputs):
        """Whether the job's own `if:` lets it start, with every needed job done unless told otherwise."""
        text = condition(job("deploy.yml", name)).removeprefix("${{").removesuffix("}}").strip()
        # On GitHub a job is skipped along with one it needs, unless it says always().
        if "always()" not in text and "quality" in re.search(r"needs: (.*)", job("deploy.yml", name))[1]:
            return False
        text = text.replace("&&", " and ").replace("||", " or ").replace("always()", "True")
        text = re.sub(r"needs\.changes\.outputs\.(\w+)", lambda found: repr(outputs.get(found[1], "")), text)
        for left, right in {"needs.changes.result": "success", "needs.quality.result": outputs.get("quality", "skipped"),
                            "github.event_name": event, "github.ref": "refs/heads/main"}.items():
            text = text.replace(left, repr(right))
        return bool(eval(text.replace("inputs.confirm_unverified", str(outputs.get("confirmed", False)))))

    def test_what_reaches_production(self):
        ships = {"docs_only": "false", "shipped": "true"}
        tests_only = {"docs_only": "false", "shipped": "false"}
        self.assertTrue(self.runs("deploy", "push", **ships, verified="true"))
        self.assertFalse(self.runs("deploy", "push", **ships, verified="false"))
        self.assertTrue(self.runs("held", "push", **ships, verified="false"))
        for state in ["stuck", "wait", "current", ""]:
            for event, scope in [("schedule", {}), ("push", tests_only), ("push", {"docs_only": "true", "shipped": "false"})]:
                with self.subTest(event=event, state=state, scope=scope):
                    self.assertFalse(self.runs("deploy", event, **scope, catch_up=state))
                    self.assertTrue(self.runs("deploy", event, **scope, catch_up="go"))
                    self.assertFalse(self.runs("held", event, **scope, catch_up=state))
                    self.assertFalse(self.runs("quality", event, **scope, catch_up=state))
        self.assertTrue(self.runs("deploy", "workflow_dispatch", **ships, confirmed=True, quality="success"))
        self.assertFalse(self.runs("deploy", "workflow_dispatch", **ships, confirmed=False, quality="success"))
        self.assertFalse(self.runs("deploy", "workflow_dispatch", **ships, confirmed=True, quality="failure"))

    def test_only_runs_that_ship_nothing_themselves_look_back(self):
        changes = job("deploy.yml", "changes")
        steps = re.split(r"^      - ", changes, flags=re.M)
        scope, look_back = (next(step for step in steps if text in step) for text in ["change-scope", "release_gate.py catch-up"])
        self.assertRegex((WORKFLOWS / "deploy.yml").read_text(), r"\n  schedule:\n    - cron: ")
        self.assertIn("if: github.event_name != 'schedule'\n", scope)  # change_policy.py knows no such event
        self.assertIn("if: github.event_name == 'schedule' || (github.event_name == 'push' && "
                      "(steps.scope.outputs.shipped != 'true' || steps.scope.outputs.docs_only == 'true'))\n", look_back)
        self.assertIn("id: behind\n", look_back)
        self.assertIn(" --url https://finsim.anlanai.cn ", look_back)
        self.assertIn("GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n", look_back)
        self.assertIn("catch_up: ${{ steps.behind.outputs.state }}\n", changes)
        self.assertIn("catch_up_detail: ${{ steps.behind.outputs.detail }}\n", changes)
        self.assertIn("catch_up_pr: ${{ steps.behind.outputs.pr }}\n", changes)
        self.assertIn("actions: read\n", changes)
        for line in ("issues: write\n", "pull-requests: write\n", "PR: ${{ needs.changes.outputs.catch_up_pr }}\n",
                     "STATE: ${{ needs.changes.outputs.catch_up }}\n", "DETAIL: ${{ needs.changes.outputs.catch_up_detail }}\n"):
            self.assertIn(line, job("deploy.yml", "behind"))

    def test_an_earlier_try_can_be_found(self):
        # release_gate.py asks for check runs called "deploy"; under another name a failed version would be repeated.
        self.assertNotRegex(job("deploy.yml", "deploy"), r"(?m)^    name:")

    def test_who_is_told_while_production_is_behind(self):
        block = job("deploy.yml", "behind")
        script = "\n".join(line.removeprefix(" " * 10) for line in block.split("        run: |\n")[1].splitlines())
        listed, comments = "api repos/o/r/issues?labels=deploy-behind&state=open", "api repos/o/r/issues/7/comments"
        opened, on_pr, on_issue = "issue create --label deploy-behind", "issue comment 118", "issue comment 7"
        new, late = (datetime.now(timezone.utc) - timedelta(hours=hours) for hours in (23, 25))
        issue = lambda reason, when: [{"number": 7, "created_at": when.strftime("%Y-%m-%dT%H:%M:%SZ"), "body": reason + "。\n\n说明"}]
        for state, issues, said, expected in [
                ("go", [], [], [on_pr]),
                ("stuck", [], [], [listed, "label create deploy-behind", opened, on_pr]),
                ("stuck", issue("旧的", late), [], [listed, "api -X PATCH repos/o/r/issues/7", on_pr]),
                ("stuck", issue("原因", new), [], [listed]),
                ("stuck", issue("原因", late), [("AlexAnys", "@codex review")], [listed, comments, on_issue]),
                ("stuck", issue("原因", late), [("github-actions[bot]", "@o 正式站")], [listed, comments]),
                ("current", issue("原因", late), [], [listed, "issue close 7"]),
                ("current", [], [], [listed])]:
            with self.subTest(state=state, issues=issues, said=said), tempfile.TemporaryDirectory() as directory:
                fake, calls = Path(directory) / "gh", Path(directory) / "calls"
                (Path(directory) / "issues").write_text(json.dumps(issues))
                (Path(directory) / "comments").write_text(json.dumps([{"user": {"login": who}, "body": body} for who, body in said]))
                fake.write_text(f"""#!/bin/bash
echo "${{*//$'\\n'/ }}" >> {calls}
case "$2" in *labels=*) jq -r "$4" {directory}/issues ;; */comments) jq -r "$4" {directory}/comments ;; esac
""")
                fake.chmod(0o755)
                env = {**os.environ, "PATH": f"{directory}:{os.environ['PATH']}", "STATE": state, "DETAIL": "原因", "PR": "118",
                       "RUN_URL": "y", "GH_REPO": "o/r", "GITHUB_REPOSITORY_OWNER": "o"}
                subprocess.run(["bash", "-c", script], env=env, check=True, capture_output=True)
                made = calls.read_text().splitlines()
                self.assertEqual([call[:len(start)] for call, start in zip(made, expected, strict=True)], expected)
                # The owner is called once, after a day, and nowhere else.
                self.assertEqual([call for call in made if "@o" in call], [call for call in made if call.startswith(on_issue)])
                for call in made:
                    if state == "stuck" and call.startswith((opened, "api -X PATCH", on_pr)):
                        self.assertIn("原因", call)
        self.assertEqual([self.runs("behind", "schedule", catch_up=state) for state in ["go", "stuck", "current", "wait", ""]],
                         [True, True, True, False, False])


if __name__ == "__main__":
    unittest.main()
