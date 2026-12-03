/**
 * Pure SOQL helpers for the Data Export tab: a light clause parser, editor autocomplete (context
 * detection, suggestions, insertion), the Query Builder's SOQL generator, and the query rewriting
 * the tab needs (display limit, keyset pages for "export all", result column order).
 *
 * The parser isn't a full SOQL grammar - it finds top-level clause keywords outside quotes and
 * parentheses, which is all the tab needs. Anything it can't make sense of is left alone and sent
 * to Salesforce as typed, so the server's error message is what the user sees.
 */

const CLAUSES = [
  { key: 'select', regex: /SELECT\b/iy },
  { key: 'from', regex: /FROM\b/iy },
  { key: 'where', regex: /WHERE\b/iy },
  { key: 'with', regex: /WITH\b/iy },
  { key: 'groupBy', regex: /GROUP\s+BY\b/iy },
  { key: 'having', regex: /HAVING\b/iy },
  { key: 'orderBy', regex: /ORDER\s+BY\b/iy },
  { key: 'limit', regex: /LIMIT\b/iy },
  { key: 'offset', regex: /OFFSET\b/iy },
  { key: 'for', regex: /FOR\b/iy },
  { key: 'update', regex: /UPDATE\b/iy }
];

const AGGREGATE_FUNCTION = /\b(COUNT|COUNT_DISTINCT|SUM|AVG|MIN|MAX)\s*\(/i;
const WORD_CHAR = /[A-Za-z0-9_]/;

export const AGGREGATE_FUNCTIONS = ['COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX'];

export const DATE_LITERALS = [
  'TODAY',
  'YESTERDAY',
  'TOMORROW',
  'LAST_WEEK',
  'THIS_WEEK',
  'NEXT_WEEK',
  'LAST_MONTH',
  'THIS_MONTH',
  'NEXT_MONTH',
  'LAST_90_DAYS',
  'NEXT_90_DAYS',
  'THIS_QUARTER',
  'LAST_QUARTER',
  'NEXT_QUARTER',
  'THIS_YEAR',
  'LAST_YEAR',
  'NEXT_YEAR',
  'LAST_N_DAYS:',
  'NEXT_N_DAYS:',
  'LAST_N_MONTHS:',
  'NEXT_N_MONTHS:'
];

const CLAUSE_KEYWORDS = {
  select: ['FROM', 'TYPEOF'],
  fromAfterObject: ['WHERE', 'GROUP BY', 'ORDER BY', 'LIMIT', 'OFFSET', 'WITH SECURITY_ENFORCED', 'FOR VIEW', 'USING SCOPE'],
  where: ['AND', 'OR', 'NOT', 'LIKE', 'IN', 'NOT IN', 'INCLUDES', 'EXCLUDES', 'NULL', 'TRUE', 'FALSE', 'GROUP BY', 'ORDER BY', 'LIMIT'],
  groupBy: ['HAVING', 'ORDER BY', 'LIMIT', 'ROLLUP', 'CUBE'],
  having: ['AND', 'OR', 'NOT', 'ORDER BY', 'LIMIT'],
  orderBy: ['ASC', 'DESC', 'NULLS FIRST', 'NULLS LAST', 'LIMIT', 'OFFSET'],
  limit: ['OFFSET'],
  offset: [],
  with: ['SECURITY_ENFORCED', 'USER_MODE', 'SYSTEM_MODE', 'GROUP BY', 'ORDER BY', 'LIMIT']
};

const NUMERIC_TYPES = new Set(['INTEGER', 'DOUBLE', 'CURRENCY', 'PERCENT', 'LONG']);
const TEXT_LIKE_TYPES = new Set(['STRING', 'PICKLIST', 'MULTIPICKLIST', 'EMAIL', 'PHONE', 'URL', 'ID', 'REFERENCE', 'COMBOBOX', 'TEXTAREA', 'ENCRYPTEDSTRING']);

// ---------------------------------------------------------------------------------------------
// Scanning and parsing
// ---------------------------------------------------------------------------------------------

/**
 * Finds the clause keywords at parenthesis depth 0, outside string literals.
 * @returns {Array} [{ key, start, end }] in text order (end = index after the keyword).
 */
export function findTopLevelClauses(text) {
  const found = [];
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuote) {
      if (char === '\\') i++;
      else if (char === "'") inQuote = false;
      continue;
    }
    if (char === "'") {
      inQuote = true;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && /[A-Za-z]/.test(char) && (i === 0 || !WORD_CHAR.test(text[i - 1]))) {
      for (const clause of CLAUSES) {
        clause.regex.lastIndex = i;
        const match = clause.regex.exec(text);
        if (match) {
          found.push({ key: clause.key, start: i, end: i + match[0].length });
          i += match[0].length - 1;
          break;
        }
      }
    }
  }
  return found;
}

