import type { SourceReference } from '../rag/source-reference';

export interface TravelPolicyEvidence {
  documentId: string;
  reference: SourceReference;
  title: string;
  quote: string;
  startsOn: string;
  endsBefore: string | null;
}

export type TravelPolicyResult =
  | {
      status: 'clarification';
      fields: ('date' | 'city' | 'traveler' | 'approval')[];
    }
  | { status: 'insufficient' }
  | {
      status: 'answered' | 'conflict';
      options: { amountFen: number; evidence: TravelPolicyEvidence[] }[];
    };

export function normalizePolicyScope(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function isPolicyDate(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000'))
    return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
  );
}

export function resolveTravelPolicy(
  candidates: (TravelPolicyEvidence & {
    amountFen: number;
    approvedAmountFen: number | null;
  })[],
  approval: boolean | undefined,
): TravelPolicyResult {
  if (candidates.length === 0) return { status: 'insufficient' };
  if (
    approval === undefined &&
    candidates.some(
      (row) =>
        row.approvedAmountFen !== null &&
        row.approvedAmountFen !== row.amountFen,
    )
  ) {
    return { status: 'clarification', fields: ['approval'] };
  }

  const options = new Map<number, TravelPolicyEvidence[]>();
  for (const { amountFen, approvedAmountFen, ...evidence } of candidates) {
    const amount = (approval === true ? approvedAmountFen : null) ?? amountFen;
    const group = options.get(amount) ?? [];
    group.push(evidence);
    options.set(amount, group);
  }
  return {
    status: options.size === 1 ? 'answered' : 'conflict',
    options: [...options]
      .sort(([a], [b]) => a - b)
      .map(([amountFen, evidence]) => ({ amountFen, evidence })),
  };
}
