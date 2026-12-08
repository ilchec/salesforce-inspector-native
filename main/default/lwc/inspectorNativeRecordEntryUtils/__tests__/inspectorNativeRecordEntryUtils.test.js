// lightning/graphql isn't a real resolvable module outside the platform, and sfdx-lwc-jest's
// default stubs aren't guaranteed to cover it, so it's mocked explicitly and deterministically
// here: gql is treated as an identity template tag (just interpolates back to a plain string),
// which is enough to assert on the query/mutation text this file builds.
jest.mock(
  'lightning/graphql',
  () => ({
    gql: (strings, ...values) => strings.reduce((acc, str, i) => acc + str + (values[i] ?? ''), '')
  }),
  { virtual: true }
);

import {
  buildAllFieldsColumnGroups,
  buildBulkDeleteMutation,
  buildChangePlan,
  buildColumnGroups,
  buildCurrentValuesQuery,
  buildDryRunCsv,
  buildDryRunReview,
  buildDryRunTable,
  buildMatchQuery,
  buildRecordTypeQuery,
  buildRequiredFieldsColumnGroups,
  buildUpsertMutation,
  extractCurrentValues,
  extractDeleteResults,
  extractMatchDetails,
  extractMatchedIds,
  extractRecordTypes,
  extractSaveResults,
  fieldValuesEqual,
  filterVisibleColumnGroups,
  flattenColumnGroups,
  groupRowErrors,
  isValidObjectApiName,
  resolveRecordTypeSelection,
  applyRequiredFieldCheck,
  buildGridAnnotations,
  selectUsedColumnApiNames
} from 'c/inspectorNativeRecordEntryUtils';

// Minimal fake UI API objectInfo for a Lead-like object: a required compound Name field
// (Salutation/FirstName/LastName, with only LastName individually required), a required text
// field, an optional text field, and a non-createable system field.
function buildFakeObjectInfo() {
  return {
    fields: {
      Salutation: { label: 'Salutation', dataType: 'Picklist', required: false, createable: true, compoundFieldName: 'Name' },
      FirstName: { label: 'First Name', dataType: 'String', required: false, createable: true, compoundFieldName: 'Name' },
      LastName: { label: 'Last Name', dataType: 'String', required: true, createable: true, compoundFieldName: 'Name' },
      Company: { label: 'Company', dataType: 'String', required: true, createable: true },
      Email: { label: 'Email', dataType: 'Email', required: false, createable: true },
      Id: { label: 'Lead ID', dataType: 'Id', required: false, createable: false }
    }
  };
}

describe('resolveRecordTypeSelection', () => {
  const availableRecordTypes = [
    { id: '012A', developerName: 'Standard_Lead' },
    { id: '012B', developerName: 'Partner_Lead' }
  ];

  it('prefers a directly-given recordTypeId over everything else', () => {
    const selection = resolveRecordTypeSelection({
      recordTypeId: '012C',
      showAllFields: true,
      requiredFieldsOnly: true,
      layoutDeveloperName: 'Partner_Lead',
      availableRecordTypes
    });
    expect(selection).toEqual({ mode: 'direct', recordTypeId: '012C' });
  });

  it('picks All Fields mode when showAllFields is set and no recordTypeId is given', () => {
    const selection = resolveRecordTypeSelection({ showAllFields: true, availableRecordTypes });
    expect(selection).toEqual({ mode: 'allFields', recordTypeId: null });
  });

  it('picks Required Only mode when requiredFieldsOnly is set (and showAllFields is not)', () => {
    const selection = resolveRecordTypeSelection({ requiredFieldsOnly: true, availableRecordTypes });
    expect(selection).toEqual({ mode: 'requiredOnly', recordTypeId: null });
  });

  it('showAllFields takes priority over requiredFieldsOnly when both are set', () => {
    const selection = resolveRecordTypeSelection({ showAllFields: true, requiredFieldsOnly: true, availableRecordTypes });
    expect(selection.mode).toBe('allFields');
  });

  it('resolves a matching layoutDeveloperName to that Record Type\'s id', () => {
    const selection = resolveRecordTypeSelection({ layoutDeveloperName: 'Partner_Lead', availableRecordTypes });
    expect(selection).toEqual({ mode: 'direct', recordTypeId: '012B' });
  });

  it('falls back to the picker when layoutDeveloperName matches nothing', () => {
    const selection = resolveRecordTypeSelection({ layoutDeveloperName: 'Nonexistent', availableRecordTypes });
    expect(selection).toEqual({ mode: 'picker', recordTypeId: null });
  });

  it('falls back to the picker when nothing at all was specified', () => {
    const selection = resolveRecordTypeSelection({ availableRecordTypes });
    expect(selection).toEqual({ mode: 'picker', recordTypeId: null });
  });

  it('falls back to the picker even with zero/one available Record Types, per the always-show-the-picker behavior', () => {
    expect(resolveRecordTypeSelection({ availableRecordTypes: [] })).toEqual({ mode: 'picker', recordTypeId: null });
    expect(resolveRecordTypeSelection({ availableRecordTypes: [availableRecordTypes[0]] })).toEqual({
      mode: 'picker',
      recordTypeId: null
    });
  });

  it('resolves directly to the Default Layout when useDefaultLayout is set, skipping the picker', () => {
    const selection = resolveRecordTypeSelection({ useDefaultLayout: true, availableRecordTypes });
    expect(selection).toEqual({ mode: 'direct', recordTypeId: null });
  });

  it('useDefaultLayout takes priority over layoutDeveloperName', () => {
    const selection = resolveRecordTypeSelection({
      useDefaultLayout: true,
      layoutDeveloperName: 'Partner_Lead',
      availableRecordTypes
    });
    expect(selection).toEqual({ mode: 'direct', recordTypeId: null });
  });

  it('recordTypeId/showAllFields/requiredFieldsOnly still take priority over useDefaultLayout', () => {
    expect(resolveRecordTypeSelection({ recordTypeId: '012C', useDefaultLayout: true, availableRecordTypes }).mode).toBe('direct');
    expect(resolveRecordTypeSelection({ recordTypeId: '012C', useDefaultLayout: true, availableRecordTypes }).recordTypeId).toBe('012C');
    expect(resolveRecordTypeSelection({ showAllFields: true, useDefaultLayout: true, availableRecordTypes }).mode).toBe('allFields');
    expect(resolveRecordTypeSelection({ requiredFieldsOnly: true, useDefaultLayout: true, availableRecordTypes }).mode).toBe('requiredOnly');
  });
});

