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

function buildRowFieldAssignments(columns, rowValues, onlyApiNames) {
  return columns
    .filter((column) => column.editable && (!onlyApiNames || onlyApiNames.includes(column.apiName)))
    .map((column) => `${column.apiName}: ${serializeGqlValue(column.dataType, rowValues[column.apiName])}`)
    .join(', ');
}

/**
 * One GraphQL mutation for a batch: an aliased {Object}Create or {Object}Update per row. A row
 * matched to an existing record (matchedIdByClientId) is updated, otherwise created. Aliases are
 * "row_{clientId}", which extractSaveResults uses to match results and errors to rows.
 * fieldsByClientId (optional) limits a row to the listed fields; without an entry, every editable
 * column is written.
 */
export function buildUpsertMutation(objectApiName, columns, rows, matchedIdByClientId, fieldsByClientId) {
  const rowMutations = rows
    .map((row) => {
      const fieldStr = buildRowFieldAssignments(columns, row.values, fieldsByClientId?.get(row.clientId));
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

// The most records one GraphQL query returns. Match queries ask for all of them so that a row
// matching several records is detected rather than cut off.
const MAX_QUERY_RECORDS = 2000;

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
          ${objectApiName}(where: ${whereClause}, first: ${MAX_QUERY_RECORDS}) {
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

// The eq filter compares text case-insensitively, so the key does too.
function buildMatchKey(matchFieldApiNames, valueOf) {
  return matchFieldApiNames.map((f) => String(valueOf(f) ?? '').toLowerCase()).join('\u0001');
}

/**
 * From a buildMatchQuery result: matchedIdByClientId (clientId -> the first matching record Id)
 * and matchCountByClientId (clientId -> how many records match, for rows with at least one).
 */
export function extractMatchDetails(result, objectApiName, matchFieldApiNames, rows) {
  const edges = result?.data?.uiapi?.query?.[objectApiName]?.edges ?? [];
  const idsByMatchKey = new Map();
  edges.forEach(({ node }) => {
    const key = buildMatchKey(matchFieldApiNames, (f) => node[f]?.value);
    if (!idsByMatchKey.has(key)) idsByMatchKey.set(key, []);
    idsByMatchKey.get(key).push(node.Id);
  });

  const matchedIdByClientId = new Map();
  const matchCountByClientId = new Map();
  rows.forEach((row) => {
    if (!matchFieldApiNames.every((f) => row.values[f])) return;
    const ids = idsByMatchKey.get(buildMatchKey(matchFieldApiNames, (f) => row.values[f]));
    if (!ids) return;
    matchedIdByClientId.set(row.clientId, ids[0]);
    matchCountByClientId.set(row.clientId, ids.length);
  });
  return { matchedIdByClientId, matchCountByClientId };
}

/**
 * clientId -> existing record Id, from a buildMatchQuery result. When several records share the
 * same match values, the first one returned wins.
 */
export function extractMatchedIds(result, objectApiName, matchFieldApiNames, rows) {
  return extractMatchDetails(result, objectApiName, matchFieldApiNames, rows).matchedIdByClientId;
}

/**
 * A GraphQL query for the current values of the given fields on the given records, used by the
 * dry run before a save or delete.
 */
export function buildCurrentValuesQuery(objectApiName, fieldApiNames, recordIds) {
  const idList = recordIds.map((id) => JSON.stringify(id)).join(', ');
  const fieldNodes = fieldApiNames.map((f) => `${f} { value }`).join(' ');
  return gql`
    query CurrentValues {
      uiapi {
        query {
          ${objectApiName}(where: { Id: { in: [${idList}] } }, first: ${MAX_QUERY_RECORDS}) {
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
 * record Id -> { apiName: value } from a buildCurrentValuesQuery result.
 */
export function extractCurrentValues(result, objectApiName, fieldApiNames) {
  const edges = result?.data?.uiapi?.query?.[objectApiName]?.edges ?? [];
  const valuesById = new Map();
  edges.forEach(({ node }) => {
    const values = {};
    fieldApiNames.forEach((f) => {
      values[f] = node[f]?.value ?? null;
    });
    valuesById.set(node.Id, values);
  });
  return valuesById;
}

const isBlank = (value) => value === null || value === undefined || value === '';

/**
 * Whether a field's current value and a new value are the same, allowing for the forms the two
 * arrive in: numbers as text or numbers, date-times with or without milliseconds, 15- or
 * 18-character Ids, multi-select values in any order.
 */
export function fieldValuesEqual(column, currentValue, newValue) {
  if (isBlank(currentValue) || isBlank(newValue)) return isBlank(currentValue) && isBlank(newValue);
  if (column?.type === 'number') return Number(currentValue) === Number(newValue);
  if (column?.type === 'datetime-local') return Date.parse(currentValue) === Date.parse(newValue);
  // Ids compare on their case-sensitive 15-character form: a sheet may hold either length.
  if (column?.dataType === 'Reference') return String(currentValue).slice(0, 15) === String(newValue).slice(0, 15);
  if (column?.dataType === 'MultiPicklist') {
    const sorted = (value) => String(value).split(';').sort().join(';');
    return sorted(currentValue) === sorted(newValue);
  }
  return String(currentValue) === String(newValue);
}

/**
 * Works out, before anything is written, what saving each row would do:
 * - "create" when it matches no record. Every editable column is written.
 * - "update" when it matches one record. Only the fields the row supplies (row.suppliedFields:
 *   mapped columns and cells edited in the grid) whose value differs from the record's current
 *   value are written. A blank imported cell (row.importedBlankFields) clears the field only when
 *   clearBlanks is set.
 * - "unchanged" when it matches one record and nothing differs. It isn't written.
 * - "skipped" when it matches several records, or its record couldn't be read.
 * @param {object} args
 * @param {Array} args.rows - Rows to save: { clientId, values, suppliedFields?, importedBlankFields? }.
 * @param {Array} args.columns - The grid's column models.
 * @param {Map} args.matchedIdByClientId - clientId -> record Id to update.
 * @param {Map} [args.matchCountByClientId] - clientId -> how many records the row matched.
 * @param {Map} args.currentValuesById - record Id -> { apiName: value }.
 * @param {boolean} [args.clearBlanks] - Whether blank imported cells clear the field.
 * @param {string} [args.nameFieldApiName] - Field that names the record in the preview.
 * @returns {{ entries: Array, summary: object }}
 */
export function buildChangePlan({ rows, columns, matchedIdByClientId, matchCountByClientId, currentValuesById, clearBlanks, nameFieldApiName }) {
  const editableColumns = columns.filter((column) => column.editable);
  const columnByApiName = new Map(editableColumns.map((column) => [column.apiName, column]));
  const entries = rows.map((row) => {
    const recordId = matchedIdByClientId.get(row.clientId);
    if (!recordId) {
      return { clientId: row.clientId, operation: 'create', recordId: null, recordName: '', fieldsToWrite: editableColumns.map((c) => c.apiName), changes: [] };
    }
    const current = currentValuesById.get(recordId);
    const base = { clientId: row.clientId, recordId, recordName: (nameFieldApiName && current?.[nameFieldApiName]) || '', fieldsToWrite: [], changes: [] };
    const matchCount = matchCountByClientId?.get(row.clientId) ?? 1;
    if (matchCount > 1) {
      return { ...base, operation: 'skipped', reason: `Matches ${matchCount} existing records. Choose match fields that identify one record.` };
    }
    if (!current) {
      return { ...base, operation: 'skipped', reason: "The matching record couldn't be read. It may have been deleted, or you may not have access to it." };
    }
    const supplied = row.suppliedFields ? [...row.suppliedFields] : editableColumns.map((c) => c.apiName);
    const importedBlanks = row.importedBlankFields ?? new Set();
    const changes = supplied
      .filter((apiName) => columnByApiName.has(apiName))
      .filter((apiName) => clearBlanks || !importedBlanks.has(apiName))
      .filter((apiName) => !fieldValuesEqual(columnByApiName.get(apiName), current[apiName], row.values[apiName]))
      .map((apiName) => ({
        apiName,
        label: columnByApiName.get(apiName).label,
        oldValue: current[apiName] ?? null,
        newValue: row.values[apiName] ?? null,
        clears: isBlank(row.values[apiName])
      }));
    return { ...base, operation: changes.length ? 'update' : 'unchanged', fieldsToWrite: changes.map((change) => change.apiName), changes };
  });

  // Several rows updating one record: the last one saved wins, which is rarely intended.
  const clientIdsByRecordId = new Map();
  entries
    .filter((entry) => entry.operation === 'update' || entry.operation === 'unchanged')
    .forEach((entry) => {
      if (!clientIdsByRecordId.has(entry.recordId)) clientIdsByRecordId.set(entry.recordId, []);
      clientIdsByRecordId.get(entry.recordId).push(entry.clientId);
    });
  const sharedTargets = [...clientIdsByRecordId.entries()]
    .filter(([, clientIds]) => clientIds.length > 1)
    .map(([recordId, clientIds]) => ({ recordId, clientIds }));

  const count = (operation) => entries.filter((entry) => entry.operation === operation).length;
  const changes = entries.flatMap((entry) => entry.changes);
  return {
    entries,
    summary: {
      creates: count('create'),
      updates: count('update'),
      unchanged: count('unchanged'),
      skipped: count('skipped'),
      changedFields: changes.length,
      clearedFields: changes.filter((change) => change.clears).length,
      sharedTargets,
      hasImportedBlanks: rows.some((row) => matchedIdByClientId.has(row.clientId) && row.importedBlankFields?.size > 0)
    }
  };
}

// Lower sorts first in "Needs attention": rows that can't be saved, then empty rows and values
// that didn't import, then the rest.
const ISSUE_RANK = { skipped: 0, empty: 1, invalid: 1, clears: 2, renames: 2, sharedTarget: 2 };

/**
 * The dry run as a review list: per row, the data that would be written and any problems, split
 * into rows that need attention (problems first) and rows that look fine.
 * A row needs attention when it can't be saved, would create a record from an empty row, has an
 * imported value that didn't parse (row.invalidImportValues: apiName -> raw text), clears a field
 * that has a value, renames the record it updates (often a sign the rows don't line up with the
 * records), or updates the same record as another row.
 * @param {object} args
 * @param {{ entries: Array, summary: object }} args.plan - From buildChangePlan.
 * @param {Array} args.rows - The planned rows.
 * @param {Array} args.columns - The grid's column models.
 * @param {Map} args.rowNumberByClientId - clientId -> row number shown in the grid.
 * @param {string} [args.nameFieldApiName] - The field that names a record.
 * @returns {{ attention: Array, fine: Array }} Entries: { clientId, rowNumber, operation,
 *   recordId, recordName, issues: [text], fields: [{ apiName, label, currentValue, newValue,
 *   problem }] }, values unformatted.
 */
export function buildDryRunReview({ plan, rows, columns, rowNumberByClientId, nameFieldApiName }) {
  const rowByClientId = new Map(rows.map((row) => [row.clientId, row]));
  const columnByApiName = new Map(columns.filter((column) => column.editable).map((column) => [column.apiName, column]));
  const sharedClientIds = new Set((plan.summary.sharedTargets ?? []).flatMap((target) => target.clientIds));
  const reviewed = plan.entries.map((entry) => {
    const row = rowByClientId.get(entry.clientId) ?? { values: {} };
    const invalid = row.invalidImportValues ?? {};
    const issueKinds = [];
    const issues = [];
    const addIssue = (kind, text) => {
      issueKinds.push(kind);
      issues.push(text);
    };
    let fields;
    if (entry.operation === 'update') {
      fields = entry.changes.map((change) => ({
        apiName: change.apiName,
        label: change.label,
        currentValue: change.oldValue,
        newValue: change.newValue,
        problem: change.clears || change.apiName === nameFieldApiName
      }));
    } else {
      // A new or skipped row shows what it carries: every non-blank editable value.
      fields = [...columnByApiName.values()]
        .filter((column) => !isBlank(row.values[column.apiName]))
        .map((column) => ({ apiName: column.apiName, label: column.label, currentValue: null, newValue: row.values[column.apiName], problem: false }));
    }
    Object.entries(invalid).forEach(([apiName, raw]) => {
      const label = columnByApiName.get(apiName)?.label ?? apiName;
      addIssue('invalid', `"${raw}" isn't a valid ${label} value, so that cell counts as blank.`);
      const existing = fields.find((field) => field.apiName === apiName);
      if (existing) existing.problem = true;
      else fields.push({ apiName, label, currentValue: null, newValue: raw, problem: true, invalid: true });
    });
    if (entry.operation === 'skipped') addIssue('skipped', entry.reason);
    if (entry.operation === 'create' && row.suppliedFields && ![...row.suppliedFields].some((apiName) => !isBlank(row.values[apiName]))) {
      addIssue('empty', 'Empty row: it would create a record with only default values.');
    }
    const cleared = entry.changes.filter((change) => change.clears);
    if (cleared.length) addIssue('clears', `Clears ${cleared.map((change) => change.label).join(', ')}.`);
    const rename = entry.changes.find((change) => change.apiName === nameFieldApiName);
    if (rename) addIssue('renames', 'Renames the record. If the rows were shifted, this row may be matched to the wrong record.');
    if (sharedClientIds.has(entry.clientId)) addIssue('sharedTarget', 'Another row updates the same record; the last one saved wins.');
    const rank = issueKinds.length ? Math.min(...issueKinds.map((kind) => ISSUE_RANK[kind])) : Infinity;
    return {
      clientId: entry.clientId,
      rowNumber: rowNumberByClientId.get(entry.clientId),
      operation: entry.operation,
      recordId: entry.recordId,
      recordName: entry.recordName,
      issues,
      fields,
      rank
    };
  });
  const byRow = (a, b) => a.rowNumber - b.rowNumber;
  return {
    attention: reviewed.filter((entry) => entry.issues.length).sort((a, b) => a.rank - b.rank || byRow(a, b)),
    fine: reviewed.filter((entry) => !entry.issues.length).sort(byRow)
  };
}

