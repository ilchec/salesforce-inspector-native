/**
 * Pure functions behind the Translation Finder tab: grouping results by type and building each
 * result's link.
 */

const compareText = (a, b) => (a || '').localeCompare(b || '');

// Object, then field, then text: every match on one field sits together.
function compareResults(a, b) {
  return compareText(a.objectLabel, b.objectLabel) || compareText(a.fieldLabel, b.fieldLabel) || compareText(a.matchedText, b.matchedText);
}

/**
 * Where a result lives, for display: "Account › Clean Status" with "Account.CleanStatus" under it,
 * and a picklist value's API name when it differs from the label ("Active" could be stored as "A").
 */
export function describeLocation(result) {
  const where = [result.objectLabel, result.fieldLabel].filter(Boolean).join(' › ');
  const whereApiName = [result.objectApiName, result.fieldApiName].filter(Boolean).join('.');
  const valueApiName = result.valueApiName && result.valueApiName !== result.matchedText ? result.valueApiName : undefined;
  return { where, whereApiName, valueApiName };
}

/**
 * Groups results into one section per itemType, sorted by type, each sorted by object, field and
 * matchedText.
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
      items: [...items].sort(compareResults),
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
