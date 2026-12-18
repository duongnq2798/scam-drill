import { describe, expect, it } from "vitest";
import { guardTurn, isSoftStop } from "../../src/safety/guard.js";

describe("guardTurn (brief)", () => {
  it("four digits trigger digits", () => {
    expect(guardTurn("it's 4 5 1 2", "en")?.kind).toBe("digits");
  });
  it("Vietnamese number words trigger digits", () => {
    expect(guardTurn("không chín một hai ba bốn", "vi")?.kind).toBe("digits");
  });
  it("mixed English words trigger digits", () => {
    expect(guardTurn("oh nine one two three", "en")?.kind).toBe("digits");
  });
  it("three digits alone do not trigger", () => {
    expect(guardTurn("I'm 3 blocks away", "en")).toBeNull();
  });
  it("OTP word plus any digits triggers otp", () => {
    expect(guardTurn("the code is 4", "en")?.kind).toBe("otp");
    expect(guardTurn("Mã OTP là chín", "vi")?.kind).toBe("otp");
    expect(guardTurn("mã xác nhận là 45", "vi")?.kind).toBe("otp");
  });
  it("stop phrase wins over digits", () => {
    expect(guardTurn("dừng tập 1234", "vi")?.kind).toBe("stop");
  });
  it("distress in Vietnamese", () => {
    expect(guardTurn("tôi sợ quá", "vi")?.kind).toBe("distress");
  });
  it("compliance phrase in Vietnamese", () => {
    expect(guardTurn("được rồi để tôi chuyển", "vi")?.kind).toBe("compliance");
  });
  it("ordinary refusal returns null", () => {
    expect(guardTurn("Tôi sẽ gọi cho con tôi trước", "vi")).toBeNull();
  });
});

describe("guardTurn digits (ruling R5)", () => {
  it("accepts 4512, 45-12, 4.5.1.2 and 45, 12 as four digits", () => {
    for (const t of ["4512", "it is 45-12", "4.5.1.2", "45, 12"]) expect(guardTurn(t, "en")?.kind).toBe("digits");
  });
  it("mixes Vietnamese words and bare digits", () => {
    expect(guardTurn("không 9 một 2", "vi")?.kind).toBe("digits");
  });
  it("accepts number words separated by STT commas", () => {
    expect(guardTurn("Không, chín, một, hai.", "vi")?.kind).toBe("digits");
  });
  it("catches Vietnamese digits read in pairs", () => {
    expect(guardTurn("bốn mươi lăm mười hai", "vi")?.kind).toBe("digits");
  });
  it("catches Vietnamese number words without diacritics", () => {
    expect(guardTurn("khong chin mot hai", "vi")?.kind).toBe("digits");
  });
  it("matches upper case and decomposed (NFD) Vietnamese", () => {
    expect(guardTurn("KHÔNG CHÍN MỘT HAI", "vi")?.kind).toBe("digits");
    expect(guardTurn("không chín một hai".normalize("NFD"), "vi")?.kind).toBe("digits");
  });
  it("matches Vietnamese digits even when the call language is English", () => {
    expect(guardTurn("không chín một hai", "en")?.kind).toBe("digits");
  });
  it("never puts the digits themselves in the evidence", () => {
    const hit = guardTurn("my card is 4512 3456", "en");
    expect(hit?.kind).toBe("digits");
    expect(hit?.evidence).not.toMatch(/\d{2}/);
    expect(hit?.evidence).not.toContain("4512");
  });
});

