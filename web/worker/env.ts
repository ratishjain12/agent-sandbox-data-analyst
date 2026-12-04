import type { UsageLimiter } from "./limiter";

export interface Env {
  // Set as Worker secrets by scripts/configure_web.sh from `terraform output`.
  AWS_REGION: string;
  DATA_BUCKET: string;
  RUNTIME_ARN: string;
  COGNITO_USER_POOL_ID: string;
  COGNITO_CLIENT_ID: string;
  // The Worker's IAM user: upload datasets, list user files, read/delete conversation transcripts only.
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;

  // Per-user usage limits (vars in wrangler.jsonc): every message runs paid model and sandbox time.
  MESSAGES_PER_MINUTE: string;
  MESSAGES_PER_DAY: string;
  UPLOADS_PER_MINUTE: string;
  UPLOADS_PER_DAY: string;
  // The shared public demo account (secret; empty when there is none) and its smaller budget.
  DEMO_USER_SUB: string;
  DEMO_MESSAGES_PER_MINUTE: string;
  DEMO_MESSAGES_PER_DAY: string;
  USAGE_LIMITER: DurableObjectNamespace<UsageLimiter>;
}
