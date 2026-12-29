/**
 * X post templates — structural seed data.
 *
 * These are STRUCTURAL templates, not topic ideas. Each one encodes the *shape* of a
 * post — how many lines it runs to, whether it opens with a verdict or a question,
 * whether the payload is a numbered list or a single unbroken sentence, and which
 * attachment format the shape performs best in. The wording is deliberately generic:
 * the skeleton is a slot-filling frame and the example, written for this file, shows
 * the frame filled in for one arbitrary niche. Neither is a claim about subject matter,
 * and no example is anyone's real post.
 *
 * WHERE THEY COME FROM. The templates were distilled from a WINNERS-ONLY corpus:
 * 21,864 posts that had already cleared a hard engagement floor (200/500/1000/2500/
 * 5000/10000 likes) before they were ever indexed. Unless noted, every number is
 * anchored to the actionable slice of that corpus — audience in {builder, mixed},
 * n = 18,692, median 906.5 likes and 408 bookmarks. There is no losing population
 * here and no counterfactual: nothing in this file can tell you whether a post would
 * have succeeded at all.
 *
 * HOW TO READ THE LIFTS. reachLift and savesLift are percentage differences in
 * median likes and median bookmarks against that already-successful baseline. They
 * describe RELATIVE PERFORMANCE AMONG POSTS THAT ALREADY PERFORMED — "this shape
 * tends to sit above/below the median winner", not "this shape will make a post win".
 * Survivorship is baked in at every level. Reach and saves routinely point in
 * opposite directions (the one-liner buys reach and costs saves; the cheatsheet
 * image does the reverse), so pick the metric you actually want before writing.
 *
 * SIGNIFICANCE. significant: true means the headline effect carries the corpus's
 * strongest evidence: stratified lift within follower-tier x format cells, a
 * bootstrap confidence interval, a Mann-Whitney p-value, AND a Benjamini-Hochberg
 * FDR correction across a declared family. Exactly one row clears that bar.
 * ANY ROW WITH significant: false HAS NO FDR-CORRECTED BACKING — those lifts come
 * from shape x format cells that ship no confidence interval and no p-value, several
 * of them sitting just above the n >= 15 suppression floor. Read them as directional
 * point estimates and treat small-sampleN rows as the weakest evidence in the file.
 * bestFormat: null means no format cell inside that shape cleared n >= 15, so no
 * format is recommended rather than one being guessed.
 *
 * Pure data. No imports, no side effects.
 */

export interface XTemplateSeed {
  slug: string;
  name: string;
  shape: string;
  description: string;
  skeleton: string;
  example: string | null;
  bestFormat: string | null;
  reachLift: number | null;
  savesLift: number | null;
  sampleN: number | null;
  significant: boolean;
}

