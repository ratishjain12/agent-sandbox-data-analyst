# No execution role: code running in the sandbox holds no AWS credentials. Data arrives only via
# presigned URLs our backend generates, and the VPC endpoint policy limits what those can reach.
resource "aws_bedrockagentcore_code_interpreter" "sandbox" {
  name        = replace("${var.project}_sandbox", "-", "_")
  description = "Isolated Python sandbox for the data analyst agent (VPC, no internet, no credentials)"

  network_configuration {
    network_mode = "VPC"
    vpc_config {
      subnets         = aws_subnet.sandbox[*].id
      security_groups = [aws_security_group.sandbox.id]
    }
  }

  depends_on = [aws_route_table_association.sandbox, aws_vpc_endpoint.s3]
}
