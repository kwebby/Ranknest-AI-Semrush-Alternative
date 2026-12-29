// A technical drawing: white lines on blue squared paper, with measurements and numbered notes.
import { arrow } from "../kit.mjs";

const B = "#153F94", W = "#FFFFFF", S = "#A9C8FF", Y = "#FFD84D";
const grid = `<svg class="a" style="left:0;top:0" width="720" height="900"><defs><pattern id="g" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0v24" fill="none" stroke="#ffffff16" stroke-width="1.5"/></pattern><pattern id="h" width="120" height="120" patternUnits="userSpaceOnUse"><path d="M120 0H0v120" fill="none" stroke="#ffffff2c" stroke-width="1.5"/></pattern></defs><rect width="720" height="900" fill="url(#g)"/><rect width="720" height="900" fill="url(#h)"/></svg>`;
const mark = (n, x, y) => `<div class="a row" style="left:${x - 24}px;top:${y - 24}px;width:48px;height:48px;border-radius:50%;background:${Y};color:${B};justify-content:center;font-size:25px;font-weight:800">${n}</div>`;
const label = (left, right) => `<div class="a row mono" style="left:48px;right:48px;bottom:42px;justify-content:space-between;border-top:2.5px solid ${W};padding-top:16px;font-size:21px;letter-spacing:-.03em"><span>${left}</span><span>${right}</span></div>`;

export default {
  css: `.s{background:${B};color:${W}}
h1{font-size:96px;line-height:.95;font-weight:850;letter-spacing:-.055em}
h2{font-size:60px;line-height:1;font-weight:850;letter-spacing:-.045em}
p{font-size:28px;line-height:1.38;font-weight:520;letter-spacing:-.015em}`,
  slides: [
    `${grid}<h1 class="a" style="left:46px;top:56px">How to build<br>a page that<br>answers</h1>
     <svg class="a" style="left:0;top:0" width="720" height="900" fill="none" stroke="${W}" stroke-width="4"><rect x="120" y="408" width="400" height="368" rx="4"/><path d="M120 458h400M152 500h220M152 532h148" /><rect x="152" y="566" width="336" height="86"/><path d="M152 684h336M152 712h336M152 740h200"/><g stroke="${S}" stroke-width="2.5"><path d="M560 408v368M548 408h24M548 776h24"/></g><circle cx="138" cy="433" r="5" fill="${W}"/><circle cx="158" cy="433" r="5" fill="${W}"/></svg>
     <div class="a mono" style="left:584px;top:560px;font-size:23px;line-height:1.3;letter-spacing:-.04em;color:${S}">one<br>screen</div>${label("Plan 1: the first screen", "1 / 4")}`,
    `${grid}<h2 class="a" style="left:48px;top:58px">The first screen</h2>
     <svg class="a" style="left:0;top:0" width="720" height="900" fill="none" stroke="${W}" stroke-width="4"><rect x="48" y="152" width="624" height="324" rx="4"/><path d="M96 214h380M96 252h270" stroke-width="16"/><path d="M96 304h450M96 334h400"/><rect x="96" y="376" width="210" height="58"/><path d="M130 405h142" stroke-width="8"/></svg>
     ${mark(1, 520, 232)}${mark(2, 592, 318)}${mark(3, 352, 405)}
     <div class="a" style="left:48px;right:48px;top:520px;display:grid;grid-template-columns:66px 1fr;row-gap:20px;align-items:start">${[["1", "The question, in the reader’s own words"], ["2", "The answer, in two sentences"], ["3", "One thing to do next, for people who are ready to go on"]].map(([n, t]) => `<b style="font-size:33px;line-height:1.15;color:${Y}">${n}</b><p style="line-height:1.3">${t}</p>`).join("")}</div>${label("Plan 2: the parts", "2 / 4")}`,
    `${grid}<h2 class="a" style="left:48px;top:58px">Leave space<br>for doubts</h2>
     <svg class="a" style="left:0;top:0" width="720" height="900" fill="none" stroke="${W}" stroke-width="4"><rect x="48" y="226" width="300" height="548" rx="4"/>${[0, 1, 2].map((i) => `<rect x="80" y="${262 + i * 166}" width="236" height="140" ${i === 1 ? `stroke="${Y}"` : `stroke-dasharray="12 9"`}/>`).join("")}<g stroke="${S}" stroke-width="2.5"><path d="M348 332h60M348 498h60M348 664h60"/></g></svg>
     ${[["Price", "Say it, or say how it’s worked out", 288], ["Proof", "One real example beats ten claims", 454], ["Way out", "What happens if it isn’t right", 620]].map(([a, b, y]) => `<div class="a" style="left:424px;top:${y}px;width:254px"><b style="font-size:33px;letter-spacing:-.03em">${a}</b><p style="font-size:25px;line-height:1.3;margin-top:4px">${b}</p></div>`).join("")}${label("Plan 3: below the fold", "3 / 4")}`,
    `${grid}<h1 class="a" style="left:46px;top:56px">Measure<br>twice,<br>publish<br>once</h1><svg class="a" style="left:48px;top:492px" width="624" height="96" fill="none" stroke="${Y}" stroke-width="4"><rect x="2" y="2" width="620" height="92" rx="4"/><path d="${Array.from({ length: 24 }, (_, i) => `M${28 + i * 25} 2v${i % 4 === 0 ? 46 : 26}`).join("")}"/></svg>
     <p class="a" style="left:48px;top:640px;width:560px;font-size:32px">Save this plan, and hold it next to a page you wrote last year.</p>${label("Plan 4: your turn", "4 / 4")}`,
  ],
};
