from hashlib import sha256
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

MODULE = runpy.run_path(Path(__file__).with_name('render-missing-ocr-pages.py'))
render_missing = MODULE['render_missing']


class MissingOcrPageTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.original = Path(directory.name) / 'test.pdf'
        self.destination = self.original.with_name('rendered')
        with Image.new('RGB', (80, 100), 'red') as first:
            with Image.new('RGB', (80, 100), 'blue') as second:
                first.save(self.original, save_all=True, append_images=[second])
        self.document = {
            'id': self.original.name,
            'pages': 2,
            'ocrPages': [1, 2],
            'regions': [{'page': 1}],
            'originalSha256': sha256(self.original.read_bytes()).hexdigest(),
        }

    def run_replay(self):
        variant = {**self.document, 'variant': 'forced-ocr', 'regions': []}
        return render_missing({'documents': [self.document, variant]}, [self.original], self.destination)

    def test_renders_only_missing_ocr_page_from_the_matching_original(self):
        result, = self.run_replay()
        self.assertEqual((result['page'], result['status']), (2, 'rendered'))
        image_file = self.destination / result['image']
        self.assertEqual(result['imageSha256'], sha256(image_file.read_bytes()).hexdigest())
        with Image.open(image_file) as image:
            red, _, blue = image.convert('RGB').getpixel((50, 50))
        self.assertGreater(blue, red)

    def test_rejects_mismatched_original_or_page_mapping_and_cleans_output(self):
        for field, invalid in [('pages', 3), ('originalSha256', 'wrong'), ('ocrPages', [1, 3])]:
            with self.subTest(field=field), patch.dict(self.document, {field: invalid}):
                with self.assertRaises(ValueError):
                    self.run_replay()
                self.assertFalse(self.destination.exists())

    def test_reports_image_over_input_limit_without_saving_it(self):
        with patch.dict(render_missing.__globals__, {'MAX_IMAGE_BYTES': 1}):
            result, = self.run_replay()
        self.assertEqual(result['status'], 'exceeds-image-limit')
        self.assertEqual(list(self.destination.rglob('*.png')), [])

    def test_keeps_previous_output_on_repeat(self):
        self.destination.mkdir()
        prior = self.destination / 'report.json'
        prior.write_text('existing report')
        with self.assertRaises(FileExistsError):
            self.run_replay()
        self.assertEqual(prior.read_text(), 'existing report')
