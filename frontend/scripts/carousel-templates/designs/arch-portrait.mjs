// Warm sand and terracotta, with an arched window for a portrait.
import { arrow } from "../kit.mjs";

const B = "#2B1A13", T = "#C4532F", S = "#F2E6D8", P = "#E9B794";
/** A person made of flat shapes, standing in an arch `w` wide and `h` high. */
const arch = (w, h, { back = T, hair = B, top = "#F7D9A8", skin = "#B5764F" } = {}) => `<svg width="${w}" height="${h}" viewBox="0 0 400 520" preserveAspectRatio="xMidYMax slice"><defs><clipPath id="c${back.slice(1)}"><path d="M0 520V200a200 200 0 0 1 400 0v320z"/></clipPath></defs><g clip-path="url(#c${back.slice(1)})"><rect width="400" height="520" fill="${back}"/><circle cx="312" cy="142" r="62" fill="${P}" opacity=".55"/>
<path d="M108 330c-26-150 6-222 92-222s120 74 94 222z" fill="${hair}"/><path d="M168 300h64v76h-64z" fill="${skin}"/><path d="M168 322c18 20 46 20 64 0v22c-20 16-44 16-64 0z" fill="#00000026"/><path d="M142 212c0-52 24-78 58-78s58 26 58 78c0 62-26 104-58 104s-58-42-58-104z" fill="${skin}"/><path d="M138 222c-4-64 22-96 66-96 40 0 64 30 60 92-26-8-54-24-74-50-12 24-28 42-52 54z" fill="${hair}"/>
<path d="M40 520c2-104 50-148 124-158 18 28 54 28 72 0 74 10 122 54 124 158z" fill="${top}"/><path d="M164 362c18 28 54 28 72 0l12 4c-20 44-76 44-96 0z" fill="#0000001c"/></g></svg>`;

export default {
  css: `.s{background:${S};color:${B}}
h1{font-size:104px;line-height:.93;font-weight:850;letter-spacing:-.06em}
h2{font-size:64px;line-height:1;font-weight:850;letter-spacing:-.045em}
p{font-size:28px;line-height:1.4;font-weight:500;letter-spacing:-.01em}
.n{font-size:23px;font-weight:700}
.step{display:grid;grid-template-columns:92px 1fr;padding:25px 0;border-top:2px solid #2b1a132e;font-size:29px;line-height:1.3;font-weight:600;letter-spacing:-.02em}.step b{color:${T};font-weight:850}`,
  slides: [
    `<div class="a" style="right:44px;top:52px">${arch(380, 474)}</div>
     <div class="a n" style="left:48px;top:56px;width:180px;line-height:1.3">A year of working for myself</div>
     <h1 class="a" style="left:44px;top:552px">What I’d tell<br>me in week<br>one</h1><div class="a" style="right:48px;bottom:56px">${arrow(T, 74, 8)}</div>`,
    `<div class="a" style="inset:0;background:${T}"></div><h2 class="a" style="left:52px;top:64px;color:${S};width:600px;font-size:76px">Charge for the result, not the hours</h2>
     <div class="a" style="left:0;right:0;bottom:0;height:500px;background:${S};border-radius:360px 360px 0 0"></div>
     <div class="a" style="left:130px;right:130px;top:530px;text-align:center"><p style="font-size:30px;font-weight:600">I sold days at first. Clients counted them.</p><p style="margin-top:22px">When I sold a finished page, with one price and one date, nobody asked how long it took.</p></div>
     <div class="a n" style="left:0;right:0;bottom:46px;text-align:center;color:${T}">2 of 4</div>`,
    `<div class="a" style="left:52px;top:58px"><h2>My Monday<br>routine</h2></div><div class="a" style="right:48px;top:48px">${arch(150, 196, { back: "#D9764F", top: S, skin: "#8F5638" })}</div>
     <div class="a" style="left:52px;right:52px;top:286px"><div class="step"><b>9:00</b><span style="padding-left:22px">Write the one thing that has to be done by Friday</span></div><div class="step"><b>9:20</b><span style="padding-left:22px">Reply to everyone who’s waiting</span></div><div class="step"><b>10:00</b><span style="padding-left:22px">Two hours on that one thing, with the phone in a drawer</span></div><div class="step" style="border-bottom:2px solid #2b1a132e"><b>12:00</b><span style="padding-left:22px">Look for next month’s work</span></div></div>
     <div class="a row" style="left:52px;right:52px;bottom:48px;justify-content:space-between"><span class="n">3 of 4</span>${arrow(T, 56, 6)}</div>`,
    `<div class="a" style="left:0;top:0;right:0;height:520px;background:${P}"></div><div class="a" style="left:210px;top:74px">${arch(300, 446)}</div>
     <div class="a" style="left:52px;right:52px;top:566px;text-align:center"><h2 style="font-size:70px">What would you<br>tell yourself?</h2><p style="margin:24px auto 0;width:470px">Write it in the comments. Somebody in week one will read it.</p></div>`,
  ],
};
