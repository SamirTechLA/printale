"""Convert generated coloring art to black outlines on white, without dithering."""
import io
import sys

from PIL import Image, ImageChops, ImageFilter, ImageOps

Image.MAX_IMAGE_PIXELS = 16_000_000


def make_lineart(image):
    rgba = image.convert('RGBA')
    paper = Image.new('RGBA', rgba.size, 'white')
    paper.alpha_composite(rgba)
    gray = ImageOps.grayscale(paper.convert('RGB'))
    # Keep locally dark strokes, not broad gray shading or solid dark regions.
    local_light = gray.filter(ImageFilter.BoxBlur(5))
    contrast = ImageChops.subtract(local_light, gray).point(lambda value: 255 if value >= 18 else 0)
    darkness = gray.point(lambda value: 255 if value < 200 else 0)
    strokes = ImageChops.multiply(contrast, darkness)
    return ImageOps.invert(strokes).convert('1', dither=Image.Dither.NONE)


def main():
    data = sys.stdin.buffer.read(8 * 1024 * 1024 + 1)
    if len(data) > 8 * 1024 * 1024:
        raise ValueError('Coloring image is too large.')
    with Image.open(io.BytesIO(data)) as original:
        result = make_lineart(original)
        result.save(sys.stdout.buffer, format='PNG', optimize=True)


if __name__ == '__main__':
    main()
