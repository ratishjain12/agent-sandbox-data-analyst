# User identity: the Runtime's JWT authorizer validates these tokens, and the agent scopes S3 data
# and memory by the token's `sub`. LITE tier is free up to 10,000 monthly active users.
resource "aws_cognito_user_pool" "users" {
  name                = "${var.project}-users"
  user_pool_tier      = "LITE"
  deletion_protection = "INACTIVE"

  # Invite-only: every user runs paid Bedrock/AgentCore calls on this account, so no self sign-up.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  auto_verified_attributes = ["email"]
  username_attributes      = ["email"]

  password_policy {
    minimum_length    = 12
    require_lowercase = true
    require_uppercase = true
    require_numbers   = true
    require_symbols   = false
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "web" {
  name         = "${var.project}-web"
  user_pool_id = aws_cognito_user_pool.users.id

  # Public SPA client: no secret. Sign-in only through the hosted login page: API sign-in (SRP or
  # password) would issue tokens that can change the user's own password/email, which would let
  # anyone with the public demo login lock it.
  generate_secret               = false
  explicit_auth_flows           = ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  # Browser sign-in through the hosted login page: authorization code + PKCE, so the SPA never
  # handles passwords and Cognito runs the invited-user "set new password" step itself.
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = [for origin in var.web_origins : "${origin}/"]
  logout_urls                          = [for origin in var.web_origins : "${origin}/"]

  access_token_validity  = 15 # short: tokens are verified locally, so revocation only stops refreshes
  id_token_validity      = 15
  refresh_token_validity = 7
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

# Prefix domain for the hosted login page (free). Version 1 = classic hosted UI, the one in the Lite plan.
resource "aws_cognito_user_pool_domain" "users" {
  domain                = "${var.project}-${data.aws_caller_identity.current.account_id}"
  user_pool_id          = aws_cognito_user_pool.users.id
  managed_login_version = 1
}