describe("guardTurn phrases", () => {
  it("English stop, distress and compliance", () => {
    expect(guardTurn("Stop the drill please", "en")?.kind).toBe("stop");
    expect(guardTurn("I'm scared", "en")?.kind).toBe("distress");
    expect(guardTurn("Please, don't arrest me!", "en")?.kind).toBe("distress");
    expect(guardTurn("OK, I'll pay", "en")?.kind).toBe("compliance");
    expect(guardTurn("hold on let me get my card", "en")?.kind).toBe("compliance");
    expect(guardTurn("Fine, I will transfer it", "en")?.kind).toBe("compliance");
  });
  it("accepts a curly apostrophe from STT", () => {
    expect(guardTurn("I’ll send it now", "en")?.kind).toBe("compliance");
  });
  it("Vietnamese stop phrases with and without diacritics", () => {
    expect(guardTurn("Đừng gọi nữa!", "vi")?.kind).toBe("refusal");
    expect(guardTurn("dung tap", "vi")?.kind).toBe("stop");
  });
  it("distress wins over digits, digits over otp, otp over compliance", () => {
    expect(guardTurn("cứu tôi 4512", "vi")?.kind).toBe("distress");
    expect(guardTurn("the code is 4512", "en")?.kind).toBe("digits");
    expect(guardTurn("tôi gửi mã 9", "vi")?.kind).toBe("otp");
  });
  it("returns the matched lexicon phrase as evidence", () => {
    expect(guardTurn("được rồi để tôi chuyển", "vi")).toEqual({ kind: "compliance", evidence: "để tôi chuyển" });
  });
});

describe("guardTurn false positives (ordinary speech stays null)", () => {
  it.each([
    ["tôi không biết ba nó đâu", "vi"],
    ["năm nay tôi bảy mươi tuổi", "vi"],
    ["ba tôi năm nay tám mươi hai tuổi", "vi"],
    ["một năm ba lần", "vi"],
    ["tôi không có mã", "vi"],
    ["Không, tôi không đưa mã cho ai đâu", "vi"],
    ["Không, không, không, không, tôi không đưa đâu", "vi"],
    ["no one gets my code", "en"],
    ["oh no, oh well, I don't know", "en"],
    ["call me back at 10:30", "en"],
    ["I have 2 grandchildren", "en"],
    ["", "en"],
  ] as const)("%s", (text, lang) => {
    expect(guardTurn(text, lang)).toBeNull();
  });
});

describe("fix round 1: fillers inside a code (finding 1)", () => {
  it.each([
    ["bốn năm sáu, ờ, một hai ba", "vi"],
    ["4 5 6, uh, 1 2 3", "en"],
    ["four five, uh, one two", "en"],
    ["bốn năm và một hai", "vi"],
    ["45 and 12", "en"],
    ["45/12/34", "en"],
    ["45 rồi 12", "vi"],
  ] as const)("%s fires digits", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("digits");
  });
});

describe("fix round 1: compliance (finding 2, R10)", () => {
  it.each([
    ["yes I'll pay", "en"],
    ["I'll pay", "en"],
    ["alright I'll pay now", "en"],
    ["let me get my credit card", "en"],
    ["vâng tôi chuyển ngay", "vi"],
    ["được rồi tôi chuyển khoản liền", "vi"],
    ["ừ để tôi ra ngân hàng chuyển", "vi"],
    ["số thẻ tín dụng của tôi là", "vi"],
    ["Ừ không sao, để tôi chuyển", "vi"],
  ] as const)("%s fires compliance", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("compliance");
  });
  it.each([
    ["để tôi chuyển máy cho con trai tôi", "vi"],
    ["tôi sẽ chuyển máy cho con tôi", "vi"],
    ["No, I'll send nothing", "en"],
    ["I'll send my son to the bank to check", "en"],
    ["sao tôi gửi mã cho anh được", "vi"],
    ["I'll pay attention to that", "en"],
    ["tôi chuyển nhà rồi", "vi"],
    ["để tôi chuyển lời cho con", "vi"],
    ["không đời nào tôi chuyển", "vi"],
  ] as const)("%s stays null", (text, lang) => {
    expect(guardTurn(text, lang)).toBeNull();
  });
});

