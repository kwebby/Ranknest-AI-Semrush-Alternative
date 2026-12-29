// Black on white with a lot of room, one grey, and a single black dot that moves from slide to slide.
const K = "#121212", G = "#77777A", L = "#D9D9DB";
const dot = (x, y, size) => `<div class="a" style="left:${x}px;top:${y}px;width:${size}px;height:${size}px;border-radius:50%;background:${K}"></div>`;
const foot = (left, n) => `<div class="a row" style="left:56px;right:56px;bottom:50px;justify-content:space-between;font-size:21px;font-weight:500;color:${G}"><span>${left}</span><span>${n}</span></div>`;

export default {
  css: `.s{background:#FAFAFA;color:${K}}
h1{font-size:112px;line-height:.98;font-weight:560;letter-spacing:-.065em}
h2{font-size:70px;line-height:1.03;font-weight:560;letter-spacing:-.055em}
p{font-size:29px;line-height:1.45;font-weight:420;letter-spacing:-.015em;color:#3c3c3f}
.r{display:grid;grid-template-columns:190px 1fr;border-top:1.5px solid ${L};padding:27px 0;font-size:29px;line-height:1.3;letter-spacing:-.02em}.r span:first-child{color:${G}}`,
  slides: [
    `${dot(438, 72, 226)}<h1 class="a" style="left:50px;top:436px">One page.<br>One job.</h1><p class="a" style="left:56px;top:684px;width:520px">How to tell when a page is trying to do too much</p>${foot("Simple pages", "1")}`,
    `${dot(56, 64, 40)}<h2 class="a" style="left:52px;top:300px;width:610px">Finish this sentence.</h2><p class="a" style="left:56px;top:474px;width:560px;font-size:36px;line-height:1.35">“After reading this page, someone will be able to ______.”</p><p class="a" style="left:56px;top:640px;width:560px;font-size:29px">If it needs the word “and”, make two pages.</p>${foot("Simple pages", "2")}`,
    `${dot(624, 64, 40)}<h2 class="a" style="left:52px;top:118px">Then take<br>things away.</h2><div class="a" style="left:56px;right:56px;top:336px"><div class="r"><span>Keep</span><span>What helps with the job</span></div><div class="r"><span>Move</span><span>What helps with another one</span></div><div class="r"><span>Delete</span><span>What you only kept because it took a long time to make</span></div><div class="r" style="border-bottom:1.5px solid ${L}"><span>Repeat</span><span>Until it feels a little bare</span></div></div>${foot("Simple pages", "3")}`,
    `<div class="a" style="inset:0;background:${K}"></div><div class="a" style="left:56px;top:64px;width:226px;height:226px;border-radius:50%;background:#FAFAFA"></div><h1 class="a" style="left:50px;top:472px;color:#FAFAFA">That’s it.</h1><p class="a" style="left:56px;top:610px;width:500px;color:#c9c9cc">Save this and try it on your homepage first.</p>${foot("Simple pages", "4")}`,
  ],
};
