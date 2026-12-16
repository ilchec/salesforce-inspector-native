/**
 * Debug log helpers for the Debug Logs tab: parseLog turns a log's text into the viewer's sections
 * (what ran, debug statements, queries, DML, errors, limits), plus filtering and formatting.
 *
 * A log line looks like "10:00:00.12 (1234567)|EVENT|field|field...": the time, the nanoseconds
 * since the request started, the event and its fields. A line without that prefix continues the
 * previous entry (multi-line debug messages, stack traces, limit blocks). The first line holds the
 * API version and the log levels.
 */

const LINE_PATTERN = /^(\d{1,2}:\d{2}:\d{2}\.\d+) \((\d+)\)\|([A-Z_]+)(?:\|(.*))?$/;
const HEADER_PATTERN = /^\d+\.\d+ /;
const RECORD_ID_PATTERN = /^0[0-9a-zA-Z]{14}([0-9a-zA-Z]{3})?$/;
const LIMIT_PATTERN = /^\s*(.+?):\s*(\d+) out of (\d+)/;
const MAX_CODE_UNITS = 5000;
const HIGH_LIMIT_PERCENT = 80;

export const ERROR_EVENTS = new Set(['EXCEPTION_THROWN', 'FATAL_ERROR', 'VALIDATION_FAIL', 'FLOW_ELEMENT_ERROR', 'CALLOUT_ERROR']);
const EVENT_CATEGORIES = {
  USER_DEBUG: 'debug',
  SOQL_EXECUTE_BEGIN: 'soql',
  SOQL_EXECUTE_END: 'soql',
  SOSL_EXECUTE_BEGIN: 'soql',
  SOSL_EXECUTE_END: 'soql',
  DML_BEGIN: 'dml',
  DML_END: 'dml',
  CODE_UNIT_STARTED: 'unit',
  CODE_UNIT_FINISHED: 'unit',
  CALLOUT_REQUEST: 'callout',
  CALLOUT_RESPONSE: 'callout'
};

/**
 * @param {string} event A log event, e.g. USER_DEBUG.
 * @returns {string} error, debug, soql, dml, unit, callout or other: used to colour log lines.
 */
export function eventCategory(event) {
  if (ERROR_EVENTS.has(event)) return 'error';
  return EVENT_CATEGORIES[event] ?? 'other';
}

/**
 * The name of a code unit from the fields after CODE_UNIT_STARTED:
 * "[EXTERNAL]|01p...|MyClass.myMethod()" gives "MyClass.myMethod()"; a trigger's name comes before
 * "__sfdc_trigger/..."; anonymous Apex, flows and validations have no Id and use the last field.
 * @param {string} detail The fields, joined by "|".
 * @returns {string|undefined} The name.
 */
export function codeUnitName(detail) {
  const parts = (detail ?? '').split('|');
  for (let i = 0; i < parts.length - 1; i++) {
    if (RECORD_ID_PATTERN.test(parts[i])) return parts[i + 1];
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i] && parts[i] !== '[EXTERNAL]') return parts[i];
  }
  return undefined;
}

// "[12]|rest" -> { line: '12', rest: 'rest' }; no "[n]" -> { line: undefined, rest: detail }.
function splitLineRef(detail) {
  const match = /^\[(\d+|EXTERNAL)\]\|?(.*)$/s.exec(detail ?? '');
  if (!match) return { line: undefined, rest: detail ?? '' };
  return { line: match[1] === 'EXTERNAL' ? undefined : match[1], rest: match[2] };
}

function nanosToMs(nanos) {
  return Math.round(nanos / 1e4) / 100;
}

/**
 * Splits a log into entries; continuation lines join the entry before them.
 * @param {string} text The log.
 * @returns {{ header: string, entries: Array<{ index, lineNumber, time, nanos, event, detail }> }}
 */
