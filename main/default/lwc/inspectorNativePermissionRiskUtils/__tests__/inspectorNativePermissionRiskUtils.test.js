import { buildRatedRows, buildRiskCsv, daysBetween, filterRows, rateRow, sortRows, summarize } from 'c/inspectorNativePermissionRiskUtils';

const NOW = new Date('2026-12-03T12:00:00Z');
const daysAgo = (days) => new Date(NOW.getTime() - days * 86400000).toISOString();
const daysAhead = (days) => new Date(NOW.getTime() + days * 86400000).toISOString();
const thresholds = { maxDays: 30, dormantDays: 90 };

const baseRow = (overrides = {}) => ({
  key: 'a:ModifyAllData',
  userId: 'u1',
  fullName: 'Pat Example',
  username: 'pat@example.com',
  profileName: 'Standard User',
  isAdmin: false,
  lastLoginDate: daysAgo(1),
  permissionApiName: 'ModifyAllData',
  sourceType: 'Permission Set',
  sourceName: 'Power Tools',
  heldSince: daysAgo(10),
  expirationDate: null,
  ...overrides
});

describe('daysBetween', () => {
  it('counts whole days and treats missing dates as unknown', () => {
    expect(daysBetween(daysAgo(5), NOW)).toBe(5);
    expect(daysBetween(null, NOW)).toBeNull();
    expect(daysBetween('nonsense', NOW)).toBeNull();
  });
});

describe('rateRow', () => {
  it('rates an active admin green', () => {
    expect(rateRow(baseRow({ isAdmin: true, heldSince: daysAgo(900) }), 'Critical', thresholds, NOW).status).toBe('green');
  });

  it('rates a dormant admin amber', () => {
    const rating = rateRow(baseRow({ isAdmin: true, lastLoginDate: daysAgo(200) }), 'Critical', thresholds, NOW);
    expect(rating.status).toBe('amber');
    expect(rating.reasons.join(' ')).toContain("hasn't logged in for 200 days");
  });

  it('rates a non-admin with a critical permission held too long without expiry red', () => {
    const rating = rateRow(baseRow({ heldSince: daysAgo(45) }), 'Critical', thresholds, NOW);
    expect(rating.status).toBe('red');
    expect(rating.reasons[0]).toContain('45 days with no expiry date');
  });

  it('rates a recent non-admin critical grant amber', () => {
    expect(rateRow(baseRow({ heldSince: daysAgo(5) }), 'High', thresholds, NOW).status).toBe('amber');
  });

  it('keeps a long-held but time-limited high grant amber', () => {
    const rating = rateRow(baseRow({ heldSince: daysAgo(100), expirationDate: daysAhead(3) }), 'High', thresholds, NOW);
    expect(rating.status).toBe('amber');
    expect(rating.reasons[0]).toContain('expires in 3 days');
  });

  it('treats an expiry date in the past as no expiry', () => {
    expect(rateRow(baseRow({ heldSince: daysAgo(100), expirationDate: daysAgo(1) }), 'High', thresholds, NOW).status).toBe('red');
  });

  it('rates medium permissions green until the threshold, then amber', () => {
    expect(rateRow(baseRow({ heldSince: daysAgo(10) }), 'Medium', thresholds, NOW).status).toBe('green');
    expect(rateRow(baseRow({ heldSince: daysAgo(31) }), 'Medium', thresholds, NOW).status).toBe('amber');
  });

  it('escalates when the user never logged in', () => {
    const rating = rateRow(baseRow({ heldSince: daysAgo(5), lastLoginDate: null }), 'Medium', thresholds, NOW);
    expect(rating.status).toBe('amber');
    expect(rating.reasons).toContain('User has never logged in.');
    expect(rateRow(baseRow({ heldSince: daysAgo(5), lastLoginDate: null }), 'Critical', thresholds, NOW).status).toBe('red');
  });

  it('caps Salesforce system users at amber and never calls them dormant', () => {
    const rating = rateRow(baseRow({ isSystemUser: true, heldSince: daysAgo(900), lastLoginDate: null }), 'Critical', thresholds, NOW);
    expect(rating.status).toBe('amber');
    expect(rating.reasons.join(' ')).toContain('Salesforce-managed system user');
    expect(rating.reasons.join(' ')).not.toContain('never logged in');
    expect(rateRow(baseRow({ isSystemUser: true, heldSince: daysAgo(900), lastLoginDate: null }), 'Medium', thresholds, NOW).status).toBe('amber');
  });

  it('honours custom thresholds', () => {
    expect(rateRow(baseRow({ heldSince: daysAgo(45) }), 'Critical', { maxDays: 60, dormantDays: 90 }, NOW).status).toBe('amber');
  });
});

describe('buildRatedRows / summarize / filterRows / sortRows', () => {
  const report = {
    permissions: [
      { apiName: 'ModifyAllData', label: 'Modify All Data', severity: 'Critical', description: 'Everything' },
      { apiName: 'ExportReport', label: 'Export Reports', severity: 'Medium', description: 'Export' }
    ],
    rows: [
      baseRow({ key: 'r1', userId: 'u1', heldSince: daysAgo(60) }),
      baseRow({ key: 'r2', userId: 'u2', fullName: 'Ada Admin', isAdmin: true, profileName: 'System Administrator' }),
      baseRow({ key: 'r3', userId: 'u1', permissionApiName: 'ExportReport', heldSince: daysAgo(3) })
    ]
  };
  const rated = buildRatedRows(report, thresholds, NOW);

  it('adds labels, severities and ratings', () => {
    expect(rated.map((row) => [row.key, row.status, row.severity, row.permissionLabel])).toEqual([
      ['r1', 'red', 'Critical', 'Modify All Data'],
      ['r2', 'green', 'Critical', 'Modify All Data'],
      ['r3', 'green', 'Medium', 'Export Reports']
    ]);
    expect(rated[0].statusLabel).toBe('Red');
    expect(rated[0].reasonText).toContain('60 days');
  });

  it('counts statuses and distinct users', () => {
    expect(summarize(rated)).toEqual({ red: 1, amber: 0, green: 2, users: 2, redUsers: 1 });
  });

  it('filters by status, severity, permission, admin and text', () => {
    expect(filterRows(rated, { status: 'green' }).map((row) => row.key)).toEqual(['r2', 'r3']);
    expect(filterRows(rated, { severity: 'Medium' }).map((row) => row.key)).toEqual(['r3']);
    expect(filterRows(rated, { permission: 'ModifyAllData', hideAdmins: true }).map((row) => row.key)).toEqual(['r1']);
    expect(filterRows(rated, { search: 'system admin' }).map((row) => row.key)).toEqual(['r2']);
    expect(filterRows([...rated, { ...rated[0], key: 'sys', isSystemUser: true }], { hideSystemUsers: true }).map((row) => row.key)).toEqual(['r1', 'r2', 'r3']);
  });

  it('puts the worst cases first by default and sorts by other columns', () => {
    expect(sortRows(rated).map((row) => row.key)).toEqual(['r1', 'r2', 'r3']);
    expect(sortRows(rated, 'user').map((row) => row.key)[0]).toBe('r2');
    expect(sortRows(rated, 'daysHeld', 'desc').map((row) => row.key)[0]).toBe('r1');
  });

  it('builds a semicolon CSV with one line per row', () => {
    const csv = buildRiskCsv(rated);
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('Status;User;Username');
    expect(lines[1]).toMatch(/^Red;Pat Example;pat@example.com;Standard User;No;Modify All Data;Critical;Permission Set;Power Tools;/);
  });
});
