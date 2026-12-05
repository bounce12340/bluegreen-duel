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


def smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def zoom_at(keys, rel):
    """keys：[[秒, 倍率, 中心x(0-1), 中心y(0-1)], ...]，關鍵格之間平滑過渡"""
    if not keys:
        return 1.0, 0.5, 0.5
    if rel <= keys[0][0]:
        return tuple(keys[0][1:])
    for k0, k1 in zip(keys, keys[1:]):
        if rel <= k1[0]:
            u = smooth((rel - k0[0]) / max(1e-6, k1[0] - k0[0]))
            return tuple(k0[i] + (k1[i] - k0[i]) * u for i in (1, 2, 3))
    return tuple(keys[-1][1:])


def view(src_img, z, cx, cy):
    if z <= 1.001:
        return src_img if src_img.size == (W, H) else src_img.resize((W, H), Image.LANCZOS)
    sw, sh = src_img.size
    cw, ch = sw / z, sh / z
    x0 = min(max(cx * sw - cw / 2, 0), sw - cw)
    y0 = min(max(cy * sh - ch / 2, 0), sh - ch)
    return src_img.resize((W, H), Image.LANCZOS, box=(x0, y0, x0 + cw, y0 + ch))


def with_alpha(ov, a):
    if a >= 0.999:
        return ov
    o = ov.copy()
    o.putalpha(o.getchannel("A").point(lambda v: int(v * a)))
    return o


# 每段：from/to＝原始錄影的秒數；dur＝輸出長度（比原片段長時最後一格停住）；
# xin＝從上一段最後一格溶接進來的秒數（原始錄影連續的兩段自動不溶接）；zoom＝鏡頭推近的關鍵格
n = 0
prev_last = None   # 上一段的最後一格（已含字幕以外的畫面），溶接用
prev_to = None
SUBFADE = 0.18
for si, seg in enumerate(segs):
    span = seg["to"] - seg["from"]
    dur = seg.get("dur", span)
    contiguous = prev_to is not None and abs(seg["from"] - prev_to) < 0.05
    xin = 0 if contiguous else seg.get("xin", 0.35)
    overlays = [(a, b, pill(txt, pos)) for a, b, txt, pos in seg.get("subs", [])]
    src_path, src_img = None, None
    frame = None
    for k in range(int(round(dur * FPS))):
        rel = k / FPS
        p_ = frame_at(seg["from"] + min(rel, span))
        if p_ != src_path:
            src_path, src_img = p_, Image.open(p_).convert("RGB")
        z, cx, cy = zoom_at(seg.get("zoom"), rel)
        frame = view(src_img, z, cx, cy)
        im = frame
        if xin and rel < xin:
            base = prev_last if prev_last is not None else Image.new("RGB", (W, H), (0, 0, 0))
            im = Image.blend(base, frame, smooth(rel / xin))
        im = im.convert("RGBA")
        for a, b, ov in overlays:
            if a <= rel < b:
                im.alpha_composite(with_alpha(ov, min(1, (rel - a) / SUBFADE, (b - rel) / SUBFADE)))
        im.alpha_composite(TAG)
        im.convert("RGB").save(os.path.join(tmp, f"{n:06d}.jpg"), quality=93)
        n += 1
    prev_last, prev_to = frame, seg["to"]

card = end_card(frame_at(segs[0]["from"]))
for k in range(int(5 * FPS)):
    im = Image.blend(prev_last, card, smooth(k / (0.5 * FPS)))
    im.save(os.path.join(tmp, f"{n:06d}.jpg"), quality=93)
    n += 1

subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(tmp, "%06d.jpg"),
                "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", OUT], check=True)
print(OUT, n / FPS, "s")
