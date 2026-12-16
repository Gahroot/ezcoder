# frozen_string_literal: true

require "support/fake_provider"

RSpec.describe EZAgent::GptGuidance do
  it "detects GPT models on any provider" do
    expect(described_class.gpt_model?(:openai, "gpt-5.5")).to be(true)
    expect(described_class.gpt_model?(:openrouter, "openai/gpt-5.4")).to be(true)
    expect(described_class.gpt_model?(:anthropic, "claude-opus-5")).to be(false)
  end

  it "appends the persistence rule for GPT without changing history" do
    history = [{ role: "system", content: "sys" }, { role: "user", content: "go" }]
    out = described_class.apply(history, :openai, "gpt-5.5")
    expect(out[0][:content]).to eq("sys\n\n#{described_class::PERSISTENCE}")
    expect(history[0][:content]).to eq("sys")
    expect(described_class.apply(history, :anthropic, "claude-opus-5")).to equal(history)
  end

  it "sends the rule on the loop's outgoing GPT request only" do
    FakeProvider.reset!
    FakeProvider.install!
    FakeProvider.text("done")
    EZAgent::Loop.new(provider: :fake, model: "gpt-5.5", system: "sys")
                 .run(messages: [{ role: "user", content: "hi" }])
    expect(FakeProvider::CALLS.first.messages.first[:content]).to include("## Persistence")
  end
end