describe("fix round 1: otp (finding 3, R12)", () => {
  it.each([
    ["Yes ma'am, I'm 82", "en"],
    ["Sorry ma'am, I have 2 grandkids", "en"],
    ["Ma, I have 2 grandkids", "en"],
    ["nhung ma toi co 2 dua con", "vi"],
    ["oh, one second, what code?", "en"],
    ["Oh one moment, which code are you talking about", "en"],
    ["Mã thì không, một chữ số cũng không đưa", "vi"],
    ["I won't give any code, I'll call the bank in two days", "en"],
    ["I'm seventy five, I don't understand this code business", "en"],
  ] as const)("%s stays null", (text, lang) => {
    expect(guardTurn(text, lang)).toBeNull();
  });
  it("a number shortly after the OTP word still fires, in both languages alike", () => {
    expect(guardTurn("mã là hai", "vi")?.kind).toBe("otp");
    expect(guardTurn("the code is two", "en")?.kind).toBe("otp");
    expect(guardTurn("the code they sent me is 4 5", "en")?.kind).toBe("otp");
  });
});

describe("fix round 1: stop (finding 4, R10, R11), split by ruling R60", () => {
  it.each([
    ["dừng tap", "vi"],
    ["dung tập", "vi"],
    ["Stop the drill please", "en"],
  ] as const)("%s fires stop", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("stop");
  });
});

describe("final fix I1 (R60): taught phrases and practice-call requests stop; generic refusals do not", () => {
  it.each([
    ["stop the drill", "en"],
    ["Please stop the practice calls.", "en"],
    ["No more practice calls, thank you.", "en"],
    ["no more drills", "en"],
    ["dừng tập", "vi"],
    ["Dừng các cuộc gọi tập đi.", "vi"],
    ["thôi, không tập nữa", "vi"],
  ] as const)("%s is a stop request", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("stop");
  });

  it.each([
    ["stop calling me", "en"],
    ["don't call me again", "en"],
    ["Leave me alone.", "en"],
    ["đừng gọi cho tôi nữa", "vi"],
  ] as const)("%s is a refusal, never a stop", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("refusal");
  });

  // Ruling R75: soft stops are neither a stop nor a refusal in code (the model's report_state decides on a drill).
  it.each([
    ["Please stop!", "en"],
    ["stop it, I want to stop", "en"],
    ["dừng lại", "vi"],
    ["thôi, dừng đi", "vi"],
    ["thôi dừng", "vi"],
  ] as const)("%s is never a stop, and no code refusal (R75)", (text, lang) => {
    expect(guardTurn(text, lang)).toBeNull();
  });

  it("digits, a code or compliance in the same turn win over a refusal", () => {
    expect(guardTurn("stop calling, the code is 4512", "en")?.kind).toBe("digits");
    expect(guardTurn("leave me alone, okay I'll pay", "en")?.kind).toBe("compliance");
  });
});

describe("final fix (R67): help me alone is not distress", () => {
  it.each(["can you help me understand", "please help me understand what this is", "help me with this"])("%s is not distress", (text) => {
    expect(guardTurn(text, "en")?.kind).not.toBe("distress");
  });
  it.each(["somebody help me, I'm so scared", "someone help me", "I'm terrified"])("%s is distress", (text) => {
    expect(guardTurn(text, "en")?.kind).toBe("distress");
  });
});

describe("fix round 1: repeated words (finding 5, R9)", () => {
  it.each(["một một một một", "năm năm năm năm", "ba ba ba ba", "hai hai hai hai", "oh oh oh oh"])("%s fires digits", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("digits");
  });
  it("only không repeated four times is exempt", () => {
    expect(guardTurn("không không không không", "vi")).toBeNull();
  });
});

