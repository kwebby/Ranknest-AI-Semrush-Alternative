// Near-black with thin gold lines: a fan of arcs, wide margins and light, large type.
const K = "#100E0B", C = "#F3EADB", G = "#D8B068";
const fan = (cx, cy, from, step, count, w = 2.5) => Array.from({ length: count }, (_, i) => `<circle cx="${cx}" cy="${cy}" r="${from + i * step}" fill="none" stroke="${G}" stroke-width="${w}"/>`).join("");
const svg = (inner) => `<svg class="a" style="left:0;top:0" width="720" height="900">${inner}</svg>`;
const border = `<rect x="32" y="32" width="656" height="836" fill="none" stroke="${G}" stroke-width="2"/>`;
/** Four quarter circles, like a tile. */
const tile = (x, y, r) => [0, 1, 2, 3].map((i) => `<path d="M${x + r * (i + 1) * 0.25} ${y}A${r * (i + 1) * 0.25} ${r * (i + 1) * 0.25} 0 0 1 ${x} ${y + r * (i + 1) * 0.25}" fill="none" stroke="${G}" stroke-width="2.5"/>`).join("");

export default {
  css: `.s{background:${K};color:${C}}
h1{font-size:90px;line-height:1;font-weight:300;letter-spacing:-.055em}
h2{font-size:64px;line-height:1.04;font-weight:300;letter-spacing:-.05em}
p{font-size:28px;line-height:1.48;font-weight:350;letter-spacing:-.01em}
b{font-weight:600;color:${G}}`,
  slides: [
    `${svg(`<defs><clipPath id="t"><rect x="32" y="32" width="656" height="392"/></clipPath></defs><g clip-path="url(#t)">${fan(360, 424, 52, 34, 11)}</g><path d="M32 424h656" stroke="${G}" stroke-width="2.5"/><circle cx="360" cy="424" r="26" fill="${G}"/>${border}`)}
     <h1 class="a" style="left:0;right:0;top:490px;text-align:center">Raise your<br>prices <b style="font-weight:300">quietly</b></h1><p class="a" style="left:120px;right:120px;top:706px;text-align:center">A letter to your best clients</p>`,
    `${svg(border + tile(32, 32, 190))}<div class="a" style="left:80px;top:248px;font-size:28px;color:${G}">Part one</div><h2 class="a" style="left:76px;top:296px;width:560px">Tell them early</h2><p class="a" style="left:80px;top:392px;width:540px;font-size:31px">Two months is generous. It gives them time to plan, and it shows you’ve thought about them.</p><div class="a" style="left:80px;right:80px;bottom:86px;border-top:2px solid ${G};padding-top:26px"><p>“From March, a month of work will be <b>1,200</b>. Until then, nothing changes.”</p></div>`,
    `${svg(border)}<div class="a" style="left:80px;top:86px;font-size:28px;color:${G}">Parts two and three</div><h2 class="a" style="left:76px;top:134px">Say less<br>than you want to</h2>
     <div class="a" style="left:80px;right:80px;top:330px">${[["Don’t apologise", "A price isn’t a mistake."], ["Don’t explain your costs", "They buy the result."], ["Do offer a choice", "A smaller plan, or the same one."], ["Do thank them", "Then stop writing."]].map(([a, t]) => `<div style="border-top:1.5px solid #D8B06880;height:112px;display:flex;flex-direction:column;justify-content:center"><b style="font-size:30px;font-weight:500">${a}</b><p style="line-height:1.35">${t}</p></div>`).join("")}</div>`,
    `<div class="a" style="inset:0;background:${G}"></div><svg class="a" style="left:0;top:0" width="720" height="900"><defs><clipPath id="t"><rect x="32" y="32" width="656" height="836"/></clipPath></defs><g fill="none" stroke="${K}" stroke-width="2.5" clip-path="url(#t)">${Array.from({ length: 11 }, (_, i) => `<circle cx="688" cy="868" r="${44 + i * 36}"/>`).join("")}</g><rect x="32" y="32" width="656" height="836" fill="none" stroke="${K}" stroke-width="2"/></svg>
     <h1 class="a" style="left:76px;top:92px;color:${K};font-weight:350">Write it<br>tonight,<br>send it<br>tomorrow</h1><p class="a" style="left:80px;top:492px;width:290px;color:${K};font-weight:500">Save this for the evening you’re ready.</p>`,
  ],
};
