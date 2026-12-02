import { UserManager, type User } from "oidc-client-ts";
import { clearLocalData } from "./chat";
import { CLIENT_ID, COGNITO_DOMAIN, REGION, USER_POOL_ID } from "./config";

// Authorization code + PKCE against Cognito's hosted login page; tokens renew via the refresh token.
export const userManager = new UserManager({
  authority: `https://cognito-idp.${REGION}.amazonaws.com/${USER_POOL_ID}`,
  client_id: CLIENT_ID,
  redirect_uri: `${window.location.origin}/`,
  response_type: "code",
  scope: "openid email",
  automaticSilentRenew: true,
});

const RETRIED_KEY = "analyst:signin-retried";

/** Completes the redirect back from the login page, if this load is one; returns the signed-in user. */
export async function loadUser(): Promise<User | null> {
  const params = new URLSearchParams(window.location.search);
  if (params.has("code") && params.has("state")) {
    try {
      const user = await userManager.signinRedirectCallback();
      sessionStorage.removeItem(RETRIED_KEY);
      return user;
    } catch (e) {
      // Typically "No matching state": the login page was reached via Back/history with a state this
      // browser already used. Start one fresh sign-in; Cognito's cookie usually makes it instant.
      if (!sessionStorage.getItem(RETRIED_KEY)) {
        sessionStorage.setItem(RETRIED_KEY, "1");
        await signIn();
        return new Promise(() => {}); // navigating away
      }
      sessionStorage.removeItem(RETRIED_KEY);
      throw e;
    } finally {
      window.history.replaceState({}, "", window.location.pathname);
    }
  }
  const user = await userManager.getUser();
  return user && !user.expired ? user : null;
}

export const signIn = () => userManager.signinRedirect();

export async function signOut() {
  const user = await userManager.getUser();
  if (user) {
    clearLocalData(user.profile.sub);
    // Revoke at Cognito so a copied refresh token can't mint new tokens. Access tokens are checked
    // locally (signature + expiry), so one already issued stays valid until it expires (15 min).
    await userManager.revokeTokens(["refresh_token"]).catch(() => {
      // Best effort: sign-out must still complete if Cognito is unreachable.
    });
  }
  await userManager.removeUser();
  // Cognito's discovery document has no end_session_endpoint; its /logout clears the hosted-UI session.
  const params = new URLSearchParams({ client_id: CLIENT_ID, logout_uri: `${window.location.origin}/` });
  window.location.assign(`https://${COGNITO_DOMAIN}/logout?${params}`);
}

export async function accessToken(): Promise<string> {
  const user = await userManager.getUser();
  if (!user || user.expired) {
    await signIn();
    throw new Error("Signing in again");
  }
  return user.access_token;
}