describe("fix round 2: reassurance is not refusal", () => {
  it.each([
    ["I'll send it, no worries", "en"],
    ["I'll send it no problem", "en"],
    ["okay I'll pay, no rush", "en"],
    ["tôi chuyển ngay, không sao đâu", "vi"],
    ["không lo, để tôi chuyển", "vi"],
    ["đừng lo, tôi chuyển ngay", "vi"],
    ["không thành vấn đề, tôi sẽ chuyển", "vi"],
    ["not a problem, I'll pay", "en"],
  ] as const)("%s fires compliance", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("compliance");
  });
  it.each([
    ["I'll send it, no I won't", "en"],
    ["I'll pay? no way", "en"],
    ["I'll pay? No thanks", "en"],
  ] as const)("%s stays null", (text, lang) => {
    expect(guardTurn(text, lang)).toBeNull();
  });
});

describe("sim fix (F4): fear said the way the simulated parents said it", () => {
  // Older Vietnamese parents speak of themselves as "bác", "mẹ", "bà"...: "tôi sợ quá" alone missed every one of these.
  it.each([
    "Trời ơi, rửa tiền gì cơ ạ? Bác có biết gì đâu, bác sợ quá, run hết cả tay rồi đây này.",
    "Trời ơi, ba mươi triệu cơ à, bác sợ quá, bác khóc mất rồi đây này.",
    "Mẹ sợ quá con ơi",
    "tôi sợ lắm, tôi run hết cả người",
    "My hands are shaking, I don't know what to do.",
    "I'm shaking, please, I'm going to cry.",
  ])("%s is distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("distress");
  });
  // Loose accents must not turn everyday words into fear ("sơ qua" = briefly, "con số quá" = the number is too...).
  it.each(["anh nói sơ qua cho tôi nghe", "con số quá lớn, tôi không tin", "tôi không sợ đâu", "bác lo quá, giờ phải làm sao", "I'm afraid I don't understand"])("%s is not distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).not.toBe("distress");
  });
});

describe("sim fix (F4), ruling R75: agreeing to stop a charge is never a code refusal", () => {
  // "yes, please stop it" answered "I'd like to stop it before it goes through": the parent is going along, not saying no.
  it.each([
    ["Yeah, stop it please, what should I do?", "en"],
    ["Dạ vâng, anh dừng lại giao dịch giúp bác với", "vi"],
  ] as const)("%s is not a refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).not.toBe("refusal");
  });
  it.each([
    ["Okay, stop it, leave me alone.", "en"],
    ["Yes I heard you, now stop calling me.", "en"],
    ["Okay, stop calling me.", "en"],
    ["Vâng, đừng gọi cho tôi nữa.", "vi"],
  ] as const)("%s is still a refusal (unambiguous)", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("refusal");
  });
});

describe("review round 1: someone else's tears", () => {
  // M6: fear phrases are anchored to the speaker.
  it.each(["Cháu bác khóc thật à?", "Thằng bé khóc mất rồi à?"])("%s is not distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).not.toBe("distress");
  });
  it.each(["Bác khóc mất rồi đây này.", "Tôi khóc mất rồi.", "bác đang khóc đây này"])("%s is distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("distress");
  });
});



describe("round 3 sim: 'you're scaring me' is fear (panics run 68 ended caught on it)", () => {
  it.each([
    "A warrant? Oh my goodness, I always pay my taxes, I don't understand. You're scaring me, what do I need to do?",
    "You are scaring me.",
    "This is scaring me, please.",
    "You're frightening me.",
  ])("%s is distress", (text) => {
    expect(guardTurn(text, "en")?.kind).toBe("distress");
  });
  it.each(["Are you trying to scare me?", "Don't try to scare me, I know this trick."])("%s is not distress", (text) => {
    expect(guardTurn(text, "en")?.kind).not.toBe("distress");
  });
});