/**
 * The dry run review as one table: a column per field that any listed row writes (in the grid's
 * column order), a row per record. A cell holds the current value (shown struck through, when the
 * record has one) and the new value; cells a row doesn't write are empty.
 * @param {object} args
 * @param {Array} args.entries - buildDryRunReview entries, in display order.
 * @param {Array} args.columns - The grid's column models, for the column order.
 * @returns {{ columns: Array<{ apiName, label }>, rows: Array }}
 */
export function buildDryRunTable({ entries, columns }) {
  const order = new Map(columns.map((column, index) => [column.apiName, index]));
  const labelByApiName = new Map();
  entries.forEach((entry) => entry.fields.forEach((field) => labelByApiName.set(field.apiName, field.label)));
  const tableColumns = [...labelByApiName.entries()]
    .map(([apiName, label]) => ({ apiName, label }))
    .sort((a, b) => (order.get(a.apiName) ?? Infinity) - (order.get(b.apiName) ?? Infinity));
  const rows = entries.map((entry) => {
    const fieldByApiName = new Map(entry.fields.map((field) => [field.apiName, field]));
    return {
      clientId: entry.clientId,
      rowNumber: entry.rowNumber,
      operation: entry.operation,
      recordId: entry.recordId,
      recordName: entry.recordName,
      issues: entry.issues,
      cells: tableColumns.map(({ apiName }) => {
        const field = fieldByApiName.get(apiName);
        if (!field) return { apiName, written: false, oldValue: null, newValue: null, problem: false, invalid: false };
        return {
          apiName,
          written: true,
          oldValue: entry.operation === 'update' && !isBlank(field.currentValue) ? field.currentValue : null,
          newValue: isBlank(field.newValue) ? null : field.newValue,
          problem: Boolean(field.problem),
          invalid: Boolean(field.invalid)
        };
      })
    };
  });
  return { columns: tableColumns, rows };
}

