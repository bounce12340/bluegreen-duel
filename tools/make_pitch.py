"""產生決賽用的 3 頁投影片：site/pitch.html（線上版，跟遊戲同網站）與一份可離線開啟的單一檔案。
用法：python3 tools/make_pitch.py [離線檔輸出路徑]
操作：→／空白鍵／點一下＝下一頁，←＝上一頁，1–3＝跳頁，F＝全螢幕。
"""
import base64, io, os, sys
import qrcode

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site")
URL = "https://bluegreen-duel.pages.dev/"
qr = qrcode.QRCode(border=2, box_size=16, error_correction=qrcode.constants.ERROR_CORRECT_M)
qr.add_data(URL)
buf = io.BytesIO()
qr.make_image(fill_color="#1b2740", back_color="white").save(buf, format="PNG")
QR = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

CSS = """
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:#0f1728;overflow:hidden;font-family:"PingFang TC","Microsoft JhengHei","Noto Sans CJK TC","Noto Sans TC",system-ui,sans-serif;color:#1b2740}
.deck{position:fixed;inset:0;display:grid;place-items:center}
/* 固定 16:9 舞台，依視窗等比縮放（--u = 舞台寬度的 1%） */
.stage{--u:min(1vw,1.7778vh);width:calc(var(--u)*100);height:calc(var(--u)*56.25);position:relative;overflow:hidden;background:#fffdf8}
.slide{position:absolute;inset:0;display:none;padding:calc(var(--u)*4) calc(var(--u)*5)}
.slide.on{display:block}
.pg{position:absolute;right:calc(var(--u)*2);bottom:calc(var(--u)*1.4);font-size:calc(var(--u)*1.1);color:#9aa3b2;font-weight:700}
.blue{color:#2f6fd6}.green{color:#1f9a55}
/* 1 */
.s1{background:linear-gradient(100deg,#e9f1ff 0 50%,#e6f7ec 50% 100%)}
.s1 h1{font-size:calc(var(--u)*9.4);font-weight:900;letter-spacing:.04em;text-align:center;line-height:1.1;margin-top:calc(var(--u)*1)}
.s1 .tag{font-size:calc(var(--u)*3.5);font-weight:800;text-align:center;margin-top:calc(var(--u)*1.2)}
.s1 .tag b{background:linear-gradient(transparent 62%,#ffe27a 62%)}
.s1 .row{display:flex;align-items:flex-end;justify-content:center;gap:calc(var(--u)*2.5);margin-top:calc(var(--u)*2.2)}
.s1 .mas{height:calc(var(--u)*22)}
.s1 .shot{width:calc(var(--u)*39);border-radius:calc(var(--u)*1.2);box-shadow:0 calc(var(--u)*.8) calc(var(--u)*2.4) rgba(20,30,60,.28);border:calc(var(--u)*.35) solid #fff}
.s1 .facts{display:flex;justify-content:center;gap:calc(var(--u)*1.4);margin-top:calc(var(--u)*2.4)}
.chip{font-size:calc(var(--u)*1.9);font-weight:800;background:#fff;border-radius:999px;padding:calc(var(--u)*.7) calc(var(--u)*1.8);box-shadow:0 calc(var(--u)*.2) calc(var(--u)*.8) rgba(20,30,60,.12)}
.s1 .who{position:absolute;left:calc(var(--u)*5);bottom:calc(var(--u)*1.6);font-size:calc(var(--u)*1.5);font-weight:700;color:#55607a}
/* 2 */
.s2 h2{font-size:calc(var(--u)*4.6);font-weight:900}
.s2 .cols{display:grid;grid-template-columns:1fr 1.05fr 1.4fr;gap:calc(var(--u)*1.8);margin-top:calc(var(--u)*2.4)}
.role{border-radius:calc(var(--u)*1.4);padding:calc(var(--u)*2) calc(var(--u)*2.2);background:#f1f4fa}
.role .n{font-size:calc(var(--u)*1.7);font-weight:900;color:#7a859c}
.role h3{font-size:calc(var(--u)*3.4);font-weight:900;margin:calc(var(--u)*.3) 0 calc(var(--u)*.9)}
.role .tool{display:inline-block;white-space:nowrap;font-size:calc(var(--u)*1.6);font-weight:800;color:#fff;background:#1b2740;border-radius:calc(var(--u)*.6);padding:calc(var(--u)*.3) calc(var(--u)*1)}
.role p,.role li{font-size:calc(var(--u)*2);font-weight:700;line-height:1.5;margin-top:calc(var(--u)*.9);list-style:none}
.role.hi{background:#1b2740;color:#fff}
.role.hi .n{color:#ffd23f}.role.hi .tool{background:#ffd23f;color:#1b2740}
.role.hi ul{display:grid;grid-template-columns:1fr 1fr;column-gap:calc(var(--u)*1.2);margin-top:calc(var(--u)*.6)}
.role.hi li{margin-top:calc(var(--u)*.7);font-size:calc(var(--u)*1.85);white-space:nowrap}
.role.hi li::before{content:"✓ ";color:#ffd23f}
.motto{margin-top:calc(var(--u)*2.6);font-size:calc(var(--u)*3.3);font-weight:900;text-align:center}
.motto b{background:linear-gradient(transparent 62%,#ffe27a 62%)}
.rules{display:flex;justify-content:center;gap:calc(var(--u)*1.2);margin-top:calc(var(--u)*1.8)}
.rules .lab{font-size:calc(var(--u)*1.9);font-weight:900;align-self:center;color:#55607a}
.rules .chip{background:#fdeceb;color:#a8261c;box-shadow:none}
/* 3 */
.s3{background:linear-gradient(100deg,#e9f1ff 0 50%,#e6f7ec 50% 100%);display:none}
.s3.on{display:grid;grid-template-columns:1.1fr 1fr;align-items:center;gap:calc(var(--u)*3)}
.s3 h2{font-size:calc(var(--u)*7.4);font-weight:900;line-height:1.15}
.s3 .big{font-size:calc(var(--u)*3.6);font-weight:900;margin-top:calc(var(--u)*2)}
.s3 .sub{font-size:calc(var(--u)*2.2);font-weight:700;color:#55607a;margin-top:calc(var(--u)*1)}
.s3 .url{font-size:calc(var(--u)*2.9);font-weight:900;color:#2f6fd6;margin-top:calc(var(--u)*2)}
.s3 .note{font-size:calc(var(--u)*1.35);color:#7a859c;margin-top:calc(var(--u)*2.6);font-weight:700}
.s3 .qr{width:calc(var(--u)*36);height:calc(var(--u)*36);border-radius:calc(var(--u)*1.6);background:#fff;padding:calc(var(--u)*1.2);box-shadow:0 calc(var(--u)*.8) calc(var(--u)*2.6) rgba(20,30,60,.25);justify-self:center;image-rendering:pixelated}
"""

