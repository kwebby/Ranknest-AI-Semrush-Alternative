// Off-white paper, very heavy type, and an editor's red pen.
import { arrow } from "../kit.mjs";

const RED = "#E4412B";
const pen = (d, extra = "") => `<svg class="a" style="left:0;top:0" width="720" height="900" fill="none" stroke="${RED}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const top = (left, n) => `<div class="top row"><b>${left}</b><i></i><span>${n} / 4</span></div>`;

export default {
  css: `.s{background:#F5F1E8;color:#15130F}
.top{position:absolute;left:52px;right:52px;top:46px;gap:18px;font-size:19px;font-weight:600}.top i{flex:1;height:2px;background:#15130F}.top b{font-weight:800}
h1{position:absolute;left:46px;top:112px;font-size:140px;line-height:.9;font-weight:900;letter-spacing:-.065em}
h2{font-size:82px;line-height:.96;font-weight:900;letter-spacing:-.05em}
p{font-size:28px;line-height:1.38;font-weight:500;letter-spacing:-.01em}
.foot{position:absolute;left:52px;right:52px;bottom:48px;justify-content:space-between}
.num{position:absolute;left:34px;top:84px;font-size:430px;line-height:1;font-weight:900;letter-spacing:-.08em;color:${RED}}
.line{position:relative;font-size:35px;line-height:1.3;font-weight:600;letter-spacing:-.02em;padding:26px 0;border-top:2px solid #15130F}
.line small{display:block;font-size:19px;font-weight:700;margin-bottom:8px;color:${RED};letter-spacing:0}
s{text-decoration-color:${RED};text-decoration-thickness:6px;color:#8b8579}`,
  slides: [
    `${top("Notes on writing", 1)}<h1>Cut a<br>third.<br>Then<br>read it<br>again.</h1>
     ${pen('<path d="M54 369c100-9 214-13 330-8"/>')}
     <div class="foot row"><p style="width:430px;font-weight:600">Four edits that make a page shorter and clearer</p>${arrow("#15130F", 72, 7)}</div>`,
    `${top("Notes on writing", 2)}<div class="num">1</div>
     <div class="a" style="left:52px;right:52px;top:506px"><h2>Start at the<br>second line</h2><p style="margin-top:24px;width:560px">The first one is often you warming up. Delete it and see if anything is missing.</p></div>
     ${pen('<path d="M404 250c70-54 176-42 226 18M630 268l-4-50M630 268l-50-6"/>')}
     <p class="a" style="left:414px;top:300px;width:240px;font-weight:700;color:${RED}">Usually the real opening</p>`,
    `${top("Notes on writing", 3)}<h2 class="a" style="left:48px;top:122px">Say it once</h2>
     <div class="a" style="left:52px;right:52px;top:248px">
       <div class="line"><small>Before</small><s>In order to be able to</s> grow your list, <s>it is important that you</s> write weekly.</div>
       <div class="line"><small>After</small>To grow your list, write weekly.</div>
       <div class="line" style="border-bottom:2px solid #15130F"><small>Why</small>Six words do the work of sixteen, and nobody loses the thread.</div>
     </div>
     <div class="foot row"><p style="font-weight:600">Read it aloud to find the rest</p>${arrow("#15130F", 60, 6)}</div>`,
    `${top("Notes on writing", 4)}<h1 style="top:112px;font-size:140px">Keep<br>this<br>near<br>your<br>drafts.</h1>
     ${pen('<path d="M296 256c-56-50-236-44-258 24s112 90 204 68 110-78 32-106"/>')}
     <div class="foot row"><p style="width:470px;font-weight:600">Save it, and send it to the person who edits your work</p><svg width="50" height="66" viewBox="0 0 50 66"><path d="M4 4h42v58L25 45 4 62z" fill="${RED}"/></svg></div>`,
  ],
};
