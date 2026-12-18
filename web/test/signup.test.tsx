import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignUp } from "../src/pages/SignUp";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stubFetch(...responses: Response[]) {
  const fn = vi.fn(async () => responses.shift() ?? reply(500, {}));
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function fillVietnam(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Access code"), "e2e-access-code-123");
  const parent = screen.getByRole("group", { name: "Your parent" });
  await user.type(within(parent).getByLabelText("First name (up to 3 words)"), "Nguyễn Thị Lan");
  await user.type(within(parent).getByLabelText("Phone number"), "0912 345 678");
  await user.click(within(parent).getByRole("radio", { name: "Vietnam" }));
  await user.click(within(parent).getByRole("checkbox", { name: /Morning/ }));
  const you = screen.getByRole("group", { name: "You" });
  await user.type(within(you).getByLabelText("First name (up to 3 words)"), "Dương");
  await user.selectOptions(within(you).getByLabelText("You are their"), "son");
}

afterEach(() => vi.unstubAllGlobals());

describe("SignUp", () => {
  it("an empty submit sends nothing, announces the errors and marks each field", async () => {
    const fetch = stubFetch();
    const user = userEvent.setup();
    render(<SignUp />);
    await user.click(screen.getByRole("button", { name: "Sign up" }));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Please fix 7 fields");
    const code = screen.getByLabelText("Access code");
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(code).toHaveFocus();
    const described = code.getAttribute("aria-describedby") ?? "";
    expect(described.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ")).toContain("Enter the access code.");
  });

  it("the time zone is asked only for the United States; the call language is stated from the region, never chosen (R65)", async () => {
    stubFetch();
    const user = userEvent.setup();
    render(<SignUp />);
    const parent = screen.getByRole("group", { name: "Your parent" });
    expect(within(parent).queryByLabelText("Time zone")).toBeNull();
    expect(screen.queryByRole("radio", { name: /English|Vietnamese/ })).toBeNull();
    await user.click(within(parent).getByRole("radio", { name: "United States" }));
    expect(within(parent).getByText("Calls will be in English.")).toBeInTheDocument();
    expect(within(parent).getByLabelText("Time zone")).toHaveValue("");
    await user.click(within(parent).getByRole("radio", { name: "Vietnam" }));
    expect(within(parent).queryByLabelText("Time zone")).toBeNull();
    expect(within(parent).getByText("Calls will be in Vietnamese.")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /English|Vietnamese/ })).toBeNull();
  });

  it("sends the lowercase relationship and Vietnam's time zone, then shows the private link to bookmark", async () => {
    const url = "http://127.0.0.1:4317/family/" + "a".repeat(43);
    const fetch = stubFetch(reply(201, { familyUrl: url }));
    const user = userEvent.setup();
    render(<SignUp />);
    await fillVietnam(user);
    await user.click(screen.getByRole("button", { name: "Sign up" }));
    const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/enroll");
    expect(JSON.parse(String(init.body))).toMatchObject({ relationship: "son", tz: "Asia/Ho_Chi_Minh", lang: "vi", region: "VN" });
    expect(await screen.findByRole("heading", { name: "Your private family page" })).toHaveFocus();
    expect(screen.getByRole("link", { name: url })).toHaveAttribute("href", url);
    expect(screen.getByText("Bookmark this page")).toBeInTheDocument();
  });

  it("while sending, the button stays focusable (aria-disabled) and a second click sends nothing", async () => {
    let finish: (r: Response) => void = () => {};
    const fetch = vi.fn(() => new Promise<Response>((r) => (finish = r)));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<SignUp />);
    await fillVietnam(user);
    await user.click(screen.getByRole("button", { name: "Sign up" }));
    const pending = screen.getByRole("button", { name: "Signing up…" });
    expect(pending).not.toBeDisabled();
    expect(pending).toHaveAttribute("aria-disabled", "true");
    await user.click(pending);
    expect(fetch).toHaveBeenCalledTimes(1);
    finish(reply(201, { familyUrl: "http://127.0.0.1:4317/family/" + "a".repeat(43) }));
    expect(await screen.findByRole("heading", { name: "Your private family page" })).toBeInTheDocument();
  });

  it("shows the server's field errors on their fields", async () => {
    stubFetch(reply(400, { error: "invalid", message: "Some fields are missing or not valid.", fields: ["parentPhone", "relationship"] }));
    const user = userEvent.setup();
    render(<SignUp />);
    await fillVietnam(user);
    await user.click(screen.getByRole("button", { name: "Sign up" }));
    const parent = screen.getByRole("group", { name: "Your parent" });
    expect(await within(parent).findByLabelText("Phone number")).toHaveAttribute("aria-invalid", "true");
    expect(within(screen.getByRole("group", { name: "You" })).getByLabelText("You are their")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Please fix 2 fields");
  });

  it.each([
    [403, { error: "bad_code", message: "That access code isn't right." }, "That access code isn’t right."],
    [409, { error: "already_enrolled", message: "This number is already signed up." }, "This number is already signed up. Use the private link you got when you signed it up."],
    [429, { error: "ip_limit", message: "x" }, "You have signed up several numbers today. Come back after midnight UTC."],
    [429, { error: "daily_limit", message: "x" }, "Today’s sign-ups are full. Come back after midnight UTC."],
    [429, { error: "code_tries", message: "x" }, "Too many wrong access codes today. Come back after midnight UTC."],
    [413, { error: "too_large" }, "That was more than this form can send. Shorten the fields and try again."],
    [400, { error: "country", message: "This number must be in: VN." }, "This number must be in: VN."],
    [409, { error: "recently_declined", message: "x" }, "This number said no to practice calls recently. Talk with them first; you can sign them up again 30 days after they said no."],
    [503, { error: "closed", message: "x", reason: "budget" }, "Practice calls are closed: this service has spent its budget for calls, so it can’t take new sign-ups."],
    [503, { error: "closed", message: "x" }, "Sign-up is closed right now."],
  ])("a %i %j is shown in plain words", async (status, body, words) => {
    stubFetch(reply(status, body));
    const user = userEvent.setup();
    render(<SignUp />);
    await fillVietnam(user);
    await user.click(screen.getByRole("button", { name: "Sign up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByRole("heading", { name: "Your private family page" })).toBeNull();
  });
});
