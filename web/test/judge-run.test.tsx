import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { JudgeRun } from "../src/pages/JudgeRun";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const FAST = { poll: 5, retry: 5, backoff: 5 };
const report = (over: Record<string, unknown> = {}) => ({
  outcome: "caught", scenarioId: "us_bank_fraud", variant: "easy", scenarioTitle: "Fake bank fraud team: confirm your card to stop a charge",
  noticed: [], missed: [], conversationTip: "Ask your parent how the call felt.", parentNeedsTelling: false, tellParent: null, at: "2026-12-14T15:00:00.000Z", ...over,
});
const RULE = "Your bank will never ask you to read out a code or your full card number.";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("JudgeRun", () => {
  it("shows the rule the API returns (the coach's own words), never the family tip", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { phase: "done", outcome: "caught", report: report(), rule: RULE })));
    render(<JudgeRun runId={"r".repeat(22)} timing={FAST} />);
    expect(await screen.findByText(RULE)).toBeInTheDocument();
    expect(screen.queryByText(/your parent/i)).toBeNull();
  });

  it("a drill that ended without its report yet says so and keeps checking, then shows the report", async () => {
    const replies = [
      json(200, { phase: "done", outcome: "passed", rule: RULE }),
      json(200, { phase: "done", outcome: "passed", rule: RULE }),
      json(200, { phase: "done", outcome: "passed", report: report({ outcome: "passed" }), rule: RULE }),
    ];
    const fetch = vi.fn(async () => replies.shift() ?? json(500, {}));
    vi.stubGlobal("fetch", fetch);
    render(<JudgeRun runId={"r".repeat(22)} timing={FAST} />);
    expect(await screen.findByText("The report is not ready yet.")).toBeInTheDocument();
    expect(screen.queryByText(/There is no report/)).toBeNull();
    expect(await screen.findByText("You didn’t give the caller what they asked for.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("stops checking after three more tries and says the report could not be made", async () => {
    const fetch = vi.fn(async () => json(200, { phase: "done", outcome: "stopped", rule: RULE }));
    vi.stubGlobal("fetch", fetch);
    render(<JudgeRun runId={"r".repeat(22)} timing={FAST} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(await screen.findByText("The call has ended, but its report isn’t ready.")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 40));
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("a stopped call whose coach was never heard draws no coach wave", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { phase: "done", outcome: "stopped", report: report({ outcome: "stopped", parentNeedsTelling: true, tellParent: "Please tell your parent." }), rule: RULE })));
    const { container } = render(<JudgeRun runId={"r".repeat(22)} timing={FAST} />);
    await screen.findByText("You stopped the call.");
    expect(container.querySelector(".callline__seg--coach")).toBeNull();
    expect(screen.queryByText(/Please tell/)).toBeNull();
  });

  it("the home page offers the call-in, never a form that rings the judge", async () => {
    window.history.replaceState(null, "", "/");
    const fetch = vi.fn(async () => json(200, { open: true, number: "+15404260445", display: "+1 (540) 426-0445" }));
    vi.stubGlobal("fetch", fetch);
    render(<App />);
    expect(await screen.findByRole("link", { name: "+1 (540) 426-0445" })).toHaveAttribute("href", "tel:+15404260445");
    expect(screen.queryByLabelText("Your phone number")).toBeNull();
    expect(screen.queryByRole("button", { name: "Call me now" })).toBeNull();
    expect(fetch.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual(["/api/call-in"]);
  });
});
