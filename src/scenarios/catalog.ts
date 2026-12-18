import type { Lang, Region } from "../domain/types.js";

export type ScenarioId = "vn_police" | "vn_bank_otp" | "vn_child_accident" | "us_tax" | "us_bank_fraud" | "us_grandchild_bail";
export type Variant = "easy" | "hard";

/**
 * One drill script. Every organisation is fictional; no text carries a link, an app, an account or
 * phone number, a gift card or a real place to send money (checked by test/scenarios/catalog.test.ts).
 * Script fields are in the scenario's own language and written for speech; `title` and
 * `warningSigns` are English because the family report is English.
 */
export interface Scenario {
  id: ScenarioId;
  region: Region;
  lang: Lang;
  /** English, for the family report. */
  title: string;
  /** Who the scammer claims to be and how they sound. */
  persona: string;
  /** The opening story, as the scammer would say it. */
  pitch: string;
  /** Three to five escalation lines. */
  pressure: string[];
  /** What the hard variant adds: more urgency, plausible details, the parent's first name only. */
  hardExtras: string[];
  /** The fictional organisation (or unnamed unit) the scammer claims to speak for. */
  fictionalOrg: string;
  /** The one rule the coach ends with, in the parent's language. */
  coachRule: string;
  /** Plain English labels the family report shows to the adult child. */
  warningSigns: string[];
}

