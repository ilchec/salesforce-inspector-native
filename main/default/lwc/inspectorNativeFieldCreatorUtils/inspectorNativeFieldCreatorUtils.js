/**
 * Pure functions behind the Field Creator tab's dry run.
 */

/** Columns of the field creation dry run table (inspectorNativeChangeReview, issuesAfter 2). */
export const FIELD_CREATION_DRY_RUN_COLUMNS = [
  { key: 'label', label: 'Field' },
  { key: 'apiName', label: 'API name' },
  { key: 'type', label: 'Type' },
  { key: 'required', label: 'Required' },
  { key: 'read', label: 'Read access' },
  { key: 'edit', label: 'Edit access' }
];

/**
 * One dry run row per field to create, with the permission sets that would get Read and Edit.
 * Needs attention: an API name that already exists on the object or twice in the list (that field
 * isn't created), no field access for any permission set, and permission sets whose object access
 * makes the grant useless (no Read, or no Edit for an Edit grant).
 * @param {object} args
 * @param {string} args.objectLabel
 * @param {Array} args.fields - [{ key, label, apiName (without __c), typeLabel, isRequired, permissionGrants }].
 * @param {Array<string>} args.existingApiNames - Field API names already on the object.
 * @param {Array} args.objectAccess - [{ permissionSetId, label, readAccess, editAccess }].
 */
export function buildFieldCreationDryRun({ objectLabel, fields, existingApiNames, objectAccess }) {
  const existing = new Set((existingApiNames ?? []).map((name) => name.toLowerCase()));
  const accessById = new Map((objectAccess ?? []).map((access) => [access.permissionSetId, access]));
  const countByApiName = new Map();
  (fields ?? []).forEach((field) => {
    const name = `${field.apiName}__c`.toLowerCase();
    countByApiName.set(name, (countByApiName.get(name) ?? 0) + 1);
  });

  const rows = (fields ?? []).map((field) => {
    const fullApiName = `${field.apiName}__c`;
    const issues = [];
    let apiNameProblem = false;
    if (existing.has(fullApiName.toLowerCase())) {
      issues.push(`${objectLabel} already has a field named ${fullApiName}, so this one won't be created.`);
      apiNameProblem = true;
    } else if (countByApiName.get(fullApiName.toLowerCase()) > 1) {
      issues.push(`${fullApiName} is in the list more than once; only the first one can be created.`);
      apiNameProblem = true;
    }

    const grants = (field.permissionGrants ?? []).filter((grant) => grant.readAccess || grant.editAccess);
    const labelOf = (grant) => accessById.get(grant.permissionSetId)?.label ?? grant.permissionSetId;
    const readers = grants.map(labelOf);
    const editors = grants.filter((grant) => grant.editAccess).map(labelOf);
    let readProblem = false;
    let editProblem = false;
    if (!grants.length) {
      issues.push('No permission set gets access, so only users whose profile grants it (usually admins) will see the field.');
      readProblem = true;
    }
    const noObjectRead = grants.filter((grant) => accessById.has(grant.permissionSetId) && !accessById.get(grant.permissionSetId).readAccess);
    if (noObjectRead.length) {
      issues.push(`${noObjectRead.map(labelOf).join(', ')}: no Read on ${objectLabel}, so their users still can't see the field.`);
      readProblem = true;
    }
    const noObjectEdit = grants.filter(
      (grant) => grant.editAccess && accessById.has(grant.permissionSetId) && accessById.get(grant.permissionSetId).readAccess && !accessById.get(grant.permissionSetId).editAccess
    );
    if (noObjectEdit.length) {
      issues.push(`${noObjectEdit.map(labelOf).join(', ')}: no Edit on ${objectLabel}, so their users can't edit the field.`);
      editProblem = true;
    }

    return {
      key: String(field.key),
      issues,
      cells: [
        { key: 'label', value: field.label },
        { key: 'apiName', newValue: fullApiName, problem: apiNameProblem },
        { key: 'type', value: field.typeLabel },
        { key: 'required', value: field.isRequired ? 'Yes' : 'No' },
        { key: 'read', newValue: readers.length ? readers.join(', ') : 'Admins only', problem: readProblem },
        { key: 'edit', newValue: editors.length ? editors.join(', ') : '—', problem: editProblem }
      ]
    };
  });
  return { rows, summary: { fields: rows.length, blocked: rows.filter((row) => row.cells[1].problem).length } };
}