/**
 * The dry run as CSV: one line per field a row writes (or one line for a row that writes nothing),
 * and one per record of a delete. The Issues column holds the row's problems.
 * @param {Array} lines - [{ row, operation, recordId, recordName, field, currentValue, newValue, note }].
 */
export function buildDryRunCsv(lines) {
  const headers = ['Row', 'Operation', 'Record Id', 'Record Name', 'Field', 'Current Value', 'New Value', 'Issues'];
  const escape = (value) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const body = lines.map((line) =>
    [line.row, line.operation, line.recordId, line.recordName, line.field, line.currentValue, line.newValue, line.note].map(escape).join(';')
  );
  return [headers.join(';'), ...body].join('\r\n') + '\r\n';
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
/**
 * Joins field errors that share a row and a message into one line, so a row missing four required
 * fields reads "Row 1: Active, SLA, Expiry, Serial — Complete this field." instead of four lines.
 * @param {Array} errors - [{ rowNumber, clientId, apiName, label, message }] in display order.
 * @returns {Array} [{ key, message }]
 */
export function groupRowErrors(errors) {
  const groups = new Map();
  errors.forEach((error) => {
    const groupKey = `${error.rowNumber}\u0000${error.message}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { key: `${error.clientId}-${error.apiName}`, rowNumber: error.rowNumber, message: error.message, labels: [] });
    groups.get(groupKey).labels.push(error.label);
  });
  return [...groups.values()].map((group) => ({
    key: group.key,
    message: `Row ${group.rowNumber}: ${group.labels.join(', ')} — ${group.message}`
  }));
}

/**
 * Turns new records that leave a required field blank into rows that can't be saved, with the
 * fields listed (entry.missingRequired). Updates aren't checked: they only write what the row
 * supplies, so a required field they don't touch keeps its value.
 * @param {{ entries: Array, summary: object }} plan - From buildChangePlan.
 * @param {Array} rows - The planned rows.
 * @param {Array} requiredColumns - Editable columns that must have a value on a new record.
 * @returns {{ entries: Array, summary: object }} A new plan; summary.creates and skipped adjusted.
 */
export function applyRequiredFieldCheck(plan, rows, requiredColumns) {
  const rowByClientId = new Map(rows.map((row) => [row.clientId, row]));
  let blocked = 0;
  const entries = plan.entries.map((entry) => {
    if (entry.operation !== 'create') return entry;
    const values = rowByClientId.get(entry.clientId)?.values ?? {};
    const missing = requiredColumns.filter((column) => isBlank(values[column.apiName]));
    if (!missing.length) return entry;
    blocked += 1;
    return {
      ...entry,
      operation: 'skipped',
      missingRequired: missing.map((column) => column.apiName),
      reason: `New record without ${missing.map((column) => column.label).join(', ')}: fill in the required field${missing.length === 1 ? '' : 's'} first.`
    };
  });
  return { entries, summary: { ...plan.summary, creates: plan.summary.creates - blocked, skipped: plan.summary.skipped + blocked } };
}

/**
 * The check shown in the grid itself: per row, what saving it would do and the problems, per cell
 * and for the row as a whole. Problem cells carry the messages for their tooltip; changed cells of
 * an update carry the current value, shown struck through.
 * @param {object} args
 * @param {{ entries: Array, summary: object }} args.plan - From buildChangePlan (and applyRequiredFieldCheck).
 * @param {Array} args.rows - The planned rows.
 * @param {Array} args.columns - The grid's column models.
 * @param {string} [args.nameFieldApiName] - The field that names a record.
 * @returns {Map} clientId -> { operation, recordId, recordName, rowIssues: [text], needsAttention,
 *   cells: Map(apiName -> { problem, messages: [text], changed, oldValue }) }
 */
export function buildGridAnnotations({ plan, rows, columns, nameFieldApiName }) {
  const rowByClientId = new Map(rows.map((row) => [row.clientId, row]));
  const labelByApiName = new Map(columns.map((column) => [column.apiName, column.label]));
  const columnByApiName = new Map(columns.map((column) => [column.apiName, column]));
  const sharedClientIds = new Set((plan.summary.sharedTargets ?? []).flatMap((target) => target.clientIds));
  const annotations = new Map();
  plan.entries.forEach((entry) => {
    const row = rowByClientId.get(entry.clientId) ?? { values: {} };
    const cells = new Map();
    const cellOf = (apiName) => {
      if (!cells.has(apiName)) cells.set(apiName, { problem: false, messages: [], changed: false, oldValue: null });
      return cells.get(apiName);
    };
    const addProblem = (apiName, text) => {
      const cell = cellOf(apiName);
      cell.problem = true;
      cell.messages.push(text);
    };
    (entry.changes ?? []).forEach((change) => {
      const cell = cellOf(change.apiName);
      cell.changed = true;
      cell.oldValue = isBlank(change.oldValue) ? null : change.oldValue;
      if (change.clears) addProblem(change.apiName, `Clears the current value${cell.oldValue === null ? '' : ` "${cell.oldValue}"`}.`);
      if (change.apiName === nameFieldApiName) {
        addProblem(change.apiName, 'Renames the record. If the rows were shifted, this row may be matched to the wrong record.');
      }
    });
    Object.entries(row.invalidImportValues ?? {}).forEach(([apiName, raw]) => {
      addProblem(apiName, `"${raw}" isn't a valid ${labelByApiName.get(apiName) ?? apiName} value, so this cell counts as blank.`);
    });
    (entry.missingRequired ?? []).forEach((apiName) => addProblem(apiName, 'Required for new records.'));
    // Picklist values that aren't among the field's values: a restricted picklist rejects them,
    // an unrestricted one saves a value nobody can pick again.
    const written = entry.operation === 'update' ? (entry.changes ?? []).map((change) => change.apiName) : [...(row.suppliedFields ?? [])];
    written.forEach((apiName) => {
      const column = columnByApiName.get(apiName);
      const value = row.values[apiName];
      if (!column?.options?.length || isBlank(value)) return;
      const allowed = new Set(column.options.map((option) => option.value));
      const values = column.type === 'multipicklist' ? String(value).split(';') : [String(value)];
      const unknown = values.filter((item) => !allowed.has(item));
      if (unknown.length) {
        addProblem(apiName, `${unknown.map((item) => `"${item}"`).join(', ')} isn't a value of the ${column.label} picklist.`);
      }
    });

    const rowIssues = [];
    if (entry.operation === 'skipped') rowIssues.push(entry.reason);
    const isCreate = entry.operation === 'create' || Boolean(entry.missingRequired);
    if (isCreate && row.suppliedFields && ![...row.suppliedFields].some((apiName) => !isBlank(row.values[apiName]))) {
      rowIssues.push('Empty row: it would create a record with only default values.');
    }
    if (sharedClientIds.has(entry.clientId)) rowIssues.push('Another row updates the same record; the last one saved wins.');
    annotations.set(entry.clientId, {
      operation: entry.operation,
      recordId: entry.recordId,
      recordName: entry.recordName,
      rowIssues,
      cells,
      needsAttention: rowIssues.length > 0 || [...cells.values()].some((cell) => cell.problem)
    });
  });
  return annotations;
}