export function parseEntries(text) {
  const lines = (text ?? '').split(/\r?\n/);
  const entries = [];
  let header = '';
  lines.forEach((line, lineIndex) => {
    const match = LINE_PATTERN.exec(line);
    if (match) {
      entries.push({
        index: entries.length,
        lineNumber: lineIndex + 1,
        time: match[1],
        nanos: Number(match[2]),
        event: match[3],
        detail: match[4] ?? ''
      });
    } else if (entries.length) {
      const last = entries[entries.length - 1];
      last.detail = `${last.detail}\n${line}`;
    } else if (lineIndex === 0 && HEADER_PATTERN.test(line)) {
      header = line;
    } else if (line.trim()) {
      header = header ? `${header}\n${line}` : line;
    }
  });
  // Trailing blank lines belong to no entry.
  entries.forEach((entry) => {
    entry.detail = entry.detail.replace(/\n+$/, '');
  });
  return { header, entries };
}

/**
 * "67.0 APEX_CODE,FINEST;DB,INFO" -> { apiVersion: '67.0', levels: [{ category: 'APEX_CODE', level: 'FINEST' }, ...] }.
 * @param {string} header The log's first line.
 * @returns {{ apiVersion: string|undefined, levels: Array<{ category: string, level: string }> }}
 */
export function parseHeader(header) {
  const [apiVersion, levelText] = (header ?? '').split(' ');
  const levels = (levelText ?? '')
    .split(';')
    .filter(Boolean)
    .map((pair) => {
      const [category, level] = pair.split(',');
      return { category, level };
    });
  return { apiVersion: apiVersion || undefined, levels };
}

function parseLimitBlock(detail) {
  const [firstLine, ...rest] = detail.split('\n');
  const namespace = firstLine.split('|')[0].replace(/^\(|\)$/g, '') || 'default';
  const rows = [];
  rest.forEach((line) => {
    const match = LIMIT_PATTERN.exec(line);
    if (!match) return;
    const used = Number(match[2]);
    const max = Number(match[3]);
    const percent = max ? Math.round((used / max) * 100) : 0;
    rows.push({ name: match[1].trim(), used, max, percent, isHigh: percent >= HIGH_LIMIT_PERCENT });
  });
  return { namespace, rows };
}

/**
 * Parses a whole log for the viewer.
 * @param {string} text The log.
 * @returns {Object} { header, apiVersion, levels, entries, codeUnits, debugs, queries, queryGroups,
 *   dmls, errors, limits, eventCounts, totalMs, isTruncated }
 */
