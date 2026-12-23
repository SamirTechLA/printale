import importlib.util
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('coloring_lineart', ROOT / 'coloring_lineart.py')
lineart = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lineart)


class ColoringLineartTest(unittest.TestCase):
    def test_removes_gray_background_and_retains_outline(self):
        image = Image.new('RGB', (160, 160), (215, 215, 215))
        draw = ImageDraw.Draw(image)
        draw.rectangle((30, 30, 130, 130), fill=(155, 155, 155), outline='black', width=3)
        result = lineart.make_lineart(image).convert('L')
        self.assertEqual(set(result.getdata()), {0, 255})
        self.assertEqual(result.getpixel((10, 10)), 255)
        self.assertEqual(result.getpixel((80, 80)), 255)
        self.assertEqual(result.getpixel((30, 80)), 0)

    def test_transparent_background_becomes_white(self):
        image = Image.new('RGBA', (80, 80), (0, 0, 0, 0))
        ImageDraw.Draw(image).line((10, 40, 70, 40), fill=(0, 0, 0, 255), width=2)
        result = lineart.make_lineart(image).convert('L')
        self.assertEqual(result.getpixel((5, 5)), 255)
        self.assertEqual(result.getpixel((40, 40)), 0)


if __name__ == '__main__':
    unittest.main()
