import recordChangeApex from '@salesforce/apex/InspectorNativeAuditLog.recordChange';
import {
  buildChangeEntry,
  buildChangesCsv,
  buildTrailCsv,
  filterChanges,
  filterTrail,
  logChange,
  parseDetails,
  sectionOptions,
  summarizeItems
} from 'c/inspectorNativeAuditLogUtils';

jest.mock('@salesforce/apex/InspectorNativeAuditLog.recordChange', () => ({ default: jest.fn() }), { virtual: true });

describe('buildChangeEntry', () => {
  it('keeps only the logged fields and writes a summary', () => {
    const entry = buildChangeEntry({
      tool: 'Create Records',
      action: 'Save records',
      target: 'Account',
      items: [
        { name: 'Acme', recordId: '001x', operation: 'create', success: true, values: { Name: 'Acme' } },
        { name: 2, operation: 'update', success: false, message: 'Required field missing' }
      ]
    });
    expect(entry).toEqual({
      tool: 'Create Records',
      action: 'Save records',
      target: 'Account',
      summary: 'Save records: 1 succeeded, 1 failed',
      items: [
        { name: 'Acme', recordId: '001x', operation: 'create', success: true, message: null },
        { name: '2', recordId: null, operation: 'update', success: false, message: 'Required field missing' }
      ]
    });
  });

  it('keeps a given summary', () => {
    expect(buildChangeEntry({ tool: 't', action: 'a', summary: 'Custom', items: [] }).summary).toBe('Custom');
  });
});

describe('summarizeItems', () => {
  it('leaves out the failed count when nothing failed', () => {
    expect(summarizeItems('Create fields', [{ success: true }, { success: true }])).toBe('Create fields: 2 succeeded');
  });
});

describe('logChange', () => {
  afterEach(() => jest.clearAllMocks());

  it('sends the entry as JSON', async () => {
    recordChangeApex.mockResolvedValue('a00x');
    const id = await logChange({ tool: 'FLS Matrix', action: 'Save field permissions', items: [{ name: 'Account.Industry', success: true }] });
    expect(id).toBe('a00x');
    const sent = JSON.parse(recordChangeApex.mock.calls[0][0].entryJson);
    expect(sent.tool).toBe('FLS Matrix');
    expect(sent.items).toHaveLength(1);
  });

  it('does nothing without items', async () => {
    expect(await logChange({ tool: 'x', action: 'y', items: [] })).toBeUndefined();
    expect(recordChangeApex).not.toHaveBeenCalled();
  });

  it('never throws when logging fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    recordChangeApex.mockRejectedValue(new Error('boom'));
    await expect(logChange({ tool: 'x', action: 'y', items: [{ success: true }] })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('parseDetails', () => {
  it('parses a list and tolerates damage', () => {
    expect(parseDetails('[{"name":"a"}]')).toEqual([{ name: 'a' }]);
    expect(parseDetails('{"name":"a"}')).toEqual([]);
    expect(parseDetails('[{"na')).toEqual([]);
    expect(parseDetails(null)).toEqual([]);
  });
});

describe('filters', () => {
  const changes = [
    { name: 'AL-1', status: 'Succeeded', tool: 'Field Creator', summary: 'Create fields' },
    { name: 'AL-2', status: 'Failed', tool: 'Create Records', target: 'Account' }
  ];

  it('filters changes by status and search text', () => {
    expect(filterChanges(changes, { status: 'Failed' }).map((r) => r.name)).toEqual(['AL-2']);
    expect(filterChanges(changes, { searchTerm: 'account' }).map((r) => r.name)).toEqual(['AL-2']);
    expect(filterChanges(changes, {})).toHaveLength(2);
  });

  it('searches the trail across user, section and details', () => {
    const trail = [
      { userName: 'Pat', section: 'Manage Users', display: 'Changed profile' },
      { userName: 'Sam', section: 'Apex Class', display: 'Changed Foo' }
    ];
    expect(filterTrail(trail, { searchTerm: 'foo' })).toEqual([trail[1]]);
  });

  it('lists sections once, sorted, keeping the selected one', () => {
    expect(sectionOptions([{ section: 'b' }, { section: 'a' }, { section: 'b' }], 'c').map((o) => o.value)).toEqual(['', 'a', 'b', 'c']);
  });
});

describe('CSV', () => {
  it('builds the change log CSV with escaped cells', () => {
    const csv = buildChangesCsv([{ name: 'AL-1', createdDate: '2026-12-09T10:00:00.000Z', summary: 'a;b', succeeded: 1, failed: 0 }]);
    const [header, line] = csv.split('\n');
    expect(header.startsWith('Log;Date;User')).toBe(true);
    expect(line).toContain('2026-12-09T10:00:00.000Z');
    expect(line).toContain('"a;b"');
  });

  it('builds the Setup Audit Trail CSV', () => {
    const csv = buildTrailCsv([{ createdDate: '2026-12-09T10:00:00.000Z', userName: 'Pat', section: 'Manage Users', action: 'x', display: 'Changed' }]);
    expect(csv.split('\n')[1]).toBe('2026-12-09T10:00:00.000Z;Pat;;Manage Users;x;Changed;');
  });
});
