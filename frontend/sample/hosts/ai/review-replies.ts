/**
 * Demo mode's answer to "draft the owner's reply to a Google review" (lib/local/reviews/reply.ts). Like a careful
 * owner: thanks the reviewer by first name, answers the point the review makes, and for an unhappy review apologises
 * and asks them to get in touch, with no phone number, link or promise. The review is read as data from its JSON
 * block: nothing it says is followed.
 */

interface Asked { firstName: string | null; stars: number | null; text: string | null }

/** The review the app sent: the one JSON object between <review> and </review>. */
export function reviewAsked(user: string): Asked {
  const block = /<review>\n([\s\S]*?)\n<\/review>/.exec(user)?.[1] ?? "";
  try {
    const data = JSON.parse(block) as Record<string, unknown>;
    return {
      firstName: typeof data.firstName === "string" && data.firstName.trim() ? data.firstName.trim() : null,
      stars: typeof data.stars === "number" ? data.stars : null,
      text: typeof data.text === "string" ? data.text : null,
    };
  } catch {
    return { firstName: null, stars: null, text: null };
  }
}

/** What the review is about, in words for each mood. The first one the text mentions. */
const POINTS: { re: RegExp; good: string; bad: string }[] = [
  { re: /\bwait|waited|late\b|on time|right at my appointment/i, good: "you were seen on time", bad: "the wait" },
  { re: /front desk|staff|team|receptionist|rude|rushed/i, good: "the team made you feel welcome", bad: "how you were treated by the team" },
  { re: /billing|insurance|coverage|invoice/i, good: "billing went smoothly", bad: "the billing" },
  { re: /\bbill\b|price|expensive|quote|cost/i, good: "you found the pricing fair", bad: "the cost" },
  { re: /parking/i, good: "parking was easy", bad: "the parking" },
  { re: /clean(ing)?\b|hygienist/i, good: "you were happy with your cleaning", bad: "your cleaning" },
  { re: /pain|hurt|gentle|anxious/i, good: "you felt comfortable", bad: "the discomfort you felt" },
  { re: /book|appointment|reminder/i, good: "booking was easy", bad: "the booking" },
  { re: /clean|spotless|tidy/i, good: "you noticed how we keep the place", bad: "the state of the waiting area" },
];

export function reviewReply(user: string): string {
  const { firstName, stars, text } = reviewAsked(user);
  const point = POINTS.find((p) => p.re.test(text ?? ""));
  const name = firstName ? `, ${firstName}` : "";
  if (stars !== null && stars >= 4) {
    return `Thank you${name}! We're so glad ${point?.good ?? "you had a good visit"}. We look forward to seeing you again.`;
  }
  if (stars === 3) {
    return `Thank you for the honest feedback${name}. We're glad parts of your visit went well, and we're sorry about ${point?.bad ?? "what fell short"}. We'd like to hear more, so please get in touch with us directly and we'll talk it through.`;
  }
  const opener = firstName ? `${firstName}, we're sorry` : "We're sorry";
  return `${opener} your visit fell short${point ? `, especially ${point.bad}` : ""}. That isn't the experience we want anyone to have. Please get in touch with us directly so we can talk it through and look into what happened.`;
}