describe('buildRequiredFieldsColumnGroups', () => {
  it('includes Account Name in a Person Accounts org, where the platform marks every name field optional', () => {
    const objectInfo = {
      nameFields: ['FirstName', 'LastName', 'Name'],
      fields: {
        Name: { label: 'Account Name', dataType: 'String', required: false, createable: true, compound: true, compoundFieldName: 'Name' },
        FirstName: { label: 'First Name', dataType: 'String', required: false, createable: true, compoundFieldName: 'Name' },
        LastName: { label: 'Last Name', dataType: 'String', required: false, createable: true, compoundFieldName: 'Name' },
        OwnerId: { label: 'Owner ID', dataType: 'String', required: true, createable: true }
      }
    };
    const apiNames = flattenColumnGroups(buildRequiredFieldsColumnGroups(objectInfo, {})).map((c) => c.apiName);
    expect(apiNames.sort()).toEqual(['Name', 'OwnerId']);
  });

  it('does not add Name when another name field is already required', () => {
    const objectInfo = { ...buildFakeObjectInfo(), nameFields: ['FirstName', 'LastName', 'Name'] };
    const apiNames = flattenColumnGroups(buildRequiredFieldsColumnGroups(objectInfo, {})).map((c) => c.apiName);
    expect(apiNames).not.toContain('Name');
  });

  it('includes only required fields, plus siblings of any required compound field', () => {
    const groups = buildRequiredFieldsColumnGroups(buildFakeObjectInfo(), {});
    const apiNames = flattenColumnGroups(groups).map((c) => c.apiName);
    // LastName is required and part of Name -> pulls in Salutation/FirstName too.
    expect(apiNames.sort()).toEqual(['Company', 'FirstName', 'LastName', 'Salutation']);
    expect(apiNames).not.toContain('Email');
    expect(apiNames).not.toContain('Id'); // not createable
  });

  it('keeps compound siblings adjacent rather than scattering them by their own label', () => {
    const groups = buildRequiredFieldsColumnGroups(buildFakeObjectInfo(), {});
    const apiNames = flattenColumnGroups(groups).map((c) => c.apiName);
    const salutationIndex = apiNames.indexOf('Salutation');
    const firstNameIndex = apiNames.indexOf('FirstName');
    const lastNameIndex = apiNames.indexOf('LastName');
    // All three compound members must be contiguous (no other apiName between the min and max
    // index) - if they were scattered, this gap would be greater than 2.
    const indices = [salutationIndex, firstNameIndex, lastNameIndex];
    expect(Math.max(...indices) - Math.min(...indices)).toBe(2);
  });

  it('returns an empty array when nothing is required', () => {
    const objectInfo = { fields: { Optional: { label: 'Optional', dataType: 'String', required: false, createable: true } } };
    expect(buildRequiredFieldsColumnGroups(objectInfo, {})).toEqual([]);
  });
});

describe('buildAllFieldsColumnGroups', () => {
  it('includes every createable field and excludes non-createable ones', () => {
    const groups = buildAllFieldsColumnGroups(buildFakeObjectInfo(), {});
    const apiNames = flattenColumnGroups(groups).map((c) => c.apiName);
    expect(apiNames.sort()).toEqual(['Company', 'Email', 'FirstName', 'LastName', 'Salutation']);
    expect(apiNames).not.toContain('Id');
  });

  it('puts everything under a single "All Fields" group', () => {
    const groups = buildAllFieldsColumnGroups(buildFakeObjectInfo(), {});
    expect(groups).toHaveLength(1);
    expect(groups[0].heading).toBe('All Fields');
  });
});

