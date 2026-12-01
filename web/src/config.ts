// Public Cognito settings, set at build time in web/.env by scripts/configure_web.sh. None are secrets.
function required(name: keyof ImportMetaEnv): string {
  const value = import.meta.env[name];
  if (!value) throw new Error(`${name} is not set: run scripts/configure_web.sh to create web/.env`);
  return value;
}

export const REGION = required("VITE_REGION");
export const USER_POOL_ID = required("VITE_USER_POOL_ID");
export const CLIENT_ID = required("VITE_CLIENT_ID");
export const COGNITO_DOMAIN = required("VITE_COGNITO_DOMAIN");
