import base64, io, json, os, sys
from reportlab.lib.colors import HexColor, white
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.lib.units import mm

payload = json.load(sys.stdin)
out = payload['output']
os.makedirs(os.path.dirname(out), exist_ok=True)
page_width = float(payload.get('pageWidthMm', 210)) * mm
page_height = float(payload.get('pageHeightMm', 297)) * mm
book = canvas.Canvas(out, pagesize=(page_width, page_height))
book.setTitle(payload.get('title', 'PrinTale parent proof'))
navy, cream, coral = HexColor('#173452'), HexColor('#fffaf0'), HexColor('#f27c6e')
font_dirs = [os.environ.get('PRINTALE_FONT_DIR', ''), r'C:\Windows\Fonts', '/usr/share/fonts/ttf-dejavu', '/usr/share/fonts/TTF']

def first_font(names):
    for folder in font_dirs:
        for name in names:
            candidate = os.path.join(folder, name)
            if folder and os.path.exists(candidate):
                return candidate
    return None

regular_font = first_font(['DejaVuSans.ttf', 'arial.ttf'])
bold_font = first_font(['DejaVuSans-Bold.ttf', 'arialbd.ttf'])
text_font_name = 'Helvetica'
bold_font_name = 'Helvetica-Bold'
if regular_font:
    pdfmetrics.registerFont(TTFont('StorySparkText', regular_font))
    text_font_name = 'StorySparkText'
if bold_font:
    pdfmetrics.registerFont(TTFont('StorySparkBold', bold_font))
    bold_font_name = 'StorySparkBold'

def clean(text):
    return str(text or '').replace('\u2018', "'").replace('\u2019', "'").replace('\u201c', '"').replace('\u201d', '"').replace('\u2014', '-').replace('\u2013', '-')

def lines(text, font, size, width):
    words, current, output = clean(text).split(), '', []
    for word in words:
        candidate = (current + ' ' + word).strip()
        if current and book.stringWidth(candidate, font, size) > width:
            output.append(current); current = word
        else: current = candidate
    if current: output.append(current)
    return output

def image(data):
    if not data or not data.startswith('data:image/'): return None
    try: return ImageReader(io.BytesIO(base64.b64decode(data.split(',', 1)[1])))
    except Exception: return None

def begin_page(background=cream):
    # Use a fixed-width coordinate system while respecting the actual page ratio.
    book.setFillColor(background)
    book.rect(0, 0, page_width, page_height, fill=1, stroke=0)
    scale = page_width / 576
    book.scale(scale, scale)
    return page_height / scale

def cover(page, heading, copy='', art=''):
    height = begin_page()
    pic = image(art)
    if pic:
        book.drawImage(pic, 36, 170, 504, height - 220, preserveAspectRatio=True, anchor='c', mask='auto')
    book.setFillColor(navy); book.setFont(bold_font_name, 8); book.drawString(36, height - 34, clean(page))
    if not pic:
        # Story pages use centered, generous type so the parent proof remains
        # easy to read and never looks like an unfinished blank page.
        heading_lines = lines(heading, bold_font_name, 23, 470)[:2]
        copy_lines = lines(copy, text_font_name, 16, 470)
        if len(copy_lines) < 5: copy_lines += [''] * (5 - len(copy_lines))
        block_height = len(heading_lines) * 29 + 18 + len(copy_lines) * 23
        y = (height + block_height) / 2
        book.setFont(bold_font_name, 23)
        for line in heading_lines: book.drawString(53, y, line); y -= 29
        y -= 18; book.setFont(text_font_name, 16)
        for line in copy_lines: book.drawString(53, y, line); y -= 23
    else:
        heading_lines = lines(heading, bold_font_name, 25, 500)[:2]
        y = 108 + (len(heading_lines) - 1) * 29
        book.setFont(bold_font_name, 25)
        for line in heading_lines: book.drawString(36, y, line); y -= 29
        book.setFont(text_font_name, 12)
        for line in lines(copy, text_font_name, 12, 500)[:3]: book.drawString(36, y - 10, line); y -= 16
    label = 'ADMIN REVIEW COPY - NOT PRINT READY' if payload.get('adminExport') else 'LOW-RES PARENT PROOF - NOT FOR PRINT'
    book.setFillColor(coral); book.setFont(bold_font_name, 8); book.drawRightString(540, 28, label)
    book.showPage()

def art_page(art, coloring=False):
    # Artwork pages stay clean: the story appears only on the facing text page.
    begin_page(white if coloring else cream)
    pic = image(art)
    if pic:
        # A4: 190 x 287 mm centered, leaving 10 mm side and 5 mm top/bottom margins.
        # The source fits inside the area without cropping or stretching.
        scale = page_width / 576
        x = (page_width - 190 * mm) / (2 * scale)
        y = (page_height - 287 * mm) / (2 * scale)
        book.drawImage(pic, x, y, 190 * mm / scale, 287 * mm / scale,
                       preserveAspectRatio=True, anchor='c', mask='auto')
    book.showPage()

title = payload.get('title', 'A PrinTale adventure')
hero = payload.get('hero', 'Your hero')
story = payload.get('story', '')
scenes = payload.get('scenes') or []
sentences = [s.strip() for s in story.replace('\n', ' ').split('.') if s.strip()] or [story]
chunks = ['. '.join(sentences[max(0, i*len(sentences)//5):max(1, (i+1)*len(sentences)//5)]) + '.' for i in range(5)]
cover('01 · COVER', title, 'Starring ' + hero, scenes[0] if scenes else '')
# Page 2 opens the first spread. The following four spreads always put the
# picture on the left/even-odd facing page and the continuation on the right.
cover('02 · CHAPTER ONE', title, chunks[0], '')
for n in range(4):
    art_page(scenes[n + 1] if len(scenes) > n + 1 else '')
    cover(f'{n * 2 + 4:02d} · THE ADVENTURE', title, chunks[n + 1], '')
coloring_pages = payload.get('coloring') or []
if not isinstance(coloring_pages, list) or len(coloring_pages) != 9:
    raise ValueError('A complete book requires nine coloring pages.')
for coloring in coloring_pages:
    art_page(coloring, coloring=True)
cover('20 · BACK COVER', 'The end - and the next adventure', 'A PrinTale keepsake for ' + hero, scenes[5] if len(scenes)>5 else '')
book.save()
