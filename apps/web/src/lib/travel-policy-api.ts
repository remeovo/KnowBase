import { request, type SourceReference, type WikiCitation } from '@/lib/api';

export type TravelFields = 'date' | 'city' | 'traveler' | 'approval';
export type TravelQuery = {
  date: string;
  city: string;
  traveler: string;
  approval?: boolean;
};
export type TravelEvidence = WikiCitation & {
  title: string;
  quote: string;
  startsOn: string;
  endsBefore: string | null;
};
export type TravelResult =
  | { status: 'clarification'; fields: TravelFields[] }
  | { status: 'insufficient' }
  | {
      status: 'answered' | 'conflict';
      options: { amountFen: number; evidence: TravelEvidence[] }[];
    };
export type TravelPolicyInput = SourceReference & {
  documentId: string;
  quote: string;
  city: string;
  traveler: string;
  startsOn: string;
  endsBefore: string | null;
  amountFen: number;
  approvedAmountFen: number | null;
  revision?: number;
};
export type TravelPolicy = TravelPolicyInput & {
  id: string;
  revision: number;
  title: string;
  current: boolean;
  enabled: boolean;
};

const endpoint = '/travel-policies';
const write = <Result>(path: string, method: string, input: unknown) =>
  request<Result>(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

export const travelPolicyApi = {
  lookup: (input: TravelQuery) =>
    write<TravelResult>(`${endpoint}/lookup`, 'POST', input),
  list: (after?: string, signal?: AbortSignal) =>
    request<{ items: TravelPolicy[]; next: string | null }>(
      `${endpoint}${after ? `?after=${encodeURIComponent(after)}` : ''}`,
      { signal },
    ),
  approve: (input: TravelPolicyInput, id?: string) =>
    write<{ id: string; revision: number }>(
      id ? `${endpoint}/${id}` : endpoint,
      id ? 'PUT' : 'POST',
      input,
    ),
  withdraw: (id: string, revision: number) =>
    write<{ id: string; revision: number }>(
      `${endpoint}/${id}/withdraw`,
      'POST',
      { revision },
    ),
};

export const formatTravelAmount = (fen: number) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(
    fen / 100,
  );