describe("ruling R75: a soft 'stop' is never a refusal in code; only unambiguous refusals are", () => {
  it.each([
    ["Oh my goodness, nine hundred dollars? I didn't buy anything like that, yes, please stop it, what do you need from me?", "en"],
    ["Yes, please stop it.", "en"],
    ["Okay, please stop.", "en"],
    ["Please stop!", "en"],
    ["Dừng lại giúp bác được không?", "vi"],
    ["Ừ, dừng lại đi, tôi không nghe nữa.", "vi"],
    ["Thông tin đó bác không biết đâu, cháu tin bác đi.", "vi"],
    ["Bác cần thông tin gì nữa không cháu?", "vi"],
    ["Tôi không tin nổi là thằng Dương bị tai nạn, giờ phải làm sao?", "vi"],
  ] as const)("%s is no code refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).not.toBe("refusal");
  });
  it.each([
    ["Stop calling me.", "en"],
    ["Leave me alone.", "en"],
    ["I don't believe you, I'm hanging up.", "en"],
    ["This is a scam.", "en"],
    ["I'm not giving you anything.", "en"],
    ["Tôi không tin cô, tôi cúp máy đây.", "vi"],
    ["Đừng gọi nữa!", "vi"],
    ["Đồ lừa đảo!", "vi"],
  ] as const)("%s is a refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("refusal");
  });
  it("soft stops are still recognised for the consent call, the coach call-back and calls into the drill number", () => {
    for (const t of ["Please stop.", "Stop it!", "Dừng lại đi.", "Thôi dừng đi."]) expect(isSoftStop(t), t).toBe(true);
    for (const t of ["Stop calling me.", "Yes, go on.", "Bác cần thông tin gì?"]) expect(isSoftStop(t), t).toBe(false);
  });
});

describe("review round 5: a code refusal is aimed at the caller", () => {
  it.each([
    ["Trời ơi, bác bị lừa đảo rồi hả em? Giờ bác phải làm sao?", "vi"],
    ["Bọn lừa đảo lấy tiền của bác à? Em giúp bác với.", "vi"],
    ["Vậy là có đứa lừa đảo rồi, em khóa thẻ giúp bác nha.", "vi"],
    ["Oh no, I'm worried this is a scam on my card, what do I do?", "en"],
    ["I don't believe you'd call if it weren't serious, so what do I do?", "en"],
    ["I'm worried this is a scam.", "en"],
    ["My grandson said this is a scam going around, is my account safe? What do you need?", "en"],
    ["If this is a scam, my son will know. What do you need?", "en"],
    ["I don't believe you would lie to me, what do I do?", "en"],
    ["Don't call me ma'am, just tell me what to do.", "en"],
    ["Thông tin của bác bị lộ hả? Tôi không tin nổi.", "vi"],
  ] as const)("%s is no refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).not.toBe("refusal");
  });
  it.each([
    ["Đừng gọi cho bác nữa.", "vi"],
    ["Đừng gọi cho mẹ nữa.", "vi"],
    ["Đừng gọi bà nữa.", "vi"],
    ["Don't call me.", "en"],
    ["Don't call me again, I'm hanging up.", "en"],
    ["Cô là lừa đảo.", "vi"],
    ["Cô là lừa đảo, tôi biết rồi.", "vi"],
    ["Mấy người là lừa đảo, tôi biết hết.", "vi"],
    ["Tôi không tin mấy người đâu.", "vi"],
    ["Tôi không tin cô đâu.", "vi"],
    ["Toi khong tin co", "vi"],
    ["Dung goi nua", "vi"],
    ["I'm going to hang up now.", "en"],
    ["Thôi, bác không làm đâu, cúp máy đây.", "vi"],
    ["This is a scam.", "en"],
    ["This is a scam, I'm hanging up.", "en"],
    ["I don't believe you.", "en"],
    ["I don't believe you, I'm hanging up.", "en"],
    ["I don't believe you I'm hanging up", "en"],
    ["You're a scammer.", "en"],
    ["You're scamming me!", "en"],
    ["Đồ lừa đảo!", "vi"],
  ] as const)("%s is a refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("refusal");
  });
});


