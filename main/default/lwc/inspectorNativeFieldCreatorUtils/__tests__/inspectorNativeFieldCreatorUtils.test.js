import { buildFieldCreationDryRun } from 'c/inspectorNativeFieldCreatorUtils';

const objectAccess = [
  { permissionSetId: 'PS_A', label: 'Alpha', readAccess: true, editAccess: true },
  { permissionSetId: 'PS_B', label: 'Beta', readAccess: false, editAccess: false },
  { permissionSetId: 'PS_C', label: 'Gamma', readAccess: true, editAccess: false }
];
const field = (overrides) => ({ key: 1, label: 'Region', apiName: 'Region', typeLabel: 'Text', isRequired: false, permissionGrants: [], ...overrides });
const cellOf = (row, key) => row.cells.find((cell) => cell.key === key);

describe('buildFieldCreationDryRun', () => {
  it('lists a field with its readers and editors and no issues', () => {
    const { rows } = buildFieldCreationDryRun({
      objectLabel: 'Account',
      fields: [field({ permissionGrants: [{ permissionSetId: 'PS_A', readAccess: true, editAccess: true }] })],
      existingApiNames: ['Name'],
      objectAccess
    });
    expect(rows[0].issues).toEqual([]);
    expect(cellOf(rows[0], 'apiName')).toMatchObject({ newValue: 'Region__c', problem: false });
    expect(cellOf(rows[0], 'read').newValue).toBe('Alpha');
    expect(cellOf(rows[0], 'edit').newValue).toBe('Alpha');
  });

  it('flags an existing or repeated API name, case-insensitively', () => {
    const { rows, summary } = buildFieldCreationDryRun({
      objectLabel: 'Account',
      fields: [field({ apiName: 'Region' }), field({ key: 2, apiName: 'Tier' }), field({ key: 3, apiName: 'tier' })],
      existingApiNames: ['region__c'],
      objectAccess
    });
    expect(rows[0].issues[0]).toMatch(/already has a field named Region__c/);
    expect(rows[1].issues[0]).toMatch(/more than once/);
    expect(summary.blocked).toBe(3);
  });

  it('flags no access, and permission sets without object Read or Edit', () => {
    const { rows } = buildFieldCreationDryRun({
      objectLabel: 'Account',
      fields: [
        field(),
        field({
          key: 2,
          apiName: 'Tier',
          permissionGrants: [
            { permissionSetId: 'PS_B', readAccess: true, editAccess: false },
            { permissionSetId: 'PS_C', readAccess: true, editAccess: true }
          ]
        })
      ],
      existingApiNames: [],
      objectAccess
    });
    expect(rows[0].issues[0]).toMatch(/No permission set gets access/);
    expect(cellOf(rows[0], 'read')).toMatchObject({ newValue: 'Admins only', problem: true });
    expect(rows[1].issues).toEqual([
      "Beta: no Read on Account, so their users still can't see the field.",
      "Gamma: no Edit on Account, so their users can't edit the field."
    ]);
    expect(cellOf(rows[1], 'edit').problem).toBe(true);
  });
});