/**
 * Splits a SOQL statement into its top-level clauses.
 * @returns {Object} { select, from, where, with, groupBy, having, orderBy, limit, offset, for,
 *   objectApiName, clauses } - clause texts are trimmed, missing ones undefined.
 */
export function parseSoql(text = '') {
  const source = text.replace(/;\s*$/, '');
  const clauses = findTopLevelClauses(source);
  const parsed = { clauses };
  clauses.forEach((clause, index) => {
    const next = clauses[index + 1];
    if (parsed[clause.key] === undefined) {
      parsed[clause.key] = source.slice(clause.end, next ? next.start : source.length).trim();
    }
  });
  parsed.objectApiName = parsed.from ? parsed.from.split(/[\s,]+/)[0] : undefined;
  return parsed;
}

/** Splits on a separator at parenthesis depth 0, outside quotes. */
export function splitTopLevel(text = '', separator = ',') {
  const parts = [];
  let depth = 0;
  let inQuote = false;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuote) {
      current += char;
      if (char === '\\') {
        current += text[++i] ?? '';
      } else if (char === "'") {
        inQuote = false;
      }
      continue;
    }
    if (char === "'") inQuote = true;
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function isCountOnlyQuery(text = '') {
  return /^\s*select\s+count\s*\(\s*\)\s+from\b/i.test(text);
}

export function isAggregateQuery(text = '') {
  const parsed = parseSoql(text);
  if (parsed.groupBy !== undefined) return true;
  const selectItems = splitTopLevel(parsed.select || '').filter((item) => !item.startsWith('('));
  return !isCountOnlyQuery(text) && selectItems.some((item) => AGGREGATE_FUNCTION.test(item));
}

// ---------------------------------------------------------------------------------------------
// Query rewriting
// ---------------------------------------------------------------------------------------------

function replaceOrInsertLimit(text, parsed, limit) {
  const source = text.replace(/;\s*$/, '').trimEnd();
  const limitClause = parsed.clauses.find((clause) => clause.key === 'limit');
  if (limitClause) {
    const next = parsed.clauses[parsed.clauses.indexOf(limitClause) + 1];
    const end = next ? next.start : source.length;
    return `${source.slice(0, limitClause.end)} ${limit}${next ? ' ' : ''}${source.slice(end)}`.trimEnd();
  }
  const after = parsed.clauses.find((clause) => ['offset', 'for', 'update'].includes(clause.key));
  if (after) {
    return `${source.slice(0, after.start).trimEnd()} LIMIT ${limit} ${source.slice(after.start)}`;
  }
  return `${source} LIMIT ${limit}`;
}

/**
 * Caps a record query at maxRows + 1 rows (one extra to tell "exactly maxRows" from "more"),
 * keeping a smaller LIMIT the user typed. Aggregate and COUNT() queries are left alone.
 * @returns {Object} { soql, isCapped } - isCapped means the LIMIT was added or lowered.
 */
export function applyDisplayLimit(text, maxRows) {
  if (isCountOnlyQuery(text) || isAggregateQuery(text)) return { soql: text, isCapped: false };
  const parsed = parseSoql(text);
  const userLimit = parsed.limit !== undefined ? parseInt(parsed.limit, 10) : NaN;
  if (!Number.isNaN(userLimit) && userLimit <= maxRows) return { soql: text, isCapped: false };
  return { soql: replaceOrInsertLimit(text, parsed, maxRows + 1), isCapped: true };
}

/**
 * Whether "export all" can page through the query by Id (keyset pagination): a plain record query
 * with no ordering other than Id, no OFFSET, no GROUP BY.
 */
export function canPageById(text) {
  if (isCountOnlyQuery(text) || isAggregateQuery(text)) return false;
  const parsed = parseSoql(text);
  if (!parsed.select || !parsed.objectApiName || parsed.offset !== undefined || parsed.for !== undefined) return false;
  return parsed.orderBy === undefined || /^Id(\s+ASC)?$/i.test(parsed.orderBy);
}

