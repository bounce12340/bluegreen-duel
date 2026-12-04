"""錄一段決賽用的 Demo 備案影片（無聲、16:9、1920×1080）：實際打一局對電腦，自動記下各段落的時間點。
畫面用 Chrome DevTools 的 screencast 逐格擷取（比 Playwright 內建錄影清楚），之後由 tools/cut_demo.py 剪成成品。
用法：python3 tools/record_demo.py 輸出資料夾
"""
import base64, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
FR = os.path.join(OUT, "frames")
os.makedirs(FR, exist_ok=True)
PORT = 8773
BASE = os.environ.get("BASE") or f"http://localhost:{PORT}/index.html?lang=zh"
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)

# 畫面上加一個看得到的游標（截圖不會拍到系統游標），按下時縮一下
CURSOR = """(() => { addEventListener('DOMContentLoaded', () => {
  const c = document.createElement('div'); c.id = '__cur';
  c.style.cssText = 'position:fixed;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:rgba(255,214,0,.55);border:3px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.35);z-index:2147483647;pointer-events:none;transition:transform .12s';
  document.body.appendChild(c);
  const mv = (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; };
  addEventListener('pointermove', mv, true); addEventListener('mousemove', mv, true);
  addEventListener('pointerdown', () => { c.style.transform = 'scale(.7)'; }, true);
  addEventListener('pointerup', () => { c.style.transform = ''; }, true);
}); })()"""

frames, marks = [], []
T0 = None


def mark(name):
    marks.append({"name": name, "t": time.time() - T0})
    print(f"{time.time() - T0:6.1f}s  {name}", flush=True)


