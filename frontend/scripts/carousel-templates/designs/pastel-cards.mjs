// Lavender, peach and mint: soft shapes and rounded cards.
import { arrow, tick } from "../kit.mjs";

const V = "#35285E", L = "#EDE7FB", P = "#FFD0B8", M = "#C5EBD9", Y = "#FFEDA6", W = "#FFFFFF";
const blob = (fill, style) => `<svg class="a" style="${style}" viewBox="0 0 200 200"><path d="M168 42c30 34 30 92 2 126s-88 32-124 10S-2 108 12 62 66 2 102 6s44 12 66 36z" fill="${fill}"/></svg>`;
const sun = `<svg width="74" height="74" viewBox="0 0 74 74"><circle cx="37" cy="37" r="17" fill="${V}"/><g stroke="${V}" stroke-width="6" stroke-linecap="round"><path d="M37 5v7M37 62v7M5 37h7M62 37h7M14 14l5 5M55 55l5 5M14 60l5-5M55 19l5-5"/></g></svg>`;
const pen = `<svg width="74" height="74" viewBox="0 0 74 74"><path d="M14 60l5-18 31-31a9 9 0 0 1 13 13L32 55z" fill="${V}"/></svg>`;
const cup = `<svg width="74" height="74" viewBox="0 0 74 74"><path d="M10 24h42v24a16 16 0 0 1-16 16H26a16 16 0 0 1-16-16z" fill="${V}"/><path d="M52 30h6a8 8 0 0 1 0 18h-7" fill="none" stroke="${V}" stroke-width="6"/><path d="M22 6v9M34 6v9" stroke="${V}" stroke-width="6" stroke-linecap="round"/></svg>`;

export default {
  css: `.s{background:${L};color:${V}}
h1{font-size:104px;line-height:.96;font-weight:800;letter-spacing:-.055em}
h2{font-size:62px;line-height:1.02;font-weight:800;letter-spacing:-.045em}
p{font-size:28px;line-height:1.38;font-weight:550;letter-spacing:-.015em}
.card{border-radius:40px;padding:34px 36px;display:flex;gap:30px;align-items:center}
.card b{display:block;font-size:34px;font-weight:800;letter-spacing:-.03em;margin-bottom:6px}`,
  slides: [
    `${blob(P, "left:-120px;top:-110px;width:460px")}${blob(M, "right:-150px;top:210px;width:470px")}${blob(Y, "left:-90px;bottom:-150px;width:440px")}
     <div class="a" style="left:48px;right:48px;top:150px;background:${W};border-radius:56px;padding:62px 50px 56px"><h1>A calmer<br>content<br>week</h1><p style="margin-top:32px;width:430px;font-size:31px">Three small habits, about twenty minutes each</p></div>
     <div class="a row" style="right:56px;bottom:64px;width:112px;height:112px;border-radius:50%;background:${V};justify-content:center">${arrow(W, 54, 7)}</div>`,
    `<h2 class="a" style="left:52px;top:60px">The three habits</h2>
     <div class="a col" style="left:48px;right:48px;top:172px;gap:22px"><div class="card" style="background:${P};height:204px">${sun}<div><b>Monday: collect</b><p>Write down five questions you heard last week</p></div></div><div class="card" style="background:${M};height:204px">${pen}<div><b>Wednesday: draft</b><p>Answer one, badly and quickly</p></div></div><div class="card" style="background:${Y};height:204px">${cup}<div><b>Friday: finish</b><p>Tidy it, add a picture and publish</p></div></div></div>`,
    `${blob(P, "right:-130px;top:-120px;width:400px")}<h2 class="a" style="left:52px;top:60px">What a month<br>looks like</h2>
     <div class="a" style="left:48px;right:48px;top:238px;background:${W};border-radius:44px;padding:36px 34px 38px"><div style="display:grid;grid-template-columns:repeat(5,1fr);gap:16px;text-align:center;font-size:22px;font-weight:700">${["M", "T", "W", "T", "F"].map((d) => `<span>${d}</span>`).join("")}${Array.from({ length: 20 }, (_, i) => `<span style="height:82px;border-radius:24px;background:${[P, "#F3F0FA", M, "#F3F0FA", Y][i % 5]};display:flex;align-items:center;justify-content:center">${i % 5 === 4 ? tick(V, 34, 6) : ""}</span>`).join("")}</div></div>
     <p class="a" style="left:56px;bottom:62px;width:560px;font-size:31px;font-weight:650">Four finished pieces, and no Sunday evenings lost to any of them.</p>`,
    `${blob(M, "left:-140px;top:-90px;width:480px")}${blob(P, "right:-120px;bottom:-130px;width:500px")}
     <div class="a" style="left:48px;right:48px;top:216px;background:${W};border-radius:56px;padding:58px 48px;text-align:center"><h2 style="font-size:76px">Start this<br>Monday</h2><p style="margin-top:26px;font-size:31px">Save this, and put the first twenty minutes in your calendar.</p><div style="margin:38px auto 0;width:292px;background:${V};color:${W};border-radius:50px;padding:24px 0 26px;font-size:28px;font-weight:750">Save for later</div></div>`,
  ],
};
