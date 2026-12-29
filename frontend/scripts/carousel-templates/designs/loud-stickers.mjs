// Thick black outlines, hard shadows and stickers at an angle.
import { arrow, cross, star, tick } from "../kit.mjs";

const K = "#111111", Y = "#FFE14D", P = "#FF6B9E", B = "#3D9BFF", W = "#FFFFFF", M = "#7BE495";
const box = (back, style, text = "") => `<div class="a box" style="background:${back};${style}">${text}</div>`;
const burst = (fill, size, text, style) => `<div class="a" style="width:${size}px;height:${size}px;${style}"><svg class="a" width="${size}" height="${size}" viewBox="-100 -100 200 200"><polygon points="${star(14, 94, 74, 5, 6)}" fill="${K}"/><polygon points="${star(14, 94, 74)}" fill="${fill}" stroke="${K}" stroke-width="5" stroke-linejoin="round"/></svg><div class="a row" style="inset:0;justify-content:center;text-align:center;font-size:${size * 0.15}px;line-height:1.05;font-weight:850;letter-spacing:-.03em">${text}</div></div>`;

export default {
  css: `.s{background:${Y};color:${K}}
.box{border:6px solid ${K};box-shadow:11px 11px 0 ${K};border-radius:20px}
.big{font-size:116px;line-height:1;font-weight:900;letter-spacing:-.06em;padding:18px 34px 26px;white-space:nowrap}
h2{font-size:66px;line-height:.98;font-weight:900;letter-spacing:-.05em}
p{font-size:29px;line-height:1.32;font-weight:650;letter-spacing:-.02em}
.li{display:flex;gap:22px;align-items:center;padding:22px 26px;border-bottom:5px solid ${K};font-size:30px;line-height:1.2;font-weight:700;letter-spacing:-.025em}.li:last-child{border:0}`,
  slides: [
    `${box(W, "left:46px;top:84px;transform:rotate(-4deg)", '<div class="big">Your</div>')}${box(P, "left:132px;top:252px;transform:rotate(2.5deg)", '<div class="big">button</div>')}${box(B, "left:56px;top:424px;transform:rotate(-2deg)", '<div class="big">is boring</div>')}
     ${burst(M, 190, "Easy<br>to fix", "right:40px;top:52px;transform:rotate(10deg)")}
     <p class="a" style="left:54px;bottom:64px;width:420px;font-size:35px;font-weight:800">Swap one word and see who clicks</p>
     <div class="a box row" style="right:58px;bottom:62px;width:124px;height:104px;background:${W};justify-content:center">${arrow(K, 66, 9)}</div>`,
    `<div class="a" style="inset:0;background:${W}"></div><h2 class="a" style="left:48px;top:54px">Words that do<br>nothing</h2>
     ${box(P, "left:48px;right:60px;top:228px", ["Submit", "Click here", "Learn more", "OK"].map((t) => `<div class="li">${cross(K, 36, 7)}<span style="font-size:40px;font-weight:800">${t}</span></div>`).join(""))}
     <p class="a" style="left:52px;bottom:58px;width:560px;font-size:32px">None of them say what happens next. That’s the whole job of a button.</p>`,
    `<div class="a" style="inset:0;background:${B}"></div><h2 class="a" style="left:48px;top:54px">Say what<br>they get</h2>${burst(Y, 172, "Try<br>it!", "right:44px;top:42px;transform:rotate(-8deg)")}
     <div class="a box" style="left:48px;right:60px;top:258px;background:${W}"><div style="height:58px;border-bottom:5px solid ${K};display:flex;gap:12px;align-items:center;padding-left:22px">${[P, Y, M].map((c) => `<i style="width:22px;height:22px;border-radius:50%;border:4px solid ${K};background:${c}"></i>`).join("")}</div>${["Send me the checklist", "Show me the prices", "Book my free call", "Start my first page"].map((t) => `<div class="li">${tick(K, 36, 7)}<span style="font-size:36px;font-weight:800">${t}</span></div>`).join("")}</div>
     <p class="a" style="left:52px;bottom:58px;width:590px;font-size:32px">Finish the sentence “I want you to…” and use the ending.</p>`,
    `<div class="a" style="inset:0;background:${P}"></div>${box(W, "left:54px;right:64px;top:130px;transform:rotate(-2deg);padding:52px 44px 56px", '<h2 style="font-size:96px">Go change<br>one now</h2><p style="margin-top:28px;font-size:34px;width:460px">Pick your busiest page. It takes two minutes.</p>')}
     ${box(Y, "left:54px;bottom:112px;padding:26px 40px 30px;transform:rotate(1.5deg)", '<span style="font-size:42px;font-weight:900;letter-spacing:-.04em">Save this for later</span>')}${burst(M, 180, "You’re<br>welcome", "right:36px;bottom:170px;transform:rotate(12deg)")}`,
  ],
};
