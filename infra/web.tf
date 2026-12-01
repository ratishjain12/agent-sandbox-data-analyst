# Credentials for the Cloudflare Worker, which runs outside AWS. Scoped to what it does: sign browser
# uploads into users/*/datasets/*, list users' files, and read/delete conversation transcripts.
# It cannot read datasets.
# The Worker pins every key to the verified JWT's sub, so this user never chooses the prefix itself.
resource "aws_iam_user" "web" {
  name = "${var.project}-web"
}

resource "aws_iam_user_policy" "web" {
  name = "upload-and-list-only"
  user = aws_iam_user.web.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "UploadDatasets"
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${aws_s3_bucket.data.arn}/users/*/datasets/*"
      },
      {
        Sid      = "ReadAndDeleteConversations"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.data.arn}/users/*/sessions/*"
      },
      {
        Sid       = "ListUserData"
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.data.arn
        Condition = { StringLike = { "s3:prefix" = ["users/*"] } }
      },
    ]
  })
}

# Stored in (local, gitignored) Terraform state; pushed to the Worker with `wrangler secret put`.
resource "aws_iam_access_key" "web" {
  user = aws_iam_user.web.name
}

# Browsers POST uploads straight to S3 from the web app's origins.
resource "aws_s3_bucket_cors_configuration" "data" {
  bucket = aws_s3_bucket.data.id
  cors_rule {
    allowed_methods = ["POST"]
    allowed_origins = var.web_origins
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3600
  }
}
