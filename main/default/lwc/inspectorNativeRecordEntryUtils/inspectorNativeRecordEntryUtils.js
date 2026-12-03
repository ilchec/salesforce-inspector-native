import { buildFieldModelFromFieldInfo, buildFieldModels, serializeGqlValue } from 'c/inspectorNativeSharedUtils';
import { gql } from 'lightning/graphql';

function buildSectionColumns(section, objectInfo, picklistData) {
  const columns = [];
  (section.layoutRows || []).forEach((row) => {
    (row.layoutItems || []).forEach((item) => {
      columns.push(...buildFieldModels(item, objectInfo, {}, picklistData, true));
    });
  });
  return columns;
}

/**
 * Builds the section-grouped column definitions for the entry grid from the create-mode layout.
 * Every row shares the same columns.
 */
export function buildColumnGroups(layout, objectInfo, picklistData) {
  const sections = layout?.sections ?? [];
  return sections
    .map((section, index) => {
      const columns = buildSectionColumns(section, objectInfo, picklistData);
      return { id: `group-${index}`, heading: section.heading, columnCount: columns.length, columns };
    })
    .filter((group) => group.columnCount > 0);
}

/**
 * The constituent field API names of each compound field (e.g. Salutation, FirstName, LastName
 * for Name), keyed by the compound field's API name.
 */
function groupByCompoundFieldName(fields) {
  const byCompound = new Map();
  Object.keys(fields).forEach((apiName) => {
    const compoundFieldName = fields[apiName]?.compoundFieldName;
    if (!compoundFieldName) return;
    if (!byCompound.has(compoundFieldName)) byCompound.set(compoundFieldName, []);
    byCompound.get(compoundFieldName).push(apiName);
  });
  return byCompound;
}

/**
 * Orders fields by label, keeping each compound field's constituents together in objectInfo order
 * (e.g. Salutation, FirstName, LastName). A compound group sorts by the compound field's label.
 */
function sortKeepingCompoundGroupsTogether(apiNames, fields) {
  const groupKeyOf = (apiName) => fields[apiName]?.compoundFieldName || apiName;
  const groupOrder = [];
  const groupMembers = new Map();
  apiNames.forEach((apiName) => {
    const groupKey = groupKeyOf(apiName);
    if (!groupMembers.has(groupKey)) {
      groupMembers.set(groupKey, []);
      groupOrder.push(groupKey);
    }
    groupMembers.get(groupKey).push(apiName);
  });

  return groupOrder
    .map((groupKey) => ({ groupKey, sortLabel: fields[groupKey]?.label || groupKey }))
    .sort((a, b) => a.sortLabel.localeCompare(b.sortLabel))
    .flatMap(({ groupKey }) => groupMembers.get(groupKey));
}

function buildFieldColumns(objectInfo, picklistData, apiNames) {
  const fields = objectInfo.fields || {};
  return sortKeepingCompoundGroupsTogether(apiNames, fields)
    .map((apiName) => buildFieldModelFromFieldInfo(apiName, objectInfo, {}, picklistData))
    .filter((column) => column?.editable);
}

/**
 * "All Fields" mode: one group with every field createable by the user, ignoring the layout.
 */
export function buildAllFieldsColumnGroups(objectInfo, picklistData) {
  const columns = buildFieldColumns(objectInfo, picklistData, Object.keys(objectInfo.fields || {}));
  if (columns.length === 0) return [];
  return [{ id: 'group-all-fields', heading: 'All Fields', columnCount: columns.length, columns }];
}

/**
 * "Required Only" mode: one group with every field the object itself requires (apiRequired),
 * ignoring the layout. When a required field is part of a compound field, its siblings are
 * included so the compound group renders whole.
 */
export function buildRequiredFieldsColumnGroups(objectInfo, picklistData) {
  const fields = objectInfo.fields || {};
  const requiredApiNames = Object.keys(fields).filter((apiName) => fields[apiName]?.required);
  // With Person Accounts the UI API marks Account.Name and FirstName/LastName optional (either
  // will do); when no name field is required, Name is shown so the record can be named.
  const nameFields = objectInfo.nameFields || [];
  const hasRequiredNameField = nameFields.some((apiName) => fields[apiName]?.required);
  const extraApiNames = !hasRequiredNameField && nameFields.includes('Name') && fields.Name?.createable ? ['Name'] : [];
  const siblingsByCompound = groupByCompoundFieldName(fields);

  const apiNamesToShowSet = new Set([...requiredApiNames, ...extraApiNames]);
  requiredApiNames.forEach((apiName) => {
    const compoundFieldName = fields[apiName]?.compoundFieldName;
    if (!compoundFieldName) return;
    (siblingsByCompound.get(compoundFieldName) || []).forEach((sibling) => apiNamesToShowSet.add(sibling));
  });
  // objectInfo's field order, which sortKeepingCompoundGroupsTogether relies on.
  const apiNamesToShow = Object.keys(fields).filter((apiName) => apiNamesToShowSet.has(apiName));

  const columns = buildFieldColumns(objectInfo, picklistData, apiNamesToShow);
  if (columns.length === 0) return [];
  return [{ id: 'group-required-fields', heading: 'Required Fields', columnCount: columns.length, columns }];
}