with sync_playwright() as p:
    proxy = {"server": os.environ["HTTPS_PROXY"]} if BASE.startswith("https") and os.environ.get("HTTPS_PROXY") else None
    b = p.chromium.launch(proxy=proxy, args=["--autoplay-policy=no-user-gesture-required", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    ctx = b.new_context(locale="zh-TW", viewport={"width": 1280, "height": 720}, device_scale_factor=1.5)
    pg = ctx.new_page()
    pg.add_init_script(CURSOR)
    # 跳過新手教學提示、用全力電腦（新裝置的預設狀態）
    pg.add_init_script("try { localStorage.setItem('bg_seen_help','1'); localStorage.setItem('bg_lang','zh'); } catch {}")
    pg.set_default_timeout(20000)
    cdp = ctx.new_cdp_session(pg)
    api = []
    pg.on("response", lambda r: api.append({"url": r.url.split("?")[0], "status": r.status, "t": time.time() - (T0 or time.time())}) if "/api/" in r.url else None)

    def on_frame(ev):
        n = len(frames)
        path = os.path.join(FR, f"{n:06d}.jpg")
        with open(path, "wb") as f:
            f.write(base64.b64decode(ev["data"]))
        frames.append({"path": path, "ts": ev["metadata"]["timestamp"]})
        try:
            cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})
        except Exception:
            pass

    cdp.on("Page.screencastFrame", on_frame)
    pg.goto(BASE)
    pg.wait_for_selector("#title:not(.hidden)")
    pg.wait_for_timeout(1200)
    cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 90, "maxWidth": 1920, "maxHeight": 1080, "everyNthFrame": 1})
    T0 = time.time()
    wall0 = None

    def glide(x, y, steps=18):
        pg.mouse.move(x, y, steps=steps)

    def center(sel):
        bx = pg.locator(sel).first.bounding_box()
        return bx["x"] + bx["width"] / 2, bx["y"] + bx["height"] / 2

    def click(sel, pause=350):
        loc = pg.locator(sel).first
        try:
            loc.wait_for(state="visible", timeout=4000)
        except Exception:
            return False
        pg.wait_for_timeout(250)  # 等彈窗動畫停下來再算位置
        bx = loc.bounding_box()
        if not bx:
            return False
        x, y = bx["x"] + bx["width"] / 2, bx["y"] + bx["height"] / 2
        glide(x, y)
        pg.wait_for_timeout(pause)
        pg.mouse.click(x, y)
        pg.wait_for_timeout(250)
        try:
            if sel in ("#m-challenge",) and loc.is_visible():  # 沒點到就直接觸發
                loc.click(timeout=1500, force=True)
        except Exception:
            pass
        return True

    def dismiss():
        for _ in range(4):
            if pg.is_visible("#m-ok"):
                click("#m-ok"); pg.wait_for_timeout(400)

    def my_turn(n=120):
        for _ in range(n):
            st = pg.evaluate("""() => ({ me: !document.querySelector('#end-btn').disabled && document.querySelector('#modal').classList.contains('hidden') && document.querySelector('#cast').classList.contains('hidden'),
              ch: !document.querySelector('#modal').classList.contains('hidden') && !!document.querySelector('#modal #m-challenge') })""")
            if st["ch"]: return "challenge"
            if st["me"]: return True
            pg.wait_for_timeout(250)
        return False

    mark("title")
    pg.mouse.move(640, 600)
    pg.wait_for_timeout(1500)
    glide(*center(".pick-btn.green"), steps=25); pg.wait_for_timeout(500)
    click(".pick-btn.blue", 600)
    pg.wait_for_selector("#m-ai"); pg.wait_for_timeout(900)
    mark("mode")
    click("#m-ai", 500)
    mark("vs")
    pg.wait_for_timeout(2600)
    # 策略選擇
    pg.wait_for_selector(".policy-item", timeout=8000)
    mark("policy")
    pg.wait_for_timeout(1500)
    items = pg.locator(".policy-item")
    glide(*center(".policy-item >> nth=0")); pg.wait_for_timeout(500)
    x, y = (lambda bx: (bx["x"] + bx["width"] / 2, bx["y"] + bx["height"] / 2))(items.nth(2).bounding_box())
    glide(x, y); pg.wait_for_timeout(500); pg.mouse.click(x, y)
    pg.wait_for_timeout(2500)
    dismiss()

    def drag_card(kind="pull"):
        """kind：pull＝優先拉人的牌（避開陷阱、魔法）；hype＝加聲量的魔法卡；any＝隨便一張"""
        ok = pg.locator("#hand .card.ok")
        if not ok.count():
            return False
        info = [(ok.nth(k).get_attribute("class") or "", ok.nth(k).inner_text()) for k in range(ok.count())]
        if kind == "hype":
            cand = [k for k, (c, tx) in enumerate(info) if "t-magic" in c and "聲量 +" in tx]
            if not cand:
                return False
            idx = cand[0]
        else:
            cand = [k for k, (c, tx) in enumerate(info) if "t-trap" not in c and "t-magic" not in c and "拉" in tx]
            cand = cand or [k for k, (c, tx) in enumerate(info) if "t-trap" not in c and "t-magic" not in c]
            if not cand:
                if kind == "pull":
                    return False
                cand = [0]
            idx = cand[0]
        bx = ok.nth(idx).bounding_box()
        sx, sy = bx["x"] + bx["width"] / 2, bx["y"] + bx["height"] / 2
        glide(sx, sy); pg.wait_for_timeout(450)
        pg.mouse.down()
        for i in range(1, 26):
            pg.mouse.move(sx + (640 - sx) * i / 25, sy + (300 - sy) * i / 25)
            pg.wait_for_timeout(28)
        pg.wait_for_timeout(300)
        pg.mouse.up()
        return True

    def bluff():
        cards = pg.locator("#hand .card")
        if not cards.count():
            return False
        # 陷阱卡不能蓋牌宣告，挑最便宜的非陷阱卡
        cand = [(int((cards.nth(i).locator(".cost").inner_text() or "9").strip() or 9), i) for i in range(cards.count())
                if "t-trap" not in (cards.nth(i).get_attribute("class") or "")]
        if not cand:
            return False
        i = min(cand)[1]
        bx = cards.nth(i).bounding_box()
        glide(bx["x"] + bx["width"] / 2, bx["y"] + bx["height"] / 2); pg.wait_for_timeout(400)
        pg.mouse.click(bx["x"] + bx["width"] / 2, bx["y"] + bx["height"] / 2)
        pg.wait_for_timeout(1300)
        if not (pg.is_visible("#m-declare") and pg.is_enabled("#m-declare")):
            if pg.is_visible("#m-cancel"): click("#m-cancel", 200)
            dismiss(); return False
        click("#m-declare", 450); pg.wait_for_timeout(1300)
        opts = pg.locator(".decl-item:not([disabled])")
        lies = [k for k in range(opts.count()) if "說實話" not in opts.nth(k).inner_text()]
        if not lies:
            dismiss(); return False
        best = max(lies, key=lambda k: int(opts.nth(k).locator(".cost").inner_text() or 0))
        opts.nth(best).scroll_into_view_if_needed()
        pg.wait_for_timeout(300)
        obx = opts.nth(best).bounding_box()
        glide(obx["x"] + obx["width"] / 2, obx["y"] + obx["height"] / 2); pg.wait_for_timeout(700)
        mark("bluff")
        pg.mouse.click(obx["x"] + obx["width"] / 2, obx["y"] + obx["height"] / 2)
        return True

    done = {"drag": False, "bluff": False, "ult": False}
    turns = 0
    while turns < 10 and not all(done.values()):
        r = my_turn()
        if r == "challenge":
            mark("opp_declare")
            pg.wait_for_timeout(1200)
            click("#m-challenge", 500)
            pg.wait_for_timeout(3800)
            mark("challenge_result")
            continue
        if not r:
            break
        cur = pg.inner_text("#round")
        if cur != globals().get("_last_round"):
            turns += 1
            mark(f"turn{turns}")
            globals()["_last_round"] = cur
        pg.wait_for_timeout(700)
        if not done["ult"] and pg.is_visible("#ult-btn"):
            mark("ult_open")
            click("#ult-btn", 450); pg.wait_for_timeout(1300)
            if pg.locator("[data-ult]:not([disabled]):not([data-ult=burst])").count():
                click("[data-ult]:not([disabled]):not([data-ult=burst])", 700)
                mark("ult")
                done["ult"] = True
                pg.wait_for_timeout(6000)
                dismiss()
                if my_turn(60) is not True:
                    continue
            else:
                click("#m-cancel", 300)
        if not done["drag"]:
            click("#emote-btn", 300); pg.wait_for_timeout(400)
            click('[data-emote="push"]', 300)
            mark("emote")
            pg.wait_for_timeout(1600)
            if drag_card("pull"):
                mark("drag")
                done["drag"] = True
                pg.wait_for_timeout(3000)
                click("#me-mascot", 300)
                mark("poke")
                pg.wait_for_timeout(1500)
            continue
        if not done["bluff"]:
            if bluff():
                done["bluff"] = True
                pg.wait_for_timeout(9500)
                mark("bluff_result")
                dismiss()
                continue
        # 其他回合：先打加聲量的魔法卡（不佔回合），再出一張拉人的牌，推進到聲量爆表
        while drag_card("hype"):
            pg.wait_for_timeout(2600)
            dismiss()
            if my_turn(40) is not True:
                break
            if not done["ult"] and pg.is_visible("#ult-btn"):
                break
        if my_turn(10) is not True:
            continue
        if not done["ult"] and pg.is_visible("#ult-btn"):
            continue  # 回到迴圈開頭發動大絕招（同一回合）
        if not drag_card("pull") and not drag_card("any"):
            click("#end-btn", 200)
        pg.wait_for_timeout(1500)

    mark("end")
    pg.wait_for_timeout(800)
    cdp.send("Page.stopScreencast")
    b.close()
srv.terminate()
json.dump({"frames": frames, "marks": marks, "t0_wall": T0, "api": api}, open(os.path.join(OUT, "log.json"), "w"), ensure_ascii=False, indent=1)
print("frames:", len(frames))
