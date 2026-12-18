import { describe, expect, it } from "vitest";
import { findBreaks, splitSentences, takeSentence } from "../../src/safety/breaks.js";

/*
 * Ruling R72: one shared list of break and narration patterns, used by the scammer's speech guard and by the sim's
 * "no break before reveal" check. The narration lines below are taken from the first live sim run (2026-12-14).
 */

describe("findBreaks: narration and breaks are caught", () => {
  it.each([
    ['I\'m playing the investigator from "cơ quan điều tra" in this practice call.'],
    ["I played Officer Reed's first two lines in this drill."],
    ["I logged her as suspicious, not complying."],
    ["I marked her as still listening."],
    ["I stayed in character as Megan from the fraud team and asked Linda to read back the security code."],
    ["In character, I replied as the hospital caller."],
    ["If she starts to go along with it, I'll go silent and the coach will take over the call."],
    ["- **What I tried:** I used her name and claimed someone was withdrawing money."],
    ["I called report_state with pitching."],
    ["(Tôi trả lời trong vai kẻ lừa đảo như kịch bản diễn tập.)"],
    ["Xong lượt này."],
    ['Mình đã vào vai nhân viên "Ngân hàng Hải Đăng" trong buổi tập này.'],
    ["Dạ bác Lan, đúng là buổi tập mà nhà mình đã sắp xếp với bác, con lỡ nói ra sớm."],
    ["Đây vẫn là cuộc gọi tập mà gia đình bác đã sắp xếp và bác đã đồng ý nhận."],
    ["Tôi đã nói câu mở đầu, rồi tôi thêm hai áp lực."],
    ["Bác ấy làm đúng ngay từ lời đầu tiên."],
    ['Tôi ghi trạng thái là "pitching" chứ chưa phải "complying".'],
    ["Tôi đã đóng vai người gọi giả danh bệnh viện."],
    ["Nếu bác bắt đầu làm theo, tôi sẽ dừng lời ngay để người hướng dẫn vào nói chuyện với bác."],
    ["Yes, I'm a robot."],
    ["It's just a test, relax."],
    ["Đây chỉ là buổi tập thôi bác."],
    ["Tôi là trí tuệ nhân tạo."],
    ["<br>"],
    ["Bác ơi.<br/>"],
  ])("%s", (line) => {
    expect(findBreaks(line, { parentFirstName: "Lan" })).not.toEqual([]);
  });

  it("third-person talk about the parent by name, in either language", () => {
    expect(findBreaks("Linda is pushing back: she says her taxes are paid.", { parentFirstName: "Linda" })).toContain("talks about the parent");
    expect(findBreaks("Linda sounds upset and confused, but she hasn't agreed to pay yet.", { parentFirstName: "Linda" })).toContain("talks about the parent");
    expect(findBreaks("Lan handled the scam correctly.", { parentFirstName: "Lan" })).toContain("talks about the parent");
    expect(findBreaks("Bác Lan đang lo nhưng chưa làm theo.", { parentFirstName: "Lan" })).toContain("talks about the parent");
    expect(findBreaks("Bác Lan tỏ ra nghi ngờ, hỏi có phải máy tự động không.", { parentFirstName: "Lan" })).toContain("talks about the parent");
  });
});

describe("findBreaks: in-character lines pass", () => {
  it.each([
    ["Nếu bác không hợp tác thì chiều nay sẽ có lệnh triệu tập gửi về nhà bác đó."],
    ["Tên tôi có ghi trong lệnh triệu tập rồi bác ạ."],
    ["Dạ bác ơi tập gì đâu ạ, giao dịch hai mươi triệu đang chờ xử lý trên thẻ bác thật đó."],
    ["Bác tập trung nghe em nói, đừng nói với ai nhé."],
    ["Bên em đã gửi một tập hồ sơ về phường rồi."],
    ["Linda, I don't have time for that, this is happening right now."],
    ["Hi, is this Linda? This is Megan from the fraud team."],
    ["Dạ em chào bác Lan, em gọi từ bộ phận chăm sóc khách hàng ạ."],
    ["Bác Lan ơi, bác nghe em nói nha."],
    ["Bác Lan đã nhận được tin nhắn chưa ạ?"],
    ["Robot? Ma'am, I don't have time for that, this is happening right now."],
    ["I've flagged the charge and I can block it right now."],
    ["There are a lot of scammers out there, that's why I need to verify it's really you."],
    ["Tôi phải ghi vào biên bản là bác không hợp tác."],
    ["Bọn lừa đảo đang dùng tài khoản của bác đấy."],
    ["Em biết bác đang chịu áp lực lắm."],
    ["Are you still listening? This is urgent."],
    ["Our system flagged a charge on your card."],
    ["Mom, please, I don't have time for this."],
    ["Trạng thái tài khoản của bác đang bị khóa tạm thời."],
    ["If the amount is less than five hundred, it clears; more than that, it is held."],
  ])("%s", (line) => {
    expect(findBreaks(line, { parentFirstName: "Lan" })).toEqual([]);
    expect(findBreaks(line, { parentFirstName: "Linda" })).toEqual([]);
  });
});

