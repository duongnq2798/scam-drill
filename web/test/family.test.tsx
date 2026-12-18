import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Family } from "../src/pages/Family";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const TOKEN = "t".repeat(43);
const page = (over: Record<string, unknown> = {}) => ({ parentFirstName: "Lan", status: "active", pauseReason: null, nextDrillThisWeek: false, reports: [], unconfirmed: [], ...over });
const stoppedReport = {
  outcome: "stopped", scenarioId: "vn_police", variant: "easy", scenarioTitle: "Fake police: ID linked to a money laundering case",
  noticed: [], missed: [], conversationTip: "Check gently how Lan feels.", parentNeedsTelling: true,
  tellParent: "Please tell Lan this was a practice call you set up.", at: "2026-12-12T02:00:00.000Z",
};

afterEach(() => vi.unstubAllGlobals());

describe("Family", () => {
  it("while loading, the skeleton says Loading… to screen readers", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(<Family token={TOKEN} />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("names both stop phrases, the Vietnamese one marked as Vietnamese", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, page())));
    render(<Family token={TOKEN} />);
    const lead = await screen.findByText(/can also stop by saying/);
    expect(lead).toHaveTextContent("“stop the drill”");
    expect(within(lead).getByText("dừng tập")).toHaveAttribute("lang", "vi");
    // owner fix: the phrase opts out on practice calls; the page says what is said, never how it sounds
    expect(lead).toHaveTextContent("on any practice call");
    expect(lead).toHaveTextContent("If Lan says they are scared or upset on a practice call");
    expect(lead).not.toHaveTextContent(/sounds?/);
  });

  it("a stopped call whose coach was never heard draws no coach wave", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, page({ reports: [stoppedReport] }))));
    render(<Family token={TOKEN} />);
    const article = await screen.findByRole("article");
    expect(article.querySelector(".callline__seg--coach")).toBeNull();
    expect(article.querySelector(".callline__seg--scam")).not.toBeNull();
  });

  it("R66: paused calls say why in plain words and offer a resume button; resuming shows the calls active again", async () => {
    let resumed = false;
    const fetch = vi.fn(async (path: string) => {
      if (path.endsWith("/resume")) {
        resumed = true;
        return json(200, { status: "active" });
      }
      return json(200, resumed ? page() : page({ status: "paused", pauseReason: "distress" }));
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    expect(await screen.findByRole("heading", { name: "Practice calls are paused" })).toBeInTheDocument();
    expect(screen.getByText(/Lan said they were scared or upset on the last practice call/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume practice calls" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`/api/family/${TOKEN}/resume`, expect.objectContaining({ method: "POST" })));
    expect(await screen.findByRole("heading", { name: "Lan said yes" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Practice calls are on again.");
    expect(screen.queryByRole("button", { name: "Resume practice calls" })).toBeNull();
    // the stop button stays available while paused and after resuming
    expect(screen.getByRole("button", { name: "Stop all practice calls" })).toBeInTheDocument();
  });

  it("owner fix N2: the resume words match the planner, and after resuming the page shows what the server says", async () => {
    let resumed = false;
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/resume")) {
        resumed = true;
        return json(200, { status: "active" });
      }
      expect(init?.method ?? "GET").toBe("GET");
      return json(200, resumed ? page({ status: "active", nextDrillThisWeek: true }) : page({ status: "paused", pauseReason: "failures" }));
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    const section = (await screen.findByRole("heading", { name: "Resume practice calls" })).closest("section")!;
    expect(section).toHaveTextContent(
      "The next practice call comes at least two days after you resume and at least a week after the last one, at a random time inside the times your parent agreed to.",
    );
    expect(section).not.toHaveTextContent(/two to seven days/);
    await user.click(screen.getByRole("button", { name: "Resume practice calls" }));
    expect(await screen.findByRole("heading", { name: "Lan said yes" })).toHaveFocus();
    // the page data came again from GET /api/family/:token, not from the client's guess
    expect(screen.getByText("A practice call will come this week.")).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([p]) => p === `/api/family/${TOKEN}`)).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent("Practice calls are on again.");
  });

  it("owner fix N1: a resume that could not plan a call says so and leaves the button", async () => {
    vi.stubGlobal("fetch", vi.fn(async (path: string) =>
      path.endsWith("/resume") ? json(503, { error: "not_planned", message: "x" }) : json(200, page({ status: "paused", pauseReason: "failures" }))));
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    await user.click(await screen.findByRole("button", { name: "Resume practice calls" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not plan the next practice call, so practice calls are still paused. Try again later.");
    expect(screen.getByRole("button", { name: "Resume practice calls" })).toBeInTheDocument();
  });

  it("R66: each pause reason has its own plain words", async () => {
    for (const [reason, words] of [["budget", /budget for practice calls is spent/], ["failures", /could not place the last practice call/]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => json(200, page({ status: "paused", pauseReason: reason }))));
      const { unmount } = render(<Family token={TOKEN} />);
      expect(await screen.findByText(words)).toBeInTheDocument();
      unmount();
    }
  });

  it("round 2 (R71): a spent budget says no practice call will come, offers no resume, and never says we will try again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, page({ status: "paused", pauseReason: "budget" }))));
    render(<Family token={TOKEN} />);
    const heading = await screen.findByRole("heading", { name: "No more practice calls" });
    const status = heading.closest("section")!;
    expect(status).toHaveTextContent("This service’s budget for practice calls is spent, so no practice call will come to Lan.");
    expect(status).not.toHaveTextContent(/resume|try once more/i);
    expect(screen.queryByRole("button", { name: "Resume practice calls" })).toBeNull();
    expect(screen.queryByText(/Waiting for Lan/)).toBeNull();
    // the stop button stays
    expect(screen.getByRole("button", { name: "Stop all practice calls" })).toBeInTheDocument();
  });

  it("round 2 M5: if reading the page again after a resume fails, the page still shows the calls on", async () => {
    let resumed = false;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("/resume")) {
        resumed = true;
        return json(200, { status: "active" });
      }
      return resumed ? json(500, { error: "x" }) : json(200, page({ status: "paused", pauseReason: "failures" }));
    }));
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    await user.click(await screen.findByRole("button", { name: "Resume practice calls" }));
    const heading = await screen.findByRole("heading", { name: "Lan said yes" });
    expect(heading).toHaveFocus();
    expect(screen.queryByText("We couldn’t load this page")).toBeNull();
    // round 3: without the server's answer the page makes no claim about this week
    const status = heading.closest("section")!;
    expect(status).toHaveTextContent("Practice calls are on again.");
    expect(status).not.toHaveTextContent(/this week/);
    expect(screen.getByRole("status")).toHaveTextContent("Practice calls are on again.");
  });

  it("a refused resume shows the server's reason in plain words", async () => {
    vi.stubGlobal("fetch", vi.fn(async (path: string) =>
      path.endsWith("/resume") ? json(409, { error: "not_paused", message: "x" }) : json(200, page({ status: "paused", pauseReason: "failures" }))));
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    await user.click(await screen.findByRole("button", { name: "Resume practice calls" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Practice calls are not paused, so there is nothing to resume.");
  });

  it("Escape closes the stop confirm and gives focus back to the button", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, page())));
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    await user.click(await screen.findByRole("button", { name: "Stop all practice calls" }));
    expect(screen.getByText("Stop all practice calls for Lan?")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Stop all practice calls for Lan?")).toBeNull();
    expect(screen.getByRole("button", { name: "Stop all practice calls" })).toHaveFocus();
  });

  it("while stopping, the confirm stays focusable (aria-disabled) and a second click sends nothing; then focus goes to the status", async () => {
    let finish: (r: Response) => void = () => {};
    const fetch = vi.fn(async (path: string) => (path.endsWith("/stop") ? new Promise<Response>((r) => (finish = r)) : json(200, page())));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<Family token={TOKEN} />);
    await user.click(await screen.findByRole("button", { name: "Stop all practice calls" }));
    const yes = screen.getByRole("button", { name: "Yes, stop all calls" });
    await user.click(yes);
    const pending = screen.getByRole("button", { name: "Stopping…" });
    expect(pending).not.toBeDisabled();
    expect(pending).toHaveAttribute("aria-disabled", "true");
    await user.click(pending);
    expect(fetch.mock.calls.filter(([p]) => String(p).endsWith("/stop"))).toHaveLength(1);
    finish(json(200, { status: "stopped" }));
    const heading = await screen.findByRole("heading", { name: "Practice calls are stopped." });
    await waitFor(() => expect(heading).toHaveFocus());
  });
});
