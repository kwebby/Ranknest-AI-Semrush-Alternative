// A page from a printed journal: thin rules, a large serif headline, columns of text.
const K = "#211C17", R = "#9A2F22", C = "#FAF5EA";
const head = (left, right) => `<div class="a row serif" style="left:56px;right:56px;top:44px;justify-content:space-between;border-bottom:1.5px solid ${K};padding-bottom:14px;font-size:22px;font-style:italic"><span>${left}</span><span>${right}</span></div>`;

export default {
  css: `.s{background:${C};color:${K};font-family:serif}
h1{font-size:112px;line-height:.94;font-weight:400;letter-spacing:-.035em}
h2{font-size:74px;line-height:1;font-weight:400;letter-spacing:-.03em}
p{font-size:29px;line-height:1.42}
em{color:${R}}
.toc{display:grid;grid-template-columns:86px 1fr;align-items:baseline;border-top:1.5px solid ${K};padding:26px 0 28px;font-size:37px;line-height:1.16}.toc b{font-size:56px;font-weight:400;font-style:italic;color:${R}}`,
  slides: [
    `${head("The writing page", "No. 4")}
     <h1 class="a" style="left:40px;right:40px;top:158px;text-align:center">The quiet<br>power of<br>a <em>good first</em><br><em>sentence</em></h1>
     <svg class="a" style="left:260px;top:626px" width="200" height="26" viewBox="0 0 200 26" fill="none" stroke="${K}" stroke-width="1.6"><path d="M0 13h78M122 13h78"/><path d="M100 3l10 10-10 10-10-10z" fill="${R}" stroke="none"/></svg>
     <p class="a" style="left:130px;right:130px;top:682px;text-align:center;font-size:31px">It has one job: to make somebody want the second.</p>
     <div class="a" style="left:56px;right:56px;bottom:44px;border-top:1.5px solid ${K};padding-top:14px;text-align:center;font-size:22px;font-style:italic">Turn the page</div>`,
    `${head("The writing page", "2")}
     <h2 class="a" style="left:56px;top:122px">Begin in<br>the middle</h2>
     <div class="a" style="left:56px;right:56px;top:312px;columns:2;column-gap:36px;column-rule:1.5px solid #211C1755"><p style="font-size:31px;line-height:1.4"><span style="float:left;font-size:124px;line-height:.76;padding:10px 12px 0 0;color:${R}">D</span>on’t set the scene. Open on the moment something changes, when the reader has a reason to look up.</p><p style="font-size:31px;line-height:1.4;margin-top:16px">The history can wait for the second paragraph. By then they’ve sat down, and they’ll listen to nearly anything.</p></div>
     <div class="a" style="left:56px;right:56px;bottom:52px;border-top:1.5px solid ${K};padding-top:26px"><p style="font-size:33px;font-style:italic;color:${R};line-height:1.3">“The kettle was still warm.” Already, you want to know who left.</p></div>`,
    `<div class="a" style="inset:0;background:${R}"></div>
     <div class="a" style="left:60px;top:58px;font-size:230px;line-height:.8;color:${C};height:120px">“</div>
     <p class="a" style="left:64px;right:56px;top:212px;font-size:76px;line-height:1.05;letter-spacing:-.025em;color:${C}">If the first line could open any article, it doesn’t belong to <span style="font-style:italic">yours.</span></p>
     <div class="a" style="left:64px;right:64px;bottom:60px;border-top:1.5px solid ${C};padding-top:22px;color:${C}"><p>A test to run on everything you publish</p></div>`,
    `${head("The writing page", "4")}
     <h2 class="a" style="left:56px;top:122px">Three ways in</h2>
     <div class="a" style="left:56px;right:56px;top:238px"><div class="toc"><b>i</b><span>A question they’ve already asked themselves</span></div><div class="toc"><b>ii</b><span>A small, exact detail</span></div><div class="toc" style="border-bottom:1.5px solid ${K}"><b>iii</b><span>The mistake you made, and what it cost</span></div></div>
     <p class="a" style="left:56px;right:56px;bottom:54px;font-size:33px;font-style:italic;color:${R};text-align:center">Keep this page for your next draft.</p>`,
  ],
};
