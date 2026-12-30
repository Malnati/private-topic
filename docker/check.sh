#!/usr/bin/env bash
set -euo pipefail
ADMIN_TOKEN=$(openssl rand -hex 32)
export ADMIN_TOKEN
ACCESS_AUD=$(openssl rand -hex 32)
export ACCESS_AUD
id=$(docker run -d --network none -e ADMIN_TOKEN -e ACCESS_AUD \
  -e ACCESS_TEAM_DOMAIN=example.cloudflareaccess.com \
  -e PANEL_ORIGIN=https://panel.example.org \
  -e TOPIC_ORIGIN=https://api.example.org -e READER_ORIGIN=https://pwa.example.org \
  -e 'PUBLISHERS=[]' "$1")
cleanup() {
  if [[ $? != 0 ]]; then docker logs "$id"; fi
  docker rm -f "$id" >/dev/null
}
trap cleanup EXIT
docker exec -i "$id" node --input-type=module < docker/check.mjs
docker restart "$id" > /dev/null
docker exec -i -e AFTER_RESTART=1 "$id" node --input-type=module < docker/check.mjs