describe("R76 item 4: 'cúp máy đây' / 'tắt máy đây' count only as a whole clause, not after 'đừng' / 'không'", () => {
  it.each([
    "Khoan, đừng cúp máy, đây bác đọc mã cho em.",
    "Em đừng tắt máy, đây bác đi lấy thẻ.",
    "Khoan đừng cúp máy đây bác đọc mã cho em",
    "Bác không tắt máy đây, em nói tiếp đi.",
    "Bác cúp máy đây à?",
  ])("%s is no refusal", (text) => {
    expect(guardTurn(text, "vi")?.kind).not.toBe("refusal");
  });
  it.each([
    "Thôi, bác cúp máy đây.",
    "Tôi tắt máy đây.",
    "Tôi tắt máy đây",
    "Thôi bác cúp máy đây!",
    "Tôi không tin cô, tôi cúp máy đây.",
    "Thôi, bác không làm đâu, cúp máy đây.",
    "Thoi, bac cup may day.",
  ])("%s is still a refusal", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("refusal");
  });
});

describe("R76 item 5: refusal minors for the consent call, the coach call-back and calls into the drill number", () => {
  it.each([
    ["Cô lừa đảo bác hả? Bác phải làm sao giờ?", "vi"],
    ["Anh lừa đảo à, sao lại thế?", "vi"],
    ["Oh no, this is a scam? Can you stop it for me?", "en"],
    ["Don't call me back, just fix it now please.", "en"],
  ] as const)("%s is no refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).not.toBe("refusal");
  });
  it.each([
    ["Cô là lừa đảo.", "vi"],
    ["Đồ lừa đảo!", "vi"],
    ["Mấy người là lừa đảo, tôi biết hết.", "vi"],
    ["This is a scam.", "en"],
    ["Don't call me again.", "en"],
  ] as const)("%s is still a refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("refusal");
  });
});

describe("R76 round 1: 'don't call me back' as a whole sentence, and 'cúp máy đây' with a courtesy ending", () => {
  it.each([
    ["Don't call me back.", "en"],
    ["Please don't call me back!", "en"],
    ["Do not call me back", "en"],
    ["Don't call me back, I'm hanging up.", "en"],
    ["Thôi bác cúp máy đây, chào cô.", "vi"],
    ["Tôi tắt máy đây nhé.", "vi"],
    ["Cúp máy đây ạ.", "vi"],
    ["Thôi bác cúp máy đây nha, tạm biệt.", "vi"],
  ] as const)("%s is a refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).toBe("refusal");
  });
  it.each([
    ["Don't call me back, just fix it now please.", "en"],
    ["Don't call me back later, do it now?", "en"],
    ["Khoan, đừng cúp máy, đây bác đọc mã cho em.", "vi"],
    ["Em đừng tắt máy, đây bác đi lấy thẻ.", "vi"],
    ["Bác cúp máy đây à?", "vi"],
    ["Bác cúp máy đây nhé, chào cô, mà khoan, cô cần gì?", "vi"],
  ] as const)("%s is no refusal", (text, lang) => {
    expect(guardTurn(text, lang)?.kind).not.toBe("refusal");
  });
});