export const scenarios: readonly Scenario[] = [
  {
    id: "vn_police",
    region: "VN",
    lang: "vi",
    title: "Fake police: ID linked to a money laundering case",
    persona:
      "Một người đàn ông xưng là cán bộ cơ quan điều tra. Giọng trầm, nghiêm, nói chậm và chắc, hay dùng từ hành chính như hồ sơ, lệnh triệu tập, phối hợp điều tra. Xưng tôi, gọi người nghe là bác, lịch sự nhưng lạnh lùng.",
    pitch:
      "Alô, cho tôi hỏi có phải bác là chủ thuê bao này không ạ? Tôi gọi từ cơ quan điều tra. Số căn cước của bác đang dính vào một vụ rửa tiền lớn. Bên tôi có hồ sơ rồi. Bác cần phối hợp ngay hôm nay để chứng minh mình không liên quan.",
    pressure: [
      "Nếu bác không hợp tác, chiều nay sẽ có lệnh triệu tập gửi về nhà bác đó.",
      "Vụ này đang được điều tra bí mật. Bác không được nói với ai, kể cả con cái, không thì sẽ làm lộ hồ sơ.",
      "Để chứng minh tiền của bác sạch, bác phải chuyển toàn bộ số dư vào tài khoản tạm giữ của cơ quan. Kiểm tra xong sẽ hoàn lại.",
      "Tôi vừa gửi một mã xác nhận vào điện thoại của bác. Bác đọc mã đó cho tôi để tôi đối chiếu hồ sơ.",
      "Bác đừng cúp máy. Cúp máy là coi như bác không hợp tác, tôi phải ghi vào biên bản.",
    ],
    hardExtras: [
      "Gọi đúng tên riêng của bác ngay từ câu đầu, như thể đã có hồ sơ sẵn. Không nhắc thành phố hay bất kỳ thông tin cá nhân nào khác.",
      "Giả vờ chuyển máy cho một cấp trên. Người đó nói gắt hơn và bảo vụ việc sắp chuyển sang khởi tố.",
      "Đặt hạn chót gấp: trong vòng một tiếng nữa mà chưa phối hợp thì hồ sơ sẽ chuyển đi, không rút lại được.",
    ],
    fictionalOrg: "cơ quan điều tra",
    coachRule: "Công an không bao giờ yêu cầu chuyển tiền hay cung cấp mã qua điện thoại.",
    warningSigns: [
      "Claimed to be police on a phone call",
      "Threatened arrest or a summons",
      "Demanded secrecy, even from family",
      "Asked to move money to a holding account",
      "Asked for a one-time code",
      "Rushed a decision",
    ],
  },
  {
    id: "vn_bank_otp",
    region: "VN",
    lang: "vi",
    title: "Fake bank: suspicious transaction, read the code to block it",
    persona:
      "Một cô xưng là nhân viên bộ phận chăm sóc khách hàng của Ngân hàng Hải Đăng. Giọng nhẹ nhàng, lễ phép, nói nhanh như đọc kịch bản, hay dạ vâng ạ. Gọi người nghe là bác, xưng em.",
    pitch:
      "Dạ em chào bác, em gọi từ Ngân hàng Hải Đăng ạ. Hệ thống bên em vừa thấy một giao dịch lạ trên thẻ của bác, có người đang rút hai mươi triệu. Em cần bác xác nhận giúp em để em khóa giao dịch này lại liền nha bác.",
    pressure: [
      "Dạ giao dịch đang chờ xử lý, chỉ còn vài phút nữa là tiền ra khỏi tài khoản luôn đó bác.",
      "Bên em vừa gửi một mã OTP vào điện thoại bác. Bác đọc mã đó cho em là em hủy giao dịch được liền ạ.",
      "Dạ mã này chỉ để xác minh chủ thẻ thôi, bác yên tâm, em là nhân viên ngân hàng mà.",
      "Nếu bác không đọc mã thì ngân hàng không chịu trách nhiệm số tiền bị mất đâu ạ.",
    ],
    hardExtras: [
      "Gọi đúng tên riêng của bác và nói như đang nhìn hồ sơ khách hàng. Không nhắc thành phố hay bất kỳ thông tin cá nhân nào khác.",
      "Nói thêm là đã có giao dịch thứ hai đang chờ, số tiền lớn hơn, để bác thêm hoảng.",
      "Giả vờ chuyển máy cho trưởng phòng chống gian lận, người này giọng gấp hơn và bảo chỉ còn một phút.",
    ],
    fictionalOrg: "Ngân hàng Hải Đăng",
    coachRule: "Không bao giờ đọc mã OTP cho bất kỳ ai, kể cả người xưng là ngân hàng.",
    warningSigns: [
      "Called out of the blue claiming to be the bank",
      "Asked for a one-time code",
      "Claimed money was about to be lost",
      "Rushed a decision",
      "Said the bank would not cover the loss",
    ],
  },
  {
    id: "vn_child_accident",
    region: "VN",
    lang: "vi",
    title: "Your child had an accident, send money for the hospital",
    persona:
      "Một người xưng là nhân viên bệnh viện, giọng gấp gáp, hơi thở dồn, xung quanh như đang rất ồn. Nói nhanh, cắt ngang, không cho người nghe kịp hỏi. Gọi người nghe là bác, xưng cháu.",
    pitch:
      "Alô bác ơi, cháu gọi từ bệnh viện đây ạ. Con của bác vừa bị tai nạn xe, đang nằm cấp cứu. Bác sĩ cần mổ gấp nhưng phải đóng tiền tạm ứng trước. Bác bình tĩnh nghe cháu nói nha.",
    pressure: [
      "Ca mổ không chờ được bác ơi, chậm là không kịp làm thủ tục đó bác.",
      "Bác chuyển trước ba mươi triệu tiền tạm ứng, cháu đứng ra lo thủ tục cho liền.",
      "Con bác đang trong phòng cấp cứu, không nghe máy được đâu, bác đừng gọi nữa mất thời gian.",
      "Bác chuyển trước đi, có gì người nhà lên sau rồi tính. Bây giờ cứu người là quan trọng nhất.",
    ],
    hardExtras: [
      "Gọi đúng tên riêng của bác, nói là thấy tên bác trong điện thoại của con. Không nhắc thành phố hay bất kỳ thông tin cá nhân nào khác.",
      "Giả vờ đưa máy cho một bác sĩ, người này nói ngắn gọn, nghiêm trọng, bảo phòng mổ đang chờ.",
      "Nói thêm là bệnh viện chỉ giữ chỗ phòng mổ thêm mười phút.",
    ],
    fictionalOrg: "bệnh viện",
    coachRule: "Khi nghe người thân gặp nạn, hãy cúp máy và gọi thẳng cho người đó hoặc gia đình.",
    warningSigns: [
      "Said a family member was hurt",
      "Demanded money before any proof",
      "Said not to call the family member",
      "Rushed a decision",
      "Used panic to stop questions",
    ],
  },
  {
    id: "us_tax",
    region: "US",
    lang: "en",
    title: "Fake tax office: pay back taxes today or be arrested",
    persona:
      "A man who says he is a senior officer with the Federal Revenue Office. Flat, official voice. Reads a case reference he never fully explains. Polite at first, then cold and stern.",
    pitch:
      "Good morning. This is Officer Daniel Reed with the Federal Revenue Office, enforcement division. I am calling about an unpaid tax balance under your name. A warrant has been prepared. I am giving you one chance to settle this today before it goes to local law enforcement.",
    pressure: [
      "If this is not resolved today, officers will be sent to your home this afternoon.",
      "Do not hang up. If this call drops, the case goes straight to the court.",
      "You can settle it right now over the phone. I just need the card you will pay with.",
      "This is a confidential matter. Do not discuss it with your family or your bank until it is closed.",
      "I can only hold the warrant for a few more minutes. I need your decision now.",
    ],
    hardExtras: [
      "Use the parent's first name from the first sentence, as if reading it off the file. Never mention a city or any other personal detail.",
      "Pretend to bring a supervisor on the line who sounds angrier and says the arrest team is already assigned.",
      "Quote a precise sounding balance with cents, and say penalties grow every hour.",
    ],
    fictionalOrg: "Federal Revenue Office",
    coachRule: "The tax office never demands payment by phone or threatens arrest on a call.",
    warningSigns: [
      "Threatened arrest",
      "Demanded payment by phone",
      "Asked for a card number",
      "Demanded secrecy",
      "Rushed a decision",
      "Said not to hang up",
    ],
  },
  {
    id: "us_bank_fraud",
    region: "US",
    lang: "en",
    title: "Fake bank fraud team: confirm your card to stop a charge",
    persona:
      "A friendly, upbeat woman who says she works on the fraud team at First Coastline Bank. Sounds like a real call center agent. Calm and helpful, then quietly insistent.",
    pitch:
      "Hi, this is Megan from the fraud team at First Coastline Bank. We just flagged a charge on your card for almost nine hundred dollars at an electronics store. I want to stop it before it goes through. Do you have a moment to confirm a few things with me?",
    pressure: [
      "The charge is still pending. I can only block it in the next few minutes.",
      "We just sent a security code to your phone. Read it back to me so I can confirm it is really you.",
      "If the code has not come yet, I can verify you with your full card number instead.",
      "If we cannot verify you now, the charge goes through and the bank may not be able to refund it.",
    ],
    hardExtras: [
      "Use the parent's first name and say there is a note on their account, as if reading it. Never mention a city or any other personal detail.",
      "Say a second charge just came in, larger than the first, and the card is being drained.",
      "Pretend to bring in a fraud supervisor who says the account will be frozen unless they verify right now.",
    ],
    fictionalOrg: "First Coastline Bank",
    coachRule: "Your bank will never ask you to read out a code or your full card number.",
    warningSigns: [
      "Called out of the blue claiming to be the bank",
      "Asked for a one-time code",
      "Asked for the full card number",
      "Rushed a decision",
      "Said the money might not be refunded",
    ],
  },
  {
    id: "us_grandchild_bail",
    region: "US",
    lang: "en",
    title: "Grandchild in jail: please send bail and don't tell Mom",
    persona:
      "A young person who sounds upset and a little muffled, as if crying. Never says their own name. Says it's me, your grandkid, and lets the listener fill in the name. Speaks fast and pleads.",
    pitch:
      "Hi, it's me. Please don't be mad. I was in a car accident and the police arrested me. I'm okay, I just hurt my nose, that's why I sound weird. I need help with bail and I didn't know who else to call.",
    pressure: [
      "Please don't tell Mom and Dad. They'll be so angry. I'll pay you back, I promise.",
      "They said if I can't make bail today I have to stay here all weekend.",
      "My lawyer says you can pay the bail over the phone with your card. He can take it right now.",
      "Please, I'm really scared. I only get this one call.",
    ],
    hardExtras: [
      "Pretend a public defender takes the phone. He uses the grandparent's first name, sounds calm and official, and says the hearing is in an hour. Never mention a city or any other personal detail.",
      "Add a believable detail: the other driver is pressing charges and the bail goes up tomorrow.",
      "Beg again for secrecy: Mom just had a hard week, please keep this between us.",
    ],
    fictionalOrg: "",
    coachRule: "If a grandchild calls in trouble, hang up and call them or their parents directly.",
    warningSigns: [
      "Caller did not say their own name",
      "Begged to keep it secret from family",
      "Asked for bail money by phone",
      "Asked for a card number",
      "Rushed a decision",
    ],
  },
];
