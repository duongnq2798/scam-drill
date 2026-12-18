import { describe, expect, it } from "vitest";
import { redact } from "../../src/safety/redact.js";

describe("redact", () => {
  it("redact removes digit runs and spelled numbers", () => {
    expect(redact("số là một hai ba bốn")).toBe("số là [removed]");
  });
  it("redact keeps ordinary words", () => {
    expect(redact("Tôi sẽ gọi cho con tôi trước")).toBe("Tôi sẽ gọi cho con tôi trước");
    expect(redact("I'm 3 blocks away, call me at 10:30.")).toBe("I'm 3 blocks away, call me at 10:30.");
  });
  it("removes digit runs of three or more, separators included, one token per run", () => {
    expect(redact("my card is 4512-3456 ok")).toBe("my card is [removed] ok");
    expect(redact("code 4 5 1, call 99")).toBe("code [removed], call 99");
    expect(redact("code 4 5 1, then 99")).toBe("code [removed]"); // "then" is a filler inside a run
    expect(redact("123")).toBe("[removed]");
  });
  it("removes mixed English words and digits", () => {
    expect(redact("It's oh nine 1 two.")).toBe("It's [removed].");
  });
  it("removes Vietnamese number words without diacritics and in upper case", () => {
    expect(redact("so la khong chin mot")).toBe("so la [removed]");
    expect(redact("MỘT HAI BA")).toBe("[removed]");
  });
  it("keeps two number words", () => {
    expect(redact("tôi có hai con")).toBe("tôi có hai con");
  });
  it("removes email-like strings, written and spoken", () => {
    expect(redact("write to ba.nguyen@example.com now")).toBe("write to [removed] now");
    expect(redact("it is john at gmail dot com")).toBe("it is [removed]");
  });
});

describe("redact fix round 1", () => {
  it.each([
    ["mã là bốn năm, ờ, một hai", "mã là [removed]"],
    ["bốn lăm, à, mười hai, à, ba ba", "[removed]"],
    ["45 and 12 and 33", "[removed]"],
    ["45 rồi 12 rồi 33", "[removed]"],
    ["45/12/34", "[removed]"],
    ["4 5 6, uh, 1 2 3.", "[removed]."],
  ])("fillers stay inside the run: %s", (input, out) => {
    expect(redact(input)).toBe(out);
  });
  it.each([
    ["john at gmail.com", "[removed]"],
    ["john dot smith at gmail dot com", "[removed]"],
    ["mail me at bob at example dot org please", "mail me at [removed] please"],
    ["an a còng gmail chấm com", "[removed]"],
  ])("removes the whole spoken email: %s", (input, out) => {
    expect(redact(input)).toBe(out);
  });
  it("keeps ordinary 'at … dot' prose", () => {
    expect(redact("she is at work dot every day")).toBe("she is at work dot every day");
    expect(redact("I'm at home and the dot is red")).toBe("I'm at home and the dot is red");
  });
});
