# 在服务器上运行（REQ_B64、GEN_JS 由 workflow 拼在前面）。用一次性私钥解开请求，改账号，按登录方式核对，最后删掉私钥。
set -euo pipefail
umask 077
d="$HOME/.finsim-ops-0452401"
trap 'rm -rf "$d"' EXIT
[ -f "$d/key.pem" ] || { echo "one-time key missing"; exit 1; }
printf '%s\n' "$REQ_B64" | base64 -d > "$d/req.bin"
openssl pkeyutl -decrypt -inkey "$d/key.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$d/req.bin" -out "$d/req.json"
docker exec -i finsim-app node -e "$GEN_JS" apply < "$d/req.json" > "$d/apply.sql"
docker exec -i finsim-postgres psql -U finsim -d finsim -v ON_ERROR_STOP=1 -At -F ' | ' < "$d/apply.sql"
docker exec -i finsim-app node -e "$GEN_JS" lookup-sql < "$d/req.json" > "$d/lookup.sql"
hash=$(docker exec -i finsim-postgres psql -U finsim -d finsim -At < "$d/lookup.sql")
docker exec -i -e H="$hash" finsim-app node -e "$GEN_JS" verify < "$d/req.json"
echo "one-time key removed"