export function parseLog(text) {
  const { header, entries } = parseEntries(text);
  const result = {
    header,
    ...parseHeader(header),
    entries,
    codeUnits: [],
    debugs: [],
    queries: [],
    dmls: [],
    errors: [],
    limits: [],
    eventCounts: [],
    totalMs: 0,
    isTruncated: /\*{3} Skipped \d+ bytes of detailed log/.test(text ?? '') || /MAXIMUM DEBUG LOG SIZE REACHED/.test(text ?? '')
  };
  const stack = [];
  const openQueries = [];
  const openDmls = [];
  const counts = new Map();
  const limitsByNamespace = new Map();

  const current = () => stack[stack.length - 1];
  const unitName = () => current()?.name;

  entries.forEach((entry) => {
    counts.set(entry.event, (counts.get(entry.event) ?? 0) + 1);
    const { line, rest } = splitLineRef(entry.detail);
    switch (entry.event) {
      case 'CODE_UNIT_STARTED': {
        if (result.codeUnits.length >= MAX_CODE_UNITS) break;
        const unit = {
          key: `unit-${entry.index}`,
          name: codeUnitName(entry.detail) ?? 'Unknown',
          depth: stack.length,
          lineNumber: entry.lineNumber,
          startNanos: entry.nanos,
          endNanos: undefined,
          soql: 0,
          dml: 0,
          debug: 0,
          errors: 0
        };
        result.codeUnits.push(unit);
        stack.push(unit);
        break;
      }
      case 'CODE_UNIT_FINISHED': {
        const unit = stack.pop();
        if (unit) unit.endNanos = entry.nanos;
        break;
      }
      case 'USER_DEBUG': {
        const [level, ...messageParts] = rest.split('|');
        result.debugs.push({ key: `debug-${entry.index}`, lineNumber: entry.lineNumber, time: entry.time, line, level, message: messageParts.join('|'), codeUnit: unitName() });
        if (current()) current().debug++;
        break;
      }
      case 'SOQL_EXECUTE_BEGIN':
      case 'SOSL_EXECUTE_BEGIN': {
        const query = rest.replace(/^Aggregations:\d+\|/, '');
        const item = { key: `query-${entry.index}`, lineNumber: entry.lineNumber, line, query, rows: undefined, ms: undefined, startNanos: entry.nanos, codeUnit: unitName() };
        result.queries.push(item);
        openQueries.push(item);
        if (current()) current().soql++;
        break;
      }
      case 'SOQL_EXECUTE_END':
      case 'SOSL_EXECUTE_END': {
        const item = openQueries.pop();
        if (item) {
          const rows = /Rows:(\d+)/.exec(rest);
          item.rows = rows ? Number(rows[1]) : undefined;
          item.ms = nanosToMs(entry.nanos - item.startNanos);
        }
        break;
      }
      case 'DML_BEGIN': {
        const field = (name) => new RegExp(`${name}:([^|]*)`).exec(rest)?.[1];
        const item = {
          key: `dml-${entry.index}`,
          lineNumber: entry.lineNumber,
          line,
          operation: field('Op'),
          objectType: field('Type'),
          rows: Number(field('Rows') ?? 0),
          ms: undefined,
          startNanos: entry.nanos,
          codeUnit: unitName()
        };
        result.dmls.push(item);
        openDmls.push(item);
        if (current()) current().dml++;
        break;
      }
      case 'DML_END': {
        const item = openDmls.pop();
        if (item) item.ms = nanosToMs(entry.nanos - item.startNanos);
        break;
      }
      case 'LIMIT_USAGE_FOR_NS': {
        // The block is cumulative: the last one for a namespace has the totals.
        const block = parseLimitBlock(entry.detail);
        if (block.rows.length) limitsByNamespace.set(block.namespace, block);
        break;
      }
      default:
        if (ERROR_EVENTS.has(entry.event)) {
          const message = entry.event === 'FLOW_ELEMENT_ERROR' ? entry.detail.split('|')[0] : rest;
          result.errors.push({ key: `error-${entry.index}`, lineNumber: entry.lineNumber, time: entry.time, line, event: entry.event, message, codeUnit: unitName() });
          if (current()) current().errors++;
        }
    }
  });

  const lastNanos = entries.length ? entries[entries.length - 1].nanos : 0;
  result.totalMs = nanosToMs(lastNanos);
  result.codeUnits.forEach((unit) => {
    unit.isOpen = unit.endNanos === undefined;
    unit.ms = nanosToMs((unit.endNanos ?? lastNanos) - unit.startNanos);
  });
  result.queryGroups = groupQueries(result.queries);
  result.limits = [...limitsByNamespace.values()];
  result.eventCounts = [...counts.entries()].map(([event, count]) => ({ event, count })).sort((a, b) => a.event.localeCompare(b.event));
  return result;
}

/**
 * Same query text run more than once, most runs first: a query inside a loop shows up here.
 * @param {Array} queries parseLog's queries.
 * @returns {Array<{ key, query, count, rows, ms, firstLineNumber }>}
 */
export function groupQueries(queries) {
  const groups = new Map();
  queries.forEach((item) => {
    const text = item.query.replace(/\s+/g, ' ').trim();
    let group = groups.get(text);
    if (!group) {
      group = { key: `group-${groups.size}`, query: text, count: 0, rows: 0, ms: 0, firstLineNumber: item.lineNumber };
      groups.set(text, group);
    }
    group.count++;
    group.rows += item.rows ?? 0;
    group.ms = Math.round((group.ms + (item.ms ?? 0)) * 100) / 100;
  });
  return [...groups.values()].sort((a, b) => b.count - a.count || b.ms - a.ms);
}

/**
 * Entries matching the Log view's filters.
 * @param {Array} entries parseLog's entries.
 * @param {{ search?: string, event?: string, category?: string }} filters Text in the event or
 *   fields (case ignored), one event, or one category (see eventCategory).
 * @returns {Array} The matching entries.
 */
