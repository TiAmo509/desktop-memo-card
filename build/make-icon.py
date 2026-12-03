"""生成应用图标：与卡片同色系的便签 + 贴边主色条。

- 用 1024 画布绘制后降采样，保证 16/32 小尺寸下边缘干净
- 只保留两个视觉元素：暖白卡片 + 左侧陶土橙竖条 + 三条内容线
- 输出 build/icon.ico（含 16~256 六档），electron-builder 与窗口图标共用
"""

from PIL import Image, ImageChops, ImageDraw

S = 1024
MARGIN = 40
RADIUS = 190

CARD = (251, 248, 242, 255)      # --paper-0
BORDER = (226, 218, 206, 255)    # --paper-200
ACCENT = (167, 90, 38, 255)      # --color-accent #a75a26
LINE = (198, 187, 172, 255)      # 内容线：比 --ink-400 淡一档

img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

card = (MARGIN, MARGIN, S - MARGIN, S - MARGIN)
draw.rounded_rectangle(card, radius=RADIUS, fill=CARD, outline=BORDER, width=12)

# 左竖条：先画矩形，再用卡片形状裁掉超出圆角的部分（用 alpha 相乘，别用 paste，
# 否则卡片其余区域会被 bar 的透明像素覆盖掉）
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle(card, radius=RADIUS, fill=255)

bar = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(bar).rectangle((MARGIN, MARGIN, MARGIN + 96, S - MARGIN), fill=ACCENT)
bar.putalpha(ImageChops.multiply(bar.getchannel('A'), mask))
img.alpha_composite(bar)

# 三条内容线，长度递减，读作「三条记录」
left = MARGIN + 176
for y, width in ((372, 560), (506, 560), (640, 372)):
    draw.rounded_rectangle((left, y, left + width, y + 52), radius=26, fill=LINE)

# 未完成的一条用更浅的线，暗示列表里还有待办
draw.rounded_rectangle((left, 774, left + 268, 826), radius=26, fill=(214, 205, 192, 255))

img.save('build/icon-1024.png')
img.save(
    'build/icon.ico',
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print('icon ok')
