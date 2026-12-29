// A reference card: a strict grid of small blocks, a coloured header and one idea in each block.
import { cross, tick } from "../kit.mjs";

const N = "#14213D", B = "#2F62E8", Y = "#F9C846", L = "#EDF2FC", W = "#FFFFFF";
const top = (title, n) => `<div class="a" style="left:0;right:0;top:0;height:130px;background:${N}"></div><h2 class="a" style="left:40px;top:42px;color:${W}">${title}</h2><div class="a row" style="right:40px;top:38px;width:56px;height:56px;border-radius:14px;background:${Y};color:${N};justify-content:center;font-size:29px;font-weight:850">${n}</div>`;
const block = (title, text, back = L, color = N) => `<div class="b" style="background:${back};color:${color}"><b>${title}</b><span>${text}</span></div>`;

export default {
  css: `.s{background:${W};color:${N}}
h1{font-size:112px;line-height:.92;font-weight:880;letter-spacing:-.06em}
h2{font-size:44px;line-height:1.05;font-weight:850;letter-spacing:-.04em}
p{font-size:29px;line-height:1.35;font-weight:600;letter-spacing:-.02em}
.g{position:absolute;left:40px;right:40px;display:grid;gap:16px}
.b{border-radius:18px;padding:20px 22px;display:flex;flex-direction:column;justify-content:center;gap:6px}.b b{font-size:28px;line-height:1.15;font-weight:800;letter-spacing:-.03em}.b span{font-size:23px;line-height:1.32;font-weight:520;letter-spacing:-.015em}
.r{display:flex;gap:18px;align-items:center;font-size:25px;line-height:1.25;font-weight:620;letter-spacing:-.02em;background:${L};border-radius:16px;padding:0 22px;height:76px}`,
  slides: [
    `<div class="a" style="inset:0;background:${B}"></div><div class="g" style="top:40px;grid-template-columns:repeat(4,1fr);gap:16px">${[Y, N, W, "#5D87F2", "#5D87F2", W, Y, N].map((c, i) => `<div class="row" style="height:140px;border-radius:20px;background:${c};justify-content:center;font-size:62px;font-weight:850;color:${c === N ? W : N}">${["T", "i", "t", "l", "e", "s", "?", "!"][i]}</div>`).join("")}</div>
     <h1 class="a" style="left:36px;top:390px;color:${W}">Page title<br>cheat sheet</h1><p class="a" style="left:42px;top:624px;width:560px;color:${W};font-size:34px">Eight patterns, six checks, and how long is too long</p>
     <div class="a" style="left:40px;bottom:46px;background:${Y};border-radius:16px;padding:18px 28px 20px;font-size:30px;font-weight:800;letter-spacing:-.03em">Save it, you’ll need it</div>`,
    `${top("Eight patterns", 1)}<div class="g" style="top:154px;bottom:36px;grid-template-columns:1fr 1fr;grid-auto-rows:1fr">${[["How to", "How to clean suede shoes"], ["Number", "9 dinners for one pan"], ["Question", "Is oat milk good for you?"], ["Versus", "Gas or induction?", B, W], ["Year", "Bus fares in 2027", Y], ["Who for", "Tax for freelancers"], ["Mistake", "Stop watering cacti"], ["Price", "What a new roof costs"]].map((b) => block(...b)).join("")}</div>`,
    `${top("Six checks", 2)}<div class="g" style="top:160px;gap:14px">${["The main words come first", "It’s different from every other page", "A person would say it out loud", "It matches what’s on the page"].map((t) => `<div class="r">${tick(B, 36, 7)}${t}</div>`).join("")}${["The same word three times", "ALL CAPITALS"].map((t) => `<div class="r" style="background:#FDEBE7">${cross("#D8402A", 32, 7)}${t}</div>`).join("")}</div>
     <div class="a" style="left:40px;right:40px;bottom:36px;height:152px;background:${N};color:${W};border-radius:18px;padding:24px 26px"><div style="display:flex;height:34px;border-radius:9px;overflow:hidden;font-size:0"><i style="width:68%;background:${Y}"></i><i style="flex:1;background:#5D6B8C"></i></div><p style="margin-top:16px;font-size:26px">About 60 characters fit. The rest may be cut off.</p></div>`,
  ],
};
