import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallIn } from "../src/components/CallIn";

afterEach(() => vi.unstubAllGlobals());

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("CallIn", () => {
  it("shows the product number from the server as a tel: link, and what to press", async () => {
    const fetch = vi.fn(async () => json(200, { open: true, number: "+15404260445", display: "+1 (540) 426-0445" }));
    vi.stubGlobal("fetch", fetch);
    render(<CallIn />);
    const link = await screen.findByRole("link", { name: "+1 (540) 426-0445" });
    expect(link).toHaveAttribute("href", "tel:+15404260445");
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe("/api/call-in");
    expect(screen.getByText("Have the access code ready.")).toBeInTheDocument();
    expect(screen.getByText(/Type the access code, then press #/)).toBeInTheDocument();
    expect(screen.getByText(/1 fake tax office, 2 fake bank fraud team, 3 grandchild in jail, or 0 for a surprise/)).toBeInTheDocument();
    expect(screen.getByText(/Say “stop the drill” at any time/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says so when the practice line is closed, and when the number cannot be loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { open: false, number: null, display: null })));
    const { unmount } = render(<CallIn />);
    expect(await screen.findByText("The practice line is closed right now.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    unmount();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(<CallIn />);
    expect(await screen.findByText(/We couldn’t load the number/)).toBeInTheDocument();
  });
});
