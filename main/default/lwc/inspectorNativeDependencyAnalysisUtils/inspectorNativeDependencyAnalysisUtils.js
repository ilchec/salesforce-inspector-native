/**
 * Pure functions behind the Impact Analysis tab. Only custom fields (FieldInfo.custom) are offered,
 * since the server resolves only custom fields and objects.
 */

/** Every custom field on the object, sorted by label - any data type, not just picklists. */
export function filterCustomFields(objectInfo) {
  const fields = objectInfo?.fields || {};
  return Object.keys(fields)
    .filter((apiName) => fields[apiName].custom)
    .map((apiName) => ({ apiName, label: fields[apiName].label || apiName }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Groups { componentName, componentType } references into one section per type, sorted by type,
 * each sorted by name.
 */
export function groupReferencesByType(references) {
  const byType = new Map();
  (references || []).forEach((reference) => {
    const type = reference.componentType || 'Unknown';
    if (!byType.has(type)) {
      byType.set(type, []);
    }
    byType.get(type).push(reference.componentName);
  });
  return [...byType.entries()]
    .map(([componentType, componentNames]) => ({
      componentType,
      componentNames: [...componentNames].sort((a, b) => a.localeCompare(b)),
      count: componentNames.length
    }))
    .sort((a, b) => a.componentType.localeCompare(b.componentType));
}
