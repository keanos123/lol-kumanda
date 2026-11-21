from PIL import Image, ImageDraw
import sys, os
def icon(size):
    S = size * 4
    im = Image.new("RGBA", (S, S), (10, 14, 20, 255))
    d = ImageDraw.Draw(im)
    # hafif degrade
    for y in range(S):
        t = y / S
        d.line([(0, y), (S, y)], fill=(int(10 + 16 * t), int(14 + 20 * t), int(20 + 32 * t), 255))
    c = S / 2; r = S * 0.34; w = S * 0.045
    d.ellipse([c - r, c - r, c + r, c + r], outline=(216, 183, 102, 255), width=int(w))
    r2 = S * 0.27
    d.ellipse([c - r2, c - r2, c + r2, c + r2], outline=(169, 136, 63, 255), width=int(w * 0.4))
    tri = S * 0.15
    d.polygon([(c - tri * 0.7, c - tri), (c - tri * 0.7, c + tri), (c + tri * 1.05, c)], fill=(216, 183, 102, 255))
    return im.resize((size, size), Image.LANCZOS)
pub, ag = sys.argv[1], sys.argv[2]
for s in (180, 192, 512):
    icon(s).save(os.path.join(pub, f"icon-{s}.png"))
icon(256).save(os.path.join(ag, "kumanda.ico"), sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
print("ok")
