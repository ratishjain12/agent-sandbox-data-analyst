# Isolated network for the code sandbox: no internet gateway, no NAT. The only way out is the
# S3 gateway endpoint, whose policy allows downloading our bucket via presigned URLs and nothing else.

locals {
  # The deployed runtime's role signs URLs in production; the deploying identity signs them for local dev.
  presign_principals = concat(
    length(var.presign_principal_arns) > 0 ? var.presign_principal_arns : [data.aws_caller_identity.current.arn],
    [aws_iam_role.runtime.arn],
  )
}

resource "aws_vpc" "sandbox" {
  cidr_block           = "10.42.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${var.project}-sandbox" }
}

resource "aws_subnet" "sandbox" {
  count                = length(var.sandbox_az_ids)
  vpc_id               = aws_vpc.sandbox.id
  availability_zone_id = var.sandbox_az_ids[count.index]
  cidr_block           = cidrsubnet(aws_vpc.sandbox.cidr_block, 8, count.index)
  tags                 = { Name = "${var.project}-sandbox-${var.sandbox_az_ids[count.index]}" }
}

resource "aws_route_table" "sandbox" {
  vpc_id = aws_vpc.sandbox.id
  tags   = { Name = "${var.project}-sandbox" }
}

resource "aws_route_table_association" "sandbox" {
  count          = length(aws_subnet.sandbox)
  subnet_id      = aws_subnet.sandbox[count.index].id
  route_table_id = aws_route_table.sandbox.id
}

resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.sandbox.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.sandbox.id]

  # Model-written code runs behind this endpoint. Only GETs on our users/ prefix signed by our own
  # principals pass, so code can't upload to (exfiltrate into) any bucket, ours included.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "PresignedDownloadsFromOurBucketOnly"
      Effect    = "Allow"
      Principal = "*"
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.data.arn}/users/*"
      Condition = { ArnEquals = { "aws:PrincipalArn" = local.presign_principals } }
    }]
  })

  tags = { Name = "${var.project}-sandbox-s3" }
}

resource "aws_security_group" "sandbox" {
  name        = "${var.project}-sandbox"
  description = "Code interpreter ENIs: HTTPS to S3 only, no inbound"
  vpc_id      = aws_vpc.sandbox.id
}

resource "aws_vpc_security_group_egress_rule" "sandbox_s3" {
  security_group_id = aws_security_group.sandbox.id
  prefix_list_id    = aws_vpc_endpoint.s3.prefix_list_id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# Strip the default security group's allow-all rules so nothing can use it by accident.
resource "aws_default_security_group" "sandbox" {
  vpc_id = aws_vpc.sandbox.id
}
