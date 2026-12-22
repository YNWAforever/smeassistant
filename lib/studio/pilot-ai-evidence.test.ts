import { describe, expect, it } from "vitest";
import { createPilotAiStreamEvidence, parsePilotAiJsonEvidence } from "./pilot-ai-evidence";

describe("pilot AI evidence", () => {
  it("uses a validated completion id and requires both safe-integer counts", () => {
    expect(parsePilotAiJsonEvidence({ id: "cmp-1", usage: { prompt_tokens: 12, completion_tokens: 4 } }, "req-1"))
      .toMatchObject({ providerRequestId: "cmp-1", inputTokens: 12, outputTokens: 4, complete: true });
    expect(parsePilotAiJsonEvidence({ usage: { prompt_tokens: 12, completion_tokens: 4 } }, "req-1"))
      .toMatchObject({ providerRequestId: "req-1", complete: true });
    expect(parsePilotAiJsonEvidence({ id: "cmp-1", usage: { prompt_tokens: 12.5, completion_tokens: 4 } }, null))
      .toMatchObject({ complete: false, reason: "incomplete_usage" });
    expect(parsePilotAiJsonEvidence({ usage: { prompt_tokens: 12, completion_tokens: 4 } }, null))
      .toMatchObject({ complete: false, reason: "missing_provider_request_id" });
  });

  it("rewrites a reported observation as unknown when attribution is missing", () => {
    const evidence = parsePilotAiJsonEvidence({ usage: { prompt_tokens: 1, completion_tokens: 2 } }, null);
    expect(evidence.complete).toBe(false);
    expect(evidence.reason).toBe("missing_provider_request_id");
  });

  it("keeps one stable stream id, refuses conflicts and never sums usage frames", () => {
    const stream = createPilotAiStreamEvidence("req-header");
    stream.observe({ id: "cmp-1", choices: [{ delta: {} }] });
    stream.observe({ id: "cmp-1", usage: { prompt_tokens: 12, completion_tokens: 4 } });
    stream.observe({ id: "cmp-1", usage: { prompt_tokens: 12, completion_tokens: 4 } });
    expect(stream.finish(true)).toMatchObject({ providerRequestId: "cmp-1", inputTokens: 12, outputTokens: 4, complete: true });

    const conflict = createPilotAiStreamEvidence(null);
    conflict.observe({ id: "cmp-1" });
    conflict.observe({ id: "cmp-2", usage: { prompt_tokens: 1, completion_tokens: 1 } });
    expect(conflict.finish(true)).toMatchObject({ complete: false, reason: "conflicting_evidence" });

    const usageConflict = createPilotAiStreamEvidence(null);
    usageConflict.observe({ id: "cmp-1", usage: { prompt_tokens: 1, completion_tokens: 1 } });
    usageConflict.observe({ id: "cmp-1", usage: { prompt_tokens: 2, completion_tokens: 1 } });
    expect(usageConflict.finish(true)).toMatchObject({ complete: false, reason: "conflicting_evidence" });
  });

  it("requires a clean terminator before a stream is complete", () => {
    const stream = createPilotAiStreamEvidence(null);
    stream.observe({ id: "cmp-1", usage: { prompt_tokens: 12, completion_tokens: 4 } });
    expect(stream.finish(false)).toMatchObject({ complete: false, reason: "stream_interrupted" });
  });

  it("refuses a usage frame that arrives before later content", () => {
    const stream = createPilotAiStreamEvidence(null);
    stream.observe({ id: "cmp-1", usage: { prompt_tokens: 12, completion_tokens: 4 } });
    stream.observe({ id: "cmp-1", choices: [{ delta: { content: "More text" } }] });
    expect(stream.finish(true)).toMatchObject({ complete: false, reason: "conflicting_evidence" });
  });
});
