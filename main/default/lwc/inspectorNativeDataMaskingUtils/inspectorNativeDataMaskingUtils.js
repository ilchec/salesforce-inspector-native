/**
 * Pure functions behind the Data Masking tab: which fields can be masked, the filtered read query,
 * and the fake replacement values. Saving uses buildUpsertMutation and extractSaveResults from
 * inspectorNativeRecordEntryUtils.
 *
 * Filter values are user-typed and go into SOQL text, so they are escaped (escapeSoqlValue,
 * escapeSoqlLikeValue) or validated (dates, numbers).
 */

// Text and contact-detail types only; other types have no generator here or can't be written.
const MASKABLE_DATA_TYPES = new Set(['String', 'TextArea', 'Email', 'Phone']);

/** Every updateable field on the object whose type this tool knows how to mask, sorted by label. */
export function filterMaskableFields(objectInfo) {
  const fields = objectInfo?.fields || {};
  return Object.keys(fields)
    .filter((apiName) => MASKABLE_DATA_TYPES.has(fields[apiName].dataType) && fields[apiName].updateable)
    .map((apiName) => ({ apiName, label: fields[apiName].label || apiName, dataType: fields[apiName].dataType }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// Filters can use any field except these types, which have no simple SOQL equality literal here.
const EXCLUDED_FILTER_DATA_TYPES = new Set(['DateTime', 'Address', 'Location', 'Base64', 'EncryptedString', 'MultiPicklist']);

/** Every field on the object usable as a filter condition, sorted by label - see the exclusion note above. */
export function filterableFieldOptions(objectInfo) {
  const fields = objectInfo?.fields || {};
  return Object.keys(fields)
    .filter((apiName) => !EXCLUDED_FILTER_DATA_TYPES.has(fields[apiName].dataType))
    .map((apiName) => ({ apiName, label: fields[apiName].label || apiName, dataType: fields[apiName].dataType }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

const NUMERIC_FILTER_DATA_TYPES = new Set(['Double', 'Int', 'Currency', 'Percent']);
const DATE_LITERAL_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether "contains" (SOQL LIKE) is offered for a type; other types only get "equals".
 */
export function isContainsEligible(dataType) {
  return !NUMERIC_FILTER_DATA_TYPES.has(dataType) && dataType !== 'Boolean' && dataType !== 'Date';
}

// Escapes a user-typed value for a single-quoted SOQL literal. Backslash first, so a backslash
// before a quote can't cancel the quote's escaping.
export function escapeSoqlValue(rawValue) {
  return String(rawValue).replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

/** Same escaping as escapeSoqlValue, plus neutralizing LIKE's own wildcard characters (%, _) so a literal % or _ in the search text is matched literally, not treated as a wildcard. */
export function escapeSoqlLikeValue(rawValue) {
  return String(rawValue).replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_').replaceAll("'", "\\'");
}

/**
 * One filter's SOQL condition. Boolean, number and date literals are unquoted (and validated);
 * everything else is a quoted, escaped string. "contains" renders as LIKE.
 */
export function buildFilterCondition(filter) {
  const { fieldApiName, dataType, operator, value } = filter;
  if (operator === 'contains') {
    return `${fieldApiName} LIKE '%${escapeSoqlLikeValue(value)}%'`;
  }
  if (dataType === 'Boolean') {
    return `${fieldApiName} = ${String(value).toLowerCase() === 'true' ? 'true' : 'false'}`;
  }
  if (NUMERIC_FILTER_DATA_TYPES.has(dataType)) {
    const parsed = Number(value);
    return `${fieldApiName} = ${Number.isNaN(parsed) ? 'null' : parsed}`;
  }
  if (dataType === 'Date') {
    // Date literals are unquoted, so the value must match YYYY-MM-DD; anything else becomes null.
    return DATE_LITERAL_PATTERN.test(value) ? `${fieldApiName} = ${value}` : `${fieldApiName} = null`;
  }
  return `${fieldApiName} = '${escapeSoqlValue(value)}'`;
}

/**
 * SOQL selecting the given fields, with the filters ANDed together and a LIMIT.
 */
export function buildMaskingSoql(objectApiName, fieldApiNames, maxRows, filters) {
  const whereClause = filters && filters.length ? ` WHERE ${filters.map(buildFilterCondition).join(' AND ')}` : '';
  return `SELECT Id, ${fieldApiNames.join(', ')} FROM ${objectApiName}${whereClause} LIMIT ${maxRows}`;
}

/**
 * A deterministic fake value for one field on one row. index is the row's 1-based position, so
 * values are unique per row (for unique fields like Email) and stable across previews. The field
 * API name decides whether a name-like value is used.
 */
export function generateMaskedValue(field, index) {
  if (field.dataType === 'Email') {
    return `masked${index}@example.com`;
  }
  if (field.dataType === 'Phone') {
    return `555-01${String(index).padStart(2, '0')}`;
  }
  if ((field.apiName || '').toLowerCase().includes('name')) {
    return `Test User ${index}`;
  }
  return `Masked Value ${index}`;
}

/**
 * One preview row per record: its Id and an { apiName, label, original, masked } cell per field.
 * A blank original stays blank (masked: null).
 */
export function buildPreviewRows(records, fields) {
  return records.map((record, index) => ({
    id: record.Id,
    cells: fields.map((field) => ({
      apiName: field.apiName,
      label: field.label,
      original: record[field.apiName],
      masked: isBlank(record[field.apiName]) ? null : generateMaskedValue(field, index + 1)
    }))
  }));
}

/** { apiName, dataType, editable: true } per selected field - the column shape buildUpsertMutation expects. */
export function buildMaskingColumns(fields) {
  return fields.map((field) => ({ apiName: field.apiName, dataType: field.dataType, editable: true }));
}

/** { clientId, values } per preview row, values keyed by apiName - the row shape buildUpsertMutation expects. */
export function buildMaskingRows(previewRows) {
  return previewRows.map((row) => ({
    clientId: row.id,
    values: Object.fromEntries(row.cells.map((cell) => [cell.apiName, cell.masked]))
  }));
}

/**
 * Each preview row maps to its own Id, so buildUpsertMutation updates every row.
 */
export function buildMatchedIdMap(previewRows) {
  return new Map(previewRows.map((row) => [row.id, row.id]));
}

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === '';
}
