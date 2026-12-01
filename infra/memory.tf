resource "aws_bedrockagentcore_memory" "agent" {
  name                  = replace("${var.project}_memory", "-", "_")
  description           = "Conversation history and per-user long-term memory for the data analyst agent"
  event_expiry_duration = var.memory_event_expiry_days
}

# Both strategies write under /users/{actorId}/ so the agent retrieves them with ONE prefix search
# per turn (retrieval is billed per call). Every namespace contains the actor id: no cross-user reads.
resource "aws_bedrockagentcore_memory_strategy" "preferences" {
  memory_id           = aws_bedrockagentcore_memory.agent.id
  name                = "user_preferences"
  description         = "How the user likes results presented (chart types, units, conventions)"
  type                = "USER_PREFERENCE"
  namespace_templates = ["/users/{actorId}/preferences/"]
}

resource "aws_bedrockagentcore_memory_strategy" "facts" {
  memory_id           = aws_bedrockagentcore_memory.agent.id
  name                = "data_facts"
  description         = "Facts about the user's datasets, columns and business terms"
  type                = "SEMANTIC"
  namespace_templates = ["/users/{actorId}/facts/"]
}