/** The user's own LIMIT, or undefined. */
export function getQueryLimit(text) {
  const limit = parseInt(parseSoql(text).limit, 10);
  return Number.isNaN(limit) ? undefined : limit;
}

/**
 * One page of an Id-ordered export: the user's SELECT/FROM/WHERE/WITH, plus "Id > lastId",
 * ORDER BY Id and a LIMIT. Id is added to the SELECT list if missing (it's needed for the next
 * page) - the caller drops it from the output again when it wasn't asked for.
 */
export function buildKeysetPageQuery(text, lastId, pageSize) {
  const parsed = parseSoql(text);
  const selectItems = splitTopLevel(parsed.select);
  const hasId = selectItems.some((item) => /^Id$/i.test(item));
  const select = hasId ? parsed.select : `Id, ${parsed.select}`;
  const conditions = [];
  if (parsed.where) conditions.push(`(${parsed.where})`);
  if (lastId) conditions.push(`Id > '${lastId}'`);
  const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
  const withClause = parsed.with ? ` WITH ${parsed.with}` : '';
  return `SELECT ${select} FROM ${parsed.from}${where}${withClause} ORDER BY Id LIMIT ${pageSize}`;
}

function stripWrapper(item) {
  const match = /^(?:toLabel|FORMAT|convertCurrency|convertTimezone|DAY_ONLY|CALENDAR_\w+|FISCAL_\w+|DAY_IN_\w+|WEEK_IN_\w+|HOUR_IN_DAY)\s*\(\s*([\w.]+)\s*\)/i.exec(item);
  return match ? match[1] : item;
}

/**
 * Orders result columns the way the SELECT list was written. Apex returns keys alphabetically;
 * aggregate results name unaliased functions expr0, expr1... and grouped relationship fields by
 * their last segment. Keys the SELECT list doesn't explain (e.g. Owner.Id, which Salesforce adds
 * when Owner.Name is queried) are dropped - unless nothing matched at all (FIELDS(ALL) and the
 * like), when every returned key is kept.
 */
export function orderColumns(returnedKeys = [], selectText = '', isAggregate = false) {
  const remaining = new Map(returnedKeys.map((key) => [key.toLowerCase(), key]));
  const ordered = [];
  let exprIndex = 0;
  splitTopLevel(selectText).forEach((rawItem) => {
    if (rawItem.startsWith('(') || /^TYPEOF\b/i.test(rawItem)) return;
    let expected;
    const aliasMatch = /^(.*\))\s+(\w+)$/.exec(rawItem) || (isAggregate ? /^([\w.]+)\s+(\w+)$/.exec(rawItem) : null);
    const item = aliasMatch ? aliasMatch[1] : rawItem;
    if (AGGREGATE_FUNCTION.test(item)) {
      expected = aliasMatch ? aliasMatch[2] : `expr${exprIndex++}`;
    } else {
      const field = stripWrapper(item);
      expected = aliasMatch && isAggregate ? aliasMatch[2] : isAggregate ? field.split('.').pop() : field;
    }
    const key = remaining.get(expected.toLowerCase());
    if (key !== undefined) {
      ordered.push(key);
      remaining.delete(expected.toLowerCase());
    }
  });
  return ordered.length ? ordered : [...remaining.values()];
}

// ---------------------------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------------------------

function findScope(text, cursor) {
  // The innermost "( SELECT ..." that contains the cursor is the query being typed (a semi-join
  // or child subquery); otherwise it's the whole text.
  let depth = 0;
  let inQuote = false;
  const opens = [];
  for (let i = 0; i < cursor; i++) {
    const char = text[i];
    if (inQuote) {
      if (char === '\\') i++;
      else if (char === "'") inQuote = false;
      continue;
    }
    if (char === "'") inQuote = true;
    else if (char === '(') opens.push(i);
    else if (char === ')') opens.pop();
  }
  depth = opens.length;
  for (let index = opens.length - 1; index >= 0; index--) {
    const start = opens[index] + 1;
    if (/^\s*SELECT\b/i.test(text.slice(start))) {
      let level = 0;
      let end = text.length;
      for (let i = start; i < text.length; i++) {
        if (text[i] === '(') level++;
        if (text[i] === ')') {
          if (level === 0) {
            end = i;
            break;
          }
          level--;
        }
      }
      return { start, end, depth };
    }
  }
  return { start: 0, end: text.length, depth };
}

