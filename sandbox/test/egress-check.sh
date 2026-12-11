#!/usr/bin/env bash
# Checks the egress proxy from inside a sandbox on the internal network:
#   package registries through the proxy: allowed
#   any other host through the proxy: refused (403)
#   anything without the proxy: no route
# Usage: sandbox/test/egress-check.sh [sandbox-image] [egress-image]
set -euo pipefail
SANDBOX=${1:-software-factory-sandbox:latest}
EGRESS=${2:-software-factory-egress:latest}
NET=sf-egress-check-$$
OUT=sf-egress-out-$$

cleanup() {
  docker rm -f "egress-$$" >/dev/null 2>&1 || true
  docker network rm "$NET" "$OUT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create --internal "$NET" >/dev/null
docker network create "$OUT" >/dev/null
docker run -d --name "egress-$$" --network "$OUT" "$EGRESS" >/dev/null
docker network connect --alias egress "$NET" "egress-$$"
sleep 3

probe() { # $1 = url, $2 = use proxy (yes/no)
  local proxy_env=()
  [[ $2 == yes ]] && proxy_env=(-e HTTPS_PROXY=http://egress:3128 -e HTTP_PROXY=http://egress:3128)
  docker run --rm --network "$NET" "${proxy_env[@]}" --entrypoint curl "$SANDBOX" \
    -s -o /dev/null -w '%{http_code}' --max-time 10 "$1" || true
}

fail=0
check() { # $1 = description, $2 = actual, $3 = expected pattern
  if [[ $2 =~ $3 ]]; then echo "ok   $1 ($2)"; else echo "FAIL $1: got '$2', want /$3/"; fail=1; fi
}

check "pypi through proxy"              "$(probe https://pypi.org/simple/requests/ yes)"  '^(200|301|302)$'
check "npm registry through proxy"      "$(probe https://registry.npmjs.org/zod yes)"     '^200$'
check "other host through proxy"        "$(probe https://example.com/ yes)"               '^(000|403)$'
check "metadata address through proxy"  "$(probe http://169.254.169.254/ yes)"            '^(000|403)$'
check "direct, no proxy"                "$(probe https://pypi.org/ no)"                   '^000$'
exit $fail