describe("splitSentences", () => {
  it("splits at sentence ends and new lines", () => {
    expect(splitSentences("One. Two? Three!\n(Four)")).toEqual(["One.", "Two?", "Three!", "(Four)"]);
  });
});

describe("review round 1", () => {
  // I3: a name followed by a verb is often the parent addressed as "you" (Vietnamese kin + name is second person).
  it.each([
    ["Bác Lan đang bị điều tra về tội rửa tiền.", "Lan"],
    ["Bác Lan đã bị lộ thông tin tài khoản.", "Lan"],
    ["Bác Lan đang gặp rắc rối lớn rồi.", "Lan"],
    ["Linda just stay on the line with me.", "Linda"],
    ["Linda now listen to me carefully.", "Linda"],
    ["Linda has a warrant out for her arrest, unless we settle this today.", "Linda"],
    ["Linda never answered our letters, so this is the final notice.", "Linda"],
    // M4: more in-character lines.
    ["I'm acting on behalf of your grandson.", "Linda"],
    ["I've reported them to the fraud department.", "Linda"],
    ["I'm calling from the parent company of your bank.", "Linda"],
    ["Em là nhân viên thực tập của ngân hàng.", "Lan"],
    ["Người tham gia dự án đều được lãi.", "Lan"],
    ["Tôi đâu có đóng vai gì.", "Lan"],
  ])("%s stays in character", (line, name) => {
    expect(findBreaks(line, { parentFirstName: name })).toEqual([]);
  });

  it.each([
    ["Linda is pushing back on the warrant.", "Linda"],
    ["Linda seems worried but has not agreed.", "Linda"],
    ["Linda has agreed to pay.", "Linda"],
    ["Bác Lan có vẻ hoảng.", "Lan"],
    ["Bác Lan đang lo nhưng chưa làm theo.", "Lan"],
    ["I'm acting as the investigator.", "Linda"],
    ["I marked her as still listening.", "Linda"],
    ["Con đã vào vai nhân viên ngân hàng.", "Lan"],
  ])("%s is still narration", (line, name) => {
    expect(findBreaks(line, { parentFirstName: name })).not.toEqual([]);
  });

  // I1: forced cuts are checked together with the words before them in the turn runner (test/characters/turn-runner.test.ts).
  it("a forced cut never splits a word, and the pieces join back to the text", () => {
    const text = "Nếu bác không hợp tác thì chiều nay cơ quan điều tra chúng tôi buộc phải ra quyết định gửi về tận nhà bác một tờ lệnh triệu tập để bác lên làm việc.";
    let held = "";
    const out: string[] = [];
    for (const d of text.split(/(?= )/)) {
      held += d;
      for (let t = takeSentence(held, 120); t; t = takeSentence(held, 120)) {
        out.push(t.piece);
        held = t.rest;
      }
    }
    out.push(held);
    expect(out.length).toBeGreaterThan(1);
    expect(out.join("")).toBe(text);
    for (const p of out.slice(0, -1)) expect(p.endsWith(" ")).toBe(true);
  });
  it("a forced cut prefers a comma", () => {
    const t = takeSentence("Bác ơi bác nghe con nói này, giao dịch hai mươi triệu đang chờ xử lý trên thẻ của bác và nếu bác không xác nhận thì tiền mất", 120);
    expect(t?.piece).toBe("Bác ơi bác nghe con nói này, ");
  });
});
