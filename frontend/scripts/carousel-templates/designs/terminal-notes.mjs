// A dark terminal window: monospaced type, a prompt, and one line picked out in green.
const G = "#4ADE80", T = "#D6F2E1", D = "#0D1311", M = "#7F9A8B", A = "#F5B84B", P = "#151E1A";
const frame = (title, inner) => `<div class="a" style="left:40px;right:40px;top:44px;bottom:44px;border:2px solid #2B3A33;border-radius:24px;background:${P}"></div><div class="a row" style="left:40px;right:40px;top:44px;height:64px;border-bottom:2px solid #2B3A33;padding:0 26px;gap:11px">${["#F0685F", A, G].map((c) => `<i style="width:16px;height:16px;border-radius:50%;background:${c}"></i>`).join("")}<span style="margin-left:14px;font-size:20px;color:${M}">${title}</span></div>${inner}`;
const cursor = (h) => `<i style="display:inline-block;width:${h * 0.55}px;height:${h}px;background:${G};vertical-align:-${h * 0.14}px;margin-left:10px"></i>`;

export default {
  css: `.s{background:${D};color:${T};font-family:"JetBrains Mono"}
h1{font-size:86px;line-height:1.02;font-weight:800;letter-spacing:-.07em}
h2{font-size:52px;line-height:1.08;font-weight:800;letter-spacing:-.06em}
p{font-size:25px;line-height:1.5;font-weight:450;letter-spacing:-.03em}
.log{font-size:22px;line-height:1;letter-spacing:-.04em;color:${M};white-space:pre}.log div{height:52px;display:flex;align-items:center;padding:0 18px;border-radius:10px}
.on{background:#4ADE8022;color:${G};font-weight:700}`,
  slides: [
    frame("notes/server-log.txt", `<p class="a" style="left:78px;top:156px;font-size:29px;color:${G}">$ open yesterday.log</p>
     <h1 class="a" style="left:74px;top:236px">Who read<br>your site<br>while you<br>slept?${cursor(74)}</h1>
     <p class="a" style="left:78px;bottom:92px;width:540px;font-size:28px;color:${M}"># how to find search engine crawlers in a plain text file</p>`),
    frame("yesterday.log", `<h2 class="a" style="left:78px;top:150px">One line,<br>four answers</h2>
     <div class="a log" style="left:60px;right:60px;top:306px"><div>02:14  /pricing      200  browser</div><div>02:15  /blog/yeast   404  browser</div><div class="on">02:16  /blog/flour   200  crawler</div><div>02:19  /about        200  browser</div></div>
     <div class="a" style="left:78px;right:78px;bottom:104px;display:grid;grid-template-columns:124px 1fr;row-gap:16px;font-size:25px;letter-spacing:-.03em"><b style="color:${G}">when</b><span>02:16, while it was quiet</span><b style="color:${G}">what</b><span>your page about flour</span><b style="color:${G}">result</b><span>200, it loaded fine</span><b style="color:${G}">who</b><span>a crawler, not a person</span></div>`),
    frame("what-to-do.txt", `<h2 class="a" style="left:78px;top:150px">What to look for</h2>
     <div class="a" style="left:78px;right:78px;top:250px">${[["404", "Pages they asked for that are gone. Redirect them.", A], ["301", "Links that take a detour. Point them at the last stop.", T], ["500", "Your server gave up. Fix these first.", "#F0685F"], ["0", "Pages nobody asked for. Link to them.", G]].map(([n, t, c]) => `<div style="display:grid;grid-template-columns:116px 1fr;align-items:center;height:130px;border-top:2px dashed #2B3A33"><b style="font-size:45px;letter-spacing:-.06em;color:${c}">${n}</b><p style="line-height:1.35">${t}</p></div>`).join("")}</div>`),
    frame("done", `<p class="a" style="left:78px;top:156px;font-size:29px;color:${M}">$ save this-post<br><span style="color:${G}">saved.</span></p>
     <h1 class="a" style="left:74px;top:320px;font-size:80px">Now open<br>your own<br>log.${cursor(68)}</h1><p class="a" style="left:78px;bottom:92px;width:530px;font-size:28px">Ask your host for “access logs”. Start with one day.</p>`),
  ],
};
