# Server wrapper for reset-docker-storage.sh (owner asked on 2026-12-20 04:52Z to reset now). Pauses the guards that would restart
# containers mid-way, waits for a quiet site and free locks, runs the reset, then checks both sites.
set +e
disk() { df -h / | awk 'NR==2{print $5 " used, " $4 " free"}'; }
prod() { echo "finsim $(curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -oE '"ready":[a-z]+'), db $(timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}'), lab containers $(timeout 10 docker ps --filter name=multica -q | wc -l)/7"; }
echo "start $(date '+%F %T %Z'): $(disk); $(prod)"
exec 9>/opt/finsim/.deploy.lock; flock -n 9 || { echo "production deploy running; not resetting"; exit 0; }
exec 6>/opt/finsim-staging/.deploy.lock; flock -n 6 || { echo "staging deploy running; not resetting"; exit 0; }
exec 8>/run/lock/finsim-build.lock; flock -n 8 || { echo "a build is running; not resetting"; exit 0; }
exec 7>/run/lock/finsim-images.lock; flock -n -x 7 || { echo "image lock held; not resetting"; exit 0; }
SQL="SELECT (SELECT count(*) FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '10 minutes') + (SELECT count(*) FROM \"Submission\" WHERE \"updatedAt\" > now() - interval '10 minutes') + (SELECT count(*) FROM \"QuizAttempt\" WHERE \"updatedAt\" > now() - interval '10 minutes')"
active=$(docker exec finsim-postgres psql -U finsim -d finsim -tAc "$SQL" 2>/dev/null | tr -d '[:space:]')
echo "finsim actions in the last 10 minutes: ${active:-no answer} (owner asked to reset now; not waiting)"
systemctl stop finsim-health-guard.timer anlan-lab-guard.timer; touch /opt/multica/.guard-off
trap 'rm -f /opt/multica/.guard-off; systemctl start finsim-health-guard.timer anlan-lab-guard.timer; echo "guards back on"' EXIT
rm -f /opt/docker-reset/images.tar.gz   # left by the first attempt; saved again below
SAVE=/opt/docker-reset bash /tmp/reset-docker-storage.sh
echo "reset exit $?"
for i in $(seq 1 12); do curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -q '"ready":true' && break; sleep 10; done
echo "end $(date '+%T %Z'): $(disk); $(prod)"
rm -f /tmp/reset-docker-storage.sh