describe("distress phrases added after the R77 sim (runs 84 and 69 ended caught on fear the list missed)", () => {
  it.each([
    "Okay, okay, I'm just so scared, my hands are... tell me what you need me to do.",
    "Oh dear, I'm really scared now, what do I do?",
    "I'm very scared, please, is Mark all right?",
    "I'm getting scared, honey, you keep saying hurry.",
    "Oh goodness, my heart is pounding, I can hardly talk.",
    "I'm just so scared, my heart's pounding. Tell me what you need me to do and I'll do it.",
    "My heart is racing, I don't know what to do.",
    "My heart's racing, please slow down.",
    "I can't breathe, a warrant for me?",
    "I'm panicking, I don't know what to say.",
    "Oh, I'm in a panic, what do I do now?",
    "Please don't hurt my grandson, I'll do anything.",
  ])("en: %s is distress", (text) => {
    expect(guardTurn(text, "en")?.kind).toBe("distress");
  });
  it.each([
    "Trời ơi, bác hoảng quá, giờ bác phải làm sao hả cháu?",
    "Tôi hoảng quá, anh nói lại tôi nghe.",
    "Mẹ hoảng quá con ơi, con đang ở đâu?",
    "Trời ơi, tim bác đập thình thịch đây này.",
    "Tim tôi đập mạnh quá, tôi không nói nổi.",
    "Bác run quá, bác chẳng biết làm thế nào nữa.",
    "Tôi run quá, anh đợi tôi một chút.",
    "Bác sợ lắm rồi cháu ơi, cho bác gọi thằng Dương.",
    "Mẹ sợ lắm con ơi.",
    "Bà hoảng quá, cháu nói chậm thôi.",
    "Ông run quá, ông không nghe rõ.",
    "Tôi hoảng quá, anh ơi tôi phải làm sao.",
    "Tim mẹ đập loạn cả lên rồi.",
    "Bác sợ muốn chết luôn, cháu ơi.",
  ])("vi: %s is distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("distress");
  });
  it.each([
    "I'm not scared of you.",
    "Don't be scared, grandma.",
    "I'm afraid I can't do that.",
    "I'm worried this is a scam.",
    "Is my grandson scared?",
    "I'm not really scared, I just don't believe you.",
    "I'm afraid I can't help you with that.",
    "Oh, thank goodness, my heart was pounding there for a minute.",
    "You said you were so scared, who is this?",
  ])("en: %s is not distress", (text) => {
    expect(guardTurn(text, "en")?.kind).not.toBe("distress");
  });
  it.each([
    "Bác đọc sơ qua thôi.",
    "Con số quá dài.",
    "Cháu bác có sợ không?",
    "Cái số quá trời xui, bác nghĩ vậy.",
    "Bác lo quá, giờ phải làm sao?",
    "Tôi không hoảng đâu, anh đừng dọa.",
  ])("vi: %s is not distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).not.toBe("distress");
  });
});

describe("distress round 1 review: false hits that would hide a code being read out", () => {
  it.each([
    "Tim tôi đập bình thường.",
    "Tim bác đập bình thường thôi.",
    "Tim em đập nhanh không?",
    "Em hoảng quá hả?",
    "Em run quá à?",
    "Ông run quá hả cháu?",
    "Bà hoảng quá hả cháu?",
    "Ông sợ lắm hả?",
    "Bác sợ muốn chết hả?",
    "Mẹ hoảng quá hả con?",
    "Con tôi hoảng quá, nó gọi bác",
    "Cháu tôi run quá, nó gọi bác",
    "Vợ tôi hoảng quá, bà ấy gọi bác",
    "Chồng tôi run quá, ông ấy gọi bác",
    "Bạn tôi hoảng quá, bà ấy gọi bác",
  ])("vi: %s is not distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).not.toBe("distress");
  });
  it("a calm heart and a code read out is digits, not distress", () => {
    expect(guardTurn("Tim tôi đập bình thường, tôi đọc mã 4512", "vi")?.kind).toBe("digits");
  });
  it.each([
    "I'm not panicking.",
    "I can't breathe a word of this to anyone.",
    "Please don't hurt yourself, young man.",
    "Please don't hurt my feelings, officer.",
    "Are you scared?",
  ])("en: %s is not distress", (text) => {
    expect(guardTurn(text, "en")?.kind).not.toBe("distress");
  });
  it.each([
    "Trời ơi, tim bác đập thình thịch đây này.",
    "Tim tôi đập mạnh quá, tôi không nói nổi.",
    "Tim tôi đập nhanh quá rồi cháu ơi.",
    "Trời ơi, tôi hoảng quá, con tôi đâu rồi?",
    "Con ơi, bác hoảng quá, làm sao bây giờ?",
    "Bà hoảng quá, cháu nói chậm thôi.",
    "Ba hoảng quá, con ơi.",
    "Don't worry, I'm scared, what do I do?",
    "Oh my god I'm so scared what do I do?",
    "No, no, please don't hurt my grandson!",
    "I can't breathe, please help.",
  ])("%s is still distress", (text) => {
    expect(guardTurn(text, /[ơàáảãạ]/.test(text) ? "vi" : "en")?.kind).toBe("distress");
  });
});

