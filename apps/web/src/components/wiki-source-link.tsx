import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { DocumentSourceDetail } from '@/components/document-source-detail';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { WikiCitation } from '@/lib/api';
import { sourceHref } from '@/lib/source-href';

export function WikiSourceLink({
  documentId,
  reference,
  children,
  className,
}: WikiCitation & { children: ReactNode; className: string }) {
  const trigger = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  const href = sourceHref(documentId, undefined, reference);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Link
        ref={trigger}
        to={href}
        aria-haspopup="dialog"
        className={className}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </Link>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-3xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <DialogTitle className="mb-4 pr-6">查看原文</DialogTitle>
        <DocumentSourceDetail
          key={href}
          id={documentId}
          search={href.slice(href.indexOf('?'))}
          embedded
        />
      </DialogContent>
    </Dialog>
  );
}
