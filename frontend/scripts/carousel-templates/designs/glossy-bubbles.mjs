// Shiny bubbles, a chrome star and jelly buttons, drawn with gradients.
import { star } from "../kit.mjs";

const N = "#1D1550";
const defs = `<svg class="a" width="0" height="0"><defs>
${[["pink", "#FFE3F5", "#FF6FC2", "#B4238A"], ["aqua", "#E9FFFD", "#5FDDDC", "#1B7FA6"], ["blue", "#E6EBFF", "#6E86FF", "#3426B5"], ["lime", "#FBFFE0", "#C6EE4E", "#5E9A1E"]].map(([id, a, b, c]) => `<radialGradient id="${id}" cx=".34" cy=".28" r=".8"><stop offset="0" stop-color="${a}"/><stop offset=".42" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></radialGradient>`).join("")}
<linearGradient id="chrome" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".3" stop-color="#B9C3E6"/><stop offset=".48" stop-color="#5A62A0"/><stop offset=".54" stop-color="#E9EDFF"/><stop offset=".8" stop-color="#9AA6D8"/><stop offset="1" stop-color="#F6F7FF"/></linearGradient></defs></svg>`;
const ball = (id, size, style) => `<svg class="a" style="${style};filter:drop-shadow(0 ${size / 12}px ${size / 10}px #1d155040)" width="${size}" height="${size}" viewBox="0 0 100 100"><circle cx="50" cy="50" r="49" fill="url(#${id})"/><ellipse cx="36" cy="24" rx="19" ry="10" fill="#fff" opacity=".8" transform="rotate(-28 36 24)"/><path d="M20 72a38 38 0 0 0 58 4" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".4"/></svg>`;
const chrome = (size, style) => `<svg class="a" style="${style};filter:drop-shadow(0 12px 14px #1d155045)" width="${size}" height="${size}" viewBox="-100 -100 200 200"><polygon points="${star(4, 96, 30)}" fill="url(#chrome)" stroke="#fff" stroke-width="4" stroke-linejoin="round"/></svg>`;
const jelly = (from, to, text, style = "") => `<div style="position:relative;border-radius:70px;padding:26px 40px 30px;font-size:36px;font-weight:800;letter-spacing:-.03em;color:${N};background:linear-gradient(${from},${to});box-shadow:inset 0 -9px 16px #1d155030,inset 0 5px 0 #ffffffb0,0 14px 22px #1d155030;${style}"><i class="a" style="left:28px;right:28px;top:9px;height:22px;border-radius:30px;background:linear-gradient(#ffffffd0,#ffffff20)"></i><span style="position:relative">${text}</span></div>`;

export default {
  css: `.s{background:linear-gradient(160deg,#CFE3FF,#EBDCFF 52%,#FFD9EF);color:${N}}
h1{font-size:122px;line-height:.9;font-weight:900;letter-spacing:-.065em}
h2{font-size:70px;line-height:.98;font-weight:900;letter-spacing:-.05em}
p{font-size:30px;line-height:1.36;font-weight:650;letter-spacing:-.02em}`,
  slides: [
    `${defs}${ball("pink", 330, "right:-62px;top:-46px")}${ball("aqua", 150, "left:58px;top:74px")}${ball("blue", 250, "left:-74px;bottom:-54px")}${ball("lime", 120, "right:72px;bottom:176px")}${chrome(190, "left:250px;top:120px")}
     <h1 class="a" style="left:52px;top:330px">Pick a<br>colour,<br>keep it</h1><div class="a" style="right:52px;bottom:54px">${jelly("#FFFFFF", "#DCE4FF", "Three tiny rules")}</div>`,
    `${defs}${ball("lime", 190, "right:-34px;top:-30px")}<h2 class="a" style="left:52px;top:60px">The three<br>rules</h2>
     <div class="a col" style="left:52px;right:52px;top:248px;gap:34px">${jelly("#FFC1E6", "#FF7CC8", "One colour for buttons")}${jelly("#BFF6F3", "#62DAD9", "One for everything else")}${jelly("#E8F9A6", "#C0E94A", "Never use them backwards")}</div>
     <p class="a" style="left:56px;bottom:66px;width:500px;font-size:33px">People learn your buttons in about three taps. Don’t make them start again.</p>${ball("blue", 130, "right:34px;bottom:36px")}`,
    `${defs}${ball("aqua", 210, "right:-50px;bottom:-40px")}<h2 class="a" style="left:52px;top:60px">See it work</h2>
     <div class="a" style="left:52px;right:52px;top:170px;height:480px;border-radius:44px;background:#ffffffc8;box-shadow:inset 0 3px 0 #fff,0 18px 30px #1d155028;padding:40px"><div style="height:120px;border-radius:26px;background:linear-gradient(120deg,#62DAD9,#6E86FF)"></div><div style="height:22px;width:82%;border-radius:12px;background:#1d155030;margin-top:34px"></div><div style="height:22px;width:64%;border-radius:12px;background:#1d155030;margin-top:18px"></div><div style="margin-top:46px;width:344px">${jelly("#FFC1E6", "#FF7CC8", "Try it for free")}</div></div>
     <p class="a" style="left:56px;bottom:72px;width:470px;font-size:33px">Only one thing here is pink, so everyone knows where to tap.</p>`,
  ],
};
