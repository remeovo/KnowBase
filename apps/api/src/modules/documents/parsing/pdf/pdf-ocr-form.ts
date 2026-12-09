import { TABLE_LIMITS } from '../../../ingestion/tables/table.types';

const openingLabel = /^ {1,12}(\d{1,2}|[a-z]) {1,5}(?=\p{Lu})/u;
const fieldLabel = /(?<! ) {8,}(\d{1,2}[a-z]?)(?: +(\$))? *$/u;
const numeric = /^\d+$/u;

interface Step {
  label?: string;
  field?: string;
  currency?: string;
  lines: string[];
}

function recoverLabel(step: Step, previous?: Step, next?: Step) {
  const field = /^(\d+)([b-y])$/u.exec(step.field ?? '');
  if (!field) return;
  const [, number, letter] = field;
  const adjacent = (shift: number) =>
    number + String.fromCharCode(letter.charCodeAt(0) + shift);
  // The surrounding labels and an explicit cross-reference corroborate the field.
  if (
    previous?.label === adjacent(-1) &&
    previous.field === previous.label &&
    next?.label === adjacent(1) &&
    next.field === next.label &&
    new RegExp('\\b(?:line|step) +' + field[0] + '\\b', 'iu').test(
      step.lines.join(' '),
    )
  )
    return field[0];
}

/** Recognize numbered instructions with duplicate labels beside blank fields. */
export function pdfOcrForm(content: string): string | undefined {
  if (content.length > TABLE_LIMITS.maxCharacters) return;
  const fenced = /^```\r?\n([^`]+)\r?\n```$/u.exec(content);
  if (!fenced) return;
  const steps: Step[] = [];
  const intro: string[] = [];
  let current: Step | undefined;
  let group = '';
  for (const line of fenced[1].split(/\r?\n/u)) {
    const marker = openingLabel.exec(line);
    const left = marker?.[1];
    if (left && numeric.test(left)) {
      if (left !== String(Number(group) + 1)) return;
      group = left;
    }
    const right = fieldLabel.exec(line);
    const body = line.slice(marker?.[0].length ?? 0, right?.index).trim();
    if (!/^["“(]?[\p{L}\p{N}]/u.test(body) || /[|<>]/u.test(body)) return;
    if (!group) {
      if (left || right) return;
      intro.push(body);
      continue;
    }
    if (left || !current) {
      const label = left && (numeric.test(left) ? group : group + left);
      current = { label, lines: [] };
      steps.push(current);
    }
    current.lines.push(body);
    if (right) {
      current.field = right[1];
      current.currency = right[2];
      current = undefined;
    }
  }

  const repeated = steps.filter(
    ({ label, field }) => label && label === field,
  );
  if (repeated.length < 3 || !repeated.some(({ currency }) => currency))
    return;
  if (steps.filter(({ label }) => !label).length > 1) return;

  for (const [index, step] of steps.entries()) {
    if (step.label) {
      if (step.field === step.label) continue;
      if (step.field || !numeric.test(step.label)) return;
      if (steps[index + 1]?.label !== step.label + 'a') return;
    } else {
      step.label = recoverLabel(step, steps[index - 1], steps[index + 1]);
      if (!step.label) return;
    }
  }
  if (new Set(steps.map(({ label }) => label)).size !== steps.length)
    return;

  return [
    ...(intro.length ? [intro.join(' ')] : []),
    ...steps.map(
      ({ label, lines, currency }) =>
        '**' + label + '.** ' + lines.join(' ') + (currency ? ' \\$' : ''),
    ),
  ].join('\n\n');
}