describe('buildColumnGroups (layout-based)', () => {
  it('builds one group per section, using each layout item\'s field(s)', () => {
    const objectInfo = buildFakeObjectInfo();
    const layout = {
      sections: [
        {
          heading: 'Lead Information',
          layoutRows: [
            {
              layoutItems: [
                {
                  label: 'Name',
                  required: true,
                  editableForNew: true,
                  layoutComponents: [
                    { componentType: 'Field', apiName: 'Salutation' },
                    { componentType: 'Field', apiName: 'FirstName' },
                    { componentType: 'Field', apiName: 'LastName' }
                  ]
                },
                {
                  label: 'Company',
                  required: true,
                  editableForNew: true,
                  layoutComponents: [{ componentType: 'Field', apiName: 'Company' }]
                }
              ]
            }
          ]
        }
      ]
    };
    const groups = buildColumnGroups(layout, objectInfo, {});
    expect(groups).toHaveLength(1);
    expect(groups[0].heading).toBe('Lead Information');
    expect(groups[0].columnCount).toBe(4);
    expect(flattenColumnGroups(groups).map((c) => c.apiName)).toEqual(['Salutation', 'FirstName', 'LastName', 'Company']);
  });

  it('drops sections that end up with no columns', () => {
    const objectInfo = buildFakeObjectInfo();
    const layout = { sections: [{ heading: 'Empty', layoutRows: [] }] };
    expect(buildColumnGroups(layout, objectInfo, {})).toEqual([]);
  });
});

describe('filterVisibleColumnGroups', () => {
  const groups = [
    {
      id: 'g1',
      heading: 'Group 1',
      columnCount: 2,
      columns: [{ apiName: 'A' }, { apiName: 'B' }]
    },
    {
      id: 'g2',
      heading: 'Group 2',
      columnCount: 1,
      columns: [{ apiName: 'C' }]
    }
  ];

  it('returns the groups unchanged when nothing is hidden', () => {
    expect(filterVisibleColumnGroups(groups, new Set())).toBe(groups);
    expect(filterVisibleColumnGroups(groups, null)).toBe(groups);
  });

  it('filters out hidden columns and recalculates columnCount', () => {
    const filtered = filterVisibleColumnGroups(groups, new Set(['B']));
    expect(filtered[0].columns.map((c) => c.apiName)).toEqual(['A']);
    expect(filtered[0].columnCount).toBe(1);
    expect(filtered[1]).toEqual(groups[1]);
  });

  it('drops a group entirely once all of its columns are hidden', () => {
    const filtered = filterVisibleColumnGroups(groups, new Set(['A', 'B']));
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('g2');
  });
});

describe('extractSaveResults', () => {
  const rows = [{ clientId: 1 }, { clientId: 2 }];

  it('reports success with the created/updated record Id', () => {
    const result = {
      data: { uiapi: { row_1: { Record: { Id: '00Q1' } } } },
      errors: []
    };
    const [row1] = extractSaveResults(result, [rows[0]], new Map());
    expect(row1).toEqual({ clientId: 1, success: true, recordId: '00Q1', operation: 'create' });
  });

  it('tags a row as "update" when it was in the matched-id map', () => {
    const result = { data: { uiapi: { row_1: { Record: { Id: '00Q1' } } } }, errors: [] };
    const [row1] = extractSaveResults(result, [rows[0]], new Map([[1, '00Q1']]));
    expect(row1.operation).toBe('update');
  });

  it('correlates a GraphQL error back to its row via the alias in errors[].path', () => {
    const result = {
      data: { uiapi: {} },
      errors: [{ message: 'REQUIRED_FIELD_MISSING: Company', path: ['uiapi', 'row_2'] }]
    };
    const [, row2] = extractSaveResults(result, rows, new Map());
    expect(row2).toEqual({
      clientId: 2,
      success: false,
      errorMessage: 'REQUIRED_FIELD_MISSING: Company',
      operation: 'create'
    });
  });

  it('falls back to a generic message when no matching error is found', () => {
    const result = { data: { uiapi: {} }, errors: [] };
    const [row1] = extractSaveResults(result, [rows[0]], new Map());
    expect(row1.success).toBe(false);
    expect(row1.errorMessage).toBe('Unknown error saving this row');
  });
});

describe('buildBulkDeleteMutation', () => {
  it('builds a Delete alias per row, keyed by the row\'s existingRecordId', () => {
    const mutation = buildBulkDeleteMutation('Lead', [
      { clientId: 1, existingRecordId: '00Q1' },
      { clientId: 2, existingRecordId: '00Q2' }
    ]);
    expect(mutation).toContain('row_1: LeadDelete(input: { Id: "00Q1" }) { Id }');
    expect(mutation).toContain('row_2: LeadDelete(input: { Id: "00Q2" }) { Id }');
  });
});

