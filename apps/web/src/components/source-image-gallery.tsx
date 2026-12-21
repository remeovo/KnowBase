import { DocumentResource } from './document-resource';
import type { SourceImage } from '@/lib/api';

export function SourceImageGallery({ images }: { images: SourceImage[] }) {
  if (!images.length) return null;
  return (
    <section
      aria-label="引用关联原图"
      className="my-3 grid gap-3 sm:grid-cols-2"
    >
      {images.map((image) => (
        <figure key={image.objectKey} className="min-w-0 rounded border p-3">
          <DocumentResource
            objectKey={image.objectKey}
            mimeType={image.mimeType}
            label="引用关联原图"
          />
          <figcaption className="mt-2 text-xs text-muted-foreground">
            原图
            {image.page
              ? ` · 第 ${image.page} 页`
              : image.slide
                ? ` · 第 ${image.slide} 张`
                : ''}
            {image.caption && (
              <p className="whitespace-pre-wrap">{image.caption}</p>
            )}
          </figcaption>
        </figure>
      ))}
    </section>
  );
}
