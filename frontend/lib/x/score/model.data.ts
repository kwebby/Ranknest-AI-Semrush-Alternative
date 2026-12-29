/**
 * The numbers behind the X score. Don't edit them by hand: they were measured together.
 *
 * They come from one study of 21,864 public X posts by 7,829 accounts, posted 1 January to
 * 24 August 2026. Only the numbers are here. The posts, their text and their authors aren't part of
 * this repository, so the numbers can't be worked out again from it.
 *
 * Rows survive four gates: significant at FDR 0.05, n_present >= 100, no sign flip between
 * pooled and stratified estimates, and not a known corpus artifact.
 *
 * WINNERS-ONLY CORPUS. Every lift here compares posts that ALREADY cleared an engagement floor.
 * None of it is a failure rate. `limitation` must be rendered wherever these numbers appear.
 */

import type { XModel } from "./types";

export const X_MODEL: XModel = {
  "modelVersion": "x-study-2026-08-24",
  "corpusN": 21864,
  "corpusCreators": 7829,
  "corpusDateRange": "2026-01-01 to 2026-08-24",
  "limitation": "Supports statements of the form \"among posts that already performed, X out-performed Y\". It cannot support base-rate statements such as \"X% of threads fail\", because non-performing posts were never sampled.",
  "populations": {
    "sub25k": {
      "population": "audience in {builder, mixed} AND followers < 25,000 — the small-account stratum.",
      "nPopulation": 6521,
      "baselineMedianLikes": 650,
      "baselineMedianBookmarks": 347,
      "features": [
        {
          "key": "single_line",
          "label": "Whole post is one unbroken line (no line break)",
          "reachLift": 169.5,
          "savesLift": -32.4,
          "n": 874,
          "prevalencePct": 13.4,
          "ciLow": 128.8,
          "ciHigh": 206.4,
          "savesP": 3e-7,
          "tiersUsed": 3,
          "tiersPositive": 3,
          "tiersTotal": 3
        },
        {
          "key": "tool_named",
          "label": "A named AI tool appears in the opening line",
          "reachLift": 30,
          "savesLift": 7.7,
          "n": 2471,
          "prevalencePct": 37.89,
          "ciLow": 18.1,
          "ciHigh": 36.1,
          "savesP": 0.000002,
          "tiersUsed": 3,
          "tiersPositive": 3,
          "tiersTotal": 3
        },
        {
          "key": "colon_in_hook",
          "label": "A colon in the opening line",
          "reachLift": 14.7,
          "savesLift": 48.5,
          "n": 928,
          "prevalencePct": 14.23,
          "ciLow": 1.6,
          "ciHigh": 27.4,
          "savesP": 0,
          "tiersUsed": 3,
          "tiersPositive": 1,
          "tiersTotal": 3
        },
        {
          "key": "numeral_in_hook",
          "label": "A digit appears in the opening line",
          "reachLift": -14,
          "savesLift": -2.4,
          "n": 2744,
          "prevalencePct": 42.08,
          "ciLow": -19.5,
          "ciHigh": -8.3,
          "savesP": 0.05488515,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "allcaps_word",
          "label": "An ALL-CAPS word of three or more letters in the opening line",
          "reachLift": -14.4,
          "savesLift": 17.3,
          "n": 1645,
          "prevalencePct": 25.23,
          "ciLow": -19.3,
          "ciHigh": -7,
          "savesP": 4.3e-7,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "hook_le_10_words",
          "label": "Opening line of ten words or fewer",
          "reachLift": -22.3,
          "savesLift": -22.4,
          "n": 3431,
          "prevalencePct": 52.61,
          "ciLow": -25.9,
          "ciHigh": -15.5,
          "savesP": 0.00027052,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "ext_link",
          "label": "Genuine off-platform outbound link (API url entities, t.co self-links removed)",
          "reachLift": -22.8,
          "savesLift": 55.5,
          "n": 709,
          "prevalencePct": 10.87,
          "ciLow": -30.9,
          "ciHigh": -13,
          "savesP": 0.00003105,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "media_present",
          "label": "Any native media attached (image, carousel, video, poll)",
          "reachLift": -26.6,
          "savesLift": 23.3,
          "n": 4871,
          "prevalencePct": 74.7,
          "ciLow": -33.5,
          "ciHigh": -21.3,
          "savesP": 0.00026122,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "engagement_bait",
          "label": "Explicit comment-to-get / reply-gate bait",
          "reachLift": -28.4,
          "savesLift": 35,
          "n": 173,
          "prevalencePct": 2.65,
          "ciLow": -35.9,
          "ciHigh": -17.3,
          "savesP": 0.0001309,
          "tiersUsed": 2,
          "tiersPositive": 0,
          "tiersTotal": 2
        },
        {
          "key": "thread",
          "label": "Post is the opener of a multi-post thread",
          "reachLift": -33.6,
          "savesLift": 10,
          "n": 2391,
          "prevalencePct": 36.67,
          "ciLow": -37.8,
          "ciHigh": -28.1,
          "savesP": 0.00051996,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "hashtag",
          "label": "At least one hashtag",
          "reachLift": -35.1,
          "savesLift": -77.3,
          "n": 529,
          "prevalencePct": 8.11,
          "ciLow": -42.5,
          "ciHigh": -27.1,
          "savesP": 0,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        },
        {
          "key": "emoji_4plus",
          "label": "Four or more emoji in the post body",
          "reachLift": -38.4,
          "savesLift": -36.8,
          "n": 421,
          "prevalencePct": 6.46,
          "ciLow": -45.6,
          "ciHigh": -31.8,
          "savesP": 0.000002,
          "tiersUsed": 3,
          "tiersPositive": 0,
          "tiersTotal": 3
        }
      ]
    },
    "analysis": {
      "population": "audience in {builder, mixed} — the actionable population; consumer chatter excluded.",
      "nPopulation": 18692,
      "baselineMedianLikes": 906.5,
      "baselineMedianBookmarks": 408,
      "features": [
        {
          "key": "single_line",
          "label": "Whole post is one unbroken line (no line break)",
          "reachLift": 74.4,
          "savesLift": -47.6,
          "n": 2428,
          "prevalencePct": 12.99,
          "ciLow": 84.2,
          "ciHigh": 116.7,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 6,
          "tiersTotal": 6
        },
        {
          "key": "tool_named",
          "label": "A named AI tool appears in the opening line",
          "reachLift": 29.6,
          "savesLift": 17,
          "n": 7455,
          "prevalencePct": 39.88,
          "ciLow": 22.1,
          "ciHigh": 35.3,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 6,
          "tiersTotal": 6
        },
        {
          "key": "colon_in_hook",
          "label": "A colon in the opening line",
          "reachLift": 11.4,
          "savesLift": 14.1,
          "n": 3404,
          "prevalencePct": 18.21,
          "ciLow": 15.9,
          "ciHigh": 32.1,
          "savesP": 0.00009476,
          "tiersUsed": 6,
          "tiersPositive": 4,
          "tiersTotal": 6
        },
        {
          "key": "demo",
          "label": "Screen-recorded product demonstration",
          "reachLift": -0.8,
          "savesLift": 145,
          "n": 963,
          "prevalencePct": 5.15,
          "ciLow": -21.4,
          "ciHigh": -0.4,
          "savesP": 0,
          "tiersUsed": 5,
          "tiersPositive": 2,
          "tiersTotal": 5
        },
        {
          "key": "quote",
          "label": "Quote-post of another account",
          "reachLift": -1.3,
          "savesLift": 36.8,
          "n": 4609,
          "prevalencePct": 24.66,
          "ciLow": -10.7,
          "ciHigh": -1.2,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 1,
          "tiersTotal": 6
        },
        {
          "key": "numeral_in_hook",
          "label": "A digit appears in the opening line",
          "reachLift": -11.3,
          "savesLift": -11.6,
          "n": 7365,
          "prevalencePct": 39.4,
          "ciLow": -21.6,
          "ciHigh": -13.4,
          "savesP": 0.04657843,
          "tiersUsed": 6,
          "tiersPositive": 0,
          "tiersTotal": 6
        },
        {
          "key": "media_present",
          "label": "Any native media attached (image, carousel, video, poll)",
          "reachLift": -16,
          "savesLift": 43.2,
          "n": 13427,
          "prevalencePct": 71.83,
          "ciLow": -26.2,
          "ciHigh": -18.5,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 0,
          "tiersTotal": 6
        },
        {
          "key": "hook_le_10_words",
          "label": "Opening line of ten words or fewer",
          "reachLift": -17.7,
          "savesLift": -1.2,
          "n": 8764,
          "prevalencePct": 46.89,
          "ciLow": -31.8,
          "ciHigh": -25.4,
          "savesP": 0.12357648,
          "tiersUsed": 6,
          "tiersPositive": 0,
          "tiersTotal": 6
        },
        {
          "key": "engagement_bait",
          "label": "Explicit comment-to-get / reply-gate bait",
          "reachLift": -17.9,
          "savesLift": 39.3,
          "n": 678,
          "prevalencePct": 3.63,
          "ciLow": -33.4,
          "ciHigh": -20.2,
          "savesP": 0,
          "tiersUsed": 4,
          "tiersPositive": 0,
          "tiersTotal": 4
        },
        {
          "key": "thread",
          "label": "Post is the opener of a multi-post thread",
          "reachLift": -22.6,
          "savesLift": 44.4,
          "n": 6466,
          "prevalencePct": 34.59,
          "ciLow": -33.1,
          "ciHigh": -26.5,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 1,
          "tiersTotal": 6
        },
        {
          "key": "ext_link",
          "label": "Genuine off-platform outbound link (API url entities, t.co self-links removed)",
          "reachLift": -27.9,
          "savesLift": 35.3,
          "n": 2354,
          "prevalencePct": 12.59,
          "ciLow": -31.6,
          "ciHigh": -21.7,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 0,
          "tiersTotal": 6
        },
        {
          "key": "hashtag",
          "label": "At least one hashtag",
          "reachLift": -34.3,
          "savesLift": -68.8,
          "n": 1116,
          "prevalencePct": 5.97,
          "ciLow": -44.3,
          "ciHigh": -35.4,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 0,
          "tiersTotal": 6
        },
        {
          "key": "emoji_4plus",
          "label": "Four or more emoji in the post body",
          "reachLift": -34.9,
          "savesLift": -33.4,
          "n": 1012,
          "prevalencePct": 5.41,
          "ciLow": -45.7,
          "ciHigh": -36.8,
          "savesP": 0,
          "tiersUsed": 6,
          "tiersPositive": 0,
          "tiersTotal": 6
        }
      ]
    }
  },
  "hourCurveUtc": [
    {
      "hour": 0,
      "medianLikes": 667.5,
      "liftPct": 2.7,
      "n": 134
    },
    {
      "hour": 1,
      "medianLikes": 687,
      "liftPct": 5.7,
      "n": 180
    },
    {
      "hour": 2,
      "medianLikes": 570.5,
      "liftPct": -12.2,
      "n": 218
    },
    {
      "hour": 3,
      "medianLikes": 407.5,
      "liftPct": -37.3,
      "n": 254
    },
    {
      "hour": 4,
      "medianLikes": 399,
      "liftPct": -38.6,
      "n": 299
    },
    {
      "hour": 5,
      "medianLikes": 486,
      "liftPct": -25.2,
      "n": 311
    },
    {
      "hour": 6,
      "medianLikes": 535.5,
      "liftPct": -17.6,
      "n": 252
    },
    {
      "hour": 7,
      "medianLikes": 612,
      "liftPct": -5.8,
      "n": 225
    },
    {
      "hour": 8,
      "medianLikes": 559,
      "liftPct": -14,
      "n": 261
    },
    {
      "hour": 9,
      "medianLikes": 466,
      "liftPct": -28.3,
      "n": 270
    },
    {
      "hour": 10,
      "medianLikes": 608,
      "liftPct": -6.5,
      "n": 294
    },
    {
      "hour": 11,
      "medianLikes": 633,
      "liftPct": -2.6,
      "n": 295
    },
    {
      "hour": 12,
      "medianLikes": 629,
      "liftPct": -3.2,
      "n": 330
    },
    {
      "hour": 13,
      "medianLikes": 574,
      "liftPct": -11.7,
      "n": 425
    },
    {
      "hour": 14,
      "medianLikes": 696.5,
      "liftPct": 7.2,
      "n": 394
    },
    {
      "hour": 15,
      "medianLikes": 702,
      "liftPct": 8,
      "n": 387
    },
    {
      "hour": 16,
      "medianLikes": 722,
      "liftPct": 11.1,
      "n": 357
    },
    {
      "hour": 17,
      "medianLikes": 1108.5,
      "liftPct": 70.5,
      "n": 362
    },
    {
      "hour": 18,
      "medianLikes": 745,
      "liftPct": 14.6,
      "n": 313
    },
    {
      "hour": 19,
      "medianLikes": 915.5,
      "liftPct": 40.8,
      "n": 258
    },
    {
      "hour": 20,
      "medianLikes": 998,
      "liftPct": 53.5,
      "n": 218
    },
    {
      "hour": 21,
      "medianLikes": 788.5,
      "liftPct": 21.3,
      "n": 184
    },
    {
      "hour": 22,
      "medianLikes": 1152,
      "liftPct": 77.2,
      "n": 166
    },
    {
      "hour": 23,
      "medianLikes": 976,
      "liftPct": 50.2,
      "n": 134
    }
  ],
  "calibration": {
    "sub25k": {
      "reach": {
        "n": 6519,
        "p25": 1.9777,
        "p50": 2.2687,
        "p75": 2.6584,
        "p90": 2.8971
      },
      "saves": {
        "n": 6519,
        "p25": 0.8933,
        "p50": 1.1718,
        "p75": 1.2487,
        "p90": 1.2487
      }
    },
    "analysis": {
      "reach": {
        "n": 12171,
        "p25": 1.5909,
        "p50": 1.7233,
        "p75": 1.9337,
        "p90": 1.9337
      },
      "saves": {
        "n": 12171,
        "p25": 0.6131,
        "p50": 0.8353,
        "p75": 0.9151,
        "p90": 0.9228
      }
    }
  }
} as const;
