"""桌機版彈窗不用捲動測試：在幾種常見筆電／桌機視窗大小下，打開手牌詳情、蓋牌宣告清單與對手蓋牌時的質疑視窗，檢查內容是否完整放得下、按鈕看得到。
用法：python3 tools/modal_fit_test.py 輸出資料夾
"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
PORT = 8775
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
SIZES = [(1280, 720), (1366, 657), (1440, 789), (1536, 730), (1920, 969), (390, 844)]
fails, errors = [], []
FIT = """() => { const b = document.querySelector('#modal-box'); const r = (s) => { const e = document.querySelector(s); if (!e) return null; const x = e.getBoundingClientRect(); return x.bottom <= innerHeight && x.top >= 0; };
  return { scroll: b.scrollHeight - b.clientHeight, play: r('#m-play'), declare: r('#m-declare'), back: r('#m-back'), lastItem: r('.decl-item:last-of-type') }; }"""
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for w, h in SIZES:
            phone = w < 600
            ctx = b.new_context(locale="zh-TW", viewport={"width": w, "height": h}, is_mobile=phone, has_touch=phone)
            pg = ctx.new_page()
            pg.add_init_script("try { localStorage.setItem('bg_seen_help','1'); } catch {}")
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(f"http://localhost:{PORT}/index.html?lang=zh")
            pg.wait_for_selector("#title:not(.hidden)")
            pg.click(".pick-btn.blue"); pg.click("#m-ai")
            pg.wait_for_selector(".policy-item", timeout=15000); pg.wait_for_timeout(500)
            pg.locator(".policy-item").first.click()
            for _ in range(160):
                if pg.evaluate("!document.querySelector('#end-btn').disabled && document.querySelector('#modal').classList.contains('hidden') && document.querySelector('#cast').classList.contains('hidden')"):
                    break
                if pg.evaluate("!document.querySelector('#modal').classList.contains('hidden') && !!document.querySelector('#modal #m-pass')"):
                    pg.click("#m-pass")
                pg.wait_for_timeout(250)
            cards = pg.locator("#hand .card:not(.t-trap)")
            cards.first.click(); pg.wait_for_timeout(500)
            r1 = pg.evaluate(FIT)
            pg.screenshot(path=f"{OUT}/{w}x{h}_card.png")
            ok1 = r1["scroll"] <= 2 and r1["play"] and (r1["declare"] in (True, None))
            print(f"{w}x{h} 卡牌詳情：{r1} {'✅' if ok1 else '❌'}")
            if not ok1: fails.append(f"{w}x{h} card")
            if pg.is_visible("#m-declare") and pg.is_enabled("#m-declare"):
                pg.click("#m-declare"); pg.wait_for_timeout(500)
                r2 = pg.evaluate(FIT)
                pg.screenshot(path=f"{OUT}/{w}x{h}_declare.png")
                ok2 = (r2["scroll"] <= 2 and r2["back"]) or phone
                print(f"{w}x{h} 蓋牌宣告：{r2} {'✅' if ok2 else '❌'}")
                if not ok2: fails.append(f"{w}x{h} declare")
            ctx.close()
            if phone:
                continue
            # 對手蓋牌宣告（質疑視窗）：用新手教學，第二輪電腦一定會蓋牌宣告
            ctx = b.new_context(locale="zh-TW", viewport={"width": w, "height": h})
            pg = ctx.new_page()
            pg.add_init_script("try { localStorage.setItem('bg_seen_help','1'); } catch {}")
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(f"http://localhost:{PORT}/index.html?lang=zh")
            pg.wait_for_selector("#title:not(.hidden)")
            pg.click('[data-open="tutorial"]'); pg.wait_for_timeout(300); pg.click("#m-tg"); pg.wait_for_timeout(500)
            pg.locator(".policy-item").first.click()
            got = False
            for _ in range(400):
                if pg.evaluate("!document.querySelector('#modal').classList.contains('hidden') && !!document.querySelector('#modal #m-challenge')"):
                    got = True; break
                if pg.evaluate("!document.querySelector('#end-btn').disabled && document.querySelector('#modal').classList.contains('hidden') && document.querySelector('#cast').classList.contains('hidden')"):
                    tgt = pg.locator(".card.coach-target")
                    if tgt.count():
                        tgt.first.click(force=True, timeout=3000); pg.wait_for_timeout(300)
                        if pg.is_visible("#m-play") and pg.is_enabled("#m-play"): pg.click("#m-play")
                    else:
                        pg.click("#end-btn")
                pg.wait_for_timeout(250)
            if got:
                pg.wait_for_timeout(500)
                r3 = pg.evaluate(FIT.replace("play: r('#m-play')", "play: r('#m-challenge')").replace("declare: r('#m-declare')", "declare: r('#m-pass')"))
                pg.screenshot(path=f"{OUT}/{w}x{h}_challenge.png")
                ok3 = r3["scroll"] <= 2 and r3["play"] and r3["declare"]
                print(f"{w}x{h} 對手蓋牌（質疑）：{r3} {'✅' if ok3 else '❌'}")
                if not ok3: fails.append(f"{w}x{h} challenge")
            else:
                print(f"{w}x{h} 沒等到對手蓋牌"); fails.append(f"{w}x{h} no challenge")
            ctx.close()
        b.close()
finally:
    srv.terminate()
print("錯誤：", errors or "無")
print("失敗：", fails or "無")
sys.exit(1 if errors or fails else 0)
