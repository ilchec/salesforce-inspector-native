/**
 * Pure functions behind the Relationship Map tab: the parent list (reference fields) and child list
 * (childRelationships) from a getObjectInfo response.
 */

const REFERENCE_DATA_TYPE = 'Reference';

/**
 * One row per (reference field, target object) pair, so a polymorphic field (OwnerId: User or
 * Group) gives one row per target.
 */
export function buildParentRelationships(objectInfo) {
  const fields = objectInfo?.fields || {};
  const rows = [];
  Object.keys(fields).forEach((apiName) => {
    const fieldInfo = fields[apiName];
    if (fieldInfo.dataType !== REFERENCE_DATA_TYPE) {
      return;
    }
    (fieldInfo.referenceToInfos || []).forEach((target) => {
      if (!target?.apiName) {
        return;
      }
      rows.push({
        key: `${apiName}->${target.apiName}`,
        fieldApiName: apiName,
        fieldLabel: fieldInfo.label || apiName,
        targetApiName: target.apiName
      });
    });
  });
  return rows.sort((a, b) => a.fieldLabel.localeCompare(b.fieldLabel));
}

/**
 * One row per child relationship. A blank relationshipName shows as "(unnamed)".
 */
export function buildChildRelationships(objectInfo) {
  const relationships = objectInfo?.childRelationships || [];
  return relationships
    .filter((rel) => rel.childObjectApiName)
    .map((rel) => ({
      key: `${rel.childObjectApiName}-${rel.relationshipName || rel.fieldName}`,
      childObjectApiName: rel.childObjectApiName,
      fieldApiName: rel.fieldName,
      relationshipName: rel.relationshipName || '(unnamed)'
    }))
    .sort((a, b) => a.childObjectApiName.localeCompare(b.childObjectApiName));
}

/**
 * The first maxCount rows, and how many were left out (for a "+N more" note).
 */
export function limitRows(rows, maxCount) {
  return {
    visible: rows.slice(0, maxCount),
    hiddenCount: Math.max(0, rows.length - maxCount)
  };
}
