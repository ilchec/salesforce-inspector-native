import recordChangeApex from '@salesforce/apex/InspectorNativeAuditLog.recordChange';
import { escapeCsvField } from 'c/inspectorNativeCsvUtils';

/**
 * Change log helpers shared by every tool that writes, plus the pure filtering and CSV helpers of
 * the Audit Logs tab.
 *
 * A tool calls logChange after a save with one item per thing it tried to write (a record, a
 * field, an assignment...). Logging never throws: a failed log must not turn a successful save
 * into an error, so the failure only goes to the console.
 */

export const TOOLS = [
  'Create Records',
  'Data Export & Query',
  'Data Masking',
  'Field Creator',
  'Picklist Manager',
  'Permissions and Groups',
  'FLS Matrix',
  'Debug Logs'
];

/**
 * Builds the entry sent to InspectorNativeAuditLog.recordChange.
 * @param {Object} change - { tool, action, target, summary, items: [{ name, recordId, operation, success, message }] }
 * @returns {Object} The entry, with every item reduced to the fields the log keeps.
 */
export function buildChangeEntry({ tool, action, target, summary, items = [] }) {
  return {
    tool,
    action,
    target: target ?? null,
    summary: summary ?? summarizeItems(action, items),
    items: items.map((item) => ({
      name: item.name == null ? null : String(item.name),
      recordId: item.recordId ?? null,
      operation: item.operation ?? null,
      success: item.success === true,
      message: item.message == null ? null : String(item.message)
    }))
  };
}

export function summarizeItems(action, items) {
  const succeeded = items.filter((item) => item.success === true).length;
  const failed = items.length - succeeded;
  return failed ? `${action}: ${succeeded} succeeded, ${failed} failed` : `${action}: ${succeeded} succeeded`;
}

/**
 * Records a change. Resolves to the new log Id, or undefined when there was nothing to log or
 * logging failed.
 */
export async function logChange(change) {
  if (!change?.items?.length) return undefined;
  try {
    return await recordChangeApex({ entryJson: JSON.stringify(buildChangeEntry(change)) });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn('Inspector Native could not write the change log entry', error);
    return undefined;
  }
}

/** Parses a log row's Details JSON; a damaged value gives an empty list. */
export function parseDetails(details) {
  if (!details) return [];
  try {
    const items = JSON.parse(details);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

function matchesSearch(values, searchTerm) {
  const term = (searchTerm || '').trim().toLowerCase();
  if (!term) return true;
  return values.some((value) => String(value ?? '').toLowerCase().includes(term));
}

export function filterChanges(rows, { status, searchTerm } = {}) {
  return rows.filter(
    (row) =>
      (!status || row.status === status) &&
      matchesSearch([row.name, row.userName, row.tool, row.action, row.target, row.summary, row.details], searchTerm)
  );
}

export function filterTrail(rows, { searchTerm } = {}) {
  return rows.filter((row) => matchesSearch([row.userName, row.delegateUser, row.section, row.action, row.display], searchTerm));
}

/** Distinct Setup sections in the rows, sorted, as combobox options after "All sections". */
export function sectionOptions(rows, selected) {
  const sections = new Set(rows.map((row) => row.section).filter(Boolean));
  if (selected) sections.add(selected);
  return [{ label: 'All sections', value: '' }, ...[...sections].sort().map((section) => ({ label: section, value: section }))];
}

function csvLine(values) {
  return values.map((value) => escapeCsvField(String(value ?? ''))).join(';');
}

function isoTime(value) {
  return value ? new Date(value).toISOString() : '';
}

export function buildChangesCsv(rows) {
  const lines = [csvLine(['Log', 'Date', 'User', 'Tool', 'Action', 'Target', 'Status', 'Succeeded', 'Failed', 'Summary', 'Details'])];
  rows.forEach((row) =>
    lines.push(
      csvLine([row.name, isoTime(row.createdDate), row.userName, row.tool, row.action, row.target, row.status, row.succeeded, row.failed, row.summary, row.details])
    )
  );
  return lines.join('\n');
}

export function buildTrailCsv(rows) {
  const lines = [csvLine(['Date', 'User', 'Delegate User', 'Section', 'Action', 'Details', 'Namespace'])];
  rows.forEach((row) => lines.push(csvLine([isoTime(row.createdDate), row.userName, row.delegateUser, row.section, row.action, row.display, row.namespace])));
  return lines.join('\n');
}
