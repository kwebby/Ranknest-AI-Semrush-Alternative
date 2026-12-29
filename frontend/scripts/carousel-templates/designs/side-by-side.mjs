// Two things compared: a page split down the middle, then a table with a mark in every row.
import { arrow, cross, tick } from "../kit.mjs";

const G = "#12322A", L = "#EFF3EA", M = "#2FB574", O = "#FF7F50";
const row = (what, a, b) => `<div class="r"><span>${what}</span><i>${a ? tick(M, 38, 6) : cross(O, 32, 6)}</i><i>${b ? tick(M, 38, 6) : cross(O, 32, 6)}</i></div>`;

export default {
  css: `.s{background:${L};color:${G}}
h2{font-size:62px;line-height:1;font-weight:850;letter-spacing:-.045em}
p{font-size:27px;line-height:1.4;font-weight:500;letter-spacing:-.01em}
.half{position:absolute;top:0;bottom:0;width:360px}
.big{font-size:76px;line-height:.94;font-weight:900;letter-spacing:-.055em}
.r{display:grid;grid-template-columns:1fr 104px 104px;align-items:center;border-top:2px solid #12322a33;height:93px;font-size:28px;font-weight:650;letter-spacing:-.02em}.r i{justify-self:center}
.pill{display:inline-block;padding:9px 20px 10px;border-radius:40px;font-size:21px;font-weight:750}`,
  slides: [
    `<div class="half" style="left:0;background:${G};color:${L}"></div><div class="half" style="right:0;background:${L}"></div>
     <div class="a" style="left:44px;top:50px;color:${L}"><span class="pill" style="background:${M};color:${G}">Which one?</span></div>
     <svg class="a" style="left:56px;top:182px" width="248" height="250" viewBox="0 0 248 250" fill="none" stroke="${L}" stroke-width="7" stroke-linecap="round"><rect x="4" y="4" width="240" height="242" rx="18"/><path d="M36 52h130M36 92h176M36 126h176M36 160h176M36 194h112"/></svg>
     <svg class="a" style="left:416px;top:182px" width="248" height="250" viewBox="0 0 248 250" fill="none" stroke="${G}" stroke-width="7" stroke-linecap="round"><rect x="4" y="4" width="240" height="242" rx="18"/><path d="M62 58h124M84 92h80"/><rect x="62" y="124" width="124" height="46" rx="23" fill="${O}" stroke="none"/><path d="M36 210h40M104 210h40M172 210h40"/></svg>
     <div class="a big" style="left:44px;top:490px;color:${L}">Blog<br>post</div><div class="a big" style="left:404px;top:490px">Sales<br>page</div>
     <div class="a row" style="left:310px;top:256px;width:100px;height:100px;border-radius:50%;background:${O};color:${G};justify-content:center;font-size:36px;font-weight:900;letter-spacing:-.03em;padding-bottom:4px">or</div>
     <p class="a" style="left:44px;bottom:48px;width:250px;color:${L};font-weight:600">Explains, and earns the visit</p><p class="a" style="left:446px;bottom:48px;width:230px;font-weight:600">Persuades, and earns the sale</p>`,
    `<div class="a" style="left:52px;right:52px;top:60px"><h2>What each one<br>is good at</h2></div>
     <div class="a" style="left:52px;right:52px;top:236px">
       <div class="r" style="border:0;height:70px;font-size:22px;color:#12322abb"><span></span><i style="font-style:normal">Post</i><i style="font-style:normal">Sales</i></div>
       ${row("Answers a question", 1, 0)}${row("Shows the price", 0, 1)}${row("Gets shared", 1, 0)}${row("Has one button", 0, 1)}${row("Needs updating", 1, 1)}</div>
     <div class="a row" style="left:52px;right:52px;bottom:48px;justify-content:space-between"><p style="font-weight:650">Most sites need both</p>${arrow(G, 56, 6)}</div>`,
    `<div class="a" style="left:0;right:0;top:0;height:450px;background:${G};color:${L};padding:64px 52px"><span class="pill" style="background:${M};color:${G}">Write a post when</span><h2 style="margin-top:34px">They’re still<br>working it out</h2><p style="margin-top:24px;width:520px">“How do I…”, “what is…” and “why does…” all want an answer first.</p></div>
     <div class="a" style="left:0;right:0;top:450px;padding:58px 52px"><span class="pill" style="background:${O};color:${G}">Write a sales page when</span><h2 style="margin-top:34px">They’re ready<br>to choose</h2><p style="margin-top:24px;width:520px">“Best…”, “price of…” and “near me” want options, proof and a button.</p></div>`,
    `<div class="a" style="inset:0;background:${M}"></div>
     <div class="a big" style="left:52px;top:72px;font-size:104px">Not sure?<br>Search it<br>yourself.</div>
     <p class="a" style="left:52px;top:424px;width:560px;font-size:33px;line-height:1.35;font-weight:600">Look at the first five results. If they’re all guides, write a guide. If they’re all shops, write the sales page.</p>
     <div class="a" style="left:52px;right:52px;bottom:52px;background:${G};color:${L};border-radius:26px;padding:34px 36px"><p style="font-weight:700;font-size:30px">Save this for the next time you’re stuck on what to make.</p></div>`,
  ],
};
