/**
 * Pure functions behind the Schema Explorer tab: a flat, searchable field list from a getObjectInfo
 * response.
 */

/**
 * One row per field, sorted by label. Picklist values aren't included.
 */
export function buildFieldRows(objectInfo) {
  const fields = objectInfo?.fields || {};
  return Object.keys(fields)
    .map((apiName) => {
      const fieldInfo = fields[apiName];
      return {
        apiName,
        label: fieldInfo.label || apiName,
        dataType: fieldInfo.dataType,
        required: Boolean(fieldInfo.required),
        unique: Boolean(fieldInfo.unique),
        externalId: Boolean(fieldInfo.externalId),
        createable: Boolean(fieldInfo.createable),
        updateable: Boolean(fieldInfo.updateable),
        custom: Boolean(fieldInfo.custom),
        referenceTo: (fieldInfo.referenceToInfos || []).map((info) => info.apiName).join(', ')
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Case-insensitive substring match against a field's label or API name. Blank/whitespace-only
 * search text returns every row unfiltered.
 */
export function filterFieldRows(rows, searchTerm) {
  const term = (searchTerm || '').trim().toLowerCase();
  if (!term) {
    return rows;
  }
  return rows.filter((row) => row.apiName.toLowerCase().includes(term) || row.label.toLowerCase().includes(term));
}

/**
 * The Object Manager field detail URL, built from the object and field API names.
 */
export function buildFieldSetupUrl(objectApiName, fieldApiName) {
  return `/lightning/setup/ObjectManager/${objectApiName}/FieldsAndRelationships/${fieldApiName}/view`;
}