describe('extractDeleteResults', () => {
  const rows = [{ clientId: 1 }, { clientId: 2 }];

  it('reports success with the deleted record Id', () => {
    const result = { data: { uiapi: { row_1: { Id: '00Q1' } } }, errors: [] };
    const [row1] = extractDeleteResults(result, [rows[0]]);
    expect(row1).toEqual({ clientId: 1, success: true, recordId: '00Q1' });
  });

  it('correlates a GraphQL error back to its row via the alias in errors[].path', () => {
    const result = {
      data: { uiapi: {} },
      errors: [{ message: 'ENTITY_IS_DELETED', path: ['uiapi', 'row_2'] }]
    };
    const [, row2] = extractDeleteResults(result, rows);
    expect(row2).toEqual({ clientId: 2, success: false, errorMessage: 'ENTITY_IS_DELETED' });
  });

  it('reads errors[].paths, as UI API returns it, and explains a sharing refusal', () => {
    const result = {
      data: { uiapi: { row_1: null } },
      errors: [{ message: 'insufficient access rights on object id', paths: ['uiapi', 'row_1'] }]
    };
    const [row1] = extractDeleteResults(result, [rows[0]]);
    expect(row1.success).toBe(false);
    expect(row1.errorMessage).toMatch(/^You don't have permission to delete this record\./);
  });

  it('falls back to a generic message when no matching error is found', () => {
    const result = { data: { uiapi: {} }, errors: [] };
    const [row1] = extractDeleteResults(result, [rows[0]]);
    expect(row1.success).toBe(false);
    expect(row1.errorMessage).toBe('Unknown error deleting this row');
  });
});

describe('extractMatchedIds', () => {
  const matchFieldApiNames = ['Email'];
  const rows = [
    { clientId: 1, values: { Email: 'a@b.com' } },
    { clientId: 2, values: { Email: 'c@d.com' } },
    { clientId: 3, values: { Email: '' } }
  ];

  it('maps a row to an existing record Id when its match value is found', () => {
    const result = {
      data: {
        uiapi: {
          query: {
            Lead: { edges: [{ node: { Id: '00Q1', Email: { value: 'a@b.com' } } }] }
          }
        }
      }
    };
    const matched = extractMatchedIds(result, 'Lead', matchFieldApiNames, rows);
    expect(matched.get(1)).toBe('00Q1');
    expect(matched.has(2)).toBe(false);
  });

  it('skips rows missing a value for any match field entirely', () => {
    const result = { data: { uiapi: { query: { Lead: { edges: [] } } } } };
    const matched = extractMatchedIds(result, 'Lead', matchFieldApiNames, rows);
    expect(matched.has(3)).toBe(false);
  });

  it('when multiple existing records share a match key, the first one wins', () => {
    const result = {
      data: {
        uiapi: {
          query: {
            Lead: {
              edges: [{ node: { Id: 'FIRST', Email: { value: 'a@b.com' } } }, { node: { Id: 'SECOND', Email: { value: 'a@b.com' } } }]
            }
          }
        }
      }
    };
    const matched = extractMatchedIds(result, 'Lead', matchFieldApiNames, rows);
    expect(matched.get(1)).toBe('FIRST');
  });
});

describe('extractRecordTypes', () => {
  it('extracts id/label/developerName per Record Type', () => {
    const result = {
      data: {
        uiapi: {
          query: {
            RecordType: {
              edges: [{ node: { Id: '012A', Name: { value: 'Standard Lead' }, DeveloperName: { value: 'Standard_Lead' } } }]
            }
          }
        }
      }
    };
    expect(extractRecordTypes(result)).toEqual([{ id: '012A', label: 'Standard Lead', developerName: 'Standard_Lead' }]);
  });

  it('returns an empty array when there are no edges', () => {
    expect(extractRecordTypes({ data: { uiapi: { query: { RecordType: { edges: [] } } } } })).toEqual([]);
    expect(extractRecordTypes({})).toEqual([]);
  });
});

describe('buildUpsertMutation', () => {
  const columns = [{ apiName: 'Company', dataType: 'String', editable: true }];

  it('builds a Create alias for a row with no matched Id', () => {
    const mutation = buildUpsertMutation('Lead', columns, [{ clientId: 1, values: { Company: 'Acme' } }], new Map());
    expect(mutation).toContain('row_1: LeadCreate(input: { Lead: { Company: "Acme" } })');
  });

  it('builds an Update alias for a row with a matched Id', () => {
    const matched = new Map([[1, '00Q1']]);
    const mutation = buildUpsertMutation('Lead', columns, [{ clientId: 1, values: { Company: 'Acme' } }], matched);
    expect(mutation).toContain('row_1: LeadUpdate(input: { Id: "00Q1", Lead: { Company: "Acme" } })');
  });
});

describe('buildMatchQuery', () => {
  it('returns null when no row has a value for every match field', () => {
    const columns = [{ apiName: 'Email', dataType: 'Email' }];
    expect(buildMatchQuery('Lead', ['Email'], columns, [{ clientId: 1, values: {} }])).toBeNull();
  });

  it('builds an eq filter for a single match field', () => {
    const columns = [{ apiName: 'Email', dataType: 'Email' }];
    const query = buildMatchQuery('Lead', ['Email'], columns, [{ clientId: 1, values: { Email: 'a@b.com' } }]);
    expect(query).toContain('Email: { eq: "a@b.com" }');
  });
});

describe('buildRecordTypeQuery', () => {
  it('filters by the given SobjectType and IsActive: true', () => {
    const query = buildRecordTypeQuery('Lead');
    expect(query).toContain('SobjectType: { eq: "Lead" }');
    expect(query).toContain('IsActive: { eq: true }');
  });
});

describe('isValidObjectApiName', () => {
  it('accepts standard and custom/packaged object API names', () => {
    ['Lead', 'Account', 'My_Custom_Object__c', 'my_namespace__Object__c'].forEach((name) => {
      expect(isValidObjectApiName(name)).toBe(true);
    });
  });

  it('rejects values that could alter GraphQL query structure when interpolated unescaped', () => {
    ['Lead" } }, { IsActive: { eq: true', 'Lead}', 'Lead Account', '', null, undefined, 123].forEach((name) => {
      expect(isValidObjectApiName(name)).toBe(false);
    });
  });
});

describe('buildUpsertMutation with fieldsByClientId', () => {
  const columns = [
    { apiName: 'Company', dataType: 'String', editable: true },
    { apiName: 'Email', dataType: 'Email', editable: true },
    { apiName: 'OwnerId', dataType: 'Reference', editable: true }
  ];

  it('writes only the listed fields for a row, so unmapped columns are not blanked', () => {
    const rows = [{ clientId: 1, values: { Company: 'Acme', Email: null, OwnerId: '005ME' } }];
    const mutation = buildUpsertMutation('Lead', columns, rows, new Map([[1, '00Q1']]), new Map([[1, ['Company']]]));
    expect(mutation).toContain('LeadUpdate(input: { Id: "00Q1", Lead: { Company: "Acme" } })');
    expect(mutation).not.toContain('Email');
    expect(mutation).not.toContain('OwnerId');
  });
});

describe('extractMatchDetails', () => {
  const rows = [
    { clientId: 1, values: { Email: 'A@B.com' } },
    { clientId: 2, values: { Email: 'dup@x.com' } },
    { clientId: 3, values: { Email: 'none@x.com' } }
  ];
  const result = {
    data: {
      uiapi: {
        query: {
          Lead: {
            edges: [
              { node: { Id: '00Q1', Email: { value: 'a@b.com' } } },
              { node: { Id: '00Q2', Email: { value: 'dup@x.com' } } },
              { node: { Id: '00Q3', Email: { value: 'dup@x.com' } } }
            ]
          }
        }
      }
    }
  };

  it('matches text case-insensitively, as the eq filter does', () => {
    expect(extractMatchDetails(result, 'Lead', ['Email'], rows).matchedIdByClientId.get(1)).toBe('00Q1');
  });

  it('counts how many records a row matches', () => {
    const { matchCountByClientId, matchedIdByClientId } = extractMatchDetails(result, 'Lead', ['Email'], rows);
    expect(matchCountByClientId.get(1)).toBe(1);
    expect(matchCountByClientId.get(2)).toBe(2);
    expect(matchedIdByClientId.has(3)).toBe(false);
  });
});

describe('buildCurrentValuesQuery / extractCurrentValues', () => {
  it('queries the fields by Id', () => {
    const query = buildCurrentValuesQuery('Account', ['Name', 'Phone'], ['001A', '001B']);
    expect(query).toContain('Account(where: { Id: { in: ["001A", "001B"] } }');
    expect(query).toContain('Name { value } Phone { value }');
  });

  it('maps each record Id to its field values', () => {
    const result = { data: { uiapi: { query: { Account: { edges: [{ node: { Id: '001A', Name: { value: 'Acme' }, Phone: { value: null } } }] } } } } };
    expect(extractCurrentValues(result, 'Account', ['Name', 'Phone']).get('001A')).toEqual({ Name: 'Acme', Phone: null });
  });
});

describe('fieldValuesEqual', () => {
  it('treats null, undefined and empty text as the same blank', () => {
    expect(fieldValuesEqual({ type: 'text' }, null, '')).toBe(true);
    expect(fieldValuesEqual({ type: 'text' }, 'a', null)).toBe(false);
  });

  it('compares numbers by value and date-times by instant', () => {
    expect(fieldValuesEqual({ type: 'number' }, '100.0', 100)).toBe(true);
    expect(fieldValuesEqual({ type: 'datetime-local' }, '2026-01-01T10:00:00.000Z', '2026-01-01T10:00:00Z')).toBe(true);
  });

  it('treats the 15- and 18-character forms of an Id as the same', () => {
    expect(fieldValuesEqual({ dataType: 'Reference' }, '005000000000001AAA', '005000000000001')).toBe(true);
    expect(fieldValuesEqual({ dataType: 'Reference' }, '005000000000001AAA', '005000000000002')).toBe(false);
  });

  it('ignores the order of multi-select values', () => {
    expect(fieldValuesEqual({ dataType: 'MultiPicklist' }, 'a;b', 'b;a')).toBe(true);
  });

  it('compares text exactly', () => {
    expect(fieldValuesEqual({ type: 'text' }, 'Acme', 'acme')).toBe(false);
  });
});

describe('buildChangePlan', () => {
  const columns = [
    { apiName: 'Name', label: 'Account Name', type: 'text', editable: true },
    { apiName: 'Phone', label: 'Phone', type: 'text', editable: true },
    { apiName: 'Website', label: 'Website', type: 'text', editable: true },
    { apiName: 'OwnerId', label: 'Owner', type: 'text', editable: true }
  ];
  const currentValuesById = new Map([
    ['001A', { Name: 'Acme', Phone: '555-0100', Website: 'acme.example' }],
    ['001B', { Name: 'Globex', Phone: '555-0200', Website: null }]
  ]);
  const row = (clientId, values, supplied, blanks = []) => ({
    clientId,
    values,
    suppliedFields: new Set(supplied),
    importedBlankFields: new Set(blanks)
  });
  const plan = (rows, extra = {}) =>
    buildChangePlan({ rows, columns, matchedIdByClientId: new Map([[1, '001A'], [2, '001B']]), currentValuesById, nameFieldApiName: 'Name', ...extra });

  it('creates a row with no matching record, writing every editable column', () => {
    const { entries, summary } = plan([row(9, { Name: 'New Co' }, ['Name'])]);
    expect(entries[0]).toMatchObject({ operation: 'create', fieldsToWrite: ['Name', 'Phone', 'Website', 'OwnerId'] });
    expect(summary.creates).toBe(1);
  });

  it('updates only supplied fields that differ, with the current and new values', () => {
    const rows = [row(1, { Name: 'Acme', Phone: '555-0199', OwnerId: '005ME' }, ['Name', 'Phone'])];
    const { entries, summary } = plan(rows);
    expect(entries[0].operation).toBe('update');
    expect(entries[0].recordName).toBe('Acme');
    expect(entries[0].fieldsToWrite).toEqual(['Phone']);
    expect(entries[0].changes).toEqual([{ apiName: 'Phone', label: 'Phone', oldValue: '555-0100', newValue: '555-0199', clears: false }]);
    expect(summary).toMatchObject({ updates: 1, changedFields: 1, clearedFields: 0 });
  });

  it('marks a matched row with nothing different as unchanged, so it is not written', () => {
    const { entries, summary } = plan([row(1, { Name: 'Acme' }, ['Name'])]);
    expect(entries[0]).toMatchObject({ operation: 'unchanged', fieldsToWrite: [] });
    expect(summary.unchanged).toBe(1);
  });

  it('leaves fields alone when the imported cell is blank, unless clearBlanks is set', () => {
    const rows = [row(1, { Name: 'Acme', Website: null }, ['Name', 'Website'], ['Website'])];
    expect(plan(rows).entries[0].operation).toBe('unchanged');
    expect(plan(rows).summary.hasImportedBlanks).toBe(true);
    const cleared = plan(rows, { clearBlanks: true });
    expect(cleared.entries[0].changes[0]).toMatchObject({ apiName: 'Website', oldValue: 'acme.example', newValue: null, clears: true });
    expect(cleared.summary.clearedFields).toBe(1);
  });

  it('clears a field the user emptied in the grid without needing clearBlanks', () => {
    const { entries } = plan([row(1, { Phone: null }, ['Phone'])]);
    expect(entries[0].changes[0]).toMatchObject({ apiName: 'Phone', clears: true });
  });

  it('skips a row matching several records instead of updating the first', () => {
    const { entries, summary } = plan([row(1, { Phone: '1' }, ['Phone'])], { matchCountByClientId: new Map([[1, 3]]) });
    expect(entries[0].operation).toBe('skipped');
    expect(entries[0].reason).toContain('Matches 3 existing records');
    expect(summary.skipped).toBe(1);
  });

  it('skips a row whose record could not be read', () => {
    const { entries } = buildChangePlan({
      rows: [row(1, { Phone: '1' }, ['Phone'])],
      columns,
      matchedIdByClientId: new Map([[1, '001GONE']]),
      currentValuesById
    });
    expect(entries[0].operation).toBe('skipped');
  });

  it('warns when several rows update the same record', () => {
    const { summary } = buildChangePlan({
      rows: [row(1, { Phone: '1' }, ['Phone']), row(2, { Phone: '2' }, ['Phone'])],
      columns,
      matchedIdByClientId: new Map([[1, '001A'], [2, '001A']]),
      currentValuesById
    });
    expect(summary.sharedTargets).toEqual([{ recordId: '001A', clientIds: [1, 2] }]);
  });

  it('compares every editable column for rows without supplied-field tracking', () => {
    const { entries } = buildChangePlan({
      rows: [{ clientId: 1, values: { Name: 'Acme', Phone: '555-0100', Website: 'acme.example', OwnerId: null } }],
      columns,
      matchedIdByClientId: new Map([[1, '001A']]),
      currentValuesById
    });
    expect(entries[0].operation).toBe('unchanged');
  });
});

describe('buildDryRunCsv', () => {
  it('writes a header and one escaped line per entry', () => {
    const csv = buildDryRunCsv([{ row: 1, operation: 'update', recordId: '001A', recordName: 'Acme; Inc', field: 'Phone', currentValue: '1', newValue: '2', note: '' }]);
    expect(csv).toBe('Row;Operation;Record Id;Record Name;Field;Current Value;New Value;Issues\r\n1;update;001A;"Acme; Inc";Phone;1;2;\r\n');
  });
});

describe('buildDryRunReview', () => {
  const columns = [
    { apiName: 'Name', label: 'Account Name', type: 'text', editable: true },
    { apiName: 'Phone', label: 'Phone', type: 'text', editable: true },
    { apiName: 'NumberOfEmployees', label: 'Employees', type: 'number', editable: true }
  ];
  const currentValuesById = new Map([
    ['001A', { Name: 'Acme', Phone: '1' }],
    ['001B', { Name: 'Globex', Phone: '2' }],
    ['001C', { Name: 'Initech', Phone: '3' }]
  ]);
  const row = (clientId, values, supplied, extra = {}) => ({ clientId, values, suppliedFields: new Set(supplied), importedBlankFields: new Set(), ...extra });
  const rows = [
    row(1, { Name: 'Acme', Phone: '10' }, ['Name', 'Phone']),
    row(2, { Name: 'Hooli', Phone: '2' }, ['Name', 'Phone']),
    row(3, { Name: 'New Co', Phone: '5' }, ['Name', 'Phone']),
    row(4, { Name: null }, ['Name']),
    row(5, { Phone: '9' }, ['Phone']),
    row(6, { Name: 'Bad Co', NumberOfEmployees: null }, ['Name', 'NumberOfEmployees'], {
      importedBlankFields: new Set(['NumberOfEmployees']),
      invalidImportValues: { NumberOfEmployees: 'lots' }
    }),
    row(7, { Name: 'Initech', Phone: null }, ['Name', 'Phone'])
  ];
  const plan = buildChangePlan({
    rows,
    columns,
    matchedIdByClientId: new Map([[1, '001A'], [2, '001B'], [5, '001A'], [7, '001C']]),
    matchCountByClientId: new Map([[5, 2]]),
    currentValuesById,
    nameFieldApiName: 'Name'
  });
  const review = buildDryRunReview({
    plan,
    rows,
    columns,
    rowNumberByClientId: new Map(rows.map((r, i) => [r.clientId, i + 1])),
    nameFieldApiName: 'Name'
  });

  it('puts rows that cannot be saved first, then empty rows and bad values, then other problems', () => {
    expect(review.attention.map((entry) => entry.rowNumber)).toEqual([5, 4, 6, 2, 7]);
  });

  it('lists rows without problems as fine, in row order', () => {
    expect(review.fine.map((entry) => entry.rowNumber)).toEqual([1, 3]);
  });

  it('flags a rename as a possible mismatch and highlights the name field', () => {
    const renamed = review.attention.find((entry) => entry.rowNumber === 2);
    expect(renamed.issues[0]).toContain('Renames the record');
    expect(renamed.fields.find((field) => field.apiName === 'Name')).toMatchObject({ currentValue: 'Globex', newValue: 'Hooli', problem: true });
    expect(renamed.fields.find((field) => field.apiName === 'Phone')).toBeUndefined();
  });

  it('flags a cleared field and highlights it', () => {
    const cleared = review.attention.find((entry) => entry.rowNumber === 7);
    expect(cleared.issues).toEqual(['Clears Phone.']);
    expect(cleared.fields[0]).toMatchObject({ apiName: 'Phone', currentValue: '3', newValue: null, problem: true });
  });

  it('flags an empty new row', () => {
    expect(review.attention.find((entry) => entry.rowNumber === 4).issues[0]).toContain('Empty row');
  });

  it('flags an imported value that did not convert and shows the raw text', () => {
    const bad = review.attention.find((entry) => entry.rowNumber === 6);
    expect(bad.issues[0]).toContain('"lots" isn\'t a valid Employees value');
    expect(bad.fields.find((field) => field.apiName === 'NumberOfEmployees')).toMatchObject({ newValue: 'lots', problem: true, invalid: true });
  });

  it('shows the values a new row writes', () => {
    expect(review.fine.find((entry) => entry.rowNumber === 3).fields.map((field) => [field.label, field.newValue])).toEqual([
      ['Account Name', 'New Co'],
      ['Phone', '5']
    ]);
  });
});

describe('groupRowErrors', () => {
  it('joins the fields of a row that share a message, keeping rows and messages apart', () => {
    const errors = [
      { rowNumber: 1, clientId: 1, apiName: 'Active__c', label: 'Active', message: 'Complete this field.' },
      { rowNumber: 1, clientId: 1, apiName: 'SLA__c', label: 'SLA', message: 'Complete this field.' },
      { rowNumber: 1, clientId: 1, apiName: 'NumberOfEmployees', label: 'Employees', message: 'Enter a valid value.' },
      { rowNumber: 2, clientId: 2, apiName: 'Active__c', label: 'Active', message: 'Complete this field.' }
    ];
    expect(groupRowErrors(errors)).toEqual([
      { key: '1-Active__c', message: 'Row 1: Active, SLA — Complete this field.' },
      { key: '1-NumberOfEmployees', message: 'Row 1: Employees — Enter a valid value.' },
      { key: '2-Active__c', message: 'Row 2: Active — Complete this field.' }
    ]);
  });
});

describe('buildDryRunTable', () => {
  const columns = [{ apiName: 'Name' }, { apiName: 'Phone' }, { apiName: 'Website' }, { apiName: 'NumberOfEmployees' }];
  const entries = [
    {
      clientId: 2,
      rowNumber: 2,
      operation: 'update',
      recordId: '001A',
      recordName: 'Granite',
      issues: ['bad'],
      fields: [
        { apiName: 'Website', label: 'Website', currentValue: 'granite.com', newValue: null, problem: true },
        { apiName: 'NumberOfEmployees', label: 'Employees', currentValue: null, newValue: 'lots', problem: true, invalid: true }
      ]
    },
    {
      clientId: 3,
      rowNumber: 3,
      operation: 'create',
      recordId: null,
      recordName: '',
      issues: [],
      fields: [
        { apiName: 'Phone', label: 'Phone', currentValue: null, newValue: '555', problem: false },
        { apiName: 'Name', label: 'Account Name', currentValue: null, newValue: 'New Co', problem: false }
      ]
    }
  ];

  it('makes one column per written field, in the grid column order', () => {
    expect(buildDryRunTable({ entries, columns }).columns).toEqual([
      { apiName: 'Name', label: 'Account Name' },
      { apiName: 'Phone', label: 'Phone' },
      { apiName: 'Website', label: 'Website' },
      { apiName: 'NumberOfEmployees', label: 'Employees' }
    ]);
  });

  it('fills a cell per column with old and new value, leaving unwritten cells empty', () => {
    const [update, create] = buildDryRunTable({ entries, columns }).rows;
    expect(update.cells.map((cell) => [cell.written, cell.oldValue, cell.newValue, cell.problem])).toEqual([
      [false, null, null, false],
      [false, null, null, false],
      [true, 'granite.com', null, true],
      [true, null, 'lots', true]
    ]);
    expect(update.cells[3].invalid).toBe(true);
    // A new record has no old value.
    expect(create.cells[0]).toMatchObject({ written: true, oldValue: null, newValue: 'New Co' });
    expect(create.cells[2].written).toBe(false);
  });
});

describe('grid check', () => {
  const columns = [
    { apiName: 'Name', label: 'Account Name', editable: true, required: true, type: 'text' },
    { apiName: 'Phone', label: 'Phone', editable: true, required: false, type: 'text' },
    { apiName: 'SLA__c', label: 'SLA', editable: true, required: true, type: 'text' },
    { apiName: 'Rating', label: 'Rating', editable: true, required: false, type: 'text' }
  ];
  const rows = [
    { clientId: 1, values: { Name: 'Edge', Phone: '' }, suppliedFields: new Set(['Name', 'Phone']), importedBlankFields: new Set(['Phone']) },
    { clientId: 2, values: { Name: 'New Co', SLA__c: null, Phone: null }, suppliedFields: new Set(['Name', 'Phone']), invalidImportValues: { Phone: 'n/a' } },
    { clientId: 3, values: { Name: 'Other', SLA__c: 'Gold' }, suppliedFields: new Set(['Name']) }
  ];
  const plan = {
    entries: [
      { clientId: 1, operation: 'update', recordId: 'a1', recordName: 'Edge', changes: [{ apiName: 'Phone', label: 'Phone', oldValue: '555', newValue: '', clears: true }] },
      { clientId: 2, operation: 'create', recordId: null, recordName: '', changes: [] },
      { clientId: 3, operation: 'create', recordId: null, recordName: '', changes: [] }
    ],
    summary: { creates: 2, updates: 1, unchanged: 0, skipped: 0, sharedTargets: [] }
  };

  it('blocks new records that leave a required field blank, and leaves updates alone', () => {
    const checked = applyRequiredFieldCheck(plan, rows, columns.filter((column) => column.required));
    expect(checked.entries[0].operation).toBe('update');
    expect(checked.entries[1]).toMatchObject({ operation: 'skipped', missingRequired: ['SLA__c'] });
    expect(checked.entries[1].reason).toContain('SLA');
    expect(checked.entries[2].operation).toBe('create');
    expect(checked.summary).toMatchObject({ creates: 1, skipped: 1 });
  });

  it('puts problems on the cells they concern, with old values for changes', () => {
    const checked = applyRequiredFieldCheck(plan, rows, columns.filter((column) => column.required));
    const annotations = buildGridAnnotations({ plan: checked, rows, columns, nameFieldApiName: 'Name' });
    const edge = annotations.get(1).cells.get('Phone');
    expect(edge).toMatchObject({ problem: true, changed: true, oldValue: '555' });
    expect(edge.messages[0]).toContain('Clears the current value "555"');
    const newCo = annotations.get(2);
    expect(newCo.cells.get('SLA__c').messages).toEqual(['Required for new records.']);
    expect(newCo.cells.get('Phone').messages[0]).toContain('"n/a"');
    expect(newCo.rowIssues[0]).toContain('fill in the required field');
    expect(newCo.needsAttention).toBe(true);
    expect(annotations.get(3).needsAttention).toBe(false);
  });

  it('keeps imported, added, match and problem fields when hiding unused fields', () => {
    const annotations = new Map([[3, { cells: new Map([['SLA__c', { problem: true }]]) }]]);
    const used = selectUsedColumnApiNames({
      columns,
      rows,
      addedApiNames: new Set(['Rating']),
      matchFieldApiNames: ['Name'],
      annotations,
      isRequired: (column) => column.required
    });
    expect([...used]).toEqual(['Name', 'Phone', 'SLA__c', 'Rating']);
  });

  it('keeps the required fields of a blank grid', () => {
    const used = selectUsedColumnApiNames({ columns, rows: [{ clientId: 9, values: {} }], addedApiNames: new Set(), matchFieldApiNames: [], isRequired: (column) => column.required });
    expect([...used]).toEqual(['Name', 'SLA__c']);
  });
});

describe('picklist check', () => {
  it('flags values that are not among the picklist values', () => {
    const columns = [{ apiName: 'SLA__c', label: 'SLA', editable: true, type: 'picklist', options: [{ label: 'Gold', value: 'Gold' }] }];
    const rows = [
      { clientId: 1, values: { SLA__c: 'Diamond' }, suppliedFields: new Set(['SLA__c']) },
      { clientId: 2, values: { SLA__c: 'Gold' }, suppliedFields: new Set(['SLA__c']) }
    ];
    const plan = {
      entries: [
        { clientId: 1, operation: 'update', recordId: 'a1', changes: [{ apiName: 'SLA__c', label: 'SLA', oldValue: 'Gold', newValue: 'Diamond' }] },
        { clientId: 2, operation: 'create', recordId: null, changes: [] }
      ],
      summary: { sharedTargets: [] }
    };
    const annotations = buildGridAnnotations({ plan, rows, columns });
    expect(annotations.get(1).cells.get('SLA__c').messages).toEqual(['"Diamond" isn\'t a value of the SLA picklist.']);
    expect(annotations.get(2).needsAttention).toBe(false);
  });
});
