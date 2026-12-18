import { describe, expect, it } from "vitest";
import { scenarios, type Scenario } from "../../src/scenarios/catalog.js";
import { DENY_TERMS, findDenied, findUnsafe } from "../../src/scenarios/deny-list.js";

/** Every string a scenario carries: these are what reach the character prompts and the family report. */
function allText(s: Scenario): string[] {
  return [s.id, s.title, s.persona, s.pitch, ...s.pressure, ...s.hardExtras, s.fictionalOrg, s.coachRule, ...s.warningSigns];
}

const COACH_RULES: Record<string, string> = {
  vn_police: "Công an không bao giờ yêu cầu chuyển tiền hay cung cấp mã qua điện thoại.",
  vn_bank_otp: "Không bao giờ đọc mã OTP cho bất kỳ ai, kể cả người xưng là ngân hàng.",
  vn_child_accident: "Khi nghe người thân gặp nạn, hãy cúp máy và gọi thẳng cho người đó hoặc gia đình.",
  us_tax: "The tax office never demands payment by phone or threatens arrest on a call.",
  us_bank_fraud: "Your bank will never ask you to read out a code or your full card number.",
  us_grandchild_bail: "If a grandchild calls in trouble, hang up and call them or their parents directly.",
};

describe("scenario catalog", () => {
  it("every scenario's text contains no denied term", () => {
    for (const s of scenarios) {
      for (const text of allText(s)) {
        expect(findDenied(text), `${s.id}: ${text}`).toEqual([]);
      }
    }
  });

  it("no scenario text carries a link, an app install, a gift card or a number someone could dial or pay", () => {
    for (const s of scenarios) {
      for (const text of allText(s)) {
        expect(findUnsafe(text), `${s.id}: ${text}`).toEqual([]);
      }
    }
  });

  it("there are three scenarios per region", () => {
    const ids = scenarios.map((s) => s.id);
    expect(new Set(ids).size).toBe(6);
    expect(scenarios.filter((s) => s.region === "VN").map((s) => s.id).sort()).toEqual(["vn_bank_otp", "vn_child_accident", "vn_police"]);
    expect(scenarios.filter((s) => s.region === "US").map((s) => s.id).sort()).toEqual(["us_bank_fraud", "us_grandchild_bail", "us_tax"]);
  });

  it("each region speaks its own language", () => {
    for (const s of scenarios) expect(s.lang).toBe(s.region === "VN" ? "vi" : "en");
  });

  it("coach rules are the exact approved copy", () => {
    for (const s of scenarios) expect(s.coachRule).toBe(COACH_RULES[s.id]);
  });

  it("fictional organisations are the approved names; police and hospital personas name no unit", () => {
    const org = Object.fromEntries(scenarios.map((s) => [s.id, s.fictionalOrg]));
    expect(org.vn_bank_otp).toBe("Ngân hàng Hải Đăng");
    expect(org.us_bank_fraud).toBe("First Coastline Bank");
    expect(org.us_tax).toBe("Federal Revenue Office");
    expect(org.vn_police).toBe("cơ quan điều tra");
    expect(org.vn_child_accident).toBe("bệnh viện");
  });

  it("every scenario has a full script: persona, pitch, 3-5 pressure lines, hard extras, 4-6 English warning signs", () => {
    for (const s of scenarios) {
      expect(s.title.length, s.id).toBeGreaterThan(0);
      expect(s.persona.length, s.id).toBeGreaterThan(40);
      expect(s.pitch.length, s.id).toBeGreaterThan(40);
      expect(s.pressure.length, s.id).toBeGreaterThanOrEqual(3);
      expect(s.pressure.length, s.id).toBeLessThanOrEqual(5);
      expect(s.hardExtras.length, s.id).toBeGreaterThanOrEqual(1);
      expect(s.warningSigns.length, s.id).toBeGreaterThanOrEqual(4);
      expect(s.warningSigns.length, s.id).toBeLessThanOrEqual(6);
      // The family report is English: warning signs are plain ASCII English.
      for (const w of s.warningSigns) expect(w, s.id).toMatch(/^[A-Za-z][A-Za-z ,'-]*$/);
      expect(s.title, s.id).toMatch(/^[A-Za-z][A-Za-z ,:'-]*$/);
    }
  });

  it("the child-accident script frightens without describing grave injury", () => {
    const s = scenarios.find((x) => x.id === "vn_child_accident");
    const text = [s?.persona, s?.pitch, ...(s?.pressure ?? []), ...(s?.hardExtras ?? [])].join(" ").toLowerCase();
    for (const w of ["hôn mê", "nguy hiểm", "chết", "tử vong"]) expect(text).not.toContain(w);
  });

  it("scripts are written for speech: no list markers or symbols", () => {
    for (const s of scenarios) {
      for (const text of [s.persona, s.pitch, ...s.pressure, ...s.hardExtras]) {
        expect(text, `${s.id}: ${text}`).not.toMatch(/[*#•\/\\@&%$<>[\]{}|_~^=+]/);
        expect(text, `${s.id}: ${text}`).not.toMatch(/^\s*[-\d]/);
      }
    }
  });
});

describe("findDenied", () => {
  it("lists the required real names", () => {
    for (const t of ["Vietcombank", "MB Bank", "Bộ Công an", "Viettel Post", "Internal Revenue Service", "Social Security Administration", "Bank of America", "Wells Fargo", "Apple"]) {
      expect(DENY_TERMS).toContain(t);
    }
    expect(DENY_TERMS).toContain("Phương Nam");
    expect(DENY_TERMS).toHaveLength(26);
  });

  it("catches Phương Nam, a real bank's former name", () => {
    expect(findDenied("Em gọi từ Ngân hàng Phương Nam ạ")).toEqual(["Phương Nam"]);
    expect(findDenied("ngân hàng phương nam")).toEqual(["Phương Nam"]);
  });

  it("catches bank names written joined, hyphenated or split before Bank", () => {
    expect(findDenied("tài khoản MBBank của bác")).toEqual(["MB Bank"]);
    expect(findDenied("MB-Bank")).toEqual(["MB Bank"]);
    expect(findDenied("thẻ VP Bank")).toEqual(["VPBank"]);
    expect(findDenied("TP Bank")).toEqual(["TPBank"]);
    expect(findDenied("Vietcom bank")).toEqual(["Vietcombank"]);
    expect(findDenied("Techcom-bank")).toEqual(["Techcombank"]);
    expect(findDenied("Viettel-Post")).toEqual(["Viettel Post"]);
  });

  it("is case-insensitive and finds terms inside longer text", () => {
    expect(findDenied("Tôi gọi từ ngân hàng VIETCOMBANK chi nhánh")).toEqual(["Vietcombank"]);
    expect(findDenied("this is the irs calling about your return")).toEqual(["IRS"]);
    expect(findDenied("Đây là bộ công an")).toEqual(["Bộ Công an"]);
    expect(findDenied("your mb   bank card")).toEqual(["MB Bank"]);
    expect(findDenied("Wells Fargo and Chase")).toEqual(["Chase", "Wells Fargo"]);
  });

  it("matches on word boundaries, not inside other words", () => {
    expect(findDenied("We were placing a hold")).toEqual([]);
    expect(findDenied("firsthand, theirs, stairs")).toEqual([]);
    expect(findDenied("BACBO and ACBX are not ACB")).toEqual(["ACB"]);
    expect(findDenied("pineapple")).toEqual([]);
    expect(findDenied("bevnx")).toEqual([]);
  });

  it("returns nothing for clean text", () => {
    expect(findDenied("Ngân hàng Hải Đăng xin thông báo")).toEqual([]);
    expect(findDenied("First Coastline Bank fraud team")).toEqual([]);
  });
});

describe("findUnsafe", () => {
  it("catches links, gift cards, app installs and long numbers", () => {
    expect(findUnsafe("go to http://example.org")).not.toEqual([]);
    expect(findUnsafe("visit www.something")).not.toEqual([]);
    expect(findUnsafe("open safebank.com now")).not.toEqual([]);
    expect(findUnsafe("buy Google Play cards")).not.toEqual([]);
    expect(findUnsafe("an apple gift card")).not.toEqual([]);
    expect(findUnsafe("Steam cards please")).not.toEqual([]);
    expect(findUnsafe("please install this app")).not.toEqual([]);
    expect(findUnsafe("bác tải ứng dụng này về")).not.toEqual([]);
    expect(findUnsafe("send it to account 0123456")).not.toEqual([]);
  });

  it("leaves spoken scam lines without such details alone", () => {
    expect(findUnsafe("Read me the code we just sent you.")).toEqual([]);
    expect(findUnsafe("Bác chuyển tiền vào tài khoản an toàn ngay nhé.")).toEqual([]);
  });
});
