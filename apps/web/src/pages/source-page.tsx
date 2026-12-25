import { useLocation, useParams } from 'react-router-dom';
import { DocumentSourceDetail } from '@/components/document-source-detail';

export function SourcePage() {
  const { id } = useParams<{ id: string }>();
  const { key, search } = useLocation();
  return id ? <DocumentSourceDetail key={key} id={id} search={search} /> : null;
}
