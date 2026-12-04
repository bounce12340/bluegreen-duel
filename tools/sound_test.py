"""聲音設定測試：首頁「🔊 聲音設定」、對戰選單裡的音樂／音效開關與音量滑桿、全部靜音。
檢查：設定有存進 localStorage、重新整理後保留、背景音樂音量跟著滑桿、音效關掉後不再發聲、英文版沒有漏翻。
用法：python3 tools/sound_test.py [輸出資料夾]（自己開 http.server，不需要 Worker）
"""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/sound"
os.makedirs(OUT, exist_ok=True)
PORT = 8772
BASE = f"http://localhost:{PORT}/"
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
errors, fails = [], []

# 記下頁面建立的 <audio>（背景音樂）與合成音效的振盪器數量
HOOK = """(() => {
  window.__audios = []; const A = window.Audio;
  window.Audio = function (...a) { const x = new A(...a); window.__audios.push(x); return x; };
  window.Audio.prototype = A.prototype;
  window.__osc = 0; const AC = window.AudioContext || window.webkitAudioContext;
  if (AC) { const f = AC.prototype.createOscillator; AC.prototype.createOscillator = function () { window.__osc++; return f.call(this); }; }
})()"""


def check(ok, label):
    print(("✅ " if ok else "❌ ") + label)
    if not ok:
        fails.append(label)


def slide(pg, sel, v):
    pg.evaluate("([s, v]) => { const r = document.querySelector(s); r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); }", [sel, v])


def ls(pg, k):
    return pg.evaluate(f"localStorage.getItem('{k}')")


try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        ctx = b.new_context(locale="zh-TW", viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = ctx.new_page()
        pg.add_init_script(HOOK)
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(BASE + "index.html")
        pg.wait_for_selector("#title:not(.hidden)")

        # ── 1. 首頁聲音設定 ──
        pg.click('[data-open="sound"]')
        pg.wait_for_selector(".sound-panel")
        check(pg.input_value("#snd-music") == "100" and pg.input_value("#snd-sfx") == "100", "預設音樂、音效都是 100%")
        osc0 = pg.evaluate("window.__osc")
        slide(pg, "#snd-sfx", 30)
        check(ls(pg, "bg_sfx_vol") == "0.3", f"音效滑桿 30% 存起來（{ls(pg, 'bg_sfx_vol')}）")
        check(pg.evaluate("window.__osc") > osc0, "調音效時會播一聲試聽")
        check(pg.inner_text('[data-snd="sfx"] .snd-val') == "30%", "旁邊顯示 30%")
        slide(pg, "#snd-music", 40)
        check(ls(pg, "bg_music_vol") == "0.4", "音樂滑桿 40% 存起來")
        pg.screenshot(path=f"{OUT}/1_title_panel.png")
        pg.click("#snd-sfx-on")
        check(ls(pg, "bg_sfx") == "0", "按「開」變「關」：音效關掉")
        check(pg.is_disabled("#snd-sfx") and pg.inner_text("#snd-sfx-on") == "關", "音效關掉後滑桿變灰、按鈕顯示「關」")
        pg.screenshot(path=f"{OUT}/2_sfx_off.png")
        pg.click("#m-ok")

        # 重新整理後設定還在
        pg.reload(); pg.wait_for_selector("#title:not(.hidden)")
        pg.click('[data-open="sound"]'); pg.wait_for_selector(".sound-panel")
        check(pg.input_value("#snd-music") == "40" and pg.is_disabled("#snd-sfx"), "重新整理後音樂 40%、音效仍關")
        pg.click("#m-ok")

        # ── 2. 對戰中 ──
        pg.click(".pick-btn.blue"); pg.click("#m-ai")
        pg.wait_for_selector("#battle:not(.hidden)")
        pg.wait_for_timeout(2600)
        for _ in range(3):
            if pg.is_visible("#m-ok"): pg.click("#m-ok"); pg.wait_for_timeout(200)
            pk = pg.query_selector(".policy-item")
            if pk and pk.is_visible(): pk.click(); pg.wait_for_timeout(400)
        bgm = "window.__audios.find((a) => /bgm/.test(a.src))"
        vol = pg.evaluate(f"(() => {{ const a = {bgm}; return a ? a.volume : null; }})()")
        check(vol is not None and abs(vol - 0.28 * 0.4) < 0.005, f"背景音樂音量跟著 40% 滑桿（{vol}）")
        check(pg.evaluate(f"!({bgm}).paused"), "背景音樂在播")
        # 音效關著：在場上互動不會產生合成音
        osc1 = pg.evaluate("window.__osc")
        pg.click("#me-mascot", force=True); pg.wait_for_timeout(300)
        pg.evaluate("async () => { const m = await import('./js/sound.js'); m.sfx.card(); m.sfx.win(); }")
        check(pg.evaluate("window.__osc") == osc1, "音效關掉後不發聲")

        pg.click("#menu"); pg.wait_for_selector(".sound-panel")
        check(not pg.is_visible("#m-music"), "選單舊的「背景音樂：開／關」按鈕已換成聲音面板")
        pg.screenshot(path=f"{OUT}/3_menu_panel.png")
        slide(pg, "#snd-music", 80)
        vol = pg.evaluate(f"({bgm}).volume")
        check(abs(vol - 0.28 * 0.8) < 0.005, f"對戰中拖滑桿，音樂立刻變大聲（{vol}）")
        pg.click("#snd-music-on")
        check(pg.evaluate(f"({bgm}).paused"), "關掉背景音樂後暫停")
        pg.click("#snd-music-on")
        check(pg.evaluate(f"!({bgm}).paused"), "再打開又繼續播")
        # 音效拉到 0 再按「開」→ 自動給 60%
        pg.click("#snd-sfx-on"); slide(pg, "#snd-sfx", 0)
        check(pg.inner_text("#snd-sfx-on") == "關", "音效拉到 0% 時按鈕顯示「關」")
        osc2 = pg.evaluate("window.__osc")
        pg.click("#snd-sfx-on")
        check(pg.input_value("#snd-sfx") == "60" and pg.evaluate("window.__osc") > osc2, "0% 時按「開」→ 回到 60% 並試聽")
        # 全部靜音同步右上按鈕
        pg.check("#snd-mute")
        check(pg.inner_text("#mute") == "🔇" and pg.evaluate(f"({bgm}).paused"), "勾「全部靜音」：右上變 🔇、音樂停")
        pg.uncheck("#snd-mute")
        check(pg.inner_text("#mute") == "🔊", "取消全部靜音：右上變回 🔊")
        pg.click("#m-ok")
        pg.click("#mute")
        pg.click("#menu"); pg.wait_for_selector(".sound-panel")
        check(pg.is_checked("#snd-mute"), "按右上 🔇 後，選單裡的「全部靜音」也勾起來")
        pg.click("#m-ok"); pg.click("#mute")
        ctx.close()

        # ── 3. 英文版 ──
        ctx = b.new_context(locale="en-US", viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = ctx.new_page(); pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(BASE + "index.html?lang=en"); pg.wait_for_selector("#title:not(.hidden)")
        pg.click('[data-open="sound"]'); pg.wait_for_selector(".sound-panel")
        txt = pg.inner_text(".modal-box")
        check(not re.search(r"[一-鿿]", txt), f"英文版聲音設定沒有中文：{txt!r}")
        pg.screenshot(path=f"{OUT}/4_en_panel.png")
        b.close()
finally:
    srv.terminate()

print("錯誤：", errors or "無")
print("失敗：", fails or "無")
sys.exit(1 if errors or fails else 0)
