import { buildAssignmentDryRun } from 'c/inspectorNativePermissionsGroupsUtils';

const preview = (overrides) => ({
  userLabel: 'Ada',
  targetLabel: 'Sales',
  targetType: 'PermissionSet',
  action: 'assign',
  currentExpirationDate: null,
  newExpirationDate: null,
  ...overrides
});
const cellOf = (row, key) => row.cells.find((cell) => cell.key === key);

describe('buildAssignmentDryRun', () => {
  it('lists new assignments and group adds without issues, and counts them', () => {
    const { rows, summary } = buildAssignmentDryRun(
      [preview({ newExpirationDate: '2027-01-31' }), preview({ targetType: 'PublicGroup', action: 'addToGroup' }), preview({ action: 'unchanged' })],
      '2026-12-08'
    );
    expect(summary).toEqual({ assigns: 1, groupAdds: 1, expirationChanges: 0, unchanged: 1 });
    expect(rows.every((row) => row.issues.length === 0)).toBe(true);
    expect(cellOf(rows[0], 'expiration')).toEqual({ key: 'expiration', value: '2027-01-31' });
    expect(cellOf(rows[1], 'expiration')).toEqual({ key: 'expiration' });
    expect(cellOf(rows[1], 'action').value).toBe('Add to group');
  });

  it('flags expiration changes, red when access gets shorter or permanent', () => {
    const { rows } = buildAssignmentDryRun(
      [
        preview({ action: 'updateExpiration', currentExpirationDate: '2027-06-01', newExpirationDate: null }),
        preview({ action: 'updateExpiration', currentExpirationDate: '2027-06-01', newExpirationDate: '2027-01-01' }),
        preview({ action: 'updateExpiration', currentExpirationDate: '2027-01-01', newExpirationDate: '2027-06-01' })
      ],
      '2026-12-08'
    );
    expect(rows[0].issues[0]).toMatch(/becomes permanent/);
    expect(cellOf(rows[0], 'expiration')).toEqual({ key: 'expiration', oldValue: '2027-06-01', newValue: 'Never', problem: true });
    expect(rows[1].issues[0]).toMatch(/Shortens access/);
    expect(cellOf(rows[1], 'expiration').problem).toBe(true);
    expect(rows[2].issues[0]).toMatch(/Extends/);
    expect(cellOf(rows[2], 'expiration').problem).toBe(false);
  });

  it('flags an expiration date that is not in the future', () => {
    const { rows } = buildAssignmentDryRun([preview({ newExpirationDate: '2026-12-08' })], '2026-12-08');
    expect(rows[0].issues[0]).toMatch(/isn't in the future/);
    expect(cellOf(rows[0], 'expiration').problem).toBe(true);
  });
});
