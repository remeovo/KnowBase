const normalize = (value) =>
  value
    .normalize('NFC')
    .replace(/[！-～]/gu, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0),
    )
    .replace(/\u2212/gu, '-')
    .trim()
    .replace(/\s+/gu, ' ');

function labeledLines(lines) {
  const byLabel = new Map();
  for (const [index, raw] of lines.entries()) {
    const field = /^\s*(?<label>[^:：]{1,80})[:：]\s*(?<value>.+?)\s*$/u.exec(
      raw,
    );
    if (!field || !/\p{L}/u.test(field.groups.label)) continue;
    const label = normalize(field.groups.label).toLowerCase();
    const matches = byLabel.get(label) ?? [];
    matches.push({
      line: index + 1,
      raw,
      value: normalize(field.groups.value),
    });
    byLabel.set(label, matches);
  }
  return byLabel;
}

// Repeated labels can refer to different rows. Keep only one-to-one field matches.
function compareOcrFields(primary, secondaryLines) {
  const left = labeledLines(primary.split(/\r?\n/u));
  const right = labeledLines(secondaryLines);
  const aligned = [];
  for (const [label, primaryFields] of left) {
    const secondaryFields = right.get(label);
    if (primaryFields.length !== 1 || secondaryFields?.length !== 1) continue;
    const [ocr] = primaryFields;
    const [independent] = secondaryFields;
    aligned.push({
      label,
      ocr,
      independent,
      agrees: ocr.value === independent.value,
    });
  }
  return aligned;
}

function prioritizeDisagreement(pages, sampled) {
  const eligible = pages.filter(({ fields }) =>
    fields.some(({ agrees }) => !agrees),
  );
  // With one ordinary call, prefer the page where more aligned readings disagree.
  eligible.sort(
    (a, b) =>
      b.fields.filter(({ agrees }) => !agrees).length -
        a.fields.filter(({ agrees }) => !agrees).length || a.page - b.page,
  );
  return eligible[0] ?? sampled;
}

module.exports = { compareOcrFields, prioritizeDisagreement };
