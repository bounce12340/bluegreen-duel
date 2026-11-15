"""快捷表情與點畫面互動測試：
1. 線上：兩個瀏覽器配對，A 送「你在吹牛吧？」→ B 的對手人偶頭上出現泡泡；冷卻時間內連按不會多送；B 關掉對手表情後就看不到。
   另外直接用 WebSocket 送不在清單裡的 id，伺服器不應轉送。
2. 對電腦：點 💬 送表情、點自己人偶（跳＋留言）、點對手人偶、點群眾（小人跳＋「推」）。
需先啟動 wrangler dev（8787）與 wrangler pages dev（8788），或設定 BASE。
用法：python3 tools/emote_test.py [輸出資料夾]
"""
import os, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:8788/")
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/emote"
os.makedirs(OUT, exist_ok=True)
errors, fails = [], []


def check(ok, label):
    print(("✅ " if ok else "❌ ") + label)
    if not ok:
        fails.append(label)


def new_player(b, tag):
    ctx = b.new_context(locale="zh-TW", viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    pg = ctx.new_page()
    # 記下頁面開的 WebSocket，測試時才能直接送「不合規」的訊息給伺服器
    pg.add_init_script("(() => { const W = window.WebSocket; window.__ws = []; window.WebSocket = function (...a) { const w = new W(...a); window.__ws.push(w); return w; }; window.WebSocket.prototype = W.prototype; Object.assign(window.WebSocket, W); })()")
    pg.on("pageerror", lambda e: errors.append(f"{tag}: {e}"))
    pg.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(f"{tag}: {m.text}"))
    pg.goto(BASE)
    pg.wait_for_selector("#title:not(.hidden)")
    return pg


def dismiss(pg):
    for _ in range(3):
        if pg.is_visible("#m-ok"): pg.click("#m-ok"); pg.wait_for_timeout(200)
        pk = pg.query_selector(".policy-item")
        if pk and pk.is_visible(): pk.click(); pg.wait_for_timeout(300)


def emote(pg, eid):
    pg.click("#emote-btn"); pg.wait_for_timeout(150)
    pg.click(f'[data-emote="{eid}"]', timeout=3000)


with sync_playwright() as p:
    b = p.chromium.launch()
    # ── 1. 線上 ──
    a = new_player(b, "A"); a.click(".pick-btn.blue"); a.fill("#m-name", "表情甲"); a.click("#m-rand")
    g = new_player(b, "B"); g.click(".pick-btn.green"); g.fill("#m-name", "表情乙"); g.click("#m-rand")
    a.wait_for_selector("#battle:not(.hidden)", timeout=20000); g.wait_for_selector("#battle:not(.hidden)", timeout=20000)
    a.wait_for_timeout(2600); dismiss(a); dismiss(g)
    check(a.is_visible("#emote-btn"), "線上對戰顯示 💬 按鈕")
    emote(a, "bluff")
    a.wait_for_timeout(300)
    check(a.locator(".emote-bubble.me").count() == 1, "A 自己人偶頭上出現泡泡")
    g.wait_for_selector(".emote-bubble.opp", timeout=4000)
    check("你在吹牛吧" in g.inner_text(".emote-bubble.opp"), "B 看到對手泡泡「你在吹牛吧？」")
    g.screenshot(path=f"{OUT}/1_b_sees_emote.png")
    # 冷卻：馬上再按，按鈕應該是 disabled
    a.click("#emote-btn"); a.wait_for_timeout(150)
    check(a.locator('[data-emote="gg"]').is_disabled(), "冷卻中選項不能按")
    a.screenshot(path=f"{OUT}/2_a_panel_cooldown.png")
    a.click("#emote-btn")
    g.evaluate("() => document.querySelectorAll('.emote-bubble').forEach((e) => e.remove())")
    # 伺服器把關：不在清單的 id 不轉送；連發只轉送第一則（冷卻 2.5 秒）
    g.evaluate("() => { window.__got = 0; const ws = window.__ws.filter((w) => w.readyState === 1).pop(); ws.addEventListener('message', (e) => { try { if (JSON.parse(e.data).t === 'emote') window.__got++; } catch {} }); }")
    a.wait_for_timeout(2700)
    a.evaluate("""() => { const ws = window.__ws.filter((w) => w.readyState === 1).pop();
      ws.send(JSON.stringify({ t: 'emote', id: '<b>假的</b>' }));
      for (let i = 0; i < 5; i++) ws.send(JSON.stringify({ t: 'emote', id: 'push' })); }""")
    g.wait_for_timeout(1500)
    got = g.evaluate("window.__got")
    check(got == 1, f"伺服器擋掉假 id，連發 5 則只轉送 1 則（收到 {got}）")
    g.evaluate("() => document.querySelectorAll('.emote-bubble').forEach((e) => e.remove())")
    a.wait_for_timeout(2600)
    # B 關掉對手表情
    g.click("#emote-btn"); g.wait_for_timeout(150); g.click("#emote-mute"); g.click("#emote-btn")
    a.wait_for_timeout(300); emote(a, "good")
    g.wait_for_timeout(1500)
    check(g.locator(".emote-bubble.opp").count() == 0, "B 關掉對手表情後看不到")
    g.click("#emote-btn"); g.wait_for_timeout(150); g.click("#emote-mute"); g.click("#emote-btn")  # 還原
    a.close(); g.close()

    # ── 2. 對電腦＋點畫面 ──
    c = new_player(b, "C"); c.click(".pick-btn.green"); c.click("#m-ai")
    c.wait_for_timeout(2600); dismiss(c); c.wait_for_timeout(500)
    check(c.is_visible("#emote-btn"), "對電腦也顯示 💬 按鈕")
    emote(c, "push"); c.wait_for_timeout(300)
    check(c.locator(".emote-bubble.me").count() == 1, "對電腦送表情，自己頭上有泡泡")
    c.wait_for_timeout(2600)
    c.click("#me-mascot", force=True); c.wait_for_timeout(250)
    check("joy" in (c.get_attribute("#me-mascot", "class") or ""), "點自己人偶會跳")
    check(c.locator("#floats .bubble").count() >= 1, "點自己人偶群眾冒留言")
    c.screenshot(path=f"{OUT}/3_tap_me.png")
    c.wait_for_timeout(1000)
    c.click("#opp-mascot", force=True); c.wait_for_timeout(200)
    check("smug" in (c.get_attribute("#opp-mascot", "src") or ""), "點對手人偶換得意表情")
    c.wait_for_timeout(1000)
    # 點群眾：找一個中間選民的位置（畫面中段）
    hit = c.evaluate("""() => { const cv = document.querySelector('#crowd'); const r = cv.getBoundingClientRect();
      for (let y = 0.44; y < 0.62; y += 0.01) for (let x = 0.1; x < 0.9; x += 0.02) {
        const px = r.left + r.width * x, py = r.top + r.height * y; const el = document.elementFromPoint(px, py);
        if (el && (el.id === 'crowd' || el.id === 'floats' || el.classList.contains('bg'))) {
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: px, clientY: py }));
          if (document.querySelector('.poke-mark')) return [x, y];
        } }
      return null; }""")
    check(hit is not None, f"點群眾小人會跳並冒「推」/「?」 {hit}")
    c.wait_for_timeout(120); c.screenshot(path=f"{OUT}/4_poke_crowd.png")
    b.close()

print("錯誤：", errors or "無")
print("失敗：", fails or "無")
sys.exit(1 if errors or fails else 0)
