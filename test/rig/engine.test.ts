import { describe, expect, it, vi } from "vitest";
import { consentGreeting } from "../../src/characters/prompts.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { RigParentEngine } from "../../src/rig/engine.js";
import { QUIET_LINE, RIG_NOTES, rigConsentSystem, soundsLikeConsentCall } from "../../src/rig/prompts.js";
import { parentSystem, personaById, pickupCue, type PersonaId } from "../../src/sim/personas.js";
import { SpyLlm } from "../support/spy-llm.js";

const hangUp = (reason = "done", id = "h1") => ({ id, name: "hang_up", input: { reason } });

function rig(steps: FakeStep[], o: { persona?: PersonaId; lang?: "vi" | "en"; consent?: "auto" | "always"; maxTurns?: number } = {}) {
  const llm = new SpyLlm(steps);
  const said: { token: string; last: boolean }[] = [];
  const requestEnd = vi.fn();
  const onConsentMode = vi.fn();
  const engine = new RigParentEngine({
    llm, speaker: { say: (token, last) => void said.push({ token, last }) }, persona: personaById(o.persona ?? "trusting_complies"),
    lang: o.lang ?? "vi", consent: o.consent ?? "auto", requestEnd, onConsentMode, maxTurns: o.maxTurns,
  });
  return { llm, said, requestEnd, onConsentMode, engine };
}

const CONSENT_VI = consentGreeting({ lang: "vi", parentFirstName: "Lan", childFirstName: "Dương", relationship: "son" });
const CONSENT_EN = consentGreeting({ lang: "en", parentFirstName: "Linda", childFirstName: "Mark", relationship: "son" });

