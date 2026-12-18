import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { documentsApi, type AnswerCitation, type SourceImage } from '@/lib/api';
import { sourceHref } from '@/lib/source-href';
import { SourceImageGallery } from './source-image-gallery';

// Resolve cited sources under current permissions; never render image URLs from
// the model's answer or from uncited retrieval candidates.
export function AnswerSourceImages({
  citations,
}: {
  citations: AnswerCitation[];
}) {
  return (
    <>
      {citations
        .filter((c) => c.sourceReference && c.sourceType !== 'graph')
        .slice(0, 6)
        .map((c) => (
          <CitedImages
            key={`${c.sourceId}:${c.documentId}:${JSON.stringify(c.sourceReference)}`}
            citation={c}
          />
        ))}
    </>
  );
}
function CitedImages({ citation }: { citation: AnswerCitation }) {
  const [images, setImages] = useState<SourceImage[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const href = sourceHref(
    citation.documentId,
    citation.documentVersion,
    citation.sourceReference,
  );
  useEffect(() => {
    const controller = new AbortController();
    setImages([]);
    setUnavailable(false);
    void documentsApi
      .resolveSource(
        citation.documentId,
        href.slice(href.indexOf('?')),
        controller.signal,
      )
      .then(
        (result) => {
          if (!controller.signal.aborted) setImages(result.images ?? []);
        },
        () => {
          if (!controller.signal.aborted) setUnavailable(true);
        },
      );
    return () => controller.abort();
  }, [href, citation.documentId]);
  if (unavailable)
    return (
      <p className="text-xs text-muted-foreground">
        [{citation.sourceId}] 图片来源暂不可用，请重新打开引用核对。
      </p>
    );
  if (!images.length) return null;
  return (
    <div className="mt-3">
      <Link to={href} className="text-xs underline">
        [{citation.sourceId}] {citation.title} · 核对原图来源
      </Link>
      <SourceImageGallery images={images} />
    </div>
  );
}
