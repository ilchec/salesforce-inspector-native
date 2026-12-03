/**
 * Pure helpers for the Permission Risk tab. The Apex side (InspectorNativePermissionRisk) only
 * reports facts - who holds which dangerous permission, through what, since when; everything
 * judgement-like (the traffic light) happens here so it can be unit tested and the thresholds can
 * be changed in the UI without a server round trip.
 *
 * The rules, in order:
 * - Admins (profile grants Modify All Data) are expected to hold powerful permissions: green.
 * - A non-admin holding a Critical or High permission is at least amber. It's red when it has been
 *   held longer than the "too long" threshold with no expiry date set - a standing grant nobody is
 *   going to remove.
 * - A non-admin holding a Medium permission is green until the threshold, then amber if it has no
 *   expiry.
 * - A dormant account (no login for the dormant threshold, or never logged in) moves the rating up
 *   one step: an unused account holding power is an easy target.
 * - Salesforce-managed system users (Automated Process, Platform Integration User...) never log in
 *   and their permissions come with the org, so they're at most amber and never "dormant".
 */

export const STATUS_RED = 'red';
export const STATUS_AMBER = 'amber';
export const STATUS_GREEN = 'green';

export const DEFAULT_THRESHOLDS = Object.freeze({ maxDays: 30, dormantDays: 90 });

const STATUS_RANK = { [STATUS_RED]: 0, [STATUS_AMBER]: 1, [STATUS_GREEN]: 2 };
const SEVERITY_RANK = { Critical: 0, High: 1, Medium: 2 };
const STATUS_LABELS = { [STATUS_RED]: 'Red', [STATUS_AMBER]: 'Amber', [STATUS_GREEN]: 'Green' };
const DAY_MS = 24 * 60 * 60 * 1000;

export function daysBetween(from, to) {
  if (!from) return null;
  const start = new Date(from).getTime();
  if (Number.isNaN(start)) return null;
  return Math.max(0, Math.floor((new Date(to).getTime() - start) / DAY_MS));
}

function escalate(status) {
  return status === STATUS_GREEN ? STATUS_AMBER : STATUS_RED;
}

/**
 * Rates one row. Returns { status, reasons } - reasons are short sentences that explain the colour
 * (shown in the table, so an admin can see why without knowing the rules).
 * @param {Object} row - A RiskRow from Apex.
 * @param {String} severity - Critical | High | Medium.
 * @param {Object} thresholds - { maxDays, dormantDays }.
 * @param {Date} now
 */
export function rateRow(row, severity, thresholds = DEFAULT_THRESHOLDS, now = new Date()) {
  const maxDays = Number(thresholds.maxDays) || DEFAULT_THRESHOLDS.maxDays;
  const dormantDays = Number(thresholds.dormantDays) || DEFAULT_THRESHOLDS.dormantDays;
  const daysHeld = daysBetween(row.heldSince, now);
  const daysSinceLogin = daysBetween(row.lastLoginDate, now);
  const isDormant = daysSinceLogin === null || daysSinceLogin > dormantDays;
  const expiresAt = row.expirationDate ? new Date(row.expirationDate) : null;
  const hasExpiry = expiresAt !== null && expiresAt.getTime() > new Date(now).getTime();
  const heldTooLong = daysHeld !== null && daysHeld > maxDays;
  const reasons = [];
  let status;

  if (row.isAdmin) {
    status = STATUS_GREEN;
    reasons.push('Admin (profile grants Modify All Data) - expected.');
  } else if (severity === 'Critical' || severity === 'High') {
    if (heldTooLong && !hasExpiry) {
      status = STATUS_RED;
      reasons.push(`Non-admin has held this ${severity.toLowerCase()} permission for ${daysHeld} days with no expiry date.`);
    } else {
      status = STATUS_AMBER;
      reasons.push(
        hasExpiry
          ? `Non-admin with a ${severity.toLowerCase()} permission - time-limited, expires in ${daysBetween(now, expiresAt)} days.`
          : `Non-admin with a ${severity.toLowerCase()} permission - granted ${daysHeld ?? '?'} days ago.`
      );
    }
  } else if (heldTooLong && !hasExpiry) {
    status = STATUS_AMBER;
    reasons.push(`Held for ${daysHeld} days with no expiry date.`);
  } else {
    status = STATUS_GREEN;
    reasons.push(hasExpiry ? 'Time-limited grant.' : 'Recently granted.');
  }

  if (row.isSystemUser) {
    if (status === STATUS_RED) status = STATUS_AMBER;
    reasons.push('Salesforce-managed system user - it does not log in, and its permissions come with the org.');
  } else if (isDormant) {
    status = escalate(status);
    reasons.push(daysSinceLogin === null ? 'User has never logged in.' : `User hasn't logged in for ${daysSinceLogin} days.`);
  }
  return { status, reasons, daysHeld, daysSinceLogin };
}

