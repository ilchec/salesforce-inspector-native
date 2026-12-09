/**
 * Options whose label, value or description contain every word of the search text, at most
 * `limit`. Options whose label starts with the text come first; otherwise the original order is
 * kept.
 * @returns {{ matches: object[], total: number }}
 */
export function filterOptions(options, searchText, limit) {
  const text = (searchText || '').trim().toLowerCase();
  if (!text) return { matches: options.slice(0, limit), total: options.length };
  const words = text.split(/\s+/);
  const starts = [];
  const rest = [];
  options.forEach((option) => {
    const label = String(option.label ?? '').toLowerCase();
    const haystack = `${label} ${String(option.value ?? '').toLowerCase()} ${String(option.description ?? '').toLowerCase()}`;
    if (!words.every((word) => haystack.includes(word))) return;
    (label.startsWith(text) ? starts : rest).push(option);
  });
  const all = starts.concat(rest);
  return { matches: all.slice(0, limit), total: all.length };
}
