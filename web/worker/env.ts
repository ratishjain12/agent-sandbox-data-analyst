// All set as Worker secrets by scripts/configure_web.sh from `terraform output`.
export interface Env {
  AWS_REGION: string;
  DATA_BUCKET: string;
  RUNTIME_ARN: string;
  COGNITO_USER_POOL_ID: string;
  COGNITO_CLIENT_ID: string;
  // The Worker's IAM user: upload datasets, list user files, read/delete conversation transcripts only.
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
}