/**
 * Joins report rows with their permission definitions and ratings, ready for display.
 * @param {Object} report - RiskReport from Apex ({ permissions, rows }).
 */
export function buildRatedRows(report, thresholds = DEFAULT_THRESHOLDS, now = new Date()) {
  const permissionsByName = new Map((report?.permissions || []).map((permission) => [permission.apiName, permission]));
  return (report?.rows || []).map((row) => {
    const permission = permissionsByName.get(row.permissionApiName) || {};
    const severity = permission.severity || 'Medium';
    const rating = rateRow(row, severity, thresholds, now);
    return {
      ...row,
      permissionLabel: permission.label || row.permissionApiName,
      permissionDescription: permission.description || '',
      severity,
      status: rating.status,
      statusLabel: STATUS_LABELS[rating.status],
      reasonText: rating.reasons.join(' '),
      daysHeld: rating.daysHeld,
      daysSinceLogin: rating.daysSinceLogin
    };
  });
}

export function summarize(ratedRows) {
  const summary = { red: 0, amber: 0, green: 0, users: 0, redUsers: 0 };
  const users = new Set();
  const redUsers = new Set();
  ratedRows.forEach((row) => {
    summary[row.status] += 1;
    users.add(row.userId);
    if (row.status === STATUS_RED) redUsers.add(row.userId);
  });
  summary.users = users.size;
  summary.redUsers = redUsers.size;
  return summary;
}

/**
 * @param {Object} filters - { status, severity, permission, search, hideAdmins, hideSystemUsers }.
 *   Empty means all.
 */
export function filterRows(rows, filters = {}) {
  const search = (filters.search || '').trim().toLowerCase();
  return rows.filter(
    (row) =>
      (!filters.status || row.status === filters.status) &&
      (!filters.severity || row.severity === filters.severity) &&
      (!filters.permission || row.permissionApiName === filters.permission) &&
      (!filters.hideAdmins || !row.isAdmin) &&
      (!filters.hideSystemUsers || !row.isSystemUser) &&
      (!search ||
        [row.fullName, row.username, row.profileName, row.sourceName, row.permissionLabel].some((value) =>
          String(value || '')
            .toLowerCase()
            .includes(search)
        ))
  );
}

const SORT_VALUES = {
  status: (row) => STATUS_RANK[row.status],
  user: (row) => (row.fullName || '').toLowerCase(),
  profile: (row) => (row.profileName || '').toLowerCase(),
  permission: (row) => `${SEVERITY_RANK[row.severity]}${(row.permissionLabel || '').toLowerCase()}`,
  source: (row) => `${row.sourceType} ${row.sourceName || ''}`.toLowerCase(),
  daysHeld: (row) => row.daysHeld ?? -1,
  expires: (row) => (row.expirationDate ? new Date(row.expirationDate).getTime() : Number.MAX_SAFE_INTEGER),
  lastLogin: (row) => (row.lastLoginDate ? new Date(row.lastLoginDate).getTime() : 0)
};

/**
 * Sorts by the given column; ties fall back to status, then severity, then longest held - so the
 * default view puts the worst cases first.
 */
export function sortRows(rows, sortBy = 'status', direction = 'asc') {
  const primary = SORT_VALUES[sortBy] || SORT_VALUES.status;
  const sign = direction === 'desc' ? -1 : 1;
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...rows].sort(
    (a, b) =>
      sign * compare(primary(a), primary(b)) ||
      compare(STATUS_RANK[a.status], STATUS_RANK[b.status]) ||
      compare(SEVERITY_RANK[a.severity], SEVERITY_RANK[b.severity]) ||
      compare(b.daysHeld ?? -1, a.daysHeld ?? -1) ||
      compare(a.key, b.key)
  );
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function isoDate(value) {
  return value ? new Date(value).toISOString().slice(0, 10) : '';
}

export function buildRiskCsv(rows) {
  const headers = ['Status', 'User', 'Username', 'Profile', 'Admin', 'Permission', 'Severity', 'Granted Via', 'Source', 'Held Since', 'Days Held', 'Expires', 'Last Login', 'Reasons'];
  const lines = [headers.join(';')];
  rows.forEach((row) => {
    lines.push(
      [
        row.statusLabel,
        row.fullName,
        row.username,
        row.profileName,
        row.isAdmin ? 'Yes' : 'No',
        row.permissionLabel,
        row.severity,
        row.sourceType,
        row.sourceName,
        isoDate(row.heldSince),
        row.daysHeld,
        isoDate(row.expirationDate),
        isoDate(row.lastLoginDate),
        row.reasonText
      ]
        .map(csvCell)
        .join(';')
    );
  });
  return `${lines.join('\r\n')}\r\n`;
}
