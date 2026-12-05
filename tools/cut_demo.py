"""把 tools/record_demo.py 錄下的逐格畫面剪成 Demo 備案影片（1920×1080、30fps、無聲、上字幕，最後一張 QR Code 結尾卡）。
用法：python3 tools/cut_demo.py 錄影資料夾 輸出.mp4 段落.json
段落.json：[{"from": 秒, "to": 秒, "subs": [[開始秒, 結束秒, "字幕", "top"|"bottom"], ...]}, ...]（字幕秒數以該段開頭為 0）
"""
import json, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import qrcode

SRC, OUT, SEG = sys.argv[1], sys.argv[2], sys.argv[3]
URL = "https://bluegreen-duel.pages.dev/"
W, H, FPS = 1920, 1080, 30
FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
FONT_IDX = 3  # 這個 ttc 的第 4 個字型是繁中（TC）；下面會驗證
L = json.load(open(os.path.join(SRC, "log.json")))
frames, t0 = L["frames"], L["t0_wall"]
segs = json.load(open(SEG))
tmp = tempfile.mkdtemp()


def font(size):
    for i in range(10):
        try:
            f = ImageFont.truetype(FONT, size, index=i)
        except OSError:
            break
        if "TC" in " ".join(f.getname()):
            return f
    return ImageFont.truetype(FONT, size, index=FONT_IDX)


def pill(text, pos):
    """字幕：深色圓角底、白字，回傳 RGBA 疊圖"""
    f = font(46)
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    l, t, r, b = d.textbbox((0, 0), text, font=f)
    tw, th = r - l, b - t
    pw, ph = tw + 64, th + 34
    x = (W - pw) // 2
    y = 92 if pos == "top" else H - ph - 40
    d.rounded_rectangle([x, y, x + pw, y + ph], radius=ph // 2, fill=(20, 28, 44, 215))
    d.text((x + 32 - l, y + 17 - t), text, font=f, fill=(255, 255, 255, 255))
    return im


def tag():
    f = font(26)
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    txt = "實機操作錄影（節錄，未加速）"
    l, t, r, b = d.textbbox((0, 0), txt, font=f)
    d.rounded_rectangle([24, H - 70, 24 + r - l + 32, H - 70 + b - t + 20], radius=14, fill=(0, 0, 0, 120))
    d.text((40 - l, H - 60 - t), txt, font=f, fill=(255, 255, 255, 230))
    return im


def end_card(bg_path):
    bg = Image.open(bg_path).convert("RGB").resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(10))
    bg = Image.blend(bg, Image.new("RGB", (W, H), (255, 253, 248)), 0.55)
    d = ImageDraw.Draw(bg)
    qr = qrcode.QRCode(border=2, box_size=14)
    qr.add_data(URL)
    q = qr.make_image(fill_color="#23324a", back_color="white").convert("RGB").resize((520, 520), Image.NEAREST)
    bg.paste(q, (W - 520 - 220, (H - 520) // 2))
    big, mid, small = font(110), font(52), font(40)
    x = 220
    d.text((x, 270), "藍", font=big, fill="#2f6fd6")
    bw = d.textlength("藍", font=big)
    d.text((x + bw, 270), "綠", font=big, fill="#1f9a55")
    gw = d.textlength("綠", font=big)
    d.text((x + bw + gw, 270), "攻防戰", font=big, fill="#23324a")
    d.text((x, 430), "掃 QR Code，手機直接開玩", font=mid, fill="#23324a")
    d.text((x, 510), "免下載・免註冊・可以對戰電腦或線上配對", font=small, fill="#4a5568")
    d.text((x, 600), URL.replace("https://", "").rstrip("/"), font=small, fill="#2f6fd6")
    d.text((x, 760), "政治諷刺娛樂，非任何候選人、政黨或競選團隊製作", font=font(30), fill="#6b7280")
    return bg


def frame_at(t):
    lo, hi = 0, len(frames) - 1
    target = t0 + t
    while lo < hi:  # 最後一張 ts <= target 的畫面
        mid = (lo + hi + 1) // 2
        if frames[mid]["ts"] <= target:
            lo = mid
        else:
            hi = mid - 1
    return frames[lo]["path"]


TAG = tag()
n = 0
cache = {}
for seg in segs:
    span = seg["to"] - seg["from"]
    dur = seg.get("dur", span)  # dur 比原片段長時，最後一格停住（配合旁白長度）
    overlays = [(a, b, pill(txt, pos)) for a, b, txt, pos in seg.get("subs", [])]
    for k in range(int(round(dur * FPS))):
        rel = k / FPS
        src = frame_at(seg["from"] + min(rel, span))
        if src not in cache:
            cache.clear()
            cache[src] = Image.open(src).convert("RGB").resize((W, H), Image.LANCZOS)
        im = cache[src].copy().convert("RGBA")
        # 段落開頭、結尾各 0.25 秒淡入淡出（黑）
        for a, b, ov in overlays:
            if a <= rel < b:
                im.alpha_composite(ov)
        im.alpha_composite(TAG)
        fade = min(1, rel / 0.25 if seg.get('fin', True) else 1, (dur - rel) / 0.25 if seg.get('fout', True) else 1)
        if fade < 1:
            im = Image.blend(Image.new("RGBA", (W, H), (0, 0, 0, 255)), im, max(0, fade))
        im.convert("RGB").save(os.path.join(tmp, f"{n:06d}.jpg"), quality=93)
        n += 1

card = end_card(frame_at(segs[0]["from"]))
for k in range(int(5 * FPS)):
    fade = min(1, k / (0.4 * FPS))
    im = Image.blend(Image.new("RGB", (W, H), (0, 0, 0)), card, fade)
    im.save(os.path.join(tmp, f"{n:06d}.jpg"), quality=93)
    n += 1

subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(tmp, "%06d.jpg"),
                "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", OUT], check=True)
print(OUT, n / FPS, "s")
