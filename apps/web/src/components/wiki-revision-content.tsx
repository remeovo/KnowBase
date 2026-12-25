import { Link } from 'react-router-dom';
import type { WikiRevision } from '@/lib/api';
import { sourceHref } from '@/lib/source-href';

export function WikiRevisionContent({
  revision,
  showInputs = true,
}: {
  revision: WikiRevision;
  showInputs?: boolean;
}) {
  return (
    <div className="divide-y divide-border rounded-xl border border-border bg-card">
      {revision.sections.map(({ heading, text, citations }, index) => (
        <section key={index} className="space-y-3 p-5 sm:p-6">
          <h3 className="font-semibold">{heading}</h3>
          <p className="whitespace-pre-wrap break-words text-sm leading-7">
            {text}
          </p>
          <div className="flex flex-wrap gap-3">
            {citations.map(({ documentId, reference }, cite) => (
              <Link
                key={cite}
                to={sourceHref(documentId, undefined, reference)}
                target="_blank"
                rel="noopener"
                className="rounded border border-border px-2 py-1 text-xs text-primary hover:underline"
              >
                查看原文 {cite + 1}
              </Link>
            ))}
          </div>
        </section>
      ))}
      {showInputs && revision.inputSources.length > 0 && (
        <div className="flex flex-wrap gap-3 p-5 text-xs">
          <span>模型使用的全部原文：</span>
          {revision.inputSources.map(({ documentId, reference }, index) => (
            <Link
              key={index}
              to={sourceHref(documentId, undefined, reference)}
              target="_blank"
              rel="noopener"
              className="text-primary underline"
            >
              来源 {index + 1}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
