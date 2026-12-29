// A yellow poster: capitals stretched from edge to edge, and black bars.
import { arrow, fit } from "../kit.mjs";

const K = "#111111", Y = "#FFC629", W = "#FFFFFF";

export default {
  css: `.s{background:${Y};color:${K}}
p{font-size:29px;line-height:1.35;font-weight:600;letter-spacing:-.015em}
.bar{position:absolute;left:0;right:0;background:${K};color:${W}}
.tag{font-size:21px;font-weight:800}
.item{border-top:5px solid ${K};padding:24px 0 26px;display:grid;grid-template-columns:88px 1fr;align-items:center}
.item b{font-size:58px;line-height:1;font-weight:900;letter-spacing:-.05em}.item span{font-size:31px;line-height:1.2;font-weight:700;letter-spacing:-.02em}`,
  slides: [
    `<div class="a" style="left:48px;top:48px">${fit("STOP", 624, 176, K)}</div>
     <div class="bar" style="top:254px;height:196px"><div class="a" style="left:48px;top:32px">${fit("GUESSING", 624, 132, Y)}</div></div>
     <div class="a" style="left:48px;top:482px">${fit("WHAT TO", 624, 118, K)}</div>
     <div class="a" style="left:48px;top:630px">${fit("WRITE", 520, 118, K)}</div>
     <div class="a" style="left:592px;top:648px">${arrow(K, 84, 15)}</div>
     <div class="a" style="left:48px;right:48px;bottom:44px;border-top:5px solid ${K};padding-top:16px"><p>Three places your readers already tell you</p></div>`,
    `<div class="bar" style="top:0;height:372px"><div class="a" style="left:48px;top:52px">${fit("LOOK IN", 380, 92, W)}</div><div class="a" style="left:48px;top:176px">${fit("YOUR INBOX", 624, 144, Y)}</div></div>
     <div class="a" style="left:48px;right:48px;top:420px"><p style="font-size:40px;line-height:1.2;font-weight:800;letter-spacing:-.03em">Every question a customer sends is a page you haven’t written yet.</p>
     <p style="margin-top:28px;font-size:31px">Copy the last twenty into a list. Group the ones that ask the same thing. The biggest group goes first.</p></div>
     <div class="a tag" style="left:48px;bottom:46px">1 of 3</div><div class="a" style="right:48px;bottom:36px">${arrow(K, 56, 9)}</div>`,
    `<div class="a" style="left:48px;top:52px">${fit("ASK THESE", 624, 108, K)}</div>
     <div class="a" style="left:48px;right:48px;top:210px">
       <div class="item"><b>1</b><span>What did you search for before you found us?</span></div>
       <div class="item"><b>2</b><span>What almost stopped you?</span></div>
       <div class="item"><b>3</b><span>What do you know now that you wish you had known then?</span></div>
     </div>
     <div class="bar" style="bottom:0;height:192px;padding:34px 48px"><p style="font-size:32px;color:${Y};font-weight:800">Use their words in the title, exactly as they said them.</p></div>`,
    `<div class="a" style="inset:0;background:${K}"></div>
     <div class="a" style="left:48px;top:64px">${fit("PICK", 400, 128, W)}</div><div class="a" style="left:48px;top:230px">${fit("ONE", 624, 236, Y)}</div><div class="a" style="left:48px;top:504px">${fit("TODAY", 624, 128, W)}</div>
     <div class="a" style="left:0;right:0;bottom:0;height:192px;background:${Y};padding:40px 48px"><p style="font-weight:800;width:520px">Save this, then write the answer to one real question.</p></div>`,
  ],
};
