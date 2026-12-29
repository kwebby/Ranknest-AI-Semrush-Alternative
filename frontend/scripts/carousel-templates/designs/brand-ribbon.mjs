// Ribbons of colour that flow across the whole carousel: each leaves a slide at the height where the next one picks it up.
import { arrow } from "../kit.mjs";

const D = "#0D4F5C", C = "#FF8A5B", A = "#7ED3C4", L = "#F4FBF8", N = "#083640";
/** One ribbon from the left edge at height `a` to the right edge at `b`, `thick` wide, bending by `bend`. */
const ribbon = (fill, a, b, thick, bend) => `<path d="M-2 ${a}C200 ${a - bend} 420 ${b + bend} 722 ${b}v${thick}C420 ${b + bend + thick} 200 ${a - bend + thick} -2 ${a + thick}z" fill="${fill}"/>`;
const flow = (...r) => `<svg class="a" style="left:0;top:0" width="720" height="900">${r.join("")}</svg>`;

export default {
  css: `.s{background:${L};color:${N}}
h1{font-size:106px;line-height:.94;font-weight:850;letter-spacing:-.06em}
h2{font-size:64px;line-height:1;font-weight:850;letter-spacing:-.045em}
p{font-size:29px;line-height:1.4;font-weight:550;letter-spacing:-.015em}
.k{width:70px;height:70px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:850;flex:none}`,
  slides: [
    `<div class="a" style="inset:0;background:${D}"></div>${flow(ribbon(A, 640, 520, 90, 130), ribbon(C, 730, 610, 90, 130), ribbon(L, 820, 700, 210, 130))}
     <h1 class="a" style="left:50px;top:64px;color:${L}">From first<br>click to<br>regular</h1><p class="a" style="left:54px;top:394px;width:400px;color:${L};font-size:32px">Four emails that turn a visitor into a reader</p>
     <div class="a" style="right:54px;bottom:50px">${arrow(D, 72, 8)}</div>`,
    `${flow(ribbon(A, 520, 640, 90, 110), ribbon(C, 610, 730, 90, 110))}<div class="a k" style="left:52px;top:58px;background:${D};color:${L}">1</div><h2 class="a" style="left:52px;top:152px;font-size:72px">Say hello<br>straight away</h2>
     <p class="a" style="left:54px;top:318px;width:560px;font-size:32px">Send it within a minute, while they still remember you. Ask one question.</p>
     <p class="a" style="left:54px;bottom:54px;width:330px;font-weight:750">Then give them what you promised</p>`,
    `${flow(ribbon(A, 640, 60, 90, 30), ribbon(C, 730, 150, 90, 30))}
     <h2 class="a" style="left:52px;top:62px">Then<br>space<br>them out</h2>
     <div class="a col" style="left:366px;top:566px;gap:26px">${[["2", "Day 2", "Your best page"], ["3", "Day 5", "One mistake"], ["4", "Day 9", "What you sell"]].map(([n, d, t]) => `<div class="row" style="gap:20px"><div class="k" style="background:${D};color:${L}">${n}</div><div><p style="font-weight:800;line-height:1.2">${d}</p><p style="line-height:1.2;font-size:25px;white-space:nowrap">${t}</p></div></div>`).join("")}</div>`,
    `${flow(ribbon(A, 60, 300, 90, -60), ribbon(C, 150, 390, 900, -60))}
     <h1 class="a" style="left:50px;bottom:200px">Write the<br>first one<br>today</h1><p class="a" style="left:54px;bottom:66px;width:520px;font-size:33px;font-weight:650">Save this and come back for the other three on Friday.</p>`,
  ],
};