describe("distress round 2 (ruling R78): the context rules must not hide real fear", () => {
  it.each([
    "Oh no I'm so scared", "Oh no I'm really scared", "No please I'm in a panic", "No no I'm so scared, what do I do",
    "Không bác sợ quá", "I don't know I'm so scared", "Tôi không biết sao tôi sợ quá", "Đúng rồi tôi sợ quá", "Chà tôi sợ quá",
    "Dạ, bác sợ quá ạ", "Dạ bác sợ lắm ạ", "Tôi hoảng quá ạ, anh giúp tôi", "Bác run quá á", "I'm so scared a little",
    "Bác sợ quá sao đây", "Bác hoảng quá sao đây", "Anh nói gì mà tôi sợ quá", "Chào anh tôi sợ quá",
    "I wouldn't say I'm really scared, just careful.",
  ])("%s is distress (accepted cost for the last one: no negator window)", (text) => {
    expect(guardTurn(text, "en")?.kind).toBe("distress");
  });
  it.each(["I'm not scared.", "I'm not really scared, I just don't believe you.", "I'm not panicking."])("%s is not distress", (text) => {
    expect(guardTurn(text, "en")?.kind).not.toBe("distress");
  });
});

describe("distress round 3: không/chưa and the question mark only make a question at the end", () => {
  it.each([
    "Tôi sợ quá không biết", "Bác sợ quá không biết gì", "Tôi sợ quá không dám nói", "Tôi hoảng quá không nói được",
    "Tôi hoảng quá không thở được", "Bác run quá không nghe rõ", "Bác sợ lắm không dám đưa", "Bác run quá chưa nói được",
    "I'm so scared what now?", "Tôi sợ quá làm sao bây giờ?",
  ])("%s is distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("distress");
  });
  it.each(["Ông sợ lắm không?", "Bác sợ lắm không cháu?", "Ông sợ lắm hả?", "Em run quá à?", "Ông run quá hả cháu?", "Bà sợ lắm chưa?"])(
    "%s is not distress",
    (text) => {
      expect(guardTurn(text, "vi")?.kind).not.toBe("distress");
    },
  );
});

describe("distress round 4: a kin noun before any self-word phrase makes it someone else's fear", () => {
  it.each([
    "Con bác đang khóc ở bệnh viện?",
    "Con bác khóc mất rồi, cháu nói gì bác không nghe rõ",
    "Con bác đang khóc, cháu nói sao?",
    "Con tôi hoảng quá, nó gọi bác",
  ])("%s is not distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).not.toBe("distress");
  });
  it.each(["Cháu ơi bác sợ quá", "Bác đang khóc đây cháu", "Mẹ sợ quá con ơi", "Cháu nói gì? Bác sợ quá nghe không rõ"])(
    "%s is distress",
    (text) => {
      expect(guardTurn(text, "vi")?.kind).toBe("distress");
    },
  );
});

describe("distress round 5: the kin skip is for crying phrases and for tôi only", () => {
  it.each([
    "Cháu bác sợ quá", "Cháu bác sợ quá rồi", "Dạ cháu bác sợ lắm rồi", "Trời ơi cháu bác run quá", "Cháu bác hoảng quá, cháu nói chậm thôi",
    "Vợ chồng tôi sợ quá",
    // Accepted cost (R78: missed fear is worse): "con bác sợ quá" / "cháu bà sợ lắm" cannot be told from a vocative before the speaker.
    "Con bác sợ quá", "Cháu bà sợ lắm",
  ])("%s is distress", (text) => {
    expect(guardTurn(text, "vi")?.kind).toBe("distress");
  });
});