function isInsideQuote(text) {
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    if (inQuote && text[i] === '\\') i++;
    else if (text[i] === "'") inQuote = !inQuote;
  }
  return inQuote;
}

/**
 * Works out what's being typed at the cursor.
 * @returns {Object} { clause, token, tokenStart, tokenEnd, objectApiName, path, partial,
 *   valueField, operator, isQuoted, hasObject }
 *   clause: select | from | where | groupBy | having | orderBy | limit | offset | with | start
 *   path: relationship segments before the partial word, e.g. ['Account', 'Owner'] for
 *   "Account.Owner.Na"; partial: the word being typed ("Na").
 */
export function getCompletionContext(text, cursor = text.length) {
  const scope = findScope(text, cursor);
  const scopeText = text.slice(scope.start, scope.end);
  const relativeCursor = cursor - scope.start;
  const beforeCursor = scopeText.slice(0, relativeCursor);

  const inQuote = isInsideQuote(beforeCursor);
  let tokenStart = relativeCursor;
  if (inQuote) {
    tokenStart = beforeCursor.lastIndexOf("'") + 1;
  } else {
    while (tokenStart > 0 && /[A-Za-z0-9_.:]/.test(scopeText[tokenStart - 1])) tokenStart--;
  }
  let tokenEnd = relativeCursor;
  if (!inQuote) {
    while (tokenEnd < scopeText.length && WORD_CHAR.test(scopeText[tokenEnd])) tokenEnd++;
  }
  const token = scopeText.slice(tokenStart, relativeCursor);

  const clauses = findTopLevelClauses(scopeText);
  const current = [...clauses].reverse().find((clause) => clause.end <= tokenStart);
  const parsed = parseSoql(scopeText);
  const context = {
    clause: current ? current.key : 'start',
    token,
    tokenStart: scope.start + tokenStart,
    tokenEnd: scope.start + tokenEnd,
    objectApiName: parsed.objectApiName,
    isQuoted: inQuote,
    isSubquery: scope.start > 0
  };

  const segments = token.split('.');
  context.partial = inQuote ? token : segments.pop();
  context.path = inQuote ? [] : segments;

  if (context.clause === 'from') {
    const fromText = scopeText.slice(current.end, tokenStart);
    context.hasObject = /\w/.test(fromText);
  }

  if (context.clause === 'where' || context.clause === 'having') {
    const clauseText = scopeText.slice(current.end, tokenStart);
    const valueMatch = /([\w.]+)\s*(=|!=|<>|<=|>=|<|>|\bLIKE|\bNOT\s+IN|\bIN|\bINCLUDES|\bEXCLUDES)\s*\(?\s*(?:'[^']*'\s*,\s*|[\w.:-]+\s*,\s*)*'?$/i.exec(clauseText);
    if (valueMatch) {
      context.valueField = valueMatch[1];
      context.operator = valueMatch[2].toUpperCase().replace(/\s+/g, ' ');
    }
  }
  return context;
}

function lower(value) {
  return String(value || '').toLowerCase();
}

/**
 * Follows a relationship path (e.g. ['Account', 'Owner']) from an object to the object whose
 * fields should be suggested. Returns { objectApiName } or { missing } naming an object that has
 * to be described first, or {} when the path doesn't resolve.
 */
export function resolveRelationshipPath(rootObject, path, describeCache) {
  let objectApiName = rootObject;
  for (const segment of path) {
    const fields = describeCache.get(lower(objectApiName));
    if (!fields) return { missing: objectApiName };
    const field = fields.find((candidate) => lower(candidate.relationshipName) === lower(segment));
    if (!field || !field.referenceTo?.length) return {};
    objectApiName = field.referenceTo[0];
  }
  return describeCache.get(lower(objectApiName)) ? { objectApiName } : { missing: objectApiName };
}

function findField(rootObject, fieldPath, describeCache) {
  const segments = String(fieldPath).split('.');
  const name = segments.pop();
  const resolved = resolveRelationshipPath(rootObject, segments, describeCache);
  if (!resolved.objectApiName) return undefined;
  return describeCache.get(lower(resolved.objectApiName)).find((field) => lower(field.name) === lower(name));
}

function rankAndFilter(items, partial) {
  const needle = lower(partial);
  if (!needle) return items;
  const starts = [];
  const contains = [];
  items.forEach((item) => {
    const value = lower(item.value);
    const label = lower(item.detail);
    if (value.startsWith(needle)) starts.push(item);
    else if (value.includes(needle) || label.includes(needle)) contains.push(item);
  });
  // Shortest prefix match first, so "Acc" offers Account before AccountContactRelation and
  // AcceptedEventRelation - the closest match is what Tab accepts.
  starts.sort((a, b) => a.value.length - b.value.length || a.value.localeCompare(b.value));
  return [...starts, ...contains];
}

function keywordItems(keywords) {
  return keywords.map((keyword) => ({ value: keyword, label: keyword, detail: 'keyword', kind: 'keyword' }));
}

function fieldItems(fields, clause) {
  const items = [];
  fields.forEach((field) => {
    if (clause === 'groupBy' && !field.groupable) return;
    if (clause === 'orderBy' && !field.sortable) return;
    if ((clause === 'where' || clause === 'having') && field.filterable === false) return;
    items.push({ value: field.name, label: field.name, detail: `${field.label} · ${lower(field.type)}`, kind: 'field' });
    if (field.relationshipName && field.referenceTo?.length) {
      items.push({
        value: `${field.relationshipName}.`,
        label: `${field.relationshipName}.`,
        detail: `→ ${field.referenceTo.join(', ')}`,
        kind: 'relationship'
      });
    }
  });
  return items.sort((a, b) => a.value.localeCompare(b.value));
}

function valueItems(field, operator) {
  if (!field) return [];
  const type = field.type;
  const items = [];
  if (field.picklistValues?.length) {
    field.picklistValues.forEach((value) => items.push({ value: `'${value}'`, label: value, detail: 'picklist value', kind: 'value', raw: value }));
  }
  if (type === 'BOOLEAN') items.push(...['true', 'false'].map((value) => ({ value, label: value, detail: 'boolean', kind: 'value' })));
  if (type === 'DATE' || type === 'DATETIME') {
    items.push(...DATE_LITERALS.map((value) => ({ value, label: value, detail: 'date literal', kind: 'value' })));
  }
  if (operator === '=' || operator === '!=' || operator === '<>') items.push({ value: 'null', label: 'null', detail: 'no value', kind: 'value' });
  return items;
}

/**
 * Suggestions for a completion context.
 * @param {Object} context - From getCompletionContext.
 * @param {Object} data - { objects: [{ apiName, label }], describeCache: Map(lowercase api name ->
 *   fields from InspectorNativeSoqlRunner.describeFields) }.
 * @returns {Object} { items: [{ value, label, detail, kind }], missing } - missing names an object
 *   to describe before field suggestions can be shown.
 */
export function buildSuggestions(context, { objects = [], describeCache = new Map() } = {}) {
  const { clause, partial } = context;
  let items = [];
  let missing;

  if (context.isQuoted && !context.valueField) return { items: [] };

  if (clause === 'start') {
    items = keywordItems(['SELECT']);
  } else if (clause === 'from' && !context.hasObject) {
    items = objects.map((object) => ({ value: object.apiName, label: object.apiName, detail: object.label, kind: 'object' }));
  } else if (clause === 'from') {
    items = keywordItems(CLAUSE_KEYWORDS.fromAfterObject);
  } else if (clause === 'limit' || clause === 'offset') {
    items = keywordItems(CLAUSE_KEYWORDS[clause]);
  } else if (context.valueField && context.objectApiName) {
    const resolved = resolveRelationshipPath(context.objectApiName, context.valueField.split('.').slice(0, -1), describeCache);
    if (resolved.missing) {
      missing = resolved.missing;
    } else {
      items = valueItems(findField(context.objectApiName, context.valueField, describeCache), context.operator);
      if (context.isQuoted) items = items.filter((item) => item.raw !== undefined).map((item) => ({ ...item, value: item.raw }));
    }
  } else if (context.objectApiName) {
    const resolved = resolveRelationshipPath(context.objectApiName, context.path, describeCache);
    if (resolved.missing) missing = resolved.missing;
    if (resolved.objectApiName) items = fieldItems(describeCache.get(lower(resolved.objectApiName)), clause);
    if (!context.path.length) {
      if (clause === 'select' || clause === 'having' || clause === 'orderBy') {
        items.push(...AGGREGATE_FUNCTIONS.map((fn) => ({ value: `${fn}(`, label: `${fn}()`, detail: 'aggregate function', kind: 'function' })));
      }
      if (clause === 'select' && !context.isSubquery) items.push({ value: '(SELECT', label: '(SELECT ...)', detail: 'child relationship subquery', kind: 'keyword' });
      items.push(...keywordItems(CLAUSE_KEYWORDS[clause] || []));
    }
  } else if (clause === 'select') {
    items = keywordItems(CLAUSE_KEYWORDS.select);
  }

  return { items: rankAndFilter(items, partial), missing };
}

/**
 * Inserts a suggestion, replacing the word being typed.
 * @returns {Object} { text, cursor }
 */
export function applySuggestion(text, context, item) {
  // Keep any relationship path already typed ("Account.Ow" -> replace only "Ow").
  const prefixLength = context.isQuoted || !context.path.length ? 0 : context.path.join('.').length + 1;
  let before = text.slice(0, context.tokenStart + prefixLength);
  let after = text.slice(context.tokenEnd);
  let insert = item.value;

  if (context.isQuoted) {
    if (after.startsWith("'")) after = after.slice(1);
    insert = `${insert}'`;
  }
  if (item.kind === 'keyword' && /^FROM$/i.test(item.value)) {
    // "SELECT Id, Name, |" + FROM -> "SELECT Id, Name FROM"
    before = before.replace(/,\s*$/, ' ');
  }
  const needsNoSpace = insert.endsWith('.') || insert.endsWith('(') || insert.endsWith(':');
  let suffix = '';
  if (!needsNoSpace && !/^\s/.test(after)) {
    suffix = context.clause === 'select' && item.kind === 'field' && !/^\s*FROM\b/i.test(after) ? ', ' : ' ';
  }
  return { text: `${before}${insert}${suffix}${after}`, cursor: before.length + insert.length + suffix.length };
}

// ---------------------------------------------------------------------------------------------
// Query Builder
// ---------------------------------------------------------------------------------------------

export const BUILDER_OPERATORS = [
  { value: '=', label: 'equals' },
  { value: '!=', label: 'not equal to' },
  { value: '<', label: 'less than' },
  { value: '<=', label: 'less or equal' },
  { value: '>', label: 'greater than' },
  { value: '>=', label: 'greater or equal' },
  { value: 'CONTAINS', label: 'contains' },
  { value: 'STARTS', label: 'starts with' },
  { value: 'LIKE', label: 'like (use % and _)' },
  { value: 'IN', label: 'in (comma separated)' },
  { value: 'NOT IN', label: 'not in (comma separated)' },
  { value: 'INCLUDES', label: 'includes (multi-select)' },
  { value: 'EXCLUDES', label: 'excludes (multi-select)' },
  { value: 'IS NULL', label: 'is blank' },
  { value: 'IS NOT NULL', label: 'is not blank' }
];

/** Which "function" choices a field of this type supports in the Query Builder. */
export function aggregateOptionsForField(field) {
  const type = field?.type;
  const options = [{ label: '— value —', value: '' }];
  if (field?.groupable) options.push({ label: 'Group by', value: 'GROUP' });
  if (type === 'TEXTAREA' || type === 'BASE64' || type === 'ENCRYPTEDSTRING') return options;
  options.push({ label: 'COUNT', value: 'COUNT' });
  if (type !== 'BOOLEAN') options.push({ label: 'COUNT_DISTINCT', value: 'COUNT_DISTINCT' });
  if (NUMERIC_TYPES.has(type)) {
    options.push({ label: 'SUM', value: 'SUM' }, { label: 'AVG', value: 'AVG' });
  }
  if (type !== 'BOOLEAN' && type !== 'MULTIPICKLIST') {
    options.push({ label: 'MIN', value: 'MIN' }, { label: 'MAX', value: 'MAX' });
  }
  return options;
}

function quote(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function formatScalar(type, raw) {
  const value = String(raw ?? '').trim();
  if (/^null$/i.test(value)) return 'null';
  if (NUMERIC_TYPES.has(type) && /^-?\d+(\.\d+)?$/.test(value)) return value;
  if (type === 'BOOLEAN' && /^(true|false)$/i.test(value)) return value.toLowerCase();
  if (type === 'DATE' || type === 'DATETIME') {
    if (/^[A-Z_]+(:\d+)?$/i.test(value)) return value.toUpperCase();
    if (type === 'DATE' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    if (type === 'DATETIME' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00Z`;
    if (type === 'DATETIME' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(value)) return value;
  }
  return quote(value);
}

/** Formats one Query Builder condition as SOQL, or undefined while it's incomplete. */
export function buildCondition(condition, field) {
  if (!condition.field || !condition.operator) return undefined;
  const type = field?.type;
  const raw = condition.value ?? '';
  switch (condition.operator) {
    case 'IS NULL':
      return `${condition.field} = null`;
    case 'IS NOT NULL':
      return `${condition.field} != null`;
    case 'CONTAINS':
      return `${condition.field} LIKE ${quote(`%${raw}%`)}`;
    case 'STARTS':
      return `${condition.field} LIKE ${quote(`${raw}%`)}`;
    case 'LIKE':
      return `${condition.field} LIKE ${quote(raw)}`;
    case 'IN':
    case 'NOT IN':
    case 'INCLUDES':
    case 'EXCLUDES': {
      const values = String(raw)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (!values.length) return undefined;
      const format = condition.operator === 'INCLUDES' || condition.operator === 'EXCLUDES' ? quote : (value) => formatScalar(type, value);
      return `${condition.field} ${condition.operator} (${values.map(format).join(', ')})`;
    }
    default:
      if (String(raw).trim() === '' && !TEXT_LIKE_TYPES.has(type)) return undefined;
      return `${condition.field} ${condition.operator} ${formatScalar(type, raw)}`;
  }
}

function aliasFor(fn, fieldName) {
  return `${fn.toLowerCase()}_${fieldName.replace(/\W+/g, '_')}`;
}

/**
 * Builds SOQL from the Query Builder's model.
 * @param {Object} model - { objectApiName, fields: [{ name, aggregate }], countRecords,
 *   conditions: [{ field, operator, value }], conditionLogic: 'AND' | 'OR',
 *   orderBy: { field, direction, nulls }, limit }
 * @param {Map} fieldsByName - lowercase field name -> field description (for value formatting).
 * @returns {Object} { soql, notes } - notes explain anything the builder added on its own.
 */
export function buildSoqlFromModel(model, fieldsByName = new Map()) {
  if (!model?.objectApiName) return { soql: '', notes: [] };
  const notes = [];
  const fields = model.fields || [];
  const functionFields = fields.filter((field) => field.aggregate && field.aggregate !== 'GROUP');
  const hasAggregate = functionFields.length > 0 || (model.countRecords && fields.length > 0);

  const selectItems = [];
  const groupBy = [];
  fields.forEach((field) => {
    if (field.aggregate && field.aggregate !== 'GROUP') {
      selectItems.push(`${field.aggregate}(${field.name}) ${aliasFor(field.aggregate, field.name)}`);
      return;
    }
    selectItems.push(field.name);
    if (field.aggregate === 'GROUP' || hasAggregate) groupBy.push(field.name);
  });
  if (hasAggregate && fields.some((field) => !field.aggregate)) {
    notes.push('Fields without a function are grouped (GROUP BY), because the query uses an aggregate function.');
  }
  if (!hasAggregate && groupBy.length) {
    notes.push('Grouping without a function returns one row per distinct value.');
  }
  if (model.countRecords && fields.length) selectItems.push('COUNT(Id) record_count');

  let soql = selectItems.length ? `SELECT ${selectItems.join(', ')}` : model.countRecords ? 'SELECT COUNT()' : 'SELECT Id';
  soql += ` FROM ${model.objectApiName}`;

  const conditions = (model.conditions || [])
    .map((condition) => buildCondition(condition, fieldsByName.get(lower(condition.field))))
    .filter(Boolean);
  if (conditions.length) soql += ` WHERE ${conditions.join(` ${model.conditionLogic === 'OR' ? 'OR' : 'AND'} `)}`;
  if (groupBy.length) soql += ` GROUP BY ${groupBy.join(', ')}`;
  if (model.orderBy?.field) {
    soql += ` ORDER BY ${model.orderBy.field} ${model.orderBy.direction === 'DESC' ? 'DESC' : 'ASC'}`;
    if (model.orderBy.nulls) soql += ` NULLS ${model.orderBy.nulls}`;
  }
  const limit = parseInt(model.limit, 10);
  if (limit > 0) soql += ` LIMIT ${limit}`;
  return { soql, notes };
}

// ---------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------

/** Adds a query to the front of a most-recent-first history, without duplicates. */
export function addToHistory(history, soql, max = 20) {
  const trimmed = String(soql || '').trim();
  if (!trimmed) return history;
  return [trimmed, ...history.filter((entry) => entry !== trimmed)].slice(0, max);
}
