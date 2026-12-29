// Midnight blue with a soft green and violet glow, one very large figure and a simple chart on each slide.
import { arrow } from "../kit.mjs";

const N = "#0A0F2C", T = "#2FE0BD", V = "#7A74FF", S = "#A9B3DA";
const glow = (a, b) => `<div class="a" style="inset:0;background:radial-gradient(60% 46% at ${a[0]}% ${a[1]}%,#21D4B48c 0,#21d4b400 100%),radial-gradient(70% 52% at ${b[0]}% ${b[1]}%,#5B5BFFb8 0,#5b5bff00 100%)"></div>`;
const grad = `<defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${V}"/><stop offset="1" stop-color="${T}"/></linearGradient><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${T}" stop-opacity=".42"/><stop offset="1" stop-color="${T}" stop-opacity="0"/></linearGradient></defs>`;
const eg = `<div class="a" style="right:52px;top:62px;border:2px solid #A9B3DA80;border-radius:30px;padding:7px 18px 9px;font-size:20px;font-weight:600;color:${S}">Example figures</div>`;

export default {
  css: `.s{background:${N};color:#fff}
h1{font-size:92px;line-height:.96;font-weight:820;letter-spacing:-.055em}
.fig{font-size:216px;line-height:.86;font-weight:850;letter-spacing:-.075em}
p{font-size:29px;line-height:1.4;font-weight:500;letter-spacing:-.015em}
.k{position:absolute;left:52px;top:60px;font-size:30px;font-weight:750;letter-spacing:-.02em;color:${T}}`,
  slides: [
    `${glow([86, 14], [16, 78])}<svg class="a" style="left:0;top:0" width="720" height="900"><text x="400" y="752" font-family="Inter" font-weight="850" font-size="430" fill="none" stroke="#ffffff4d" stroke-width="3">3</text></svg>
     <h1 class="a" style="left:48px;top:64px">Three<br>numbers<br>for Monday<br>morning</h1><p class="a" style="left:52px;bottom:66px;width:330px;font-size:33px;font-weight:600">Ten minutes and one cup of coffee</p><div class="a" style="right:52px;bottom:70px">${arrow(T, 76, 8)}</div>`,
    `${glow([84, 88], [10, 6])}<div class="k">1. Clicks</div>${eg}<div class="a fig" style="left:40px;top:150px">1,284</div><p class="a" style="left:52px;top:384px;width:600px;font-size:32px">People who came from search last week. Compare it with the same week a month ago.</p>
     <svg class="a" style="left:0;top:520px" width="720" height="380">${grad}<path d="M0 262C70 250 110 214 180 220s110 44 180 14 110-104 180-110 110 14 180-72V380H0z" fill="url(#f)"/><path d="M0 262C70 250 110 214 180 220s110 44 180 14 110-104 180-110 110 14 180-72" fill="none" stroke="url(#a)" stroke-width="9"/><circle cx="540" cy="124" r="15" fill="#fff"/></svg>`,
    `${glow([12, 90], [90, 10])}<div class="k">2. Click rate</div>${eg}<div class="a fig" style="left:40px;top:150px">4.1%</div><p class="a" style="left:52px;top:384px;width:600px;font-size:32px">Of everyone who saw you, how many chose you? If it’s low, rewrite the title before the page.</p>
     <svg class="a" style="left:52px;top:548px" width="616" height="270">${grad}${[88, 124, 106, 150, 138, 196, 258].map((h, i) => `<rect x="${i * 90}" y="${270 - h}" width="70" height="${h}" rx="16" fill="${i === 6 ? T : "#A9B3DA4d"}"/>`).join("")}</svg><p class="a" style="right:52px;bottom:32px;font-size:22px;color:${S}">This week</p>`,
    `${glow([50, 104], [50, -4])}<div class="k">3. Position</div>${eg}<div class="a fig" style="left:40px;top:150px">8.6</div><p class="a" style="left:52px;top:384px;width:600px;font-size:32px">Lower is better. Pages between 5 and 15 gain the most from a small edit.</p>
     <div class="a" style="left:52px;right:52px;top:556px;display:grid;grid-template-columns:repeat(10,1fr);gap:10px">${Array.from({ length: 20 }, (_, i) => `<div class="row" style="height:84px;border-radius:14px;justify-content:center;font-size:23px;font-weight:700;background:${i >= 4 && i <= 14 ? T : "#A9B3DA33"};color:${i >= 4 && i <= 14 ? N : "#fff"}">${i + 1}</div>`).join("")}</div><p class="a" style="left:52px;bottom:62px;font-weight:650;color:${T}">Start with the page closest to 5.</p>`,
  ],
};
