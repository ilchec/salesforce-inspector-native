/**
 * Pure functions behind the Translation Finder tab: grouping results by type and building each
 * result's link.
 */

/**
 * Groups results into one section per itemType, sorted by type, each sorted by matchedText.
 */
export function groupResultsByType(results) {
  const byType = new Map();
  (results || []).forEach((result) => {
    const type = result.itemType || 'Unknown';
    if (!byType.has(type)) {
      byType.set(type, []);
    }
    byType.get(type).push(result);
  });
  return [...byType.entries()]
    .map(([itemType, items]) => ({
      itemType,
      items: [...items].sort((a, b) => a.matchedText.localeCompare(b.matchedText)),
      count: items.length
    }))
    .sort((a, b) => a.itemType.localeCompare(b.itemType));
}

// Translation Workbench's own "Translate" working screen (the Setup Component/object/field picker
// where a Field/Picklist Value translation actually gets entered) - not a per-item deep link (that
// picker doesn't take URL params to preselect anything), but lands directly on the right screen.
const TRANSLATION_WORKBENCH_URL = '/lightning/setup/LabelWorkbenchTranslate/home';

/**
 * A custom label links to its record page (/{id}), where translations are added as overrides.
 * An object links to its Object Manager page. Fields and picklist values link to Translation
 * Workbench (TRANSLATION_WORKBENCH_URL), where their translations are entered.
 */
export function buildResultSetupUrl(result) {
  if (!result) {
    return undefined;
  }
  if (result.itemType === 'Custom Label') {
    return result.labelId ? `/${result.labelId}` : undefined;
  }
  if (result.itemType === 'Object') {
    return result.objectApiName ? `/lightning/setup/ObjectManager/${result.objectApiName}/Details/view` : undefined;
  }
  if (result.itemType === 'Field' || result.itemType === 'Picklist Value') {
    return TRANSLATION_WORKBENCH_URL;
  }
  return undefined;
}
