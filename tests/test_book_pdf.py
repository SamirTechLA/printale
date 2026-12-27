import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent.parent


def image_data(color, size=(12, 12)):
    out = io.BytesIO()
    Image.new('RGB', size, color).save(out, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(out.getvalue()).decode()


class BookPdfTest(unittest.TestCase):
    def test_a4_twenty_pages_coloring_before_back_cover(self):
        # A distinct image on each coloring page ensures the PDF uses all nine.
        with tempfile.TemporaryDirectory(dir=os.getcwd(), ignore_cleanup_errors=True) as folder:
            path = Path(folder) / 'book.pdf'
            payload = {'output': str(path), 'title': 'A test story', 'hero': 'Alex',
                       'story': 'First. Second. Third. Fourth. Fifth.',
                       'scenes': [image_data((0, i, 0)) for i in range(6)],
                       'coloring': [image_data((i * 20, 0, 0)) for i in range(9)]}
            subprocess.run([sys.executable, str(ROOT / 'print_proof.py')], input=json.dumps(payload),
                           text=True, capture_output=True, check=True)
            pdf = PdfReader(str(path))
            self.assertEqual(len(pdf.pages), 20)
            self.assertTrue(all(abs(float(p.mediabox.width) - 595.276) < .1 and
                                abs(float(p.mediabox.height) - 841.890) < .1 for p in pdf.pages))
            coloring_images = [list(pdf.pages[i].images)[0].data for i in range(10, 19)]
            self.assertEqual(len(set(coloring_images)), 9)
            self.assertIn('BACK COVER', pdf.pages[19].extract_text())

    def test_portrait_images_fit_centered_190_by_287_mm_area(self):
        with tempfile.TemporaryDirectory(dir=os.getcwd(), ignore_cleanup_errors=True) as folder:
            path = Path(folder) / 'book.pdf'
            art = image_data((0, 0, 0), (190, 287))
            payload = {'output': str(path), 'title': 'Test', 'hero': 'Alex',
                       'story': 'First. Second. Third. Fourth. Fifth.',
                       'scenes': [art] * 6, 'coloring': [art] * 9}
            subprocess.run([sys.executable, str(ROOT / 'print_proof.py')], input=json.dumps(payload),
                           text=True, capture_output=True, check=True)
            pdf = PdfReader(str(path))
            for page_index in [2, 4, 6, 8, *range(10, 19)]:
                matrices = [list(map(float, args)) for args, op in pdf.pages[page_index].get_contents().operations if op == b'cm']
                scale = matrices[-2][0]
                matrix = matrices[-1]
                self.assertAlmostEqual(matrix[0] * scale, 190 * 72 / 25.4, delta=0.1)
                self.assertAlmostEqual(matrix[3] * scale, 287 * 72 / 25.4, delta=0.1)
                self.assertAlmostEqual(matrix[4] * scale, 10 * 72 / 25.4, delta=0.1)
                self.assertAlmostEqual(matrix[5] * scale, 5 * 72 / 25.4, delta=0.1)


if __name__ == '__main__':
    unittest.main()