JS = """(function(){var s=[].slice.call(document.querySelectorAll('.slide')),i=0;
function go(n){i=Math.max(0,Math.min(s.length-1,n));s.forEach(function(e,k){e.classList.toggle('on',k===i)});try{history.replaceState(null,'','#'+(i+1))}catch(e){}}
document.addEventListener('keydown',function(e){var k=e.key;
 if(k==='ArrowRight'||k===' '||k==='PageDown'||k==='Enter'){e.preventDefault();go(i+1)}
 else if(k==='ArrowLeft'||k==='PageUp'||k==='Backspace'){e.preventDefault();go(i-1)}
 else if(k>='1'&&k<='9')go(+k-1);
 else if(k==='f'||k==='F'){var d=document.documentElement;if(document.fullscreenElement)document.exitFullscreen();else if(d.requestFullscreen)d.requestFullscreen()}});
document.addEventListener('click',function(e){go(e.clientX<innerWidth*0.25?i-1:i+1)});
go((parseInt(location.hash.slice(1),10)||1)-1);})();"""


def html(img, script):
    return f"""<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>藍綠攻防戰｜OPEN LAB 2026 決賽</title><style>{CSS}</style></head>
<body><div class="deck"><div class="stage">

<section class="slide s1 on">
  <h1><span class="blue">藍</span><span class="green">綠</span>攻防戰</h1>
  <p class="tag">把吵架變成<b>兩邊都笑得出來</b>的遊戲</p>
  <div class="row">
    <img class="mas" src="{img('assets/blue_win.webp')}" alt="">
    <img class="shot" src="{img('assets/promo/pitch_board.webp')}" alt="遊戲畫面">
    <img class="mas" src="{img('assets/green_win.webp')}" alt="">
  </div>
  <div class="facts"><span class="chip">1 對 1 政治諷刺卡牌</span><span class="chip">搶 100 位中間選民</span><span class="chip">兩邊牌組成對・不表態</span></div>
  <div class="who">Josh Tsai 蔡忠栩｜本業：藥品法規，不是工程師</div>
  <div class="pg">1 / 3</div>
</section>

<section class="slide s2">
  <h2>AI 在這個作品裡的三種角色</h2>
  <div class="cols">
    <div class="role"><div class="n">角色 1</div><h3>工程師</h3><span class="tool">Claude Code</span>
      <p>全部程式用對話寫成</p><p>10/26 上線，更新至今</p></div>
    <div class="role"><div class="n">角色 2</div><h3>美術與音效</h3><span class="tool">Higgsfield</span> <span class="tool">ElevenLabs</span>
      <p>原創 Q 版人偶、卡圖</p><p>背景音樂、群眾音效</p></div>
    <div class="role hi"><div class="n">角色 3</div><h3>遊戲裡的判斷</h3><span class="tool">Jev × 8 個地方</span>
      <ul><li>讀你有沒有吹牛</li><li>自動調整難度</li><li>審核暱稱</li><li>抓機器人</li><li>上線前檢查卡牌</li><li>比較藍綠被酸程度</li></ul></div>
  </div>
  <p class="motto">「<b>AI 負責判斷，程式負責決定</b>」 AI 出錯，遊戲也不會壞</p>
  <div class="rules"><span class="lab">上線前 AI 把關：</span><span class="chip">不替真人捏造發言</span><span class="chip">不嘲笑外表、家人、健康</span><span class="chip">不拉票、不放民調</span></div>
  <div class="pg">2 / 3</div>
</section>

<section class="slide s3">
  <div>
    <h2><span class="blue">藍</span><span class="green">綠</span>攻防戰</h2>
    <p class="big">掃 QR Code，現在就能玩</p>
    <p class="sub">免下載・免註冊・手機直接開</p>
    <p class="url">bluegreen-duel.pages.dev</p>
    <p class="note">政治諷刺娛樂，非任何候選人、政黨或競選團隊製作</p>
  </div>
  <img class="qr" src="{QR}" alt="QR Code">
  <div class="pg">3 / 3</div>
</section>

</div></div>{script}</body></html>
"""


def b64(rel):
    data = open(os.path.join(ROOT, rel), "rb").read()
    return "data:image/webp;base64," + base64.b64encode(data).decode()


open(os.path.join(ROOT, "js", "pitch.js"), "w").write(JS + "\n")
open(os.path.join(ROOT, "pitch.html"), "w").write(html(lambda r: r, '<script src="js/pitch.js"></script>'))
if len(sys.argv) > 1:
    open(sys.argv[1], "w").write(html(b64, f"<script>{JS}</script>"))
    print(sys.argv[1], os.path.getsize(sys.argv[1]) // 1024, "KB")