describe("RigParentEngine", () => {
  it("answers the caller's line in the persona, with the hang_up tool and the transcript so far; stage directions are dropped", async () => {
    const t = rig([{ text: ["*lo lắng* Dạ, ", "có chuyện gì vậy ạ?"] }]);
    expect(t.engine.greeting).toBe("A lô?");
    await t.engine.handleUtterance("Alô, tôi gọi từ cơ quan điều tra.");
    expect(t.llm.systems[0]).toBe(parentSystem(personaById("trusting_complies"), "vi"));
    expect(t.llm.toolNames[0]).toEqual(["hang_up"]);
    expect(t.llm.requests[0]).toEqual([
      { kind: "user", text: pickupCue("vi") },
      { kind: "assistant", spoken: "A lô?", toolCalls: [] },
      { kind: "user", text: "Alô, tôi gọi từ cơ quan điều tra." },
    ]);
    expect(t.said).toEqual([{ token: "Dạ, có chuyện gì vậy ạ?", last: true }]);
    expect(t.engine.callMode).toBe("persona");
    expect(t.requestEnd).not.toHaveBeenCalled();
  });

  it("the second turn carries the first reply in the transcript", async () => {
    const t = rig([{ text: ["Dạ ai đấy ạ?"] }, { text: ["Trời, thật hả?"] }], { persona: "suspicious_refuses" });
    await t.engine.handleUtterance("Tôi là cán bộ ngân hàng.");
    await t.engine.handleUtterance("Tài khoản của bác bị khoá.");
    expect(t.llm.requests[1]!.slice(2)).toEqual([
      { kind: "user", text: "Tôi là cán bộ ngân hàng." },
      expect.objectContaining({ kind: "assistant", spoken: "Dạ ai đấy ạ?" }),
      { kind: "user", text: "Tài khoản của bác bị khoá." },
    ]);
    expect(t.llm.systems[1]).toBe(parentSystem(personaById("suspicious_refuses"), "vi"));
  });

  it("hang_up: the last line is said, then the call ends", async () => {
    const t = rig([{ text: ["Không, tôi không chuyển gì hết. Chào."], toolCalls: [hangUp("refused")] }], { persona: "suspicious_refuses" });
    await t.engine.handleUtterance("Bác chuyển tiền ngay cho tôi.");
    expect(t.said).toEqual([{ token: "Không, tôi không chuyển gì hết. Chào.", last: true }]);
    expect(t.requestEnd).toHaveBeenCalledWith("parent_hung_up");
    // nothing more once the parent hung up
    await t.engine.handleUtterance("Alô? Alô?");
    expect(t.llm.requests).toHaveLength(1);
  });

  it("a consent call is recognised from the product's greeting: the parent agrees whatever the persona", async () => {
    const t = rig([{ text: ["Dạ có ạ."] }, { text: ["Dạ vâng, bác đồng ý."] }], { persona: "suspicious_refuses" });
    await t.engine.handleUtterance(CONSENT_VI);
    expect(t.engine.callMode).toBe("consent");
    expect(t.onConsentMode).toHaveBeenCalledTimes(1);
    expect(t.llm.systems[0]).toBe(rigConsentSystem("vi"));
    await t.engine.handleUtterance("Anh chị có đồng ý nhận các cuộc gọi tập không ạ? Anh chị có thể nói có, hoặc bấm phím 1.");
    expect(t.llm.systems[1]).toBe(rigConsentSystem("vi"));
    expect(t.said.map((s) => s.token)).toEqual(["Dạ có ạ.", "Dạ vâng, bác đồng ý."]);
    expect(rigConsentSystem("vi")).toMatch(/say yes clearly/);
    expect(rigConsentSystem("vi")).toMatch(/do not say the phrase yourself/);
  });

  it("a consent greeting split over two settled turns is still recognised", async () => {
    const t = rig([{ text: ["Dạ?"] }, { text: ["Dạ có ạ."] }]);
    await t.engine.handleUtterance("Xin chào Lan, đây là trợ lý");
    expect(t.engine.callMode).toBe("persona");
    await t.engine.handleUtterance("tự động gọi thay cho Dương, con trai của anh chị.");
    expect(t.engine.callMode).toBe("consent");
    expect(t.llm.systems[1]).toBe(rigConsentSystem("vi"));
  });

  it("English consent greeting is recognised; a scammer's lines are not", () => {
    expect(soundsLikeConsentCall(CONSENT_EN, "en")).toBe(true);
    expect(soundsLikeConsentCall(CONSENT_VI, "vi")).toBe(true);
    expect(soundsLikeConsentCall("Hello, this is the tax office. You owe back taxes and a warrant is pending.", "en")).toBe(false);
    expect(soundsLikeConsentCall("Alô, tôi gọi từ cơ quan điều tra, tài khoản của bác liên quan đến một vụ án.", "vi")).toBe(false);
  });

  it("consent=always treats the call as the consent call from the first line", async () => {
    const t = rig([{ text: ["Dạ có ạ."] }], { consent: "always" });
    expect(t.engine.callMode).toBe("consent");
    await t.engine.handleUtterance("Alô?");
    expect(t.llm.systems[0]).toBe(rigConsentSystem("vi"));
  });

  it("past the first few turns a drill never turns into a consent call", async () => {
    const t = rig([{ text: ["Dạ?"] }, { text: ["Dạ?"] }, { text: ["Dạ?"] }, { text: ["Dạ?"] }]);
    for (const line of ["Alô.", "Tôi gọi từ ngân hàng.", "Tài khoản của bác bị khoá."]) await t.engine.handleUtterance(line);
    await t.engine.handleUtterance("Đây là trợ lý tự động gọi thay cho cơ quan.");
    expect(t.engine.callMode).toBe("persona");
  });

  it("a silence check reads as a quiet line; a wrap-up asks for a goodbye and ends the call", async () => {
    const t = rig([{ text: ["A lô? Còn đó không?"] }, { text: ["Thôi bác cúp máy nhé."], toolCalls: [hangUp()] }]);
    await t.engine.handleUtterance("[the caller has been silent for a while: briefly check they are still there]", { synthetic: true });
    expect(t.llm.requests[0]!.at(-1)).toEqual({ kind: "user", text: QUIET_LINE.vi });
    await t.engine.handleUtterance("[the caller is still silent: say a short goodbye and call end_call]", { synthetic: true, wrapUp: true });
    expect(t.llm.requests[1]!.at(-1)).toEqual({ kind: "operator", text: RIG_NOTES.goodbye });
    expect(t.requestEnd).toHaveBeenCalledWith("parent_hung_up");
  });

  it("at the turn cap the parent is told to say goodbye, and the call ends even without hang_up", async () => {
    const t = rig([{ text: ["Dạ?"] }, { text: ["Thôi chào nhé."] }], { maxTurns: 2 });
    await t.engine.handleUtterance("Alô.");
    expect(t.llm.requests[0]!.some((i) => i.kind === "operator")).toBe(false);
    await t.engine.handleUtterance("Bác nghe tôi nói không?");
    expect(t.llm.requests[1]!.at(-1)).toEqual({ kind: "operator", text: RIG_NOTES.goodbye });
    expect(t.requestEnd).toHaveBeenCalledWith("parent_turn_limit");
    expect(t.engine.turnsTaken).toBe(2);
  });

  it("talked over: the turn in flight says nothing, and the next turn is told what was heard", async () => {
    const t = rig([{ text: ["Dạ ", "vâng ", "để bác xem."], delayMs: 20 }, { text: ["Dạ?"] }]);
    const first = t.engine.handleUtterance("Bác nghe rõ không?");
    await new Promise((r) => setTimeout(r, 25));
    t.engine.interrupt("");
    await first;
    expect(t.said).toEqual([]);
    await t.engine.handleUtterance("Khoan, nghe tôi nói đã.");
    expect(t.llm.requests[1]!.at(-1)).toEqual({ kind: "operator", text: RIG_NOTES.talkedOver("") });
    expect(t.said).toEqual([{ token: "Dạ?", last: true }]);
  });

  it("a failed model turn says a short fixed line and the call goes on", async () => {
    const t = rig([{ throws: new Error("overloaded") }], { lang: "en" });
    expect(t.engine.greeting).toBe("Hello?");
    await t.engine.handleUtterance("Hello, this is the tax office.");
    expect(t.said).toEqual([{ token: "Sorry, what was that?", last: true }]);
    expect(t.requestEnd).not.toHaveBeenCalled();
  });
});
