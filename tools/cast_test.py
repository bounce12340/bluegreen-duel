"""出牌結果條測試：對電腦打幾回合，每次展示牌出現結果條就截圖，檢查沒有 JS 錯誤、結果條文字合理、提示不重複。
用法：python3 tools/cast_test.py 輸出資料夾 [phone|desk] [zh|en]
"""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
FORM = sys.argv[2] if len(sys.argv) > 2 else "phone"
LANG = sys.argv[3] if len(sys.argv) > 3 else "zh"
os.makedirs(OUT, exist_ok=True)
PORT = 8774
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
errors, shots, texts = [], [], []
VIEW = {"phone": dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2),
        "desk": dict(viewport={"width": 1280, "height": 720}, device_scale_factor=1.5)}[FORM]
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(locale="zh-TW" if LANG == "zh" else "en-US", **VIEW)
        pg = ctx.new_page()
        pg.add_init_script("try { localStorage.setItem('bg_seen_help','1'); } catch {}")
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(f"http://localhost:{PORT}/index.html?lang={LANG}")
        pg.wait_for_selector("#title:not(.hidden)")
        pg.click(".pick-btn.blue"); pg.click("#m-ai")
        pg.wait_for_selector(".policy-item", timeout=15000); pg.wait_for_timeout(600)
        pg.locator(".policy-item").first.click()
        t_end = time.time() + 150
        seen = set()
        bluffed = False
        while time.time() < t_end and len(shots) < 8:
            st = pg.evaluate("""() => ({
              cast: !!document.querySelector('#cast .cast-result'),
              chips: [...document.querySelectorAll('#cast .rchip')].map((x) => x.className.replace('rchip','').trim() + ':' + x.textContent),
              label: (document.querySelector('#cast .cast-label') || {}).textContent || '',
              name: (document.querySelector('#cast .nm') || {}).textContent || '',
              ch: !document.querySelector('#modal').classList.contains('hidden') && !!document.querySelector('#modal #m-challenge'),
              mine: !document.querySelector('#end-btn').disabled && document.querySelector('#modal').classList.contains('hidden') && document.querySelector('#cast').classList.contains('hidden'),
              over: !!document.querySelector('.result-box, #m-again'),
            })""")
            if st["over"]:
                break
            if st["cast"]:
                key = st["label"] + st["name"] + "|".join(st["chips"])
                if key not in seen:
                    seen.add(key)
                    pg.wait_for_timeout(950)
                    path = f"{OUT}/{FORM}_{LANG}_{len(shots)}.png"
                    pg.screenshot(path=path)
                    shots.append(path)
                    texts.append(f"{st['label']} {st['name']} → {st['chips']}")
                    toasts = pg.evaluate("[...document.querySelectorAll('#toasts .toast')].map((x) => x.textContent)")
                    if toasts:
                        texts.append(f"   （同時的提示：{toasts}）")
                pg.wait_for_timeout(150)
                continue
            if st["ch"]:
                pg.click("#m-challenge", timeout=3000)
                continue
            if st["mine"]:
                ok = pg.locator("#hand .card.ok")
                if not bluffed and pg.locator("#hand .card").count():
                    pg.locator("#hand .card").first.click(); pg.wait_for_timeout(400)
                    if pg.is_visible("#m-declare") and pg.is_enabled("#m-declare"):
                        pg.click("#m-declare"); pg.wait_for_timeout(400)
                        opts = pg.locator(".decl-item:not([disabled])")
                        lies = [k for k in range(opts.count()) if "說實話" not in opts.nth(k).inner_text() and "truth" not in opts.nth(k).inner_text().lower()]
                        if lies:
                            opts.nth(lies[-1]).click(); bluffed = True; continue
                    if pg.is_visible("#m-back"): pg.click("#m-back"); pg.wait_for_timeout(200)
                    for sel in ("#m-cancel", "#m-ok"):
                        if pg.is_visible(sel): pg.click(sel)
                if ok.count():
                    ok.first.click(); pg.wait_for_timeout(350)
                    if pg.is_visible("#m-play") and pg.is_enabled("#m-play"):
                        pg.click("#m-play"); continue
                    for sel in ("#m-cancel", "#m-ok"):
                        if pg.is_visible(sel): pg.click(sel)
                pg.click("#end-btn")
            pg.wait_for_timeout(200)
        b.close()
finally:
    srv.terminate()
print("\n".join(texts))
print("截圖：", len(shots))
print("錯誤：", errors or "無")
sys.exit(1 if errors or not shots else 0)