export const X_TEMPLATE_SEED: XTemplateSeed[] = [
  {
    slug: "one-line-reach-shot",
    name: "The one-liner",
    shape: "other",
    description: "One unbroken line, nothing else — no line break, no media, no link. The cheapest and strongest structural move in the corpus. Use it when you want reach and are willing to give up saves.",
    skeleton: "{Specific named thing} {did this measurable thing} {under this constraint}.",
    example: "Deadlift went from 140 to 180 kg in eleven weeks on three working sets a week.",
    bestFormat: "single",
    reachLift: 169.5,
    savesLift: -32.4,
    sampleN: 874,
    significant: true
  },
  {
    slug: "show-it-working",
    name: "Show it working",
    shape: "capability_demo",
    description: "One line of text over a clip of the thing actually happening — result visible in the first two seconds, no intro. Use it when footage proves something text can't.",
    skeleton: "{Named specific thing}: {the visible result}, {the constraint that makes it surprising}.",
    example: "Country loaf: full open crumb out of a 240°C fan oven, no dutch oven, no steam tray.",
    bestFormat: "video",
    reachLift: 118.4,
    savesLift: 136.8,
    sampleN: 1054,
    significant: false
  },
  {
    slug: "news-reaction-oneline",
    name: "Same-day reaction",
    shape: "feature_news",
    description: "Something in your niche just launched, changed, closed or got discontinued. One line, same day, no thread. Pure reach — this shape has the lowest library value in the set.",
    skeleton: "{Named thing} just {launched / changed / closed / got discontinued}: {the one consequence your audience actually cares about}.",
    example: "Northmill just reformulated their bread flour: every hydration number in my recipes shifts about three points.",
    bestFormat: "single",
    reachLift: 161.7,
    savesLift: -49.3,
    sampleN: 107,
    significant: false
  },
  {
    slug: "news-reaction-quoted",
    name: "Quote the announcement",
    shape: "feature_news",
    description: "Quote the announcement itself and add the one line of interpretation nobody in the replies has posted yet. Highest-lift cell in the whole shape × format table — on a small sample.",
    skeleton: "{The consequence nobody has said yet}.",
    example: "They raised the contribution cap but left the income phase-out where it was, so this is a tax cut for exactly one income band.",
    bestFormat: "quote",
    reachLift: 211.4,
    savesLift: -2.9,
    sampleN: 25,
    significant: false
  },
  {
    slug: "how-to-thread",
    name: "Step-by-step, as a thread",
    shape: "how_to",
    description: "The saves lane. Numbered steps, one idea per line, colon in the opening line. Modest reach, the highest library value of anything measured — people come back to it.",
    skeleton: "{Specific outcome}, {the constraint you did it under}:\n\n{Step one — the one most people skip}\n{Step two}\n{Step three}\n{Step four}\n\n{The step that actually changes the result, named}.",
    example: "Open crumb without a dutch oven, in a domestic fan oven:\n\nMix at 78% hydration and hold the dough at 26°C\nThree coil folds, forty minutes apart\nCold retard overnight, twelve hours minimum\nBake on a preheated steel with a tray of boiling water underneath\n\nThe steel is the whole trick — the water tray only buys you the first five minutes.",
    bestFormat: "thread",
    reachLift: 17.9,
    savesLift: 163.7,
    sampleN: 517,
    significant: false
  },
  {
    slug: "how-to-quote-reply",
    name: "Answer the public question",
    shape: "how_to",
    description: "Someone asked, complained, or got it wrong in public. Quote them, name the real cause in one line, then give the method. Highest-reach how-to format measured.",
    skeleton: "{Restate their problem as a cause, not a symptom}: {the fix, in one line}.\n\n{Step}\n{Step}\n{Step}",
    example: "Tear-out on figured maple is a feed-direction problem, not a sharpness problem:\n\nDrop the cutter to a 12° effective angle\nTake 0.1 mm passes\nSkew the plane 30° to the grain\nFinish with a card scraper, never sandpaper",
    bestFormat: "quote",
    reachLift: 22.9,
    savesLift: 64.7,
    sampleN: 53,
    significant: false
  },
  {
    slug: "build-log",
    name: "Build log",
    shape: "build_log",
    description: "You made a thing. The process, the failure, the fix, the finished object. Second-ranked shape on cross-channel translation — it becomes an article or a video almost unchanged.",
    skeleton: "I {built / made} {the specific thing} {under the specific constraint}.\n\n{What I got wrong first}\n{What fixed it}\n{What I'd do differently}\n\n{The finished result, stated plainly}.",
    example: "I built a hall bench out of a single 2.4 m oak board.\n\nFirst attempt: I glued the top up wet and it cupped 4 mm in a week\nFix: rip it into 80 mm strips, alternate the growth rings, re-glue\nNext time: buy the board three months before I need it\n\nIt has held flat through one winter.",
    bestFormat: "thread",
    reachLift: 12.1,
    savesLift: 79.4,
    sampleN: 125,
    significant: false
  },
  {
    slug: "number-proof",
    name: "The number, and what made it",
    shape: "money_proof",
    description: "A countable outcome plus the mechanism behind it — and the thing everyone assumes did it, that didn't. One of only three shapes positive on both reach and saves.",
    skeleton: "{The number}, {the timeframe}.\n\n{What actually produced it, in one sentence}\n{The thing people assume did it, that didn't}\n{What it cost}",
    example: "£4,200 in six months from a market stall I run two Saturdays a month.\n\nOne product, one price, no card fee under £5\nThe website did nothing — every single sale was walk-past\nPitch is £45 a day plus about £60 of flour",
    bestFormat: "quote",
    reachLift: 25.3,
    savesLift: -59.3,
    sampleN: 67,
    significant: false
  },
  {
    slug: "head-to-head",
    name: "Head-to-head verdict",
    shape: "comparison",
    description: "Two options, one task, one verdict — stated in the opening line, not withheld. Use when your audience is actively choosing between two things.",
    skeleton: "{Option A} vs {Option B} for {the one task that decides it}: {the verdict, said outright}.\n\n{Where A wins}\n{Where B wins}\n{What I actually use, and why}",
    example: "Barbell back squat vs Bulgarian split squat for a forty-year-old with one bad knee: split squat, and it isn't close.\n\nBarbell wins on absolute load and time under the bar\nSplit squat wins on knee tracking and lets you train around the bad side\nI run split squats four days a week and back squat once a month just to keep the pattern",
    bestFormat: "quote",
    reachLift: 26.5,
    savesLift: -36.8,
    sampleN: 21,
    significant: false
  },
  {
    slug: "corrective",
    name: "Stop doing X",
    shape: "corrective",
    description: "Name the common practice, explain why it looks like it works, then replace it with something specific. Reach and saves point in opposite directions here — pick one before you write.",
    skeleton: "Stop {the common practice}.\n\n{Why it looks like it works}\n{What it actually costs you}\n{What to do instead, with the number}",
    example: "Stop salting pasta water \"like the sea\".\n\nIt tastes right when you sip it, so the advice keeps getting repeated\nAt 35 g per litre you salt the dish twice and it lands over every time\n10 g per litre, then finish the pan with the starch water and taste once at the end",
    bestFormat: "thread",
    reachLift: 18.9,
    savesLift: 79.7,
    sampleN: 22,
    significant: false
  },
  {
    slug: "open-question",
    name: "The argument your niche keeps having",
    shape: "debate_question",
    description: "Ask the thing people in your niche genuinely disagree about, then answer it yourself with one piece of evidence. Third-highest reach of the fifteen shapes, lowest save value of any of them.",
    skeleton: "{The question your niche actually argues about}?\n\n{The answer most people give}\n{Why it's incomplete}\n{What I found, and the one piece of evidence}",
    example: "Does a cold retard actually improve flavour, or does it just move the schedule?\n\nEverybody says flavour\nI ran the same dough side by side — four hours warm against fourteen hours at 4°C, same total time\nThe cold one was more sour and noticeably worse at holding shape. It's an acid trade, not a free upgrade",
    bestFormat: "thread",
    reachLift: 65.9,
    savesLift: 19.9,
    sampleN: 92,
    significant: false
  },
  {
    slug: "reference-card",
    name: "The reference card",
    shape: "cheatsheet",
    description: "One image that IS the reference — the thing that replaces looking it up. Built to be saved, not to be read in the feed. Largest saves gap of any format pairing measured.",
    skeleton: "{The whole reference for {task}}, in one card.\n\n{What's on it}\n{The one number people get wrong}",
    example: "Every hydration from 65% to 90%, with the flour and water weights already worked out.\n\nGrams for a 900 g loaf, plus the bulk time each hydration wants at 24°C\nThe one people get wrong: 80% needs less bulk time, not more",
    bestFormat: "image",
    reachLift: 24.4,
    savesLift: 371.6,
    sampleN: 25,
    significant: false
  },
  {
    slug: "roundup-no-number",
    name: "Roundup without the number",
    shape: "tool_roundup",
    description: "A list post that does NOT open with the count. The list is a saves engine; the digit in the first line is what costs you the reach. Open with the payoff, put the count nowhere.",
    skeleton: "{The problem this list solves}. {What it saves you}.\n\n{Item} — {what it's for}\n{Item} — {what it's for}\n{Item} — {what it's for}\n\n{The one you'd keep if you could keep only one}.",
    example: "Everything on my bench that cost under £30 and replaced a machine.\n\nCard scraper — replaces the random-orbit sander on anything figured\nMarking knife — replaces the pencil and the 1 mm of slop it costs you\nShooting board — replaces the mitre saw for end grain\n\nThe card scraper. It never needs a bag or a plug either.",
    bestFormat: "video",
    reachLift: -1.4,
    savesLift: 133.2,
    sampleN: 32,
    significant: false
  },
  {
    slug: "free-drop",
    name: "Free drop",
    shape: "free_resource",
    description: "You made something and you're giving it away. Low reach, very high save value. Keep the link in the first reply, and never gate it on a comment.",
    skeleton: "I made {the thing} and I'm giving it away.\n\n{What's in it}\n{Who it's for}\n{Link in the first reply}",
    example: "I wrote out the twelve-week beginner deadlift progression I use with clients and I'm giving it away.\n\nWeek-by-week sets, reps and load percentages, plus the two deload weeks\nFor anyone who can pull their bodyweight once and has stalled there\nLink in the first reply",
    bestFormat: "single",
    reachLift: -28.1,
    savesLift: 181.5,
    sampleN: 16,
    significant: false
  },
  {
    slug: "exact-recipe",
    name: "The exact thing, copy-pasteable",
    shape: "prompt_drop",
    description: "The formula, the recipe card, the checklist, the script — stated verbatim so someone can lift it whole. Biggest shape in the corpus and among the weakest on reach; the quote-post version is the only cell that beats the population.",
    skeleton: "{The exact thing}, {stated as the line someone would copy}:\n\n{The specification, verbatim}\n\n{The one variable to change, and what changing it does}",
    example: "The formula I use for every loaf, in baker's percentages:\n\n1000 g flour / 780 g water / 200 g levain / 20 g salt\nAutolyse 60 min, bulk 4 h at 26°C, retard 14 h at 4°C\n\nMove the water and nothing else: 720 g if your flour is supermarket-grade, 800 g only if it's high-protein.",
    bestFormat: "quote",
    reachLift: 33.7,
    savesLift: 70,
    sampleN: 38,
    significant: false
  },
  {
    slug: "the-system",
    name: "The system that runs itself",
    shape: "workflow_automation",
    description: "The repeatable process you no longer think about — trigger, steps, and the one thing you still check. Second-largest shape; only the single-post version reaches the population median.",
    skeleton: "{The outcome} runs on a {timeframe} loop now. Here's the loop:\n\n{Trigger — what starts it}\n{Step}\n{Step}\n{The one thing I still check, and when}",
    example: "Bread for the whole week runs on one Thursday-night loop now. Here's the loop:\n\nFeed the starter at 8pm, 1:5:5, left on the counter\nMix and bulk overnight while I sleep\nShape at 7am, retard all day at 4°C\nBake Friday at 6pm — the only thing I still check is dough temp at shaping",
    bestFormat: "single",
    reachLift: 0.7,
    savesLift: -34.8,
    sampleN: 464,
    significant: false
  },
  {
    slug: "stack-reveal",
    name: "Everything I actually use",
    shape: "stack_reveal",
    description: "Your whole kit, with what each item cost and why it survived — including the one you'd replace. Second-highest reach in the ranked shape table, on the smallest sample in it.",
    skeleton: "Everything I use for {the thing}, and what each one cost:\n\n{Item} — {cost} — {why it survived}\n{Item} — {cost} — {why it survived}\n{Item} — {cost} — {why it survived}\n\n{The one I'd replace tomorrow, and what with}.",
    example: "Everything in my kitchen that touches bread, and what each one cost:\n\nDigital scale — £14 — the only item here that actually changes the loaf\nBaking steel — £60 — replaced a £200 dutch oven and does it better\nLidded tub — £25 — lets me read the bulk rise against the wall of the tub\n\nThe steel. Not because it's bad — because a 12 mm one would be better and I bought 6 mm.",
    bestFormat: null,
    reachLift: 49.9,
    savesLift: -21.8,
    sampleN: 19,
    significant: false
  }
];