/**
 * Flattens section-grouped columns into a single ordered list, matching the grid's column order.
 */
export function flattenColumnGroups(columnGroups) {
  return columnGroups.flatMap((group) => group.columns);
}

function buildRowFieldAssignments(columns, rowValues) {
  return columns
    .filter((column) => column.editable)
    .map((column) => `${column.apiName}: ${serializeGqlValue(column.dataType, rowValues[column.apiName])}`)
    .join(', ');
}

/**
 * One GraphQL mutation for a batch: an aliased {Object}Create or {Object}Update per row. A row
 * matched to an existing record (matchedIdByClientId) is updated, otherwise created. Aliases are
 * "row_{clientId}", which extractSaveResults uses to match results and errors to rows.
 */
export function buildUpsertMutation(objectApiName, columns, rows, matchedIdByClientId) {
  const rowMutations = rows
    .map((row) => {
      const fieldStr = buildRowFieldAssignments(columns, row.values);
      const existingId = matchedIdByClientId.get(row.clientId);
      if (existingId) {
        return `row_${row.clientId}: ${objectApiName}Update(input: { Id: "${existingId}", ${objectApiName}: { ${fieldStr} } }) { Record { Id } }`;
      }
      return `row_${row.clientId}: ${objectApiName}Create(input: { ${objectApiName}: { ${fieldStr} } }) { Record { Id } }`;
    })
    .join('\n        ');
  return gql`
    mutation UpsertRecords {
      uiapi {
        ${rowMutations}
      }
    }
  `;
}

/**
 * Matches an upsert mutation result back to the rows by their "row_{clientId}" alias, tagging each
 * as a create or an update.
 */
export function extractSaveResults(result, rows, matchedIdByClientId) {
  const data = result?.data?.uiapi ?? {};
  const errors = result?.errors ?? [];
  return rows.map((row) => {
    const alias = `row_${row.clientId}`;
    const operation = matchedIdByClientId?.has(row.clientId) ? 'update' : 'create';
    const recordId = data[alias]?.Record?.Id;
    if (recordId) return { clientId: row.clientId, success: true, recordId, operation };
    const matchedError = findRowError(errors, alias);
    return {
      clientId: row.clientId,
      success: false,
      errorMessage: rowErrorMessage(matchedError, 'edit') ?? 'Unknown error saving this row',
      operation
    };
  });
}

/**
 * One GraphQL mutation deleting a batch: an aliased {Object}Delete per row, by existingRecordId.
 */
export function buildBulkDeleteMutation(objectApiName, rows) {
  const rowMutations = rows
    .map((row) => `row_${row.clientId}: ${objectApiName}Delete(input: { Id: "${row.existingRecordId}" }) { Id }`)
    .join('\n        ');
  return gql`
    mutation DeleteRecords {
      uiapi {
        ${rowMutations}
      }
    }
  `;
}

/**
 * Matches a bulk delete result back to the rows by their "row_{clientId}" alias.
 */
export function extractDeleteResults(result, rows) {
  const data = result?.data?.uiapi ?? {};
  const errors = result?.errors ?? [];
  return rows.map((row) => {
    const alias = `row_${row.clientId}`;
    const deletedId = data[alias]?.Id;
    if (deletedId) return { clientId: row.clientId, success: true, recordId: deletedId };
    const matchedError = findRowError(errors, alias);
    return { clientId: row.clientId, success: false, errorMessage: rowErrorMessage(matchedError, 'delete') ?? 'Unknown error deleting this row' };
  });
}

// UI API GraphQL reports the failing alias under "paths"; the GraphQL spec uses "path".
function findRowError(errors, alias) {
  return errors.find((err) => (err.paths || err.path || []).includes(alias));
}

// Sharing refusals arrive as the bare "insufficient access rights on object id".
function rowErrorMessage(error, action) {
  if (!error?.message) return undefined;
  if (/insufficient access rights/i.test(error.message)) {
    return `You don't have permission to ${action} this record. Usually only its owner, someone above them in the role hierarchy, or an admin can.`;
  }
  return error.message;
}

function buildRowMatchFilter(matchFieldApiNames, columns, row) {
  const columnsByApiName = new Map(columns.map((c) => [c.apiName, c]));
  const conditions = matchFieldApiNames.map((apiName) => {
    const column = columnsByApiName.get(apiName);
    return `{ ${apiName}: { eq: ${serializeGqlValue(column.dataType, row.values[apiName])} } }`;
  });
  return conditions.length === 1 ? conditions[0] : `{ and: [${conditions.join(', ')}] }`;
}

/**
 * A GraphQL query for existing records whose match fields equal any row's values, so
 * buildUpsertMutation can choose create or update per row. Rows missing a value for any match
 * field are left out. Uses eq/and/or filters.
 */
