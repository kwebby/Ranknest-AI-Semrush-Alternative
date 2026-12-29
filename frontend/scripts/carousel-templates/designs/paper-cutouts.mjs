// Cut paper: leaves and hills in sage, blush and butter, each with a soft shadow.
import { arrow } from "../kit.mjs";

const F = "#2E4A38", S = "#E3ECD9", B = "#F3B7A4", Y = "#F6D98B", G = "#8FB08A", W = "#FBFAF3";
const shadow = "filter:drop-shadow(0 7px 7px #2e4a3838)";
const leaf = (fill, vein, size, turn, style) => `<svg class="a" style="${style};${shadow};transform:rotate(${turn}deg)" width="${size}" height="${size * 1.9}" viewBox="0 0 100 190"><path d="M50 2c46 44 58 108 2 186C-10 116 2 44 50 2z" fill="${fill}"/><path d="M50 24v150M50 66l24-20M50 66L27 48M50 100l29-22M50 100L21 80M50 134l24-19M50 134l-23-18" fill="none" stroke="${vein}" stroke-width="3" stroke-linecap="round"/></svg>`;
const hill = (fill, d) => `<svg class="a" style="left:0;bottom:0;${shadow}" width="720" height="360" viewBox="0 0 720 360"><path d="${d}" fill="${fill}"/></svg>`;
/** A plant, `step` 0 to 3: seed, sprout, young, grown. */
const plant = (step) => `<svg width="120" height="150" viewBox="0 0 120 150" style="${shadow}">${step ? `<path d="M60 142V${[0, 96, 58, 34][step]}" stroke="${F}" stroke-width="7" stroke-linecap="round"/>` : ""}${step >= 1 ? `<path d="M60 104c-4-24-20-32-40-32 2 22 16 34 40 32zM60 104c4-24 20-32 40-32-2 22-16 34-40 32z" fill="${G}"/>` : ""}${step >= 2 ? `<path d="M60 72c-3-22-16-30-34-31 1 20 13 32 34 31zM60 72c3-22 16-30 34-31-1 20-13 32-34 31z" fill="${F}"/>` : ""}${step >= 3 ? `<g fill="${B}"><circle cx="60" cy="14" r="13"/><circle cx="43" cy="27" r="13"/><circle cx="77" cy="27" r="13"/><circle cx="50" cy="45" r="13"/><circle cx="70" cy="45" r="13"/></g><circle cx="60" cy="31" r="10" fill="${Y}"/>` : ""}${step ? "" : `<ellipse cx="60" cy="126" rx="17" ry="22" fill="${F}"/>`}</svg>`;

export default {
  css: `.s{background:${S};color:${F}}
h1{font-size:100px;line-height:.95;font-weight:800;letter-spacing:-.055em}
h2{font-size:64px;line-height:1;font-weight:800;letter-spacing:-.045em}
p{font-size:29px;line-height:1.38;font-weight:550;letter-spacing:-.015em}
.step{display:grid;grid-template-columns:132px 1fr;align-items:center;gap:24px;height:158px}.step b{display:block;font-size:33px;font-weight:800;letter-spacing:-.03em;margin-bottom:2px}`,
  slides: [
    `${leaf(G, S, 210, 128, "left:-74px;top:-150px")}${leaf(B, W, 190, 212, "right:-34px;top:-126px")}${leaf(Y, W, 150, 158, "right:196px;top:-160px")}
     <h1 class="a" style="left:52px;top:252px">Grow ten<br>pages from<br>one idea</h1><p class="a" style="left:56px;top:570px;width:520px;font-size:32px">Plant it once and let it branch</p>
     ${hill(Y, "M0 210C130 120 270 130 400 200s220 60 320 0v160H0z")}${hill(G, "M0 290c150-90 330-40 460-10s180 10 260-50v130H0z")}
     <div class="a" style="right:56px;bottom:44px">${arrow(W, 72, 8)}</div>`,
    `<div class="a" style="inset:0;background:${W}"></div><h2 class="a" style="left:52px;top:58px">How it grows</h2>
     <div class="a" style="left:48px;right:48px;top:158px">${[["Seed", "One question from a customer"], ["Sprout", "A plain answer, about 300 words"], ["Stem", "Each part gets a page of its own"], ["Flower", "They link up, and people stay"]].map(([a, b], i) => `<div class="step"><div>${plant(i)}</div><div><b>${a}</b><p>${b}</p></div></div>`).join("")}</div>
     <div class="a" style="left:0;right:0;bottom:0;height:62px;background:${G}"></div>`,
    `<h2 class="a" style="left:52px;top:58px">Take “sourdough”</h2>
     <svg class="a" style="left:0;top:0" width="720" height="900" fill="none" stroke="${F}" stroke-width="6" stroke-linecap="round"><path d="M360 470C300 380 240 350 196 318M360 470c50-90 110-120 160-152M360 470c-70 60-120 100-166 156M360 470c70 60 116 100 164 156"/></svg>
     ${[["How to start one", 52, 212, B], ["Best flour", 392, 212, Y], ["Why it’s flat", 52, 610, Y], ["Bake in a pan", 392, 610, B]].map(([t, x, y, c]) => `<div class="a row" style="left:${x}px;top:${y}px;width:276px;height:124px;border-radius:62px;background:${c};justify-content:center;font-size:29px;font-weight:750;letter-spacing:-.03em;${shadow}">${t}</div>`).join("")}
     <div class="a row" style="left:236px;top:382px;width:248px;height:176px;border-radius:50%;background:${F};color:${W};justify-content:center;font-size:36px;font-weight:800;letter-spacing:-.03em;${shadow}">Sourdough</div>
     <p class="a" style="left:52px;right:52px;bottom:46px;text-align:center;font-weight:650">Four pages, and none of them compete</p>`,
    `<div class="a" style="inset:0;background:${B}"></div>${leaf(F, G, 200, 24, "left:-50px;bottom:-110px")}${leaf(Y, W, 180, -30, "right:-20px;bottom:-90px")}${leaf(W, B, 150, 4, "left:250px;bottom:-130px")}
     <h1 class="a" style="left:52px;top:84px">What will<br>you plant<br>first?</h1><p class="a" style="left:56px;top:412px;width:540px;font-size:33px">Save this, and write down one question while you remember it.</p>`,
  ],
};