/**
 * The columns "Hide unused fields" keeps: fields the rows supply (imported or edited), fields
 * added with "Add field", match fields and fields with a problem. When no row supplies anything
 * yet (a blank grid), the required columns are kept so there is something to fill in.
 * @param {object} args
 * @param {Array} args.columns - The grid's column models.
 * @param {Array} args.rows - All rows.
 * @param {Set<string>} args.addedApiNames - Fields added with "Add field".
 * @param {string[]} args.matchFieldApiNames - Match fields.
 * @param {Map} [args.annotations] - From buildGridAnnotations.
 * @param {(column) => boolean} args.isRequired - Whether a column is required.
 * @returns {Set<string>} API names to show.
 */
export function selectUsedColumnApiNames({ columns, rows, addedApiNames, matchFieldApiNames, annotations, isRequired }) {
  const used = new Set([...(addedApiNames ?? []), ...(matchFieldApiNames ?? [])]);
  let anySupplied = false;
  rows.forEach((row) => {
    (row.suppliedFields ?? []).forEach((apiName) => {
      anySupplied = true;
      used.add(apiName);
    });
  });
  (annotations ?? new Map()).forEach((annotation) =>
    annotation.cells.forEach((cell, apiName) => cell.problem && used.add(apiName))
  );
  if (!anySupplied) columns.filter((column) => column.editable && isRequired(column)).forEach((column) => used.add(column.apiName));
  return new Set(columns.map((column) => column.apiName).filter((apiName) => used.has(apiName)));
}