export function buildMatchQuery(objectApiName, matchFieldApiNames, columns, rows) {
  const matchableRows = rows.filter((row) => matchFieldApiNames.every((f) => row.values[f]));
  if (matchableRows.length === 0) return null;
  const whereParts = matchableRows.map((row) => buildRowMatchFilter(matchFieldApiNames, columns, row));
  const whereClause = whereParts.length === 1 ? whereParts[0] : `{ or: [${whereParts.join(', ')}] }`;
  const fieldNodes = matchFieldApiNames.map((f) => `${f} { value }`).join(' ');
  return gql`
    query MatchExistingRecords {
      uiapi {
        query {
          ${objectApiName}(where: ${whereClause}, first: ${matchableRows.length}) {
            edges {
              node {
                Id
                ${fieldNodes}
              }
            }
          }
        }
      }
    }
  `;
}

/**
 * clientId -> existing record Id, from a buildMatchQuery result. When several records share the
 * same match values, the first one returned wins.
 */
export function extractMatchedIds(result, objectApiName, matchFieldApiNames, rows) {
  const edges = result?.data?.uiapi?.query?.[objectApiName]?.edges ?? [];
  const idByMatchKey = new Map();
  edges.forEach(({ node }) => {
    const key = matchFieldApiNames.map((f) => node[f]?.value ?? '').join('');
    if (!idByMatchKey.has(key)) idByMatchKey.set(key, node.Id);
  });

  const matchedIdByClientId = new Map();
  rows.forEach((row) => {
    if (!matchFieldApiNames.every((f) => row.values[f])) return;
    const key = matchFieldApiNames.map((f) => row.values[f] ?? '').join('');
    const matchedId = idByMatchKey.get(key);
    if (matchedId) matchedIdByClientId.set(row.clientId, matchedId);
  });
  return matchedIdByClientId;
}

/**
 * A GraphQL query for the object's active record types, to decide whether the layout picker is
 * needed and to resolve layoutDeveloperName to an Id (objectInfo.recordTypeInfos has no
 * DeveloperName).
 */
export function buildRecordTypeQuery(objectApiName) {
  return gql`
    query GetActiveRecordTypes {
      uiapi {
        query {
          RecordType(where: { and: [{ SobjectType: { eq: "${objectApiName}" } }, { IsActive: { eq: true } }] }, first: 200) {
            edges {
              node {
                Id
                Name {
                  value
                }
                DeveloperName {
                  value
                }
              }
            }
          }
        }
      }
    }
  `;
}

/**
 * { id, label, developerName } per active record type from a buildRecordTypeQuery result.
 */
export function extractRecordTypes(result) {
  const edges = result?.data?.uiapi?.query?.RecordType?.edges ?? [];
  return edges.map(({ node }) => ({
    id: node.Id,
    label: node.Name?.value ?? node.DeveloperName?.value ?? node.Id,
    developerName: node.DeveloperName?.value ?? null
  }));
}

/**
 * Decides how to resolve the layout once the active record types are known. recordTypeId wins;
 * then showAllFields, requiredFieldsOnly, useDefaultLayout and layoutDeveloperName, in that order;
 * otherwise the layout picker.
 * @returns {{mode: 'direct'|'allFields'|'requiredOnly'|'picker', recordTypeId: string|null}}
 */
export function resolveRecordTypeSelection({
  recordTypeId,
  showAllFields,
  requiredFieldsOnly,
  useDefaultLayout,
  layoutDeveloperName,
  availableRecordTypes
}) {
  if (recordTypeId) return { mode: 'direct', recordTypeId };
  if (showAllFields) return { mode: 'allFields', recordTypeId: null };
  if (requiredFieldsOnly) return { mode: 'requiredOnly', recordTypeId: null };
  // recordTypeId null resolves to the default layout, as picking "Default Layout" does.
  if (useDefaultLayout) return { mode: 'direct', recordTypeId: null };
  const matched = layoutDeveloperName
    ? (availableRecordTypes || []).find((rt) => rt.developerName === layoutDeveloperName)
    : null;
  if (matched) return { mode: 'direct', recordTypeId: matched.id };
  return { mode: 'picker', recordTypeId: null };
}

const OBJECT_API_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Whether a string is a plain object API name. objectApiName goes unescaped into GraphQL strings
 * and can come from a URL parameter, so only letters, digits and underscores are allowed.
 */
export function isValidObjectApiName(objectApiName) {
  return typeof objectApiName === 'string' && OBJECT_API_NAME_PATTERN.test(objectApiName);
}

/**
 * Drops hidden columns, and groups left with no visible columns. An empty hiddenApiNames keeps
 * everything.
 */
export function filterVisibleColumnGroups(columnGroups, hiddenApiNames) {
  if (!hiddenApiNames || hiddenApiNames.size === 0) return columnGroups;
  return columnGroups
    .map((group) => {
      const columns = group.columns.filter((column) => !hiddenApiNames.has(column.apiName));
      return { ...group, columns, columnCount: columns.length };
    })
    .filter((group) => group.columnCount > 0);
}