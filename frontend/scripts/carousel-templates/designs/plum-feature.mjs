// An evening colour cover: plum, cream and a low apricot sun, with a very large italic serif.
const P = "#43162F", C = "#F6E7D8", A = "#EFA77B", D = "#2E0D20";
const vase = (fill, back) => `<svg width="260" height="380" viewBox="0 0 260 380"><path d="M126 210C120 120 60 110 40 40c52 10 84 56 90 120C136 80 176 40 226 26c-6 74-62 100-84 184z" fill="${back}"/><path d="M96 200h72c-6 34 44 56 44 108 0 46-34 68-80 68s-80-22-80-68c0-52 50-74 44-108z" fill="${fill}"/></svg>`;

export default {
  css: `.s{background:${P};color:${C};font-family:serif}
h1{font-size:190px;line-height:.8;font-weight:400;font-style:italic;letter-spacing:-.05em}
h2{font-size:92px;line-height:.92;font-weight:400;font-style:italic;letter-spacing:-.035em}
p{font-size:30px;line-height:1.42}
.t{font-family:Inter;font-size:20px;font-weight:600;letter-spacing:0}`,
  slides: [
    `<div class="a" style="left:196px;top:410px;width:430px;height:430px;border-radius:50%;background:${A}"></div>
     <div class="a" style="left:0;right:0;bottom:0;height:196px;background:${D}"></div>
     <h1 class="a" style="left:44px;top:88px">slow<br>content</h1>
     <div class="a t" style="left:52px;bottom:112px;width:560px;font-size:28px;line-height:1.35">Fewer posts, kept up to date for years</div>
     <div class="a t" style="left:52px;bottom:52px;color:${A}">A short feature in four parts</div>`,
    `<div class="a" style="left:0;top:0;bottom:0;width:270px;background:${A}"></div><div class="a" style="left:8px;bottom:0">${vase(P, "#A84F43")}</div>
     <div class="a" style="left:48px;top:66px;font-size:200px;line-height:.86;color:${P}">i</div>
     <h2 class="a" style="left:314px;top:64px;font-size:98px">Choose<br>what<br>lasts</h2>
     <div class="a" style="left:318px;right:44px;top:396px;font-size:33px"><p style="font-size:33px">Some questions are asked every year in the same words.</p><p style="margin-top:24px;font-size:33px">Write for those first. A page about this week’s news is finished by Friday.</p></div>`,
    `<h2 class="a" style="left:48px;top:64px">Water it</h2>
     <div class="a" style="left:52px;right:52px;top:206px;border-top:1.5px solid #F6E7D866">${[["Spring", "Check every number and date"], ["Summer", "Add the question people keep asking"], ["Autumn", "Cut what nobody reads"], ["Winter", "Rewrite the opening"]].map(([a, b]) => `<div style="display:grid;grid-template-columns:190px 1fr;align-items:center;height:124px;border-bottom:1.5px solid #F6E7D866"><span style="font-size:44px;font-style:italic;color:${A}">${a}</span><span style="font-size:31px;line-height:1.2">${b}</span></div>`).join("")}</div>
     <div class="a t" style="left:52px;bottom:56px;font-size:24px;color:${A}">One page, four short visits a year</div>`,
    `<div class="a" style="inset:0;background:${A}"></div><div class="a" style="left:0;right:0;bottom:0;height:214px;background:${P}"></div><div class="a" style="right:58px;bottom:214px">${vase(P, "#A84F43")}</div>
     <h2 class="a" style="left:46px;top:62px;color:${P};font-size:134px;line-height:.84">pick one<br>old page</h2>
     <p class="a" style="left:52px;top:346px;width:300px;color:${P};font-size:32px">Give it an hour this week, then tell us what changed.</p>
     <div class="a t" style="left:52px;bottom:70px;font-size:26px;width:300px;line-height:1.35">Save this for a quiet afternoon</div>`,
  ],
};
