// Testing only: the caller has already read the current workspace and source permissions.
function resolveTravelStandard(rules, query, readableSources) {
  const { date, city, role, approval } = query;
  const missing = [!date && 'date', !city && 'city', !role && 'role'].filter(
    Boolean,
  );
  if (missing.length) return { status: 'clarification', missing };
  if (!isCalendarDate(date)) return { status: 'invalid-date' };

  const eligible = rules.filter(
    (rule) =>
      rule.approved !== false &&
      readableSources.has(rule.source) &&
      rule.from <= date &&
      (rule.until === null || date < rule.until) &&
      rule.cities.includes(city) &&
      rule.role === role,
  );
  if (
    approval === undefined &&
    eligible.some((rule) => rule.requiresApproval)
  ) {
    return { status: 'clarification', missing: ['approval'] };
  }
  const matched = eligible.filter(
    (rule) => !rule.requiresApproval || approval === true,
  );
  const superseded = new Set(matched.map((rule) => rule.supersedes));
  const active = matched.filter((rule) => !superseded.has(rule.id));
  if (!active.length) return { status: 'insufficient' };

  const evidence = [...new Set(active.map((rule) => rule.source))].sort();
  const amounts = [...new Set(active.map((rule) => rule.amount))].sort(
    (a, b) => a - b,
  );
  if (amounts.length > 1) return { status: 'conflict', evidence, amounts };
  return { status: 'answered', evidence, amount: amounts[0] };
}

function isCalendarDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date);
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === date
  );
}

module.exports = { resolveTravelStandard };