export function filterEntries(entries, { search, event, category } = {}) {
  const term = (search ?? '').trim().toLowerCase();
  return entries.filter(
    (entry) =>
      (!event || entry.event === event) &&
      (!category || eventCategory(entry.event) === category) &&
      (!term || entry.event.toLowerCase().includes(term) || entry.detail.toLowerCase().includes(term))
  );
}

/**
 * Logs matching the list's filters.
 * @param {Array} rows Log rows, with summary (from getLogSummaries) when read.
 * @param {{ search?: string, userId?: string, errorsOnly?: boolean, hideOwn?: boolean }} filters
 * @returns {Array} The matching rows.
 */
export function filterLogs(rows, { search, userId, errorsOnly, hideOwn } = {}) {
  const term = (search ?? '').trim().toLowerCase();
  return rows.filter((row) => {
    if (userId && row.userId !== userId) return false;
    if (errorsOnly && !hasError(row)) return false;
    if (hideOwn && isOwnLog(row)) return false;
    if (!term) return true;
    const haystack = [row.userName, row.operation, row.request, row.application, row.status, row.location, ...(row.summary?.codeUnits ?? []), row.summary?.errorText]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(term);
  });
}

// Salesforce stores "Success" in the traced user's language ("Erfolg", "Operación correcta"), and a
// failure as the error's text.
const ERROR_STATUS = /:|exception|error|failed|null object|limit/i;
const LONGEST_SUCCESS_STATUS = 40;

/**
 * @param {string} status An ApexLog status.
 * @returns {boolean} The status is an error's text, not a (translated) "Success".
 */
export function isErrorStatus(status) {
  return Boolean(status) && (status.length > LONGEST_SUCCESS_STATUS || ERROR_STATUS.test(status));
}

/**
 * @param {Object} row A log row.
 * @returns {boolean} The log failed, or its summary found an error.
 */
export function hasError(row) {
  return isErrorStatus(row.status) || Boolean(row.summary?.errorText);
}

const OWN_CODE = /\bInspectorNative/i;

/**
 * Tracing yourself also logs this app's own calls, such as the page it reads its API session from.
 * @param {Object} row A log row, with summary when read.
 * @returns {boolean} Only this app's code ran in the log.
 */
export function isOwnLog(row) {
  if (/\/apex\/InspectorNative/i.test(row.operation ?? '')) return true;
  const codeUnits = row.summary?.codeUnits ?? [];
  return codeUnits.length > 0 && codeUnits.every((unit) => OWN_CODE.test(unit));
}

/**
 * @param {number} bytes A size.
 * @returns {string} e.g. "512 B", "4.2 KB", "1.3 MB".
 */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @param {number} ms A duration.
 * @returns {string} e.g. "42 ms", "1.3 s", "2 min 5 s".
 */
export function formatDuration(ms) {
  const value = Number(ms) || 0;
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60000) return `${(value / 1000).toFixed(1)} s`;
  const minutes = Math.floor(value / 60000);
  const seconds = Math.round((value % 60000) / 1000);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

/**
 * @param {string|Date} expiration When a trace flag ends.
 * @param {Date} [now] The current time.
 * @returns {string} e.g. "45 min left", "3 h 10 min left", "Expired".
 */
export function formatTimeLeft(expiration, now = new Date()) {
  const minutes = Math.floor((new Date(expiration).getTime() - now.getTime()) / 60000);
  if (!(minutes > 0)) return minutes === 0 ? 'Less than a minute left' : 'Expired';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${minutes} min left`;
  return rest ? `${hours} h ${rest} min left` : `${hours} h left`;
}

/**
 * What the "What ran" column shows for a log.
 * @param {Object} row A log row, with summary when read.
 * @returns {{ title: string, more: string|undefined }} The first code units and how many more.
 */
export function describeWhatRan(row) {
  const units = row.summary?.codeUnits ?? [];
  if (!units.length) return { title: row.operation ?? '', more: undefined };
  const shown = units.slice(0, 2);
  const others = (row.summary.codeUnitCount ?? units.length) - shown.length;
  return { title: shown.join(', '), more: others > 0 ? `+${others} more` : undefined };
}
