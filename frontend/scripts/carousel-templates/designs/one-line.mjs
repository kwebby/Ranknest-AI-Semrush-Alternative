// One unbroken line that leaves each slide at the right and enters the next at the same height (y = 560).
const K = "#1B1B1B", O = "#FF5A1F";
const line = (d, extra = "") => `<svg class="a" style="left:0;top:0" width="720" height="900" fill="none" stroke="${K}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/>${extra}</svg>`;
const dot = (x, y, r = 15) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${O}" stroke="none"/>`;

export default {
  css: `.s{background:#EDEBE4;color:${K}}
h1{font-size:106px;line-height:.96;font-weight:750;letter-spacing:-.06em}
h2{font-size:62px;line-height:1.02;font-weight:750;letter-spacing:-.05em}
p{font-size:29px;line-height:1.4;font-weight:480;letter-spacing:-.015em}
.at{position:absolute;font-size:27px;line-height:1.25;font-weight:700;letter-spacing:-.025em}`,
  slides: [
    `<h1 class="a" style="left:48px;top:60px">Follow a<br>visitor<br>home</h1>
     ${line("M112 752c-24-40-26-92 28-124s150-10 150 62-92 108-150 62-52-176 48-216 232 30 232 130-122 140-176 78 20-168 110-178 130 14 190 0 126-6 176-6", dot(112, 752))}
     <p class="a" style="left:52px;bottom:44px;font-weight:600">How people really move through your site</p>`,
    `<h2 class="a" style="left:52px;top:60px">They arrive<br>in the middle</h2><p class="a" style="left:54px;top:212px;width:600px">Almost nobody starts at your homepage. They land on one page, with one question.</p>
     ${line("M0 560h118c60 0 60-120 120-120s50 120 110 120h66c50 0 40 130 100 130s46-130 106-130h100", dot(238, 440) + dot(514, 690))}
     <div class="at" style="left:60px;top:604px;width:220px">Up: the answer was there</div><div class="at" style="left:400px;top:726px;width:250px">Down: they had to look for it</div>`,
    `<h2 class="a" style="left:52px;top:60px">Give them<br>a next step</h2><p class="a" style="left:54px;top:212px;width:560px">One link at the end of every page, to the question they’ll have now.</p>
     ${line("M0 560h60v-70h200v-70h200v70h200v70h60", dot(160, 490) + dot(360, 420) + dot(560, 490))}
     <div class="at" style="left:76px;top:522px;width:168px;text-align:center">What is it?</div><div class="at" style="left:276px;top:452px;width:168px;text-align:center">Will it suit me?</div><div class="at" style="left:476px;top:522px;width:168px;text-align:center">How do I start?</div>
     <p class="a" style="left:54px;bottom:60px;width:560px;font-weight:600">Three pages, one after the other, with no menu in sight.</p>`,
    `<h1 class="a" style="left:48px;top:60px">Walk it<br>yourself</h1><p class="a" style="left:54px;top:296px;width:560px;font-size:32px">Open a page on your phone and tap only what it offers you. Note where you get stuck.</p>
     ${line("M0 560h110c70 0 90 10 120 50l90 130c14 22 34 22 50 2L620 470", dot(620, 470, 22))}<p class="a" style="left:54px;bottom:56px;font-weight:700">Save this for your next tidy-up</p>`,
  ],
};
