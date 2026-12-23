from pathlib import Path
import re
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
        self.assertIn("deploy: ${{ steps.route.outputs.mode == 'deploy' && steps.scope.outputs.docs_only != 'true' && "
                      "(steps.scope.outputs.shipped != 'false' || steps.scope.outputs.staging != 'false') }}", job("deploy-staging.yml", "changes"))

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


if __name__ == "__main__":
    unittest.main()
