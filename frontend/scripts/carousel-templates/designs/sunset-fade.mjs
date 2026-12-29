// A gradient from orange through magenta to violet, very large white type and frosted panels.
import { arrow } from "../kit.mjs";

const W = "#FFFFFF", V = "#3B1391";
const sky = (turn) => `<div class="a" style="inset:0;background:radial-gradient(90% 70% at ${turn[0]}% ${turn[1]}%,#FFB03A 0,#FF6A3D 34%,#ff6a3d00 72%),radial-gradient(80% 70% at ${turn[2]}% ${turn[3]}%,#5A1FC4 0,#4B1FA8 36%,#4b1fa800 78%),#C2268F"></div>`;
const panel = (style, inner) => `<div class="a" style="background:#ffffff26;border:2px solid #ffffff59;border-radius:34px;${style}">${inner}</div>`;

export default {
  css: `.s{color:${W}}
h1{font-size:138px;line-height:.86;font-weight:900;letter-spacing:-.07em}
h2{font-size:74px;line-height:.96;font-weight:880;letter-spacing:-.055em}
p{font-size:30px;line-height:1.36;font-weight:600;letter-spacing:-.02em}
.d{display:grid;grid-template-columns:104px 1fr;align-items:center;height:104px;border-top:2px solid #ffffff59;font-size:30px;font-weight:700;letter-spacing:-.025em}.d:first-child{border:0}.d b{font-size:27px;font-weight:600}`,
  slides: [
    `${sky([12, 6, 92, 96])}<h1 class="a" style="left:44px;top:64px">One<br>video,<br>five<br>posts</h1><div class="a" style="right:56px;top:76px;width:150px;height:150px;border-radius:50%;background:${W}"><svg class="a" style="left:54px;top:42px" width="56" height="66" viewBox="0 0 56 66"><path d="M4 8v50a5 5 0 0 0 8 4l38-25a5 5 0 0 0 0-8L12 4a5 5 0 0 0-8 4z" fill="#C2268F"/></svg></div>
     <p class="a" style="left:52px;bottom:62px;width:430px;font-size:34px">Record once on Sunday, then share all week</p><div class="a" style="right:54px;bottom:58px">${arrow(W, 84, 10)}</div>`,
    `${sky([106, -6, 6, 92])}<h2 class="a" style="left:50px;top:62px">Your week,<br>already made</h2>${panel("left:48px;right:48px;top:258px;padding:14px 34px", [["Mon", "The whole video"], ["Tue", "The best 30 seconds"], ["Wed", "One quote as a picture"], ["Thu", "The steps, as slides"], ["Fri", "What people asked about it"]].map(([d, t]) => `<div class="d"><b>${d}</b><span>${t}</span></div>`).join(""))}`,
    `${sky([8, 92, 92, 8])}<h2 class="a" style="left:50px;top:62px;font-size:92px">Say it so<br>it can be<br>cut</h2>${panel("left:48px;right:48px;top:400px;padding:34px 36px 38px", `<p style="font-size:35px;line-height:1.25;font-weight:750">Pause between points.</p><p style="margin-top:12px">Two quiet seconds give you a clean place to split the video later.</p>`)}${panel("left:48px;right:48px;top:634px;padding:34px 36px 38px", `<p style="font-size:35px;line-height:1.25;font-weight:750">Start each one again.</p><p style="margin-top:12px">Don’t say “like I said”. Nobody heard it.</p>`)}`,
    `<div class="a" style="inset:0;background:${W}"></div><h1 class="a" style="left:44px;top:64px;font-size:128px;padding-bottom:20px;background:linear-gradient(120deg,#FF6A3D,#C2268F 48%,#4B1FA8);-webkit-background-clip:text;background-clip:text;color:transparent">What<br>will you<br>film?</h1><p class="a" style="left:52px;top:466px;width:520px;color:${V};font-size:34px">Save this for Sunday, and tell us your topic in the comments.</p><div class="a" style="left:0;right:0;bottom:0;height:236px;background:linear-gradient(100deg,#FF6A3D,#C2268F 52%,#4B1FA8)"></div><div class="a" style="right:54px;bottom:76px">${arrow(W, 84, 10)}</div>`,
  ],
};
