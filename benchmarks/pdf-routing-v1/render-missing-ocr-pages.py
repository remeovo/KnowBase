"""Render OCR pages without region crops from the exact originals used in a replay."""

import argparse
from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import shutil

from pypdfium2 import PdfDocument

MAX_EDGE = 1800
MAX_IMAGE_BYTES = 4 * 1024 * 1024


def missing_pages(plan):
    for document in plan['documents']:
        if document.get('variant'):
            continue
        covered = {region['page'] for region in document['regions']}
        missing = sorted(set(document['ocrPages']) - covered)
        if missing:
            yield document, missing


def render_page(pdf, number):
    with closing(pdf[number - 1]) as page:
        scale = (MAX_EDGE - 1) / max(page.get_size())
        with closing(page.render(scale=scale)) as bitmap:
            with bitmap.to_pil() as image, BytesIO() as output:
                image.save(output, format='PNG')
                return image.size, output.getvalue()


def render_missing(plan, originals, destination):
    originals_by_name = {path.name: path for path in originals}
    if len(originals_by_name) != len(originals):
        raise ValueError('Pass exactly one original per filename')
    destination.mkdir(mode=0o700)
    results = []
    try:
        for document, missing in missing_pages(plan):
            name = document['id']
            original = originals_by_name.get(name)
            if original is None:
                raise ValueError(f'Missing original for {name}')
            data = original.read_bytes()
            digest = sha256(data).hexdigest()
            if digest != document['originalSha256']:
                raise ValueError(f'Original PDF does not match the replay for {name}')
            with PdfDocument(data) as pdf:
                if len(pdf) != document['pages'] or missing[0] < 1 or missing[-1] > len(pdf):
                    raise ValueError(f'Invalid page mapping for {name}')
                for number in missing:
                    (width, height), png = render_page(pdf, number)
                    result = {
                        'document': name,
                        'originalSha256': digest,
                        'page': number,
                        'width': width,
                        'height': height,
                        'bytes': len(png),
                    }
                    if len(png) > MAX_IMAGE_BYTES:
                        result['status'] = 'exceeds-image-limit'
                    else:
                        directory = destination / original.name
                        directory.mkdir(exist_ok=True)
                        image = directory / f'page-{number}.png'
                        image.write_bytes(png)
                        result.update(
                            status='rendered',
                            image=image.relative_to(destination).as_posix(),
                            imageSha256=sha256(png).hexdigest(),
                        )
                    results.append(result)
        (destination / 'report.json').write_text(json.dumps(results, indent=2) + '\n')
    except BaseException:
        shutil.rmtree(destination)
        raise
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('originals', type=Path, nargs='+')
    args = parser.parse_args()
    render_missing(json.loads(args.plan.read_text()), args.originals, args.destination)
