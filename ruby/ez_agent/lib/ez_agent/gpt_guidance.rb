# frozen_string_literal: true

module EZAgent
  # Port of @prestyj/agent gpt-guidance.ts. GPT follows prompts literally and
  # tends to end turns on a status update; this is OpenAI's recommended
  # persistence rule, appended only to the outgoing request.
  module GptGuidance
    PERSISTENCE = <<~TEXT.chomp
      ## Persistence

      - Keep working until the user's request is fully resolved before ending your turn. A progress note is not a stopping point: after one, continue with the next tool call in the same response.
      - End your turn only when the task is done or you are blocked on something only the user can provide. Never stop just to report status or say what you will do next; do it.
      - Rules that say to answer and stop apply when the user is only asking or discussing, not partway through work they asked for.
    TEXT

    module_function

    def gpt_model?(provider, model)
      return true if provider.to_s == "openai"

      %r{(^|/)(gpt-|o[134](-|$)|codex)}i.match?(model.to_s)
    end

    def apply(messages, provider, model)
      return messages unless gpt_model?(provider, model)

      idx = messages.index { |m| (m[:role] || m["role"]).to_s == "system" }
      return messages unless idx

      system = messages[idx]
      key = system.key?(:content) ? :content : "content"
      content = system[key].to_s
      return messages if content.include?(PERSISTENCE)

      out = messages.dup
      out[idx] = system.merge(key => "#{content}\n\n#{PERSISTENCE}")
      out
    end
  end
end
