// Deep teal and cream: a round portrait, and questions and answers as speech bubbles.
import { arrow } from "../kit.mjs";

const D = "#0F3D3E", C = "#F6F0E2", O = "#FF8562", M = "#9FD8C4";
/** A person made of flat shapes in a circle `size` across. */
const face = (size, shirt = O) => `<svg width="${size}" height="${size}" viewBox="0 0 400 400"><defs><clipPath id="r"><circle cx="200" cy="200" r="200"/></clipPath></defs><g clip-path="url(#r)"><rect width="400" height="400" fill="${M}"/>
<path d="M44 420c4-96 58-130 128-138 14 20 42 20 56 0 70 8 124 42 128 138z" fill="${shirt}"/><path d="M166 236h68v58c-16 26-52 26-68 0z" fill="#E0A884"/><path d="M166 258c20 18 48 18 68 0v14c-20 18-48 18-68 0z" fill="#0000001f"/>
<path d="M138 158c0-54 26-80 62-80s62 26 62 80c0 60-28 100-62 100s-62-40-62-100z" fill="#E0A884"/><path d="M130 168c-12-70 18-112 74-112 58 0 84 40 66 110-4-24-12-38-24-48-32 8-66 6-92-8-12 14-20 32-24 58z" fill="#3A2320"/>
<path d="M146 172c0-10 8-16 24-16s24 6 24 16-8 20-24 20-24-10-24-20zM206 172c0-10 8-16 24-16s24 6 24 16-8 20-24 20-24-10-24-20zM194 168h12" fill="none" stroke="${D}" stroke-width="6"/></g></svg>`;
const bubble = (text, { left, right, top, back, color, side, size = 31 }) => `<div class="a" style="${left != null ? `left:${left}px` : `right:${right}px`};top:${top}px;max-width:560px;background:${back};color:${color};border-radius:34px;border-bottom-${side}-radius:6px;padding:26px 32px 28px;font-size:${size}px;line-height:1.32;font-weight:600;letter-spacing:-.02em">${text}</div>`;

export default {
  css: `.s{background:${D};color:${C}}
h1{font-size:92px;line-height:.95;font-weight:850;letter-spacing:-.055em}
h2{font-size:60px;line-height:1.02;font-weight:850;letter-spacing:-.045em}
p{font-size:28px;line-height:1.4;font-weight:500;letter-spacing:-.01em}
.k{font-size:22px;font-weight:700}`,
  slides: [
    `<h1 class="a" style="left:48px;top:58px">Ask me about<br>your first<br>100 readers</h1>
     <div class="a" style="right:-34px;bottom:-92px">${face(560)}</div>
     <div class="a" style="left:48px;top:392px;width:216px;background:${C};color:${D};border-radius:28px;border-bottom-right-radius:6px;padding:24px 26px 26px"><p style="font-size:25px;font-weight:650;line-height:1.3">Three questions I get every single week</p></div>
     <div class="a" style="left:48px;bottom:48px">${arrow(O, 76, 8)}</div>`,
    `<div class="a k" style="left:52px;top:56px;color:${M}">Question 1</div>
     ${bubble("Where do I find them if nobody knows me yet?", { left: 52, top: 104, back: C, color: D, side: "left", size: 38 })}
     ${bubble("Go where they already talk. One forum, one group, one newsletter that takes guest pieces.", { right: 52, top: 306, back: O, color: D, side: "right" })}
     ${bubble("Answer ten questions there before you share a single link.", { right: 52, top: 546, back: O, color: D, side: "right" })}
     <div class="a row" style="left:52px;right:52px;bottom:42px;justify-content:space-between"><div style="width:104px;height:104px">${face(104)}</div>${arrow(C, 56, 6)}</div>`,
    `<div class="a" style="inset:0;background:${C}"></div><div class="a k" style="left:52px;top:56px;color:#0F3D3Eb0">Question 2</div>
     <h2 class="a" style="left:52px;top:98px;color:${D};width:610px">How often should<br>I write?</h2>
     <div class="a" style="left:52px;right:52px;top:268px;display:grid;grid-template-columns:repeat(4,1fr);gap:14px">${Array.from({ length: 12 }, (_, i) => `<div style="height:92px;border-radius:20px;background:${i % 4 === 1 ? O : "#0F3D3E17"}"></div>`).join("")}</div>
     <div class="a" style="left:52px;top:610px;color:${D};width:600px"><p style="font-size:36px;line-height:1.25;font-weight:750;letter-spacing:-.03em">Once a week, on the same day.</p><p style="margin-top:16px;font-size:29px">People come back to a rhythm. They can’t come back to a surprise.</p></div>`,
    `<div class="a" style="inset:0;background:${O}"></div><div class="a" style="left:200px;top:72px">${face(320, C)}</div>
     <h2 class="a" style="left:40px;right:40px;top:440px;text-align:center;color:${D};font-size:84px;line-height:.96">What’s your<br>question?</h2>
     <div class="a" style="left:92px;right:92px;bottom:78px;background:${D};color:${C};border-radius:34px;padding:32px 40px;text-align:center"><p style="font-size:30px;font-weight:650">Leave it in the comments. I answer every one of them.</p></div>`,
  ],
};
