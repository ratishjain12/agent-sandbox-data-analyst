#!/usr/bin/env bash
# Wires the web app to your deployed infrastructure, from `terraform output`:
#   - web/.env (gitignored): public Cognito settings baked into the React build
#   - Worker secrets: AWS IDs and the Worker's scoped access key (piped via stdin, never written to disk)
#   - with --local: also web/.dev.vars (gitignored, mode 600) so `pnpm dev` can run the Worker locally.
#     This is the only option that writes the access key to disk.
# Run after `terraform apply`, before `pnpm run deploy`. Re-run whenever those outputs change.
set -euo pipefail
cd "$(dirname "$0")/.."
out() { terraform -chdir=infra output -raw "$1"; }

cat > web/.env <<EOF
VITE_REGION=$(out region)
VITE_USER_POOL_ID=$(out cognito_user_pool_id)
VITE_CLIENT_ID=$(out cognito_client_id)
VITE_COGNITO_DOMAIN=$(out cognito_domain)
EOF
echo "Wrote web/.env"

worker_config() {
  python3 -c 'import json, sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' \
    AWS_REGION "$(out region)" \
    DATA_BUCKET "$(out data_bucket)" \
    RUNTIME_ARN "$(out runtime_arn)" \
    COGNITO_USER_POOL_ID "$(out cognito_user_pool_id)" \
    COGNITO_CLIENT_ID "$(out cognito_client_id)" \
    AWS_ACCESS_KEY_ID "$(out web_access_key_id)" \
    AWS_SECRET_ACCESS_KEY "$(out web_secret_access_key)" \
    DEMO_USER_SUB "$(out demo_user_sub)"
}

if [[ "${1:-}" == "--local" ]]; then
  (umask 077 && worker_config | python3 -c 'import json, sys; print("\n".join(f"{k}={v}" for k, v in json.load(sys.stdin).items()))' > web/.dev.vars)
  echo "Wrote web/.dev.vars (contains the Worker's AWS key; gitignored)"
fi

worker_config | (cd web && pnpm exec wrangler secret bulk)
