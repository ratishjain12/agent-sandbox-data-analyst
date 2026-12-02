import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Env } from "./env";

export interface User {
  sub: string;
  token: string;
}

let jwks: JWTVerifyGetKey | undefined;

/** Verifies the Cognito access token; the returned `sub` is the only trusted user identity. */
export async function verifyUser(request: Request, env: Env): Promise<User> {
  const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) throw new AuthError("Missing bearer token");

  const issuer = `https://cognito-idp.${env.AWS_REGION}.amazonaws.com/${env.COGNITO_USER_POOL_ID}`;
  // Cached per isolate; jose refetches keys on rotation (unknown kid) with its own cooldown.
  jwks ??= createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, algorithms: ["RS256"] });
    // Cognito access tokens carry client_id (not aud); ID tokens must not be accepted as access tokens.
    if (payload.token_use !== "access" || payload.client_id !== env.COGNITO_CLIENT_ID || !payload.sub) {
      throw new AuthError("Token not valid for this app");
    }
    return { sub: payload.sub, token };
  } catch (e) {
    if (e instanceof AuthError) throw e;
    // The reason only (e.g. JWTExpired vs. JWKSTimeout), never the token: tells expired logins apart
    // from transient failures fetching Cognito's signing keys.
    console.warn("JWT verification failed:", (e as { code?: string }).code ?? (e as Error).name);
    throw new AuthError("Invalid or expired token");
  }
}

export class AuthError extends Error {}
