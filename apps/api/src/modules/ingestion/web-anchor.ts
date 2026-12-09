export function isWebAnchor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[\p{L}\p{M}\p{N}_.:-]{1,128}$/u.test(value)
  );
}
