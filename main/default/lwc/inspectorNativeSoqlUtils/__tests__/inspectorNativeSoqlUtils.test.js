import {
  addToHistory,
  aggregateOptionsForField,
  applyDisplayLimit,
  applySuggestion,
  buildCondition,
  buildKeysetPageQuery,
  buildSoqlFromModel,
  buildSuggestions,
  canPageById,
  getCompletionContext,
  getQueryLimit,
  isAggregateQuery,
  isCountOnlyQuery,
  orderColumns,
  parseSoql,
  resolveRelationshipPath,
  splitTopLevel
} from 'c/inspectorNativeSoqlUtils';

const ACCOUNT_FIELDS = [
  { name: 'Id', label: 'Account ID', type: 'ID', groupable: true, sortable: true, filterable: true, referenceTo: [] },
  { name: 'Name', label: 'Account Name', type: 'STRING', groupable: true, sortable: true, filterable: true, referenceTo: [] },
  { name: 'Industry', label: 'Industry', type: 'PICKLIST', groupable: true, sortable: true, filterable: true, referenceTo: [], picklistValues: ['Banking', 'Technology'] },
  { name: 'AnnualRevenue', label: 'Annual Revenue', type: 'CURRENCY', groupable: false, sortable: true, filterable: true, referenceTo: [] },
  { name: 'Description', label: 'Description', type: 'TEXTAREA', groupable: false, sortable: false, filterable: false, referenceTo: [] },
  { name: 'CreatedDate', label: 'Created Date', type: 'DATETIME', groupable: false, sortable: true, filterable: true, referenceTo: [] },
  { name: 'OwnerId', label: 'Owner ID', type: 'REFERENCE', relationshipName: 'Owner', groupable: true, sortable: true, filterable: true, referenceTo: ['User'] }
];
const CONTACT_FIELDS = [
  { name: 'Id', label: 'Contact ID', type: 'ID', groupable: true, sortable: true, filterable: true, referenceTo: [] },
  { name: 'LastName', label: 'Last Name', type: 'STRING', groupable: true, sortable: true, filterable: true, referenceTo: [] },
  { name: 'AccountId', label: 'Account ID', type: 'REFERENCE', relationshipName: 'Account', groupable: true, sortable: true, filterable: true, referenceTo: ['Account'] }
];
const OBJECTS = [
  { apiName: 'Account', label: 'Account' },
  { apiName: 'AccountContactRelation', label: 'Account Contact Relationship' },
  { apiName: 'Contact', label: 'Contact' }
];
const cache = () =>
  new Map([
    ['account', ACCOUNT_FIELDS],
    ['contact', CONTACT_FIELDS]
  ]);

describe('parsing', () => {
  it('splits top-level clauses and ignores keywords inside quotes and subqueries', () => {
    const parsed = parseSoql("SELECT Id, (SELECT Id FROM Contacts WHERE LastName = 'x') FROM Account WHERE Name = 'from where' ORDER BY Name LIMIT 5");
    expect(parsed.select).toBe("Id, (SELECT Id FROM Contacts WHERE LastName = 'x')");
    expect(parsed.from).toBe('Account');
    expect(parsed.objectApiName).toBe('Account');
    expect(parsed.where).toBe("Name = 'from where'");
    expect(parsed.orderBy).toBe('Name');
    expect(parsed.limit).toBe('5');
  });

  it('handles multi-word clauses and lowercase', () => {
    const parsed = parseSoql('select industry, count(id) from account group by industry having count(id) > 1 order by industry');
    expect(parsed.groupBy).toBe('industry');
    expect(parsed.having).toBe('count(id) > 1');
    expect(parsed.orderBy).toBe('industry');
  });

  it('splits select items at the top level only', () => {
    expect(splitTopLevel("Id, COUNT(Id), FORMAT(Amount), (SELECT Id, Name FROM Contacts), 'a,b'")).toEqual([
      'Id',
      'COUNT(Id)',
      'FORMAT(Amount)',
      '(SELECT Id, Name FROM Contacts)',
      "'a,b'"
    ]);
  });

  it('recognises count-only and aggregate queries', () => {
    expect(isCountOnlyQuery('SELECT COUNT() FROM Account')).toBe(true);
    expect(isCountOnlyQuery('SELECT COUNT(Id) FROM Account')).toBe(false);
    expect(isAggregateQuery('SELECT COUNT(Id) FROM Account')).toBe(true);
    expect(isAggregateQuery('SELECT Industry FROM Account GROUP BY Industry')).toBe(true);
    expect(isAggregateQuery('SELECT Id, (SELECT COUNT() FROM Contacts) FROM Account')).toBe(false);
    expect(isAggregateQuery('SELECT COUNT() FROM Account')).toBe(false);
  });
});

describe('query rewriting', () => {
  it('adds a display limit of max + 1 and keeps a smaller user limit', () => {
    expect(applyDisplayLimit('SELECT Id FROM Account', 200)).toEqual({ soql: 'SELECT Id FROM Account LIMIT 201', isCapped: true });
    expect(applyDisplayLimit('SELECT Id FROM Account LIMIT 10', 200)).toEqual({ soql: 'SELECT Id FROM Account LIMIT 10', isCapped: false });
    expect(applyDisplayLimit('SELECT Id FROM Account LIMIT 5000', 200).soql).toBe('SELECT Id FROM Account LIMIT 201');
    expect(applyDisplayLimit('SELECT Id FROM Account LIMIT 5000 OFFSET 10', 200).soql).toBe('SELECT Id FROM Account LIMIT 201 OFFSET 10');
    expect(applyDisplayLimit('SELECT Id FROM Account OFFSET 10;', 200).soql).toBe('SELECT Id FROM Account LIMIT 201 OFFSET 10');
  });

  it('leaves aggregate and count queries alone', () => {
    expect(applyDisplayLimit('SELECT COUNT() FROM Account', 200).isCapped).toBe(false);
    expect(applyDisplayLimit('SELECT Industry, COUNT(Id) FROM Account GROUP BY Industry', 200).isCapped).toBe(false);
  });

  it('knows when a query can be paged by Id', () => {
    expect(canPageById('SELECT Name FROM Account WHERE Name != null')).toBe(true);
    expect(canPageById('SELECT Name FROM Account ORDER BY Id')).toBe(true);
    expect(canPageById('SELECT Name FROM Account ORDER BY Name')).toBe(false);
    expect(canPageById('SELECT Name FROM Account LIMIT 10 OFFSET 5')).toBe(false);
    expect(canPageById('SELECT COUNT(Id) FROM Account')).toBe(false);
    expect(getQueryLimit('SELECT Name FROM Account LIMIT 30')).toBe(30);
    expect(getQueryLimit('SELECT Name FROM Account')).toBeUndefined();
  });

  it('builds keyset pages that add Id and keep the filter', () => {
    expect(buildKeysetPageQuery("SELECT Name FROM Account WHERE Name LIKE 'A%' OR Name = 'B' LIMIT 10", null, 2000)).toBe(
      "SELECT Id, Name FROM Account WHERE (Name LIKE 'A%' OR Name = 'B') ORDER BY Id LIMIT 2000"
    );
    expect(buildKeysetPageQuery('SELECT Id, Name FROM Account', '001000000000001AAA', 500)).toBe(
      "SELECT Id, Name FROM Account WHERE Id > '001000000000001AAA' ORDER BY Id LIMIT 500"
    );
  });

  it('orders result columns like the SELECT list', () => {
    expect(orderColumns(['Id', 'Account.Name', 'LastName'], 'LastName, Account.Name, Id')).toEqual(['LastName', 'Account.Name', 'Id']);
    expect(orderColumns(['Id', 'Name', 'Owner.Id', 'Owner.Name', 'OwnerId'], 'Name, Owner.Name')).toEqual(['Name', 'Owner.Name']);
    expect(orderColumns(['Id', 'Name', 'Phone'], 'FIELDS(STANDARD)')).toEqual(['Id', 'Name', 'Phone']);
    expect(orderColumns(['Industry', 'expr0', 'expr1', 'total'], 'Industry, COUNT(Id), SUM(AnnualRevenue) total, MAX(Name)', true)).toEqual([
      'Industry',
      'expr0',
      'total',
      'expr1'
    ]);
    expect(orderColumns(['Name', 'expr0'], 'Owner.Name, COUNT(Id)', true)).toEqual(['Name', 'expr0']);
    expect(orderColumns(['Id', 'Industry'], 'toLabel(Industry), Id')).toEqual(['Industry', 'Id']);
  });
});

describe('autocomplete', () => {
  const suggest = (text, cursor = text.length) => {
    const context = getCompletionContext(text, cursor);
    return { context, ...buildSuggestions(context, { objects: OBJECTS, describeCache: cache() }) };
  };

  it('suggests SELECT on an empty editor', () => {
    expect(suggest('').items.map((item) => item.value)).toEqual(['SELECT']);
  });

  it('suggests objects after FROM, prefix matches first', () => {
    const { context, items } = suggest('SELECT Id FROM acc');
    expect(context.clause).toBe('from');
    expect(items.map((item) => item.value)).toEqual(['Account', 'AccountContactRelation']);
    const ranked = buildSuggestions(context, { objects: [{ apiName: 'AcceptedEventRelation', label: 'x' }, ...OBJECTS] }).items;
    expect(ranked[0].value).toBe('Account');
  });

  it('suggests keywords once the object is typed', () => {
    expect(suggest('SELECT Id FROM Account wh').items[0].value).toBe('WHERE');
  });

  it('suggests fields of the FROM object in SELECT, even when FROM comes later', () => {
    const text = 'SELECT Na FROM Account';
    const { context, items } = suggest(text, 'SELECT Na'.length);
    expect(context.clause).toBe('select');
    expect(context.objectApiName).toBe('Account');
    expect(items[0].value).toBe('Name');
  });

  it('matches field labels as well as names', () => {
    expect(suggest('SELECT revenue FROM Account', 'SELECT revenue'.length).items.map((item) => item.value)).toContain('AnnualRevenue');
  });

  it('follows relationships, asking for a describe when needed', () => {
    const { context, items, missing } = suggest('SELECT Account.Na FROM Contact', 'SELECT Account.Na'.length);
    expect(context.path).toEqual(['Account']);
    expect(context.partial).toBe('Na');
    expect(items[0].value).toBe('Name');
    expect(missing).toBeUndefined();
    expect(suggest('SELECT Owner.Na FROM Account', 'SELECT Owner.Na'.length).missing).toBe('User');
  });

  it('offers relationship names with a trailing dot', () => {
    expect(suggest('SELECT Acc FROM Contact', 'SELECT Acc'.length).items.map((item) => item.value)).toEqual(
      expect.arrayContaining(['AccountId', 'Account.'])
    );
  });

  it('only offers groupable fields in GROUP BY and sortable ones in ORDER BY', () => {
    expect(suggest('SELECT Id FROM Account GROUP BY Annual').items.map((item) => item.value)).not.toContain('AnnualRevenue');
    expect(suggest('SELECT Id FROM Account ORDER BY Desc').items.map((item) => item.value)).not.toContain('Description');
  });

  it('suggests picklist values, date literals and booleans after an operator', () => {
    const picklist = suggest('SELECT Id FROM Account WHERE Industry = ');
    expect(picklist.context.valueField).toBe('Industry');
    expect(picklist.items.map((item) => item.value)).toEqual(expect.arrayContaining(["'Banking'", "'Technology'", 'null']));
    expect(suggest("SELECT Id FROM Account WHERE Industry = 'Te").items.map((item) => item.value)).toEqual(['Technology']);
    expect(suggest('SELECT Id FROM Account WHERE CreatedDate > LAST_N').items[0].value).toBe('LAST_N_DAYS:');
    expect(suggest("SELECT Id FROM Account WHERE Industry IN ('Banking', ").items.map((item) => item.value)).toContain("'Technology'");
  });

  it('uses the subquery object inside a semi-join', () => {
    const text = 'SELECT Id FROM Account WHERE Id IN (SELECT Acc FROM Contact)';
    const cursor = text.indexOf('Acc FROM Contact') + 3;
    const { context, items } = suggest(text, cursor);
    expect(context.objectApiName).toBe('Contact');
    expect(items.map((item) => item.value)).toContain('AccountId');
  });

  it('inserts fields with a comma in SELECT and keeps the relationship path', () => {
    const text = 'SELECT Na';
    const context = getCompletionContext(text);
    expect(applySuggestion(text, context, { value: 'Name', kind: 'field' })).toEqual({ text: 'SELECT Name, ', cursor: 13 });

    const relText = 'SELECT Account.Na FROM Contact';
    const relContext = getCompletionContext(relText, 'SELECT Account.Na'.length);
    expect(applySuggestion(relText, relContext, { value: 'Name', kind: 'field' }).text).toBe('SELECT Account.Name FROM Contact');
  });

  it('drops a dangling comma before FROM and closes quoted values', () => {
    const text = 'SELECT Id, Name, FR';
    expect(applySuggestion(text, getCompletionContext(text), { value: 'FROM', kind: 'keyword' }).text).toBe('SELECT Id, Name FROM ');
    const quoted = "SELECT Id FROM Account WHERE Industry = 'Te";
    expect(applySuggestion(quoted, getCompletionContext(quoted), { value: 'Technology', kind: 'value' }).text).toBe(
      "SELECT Id FROM Account WHERE Industry = 'Technology' "
    );
  });

  it('resolves relationship paths', () => {
    expect(resolveRelationshipPath('Contact', ['Account'], cache())).toEqual({ objectApiName: 'Account' });
    expect(resolveRelationshipPath('Contact', ['Nope'], cache())).toEqual({});
    expect(resolveRelationshipPath('Lead', [], cache())).toEqual({ missing: 'Lead' });
  });
});

describe('query builder', () => {
  const fieldsByName = new Map(ACCOUNT_FIELDS.map((field) => [field.name.toLowerCase(), field]));

  it('offers functions that fit the field type', () => {
    const values = (field) => aggregateOptionsForField(field).map((option) => option.value);
    expect(values(fieldsByName.get('annualrevenue'))).toEqual(['', 'COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX']);
    expect(values(fieldsByName.get('industry'))).toEqual(['', 'GROUP', 'COUNT', 'COUNT_DISTINCT', 'MIN', 'MAX']);
    expect(values(fieldsByName.get('description'))).toEqual(['']);
  });

  it('formats condition values by type', () => {
    expect(buildCondition({ field: 'Name', operator: '=', value: "O'Brien" }, fieldsByName.get('name'))).toBe("Name = 'O\\'Brien'");
    expect(buildCondition({ field: 'AnnualRevenue', operator: '>', value: '1000' }, fieldsByName.get('annualrevenue'))).toBe('AnnualRevenue > 1000');
    expect(buildCondition({ field: 'CreatedDate', operator: '>=', value: 'last_n_days:30' }, fieldsByName.get('createddate'))).toBe('CreatedDate >= LAST_N_DAYS:30');
    expect(buildCondition({ field: 'CreatedDate', operator: '>=', value: '2026-01-31' }, fieldsByName.get('createddate'))).toBe('CreatedDate >= 2026-01-31T00:00:00Z');
    expect(buildCondition({ field: 'Industry', operator: 'IN', value: 'Banking, Technology' }, fieldsByName.get('industry'))).toBe("Industry IN ('Banking', 'Technology')");
    expect(buildCondition({ field: 'Name', operator: 'CONTAINS', value: 'acme' }, fieldsByName.get('name'))).toBe("Name LIKE '%acme%'");
    expect(buildCondition({ field: 'Name', operator: 'IS NULL' }, fieldsByName.get('name'))).toBe('Name = null');
    expect(buildCondition({ field: 'AnnualRevenue', operator: '>', value: '' }, fieldsByName.get('annualrevenue'))).toBeUndefined();
    expect(buildCondition({ field: '', operator: '=' })).toBeUndefined();
  });

  it('builds a plain record query', () => {
    const { soql, notes } = buildSoqlFromModel(
      {
        objectApiName: 'Account',
        fields: [{ name: 'Id' }, { name: 'Name' }],
        conditions: [
          { field: 'Industry', operator: '=', value: 'Banking' },
          { field: 'AnnualRevenue', operator: '>', value: '5' }
        ],
        conditionLogic: 'OR',
        orderBy: { field: 'Name', direction: 'DESC', nulls: 'LAST' },
        limit: '50'
      },
      fieldsByName
    );
    expect(soql).toBe("SELECT Id, Name FROM Account WHERE Industry = 'Banking' OR AnnualRevenue > 5 ORDER BY Name DESC NULLS LAST LIMIT 50");
    expect(notes).toEqual([]);
  });

  it('groups plain fields automatically when aggregating', () => {
    const { soql, notes } = buildSoqlFromModel({
      objectApiName: 'Account',
      fields: [{ name: 'Industry' }, { name: 'AnnualRevenue', aggregate: 'SUM' }],
      countRecords: true
    });
    expect(soql).toBe('SELECT Industry, SUM(AnnualRevenue) sum_AnnualRevenue, COUNT(Id) record_count FROM Account GROUP BY Industry');
    expect(notes[0]).toContain('GROUP BY');
  });

  it('builds COUNT() when only counting', () => {
    expect(buildSoqlFromModel({ objectApiName: 'Account', fields: [], countRecords: true }).soql).toBe('SELECT COUNT() FROM Account');
    expect(buildSoqlFromModel({ objectApiName: 'Account', fields: [] }).soql).toBe('SELECT Id FROM Account');
    expect(buildSoqlFromModel({}).soql).toBe('');
  });

  it('supports explicit group by without functions', () => {
    expect(buildSoqlFromModel({ objectApiName: 'Account', fields: [{ name: 'Industry', aggregate: 'GROUP' }] }).soql).toBe(
      'SELECT Industry FROM Account GROUP BY Industry'
    );
  });
});

describe('history', () => {
  it('keeps the most recent first without duplicates', () => {
    expect(addToHistory(['b', 'a'], 'a')).toEqual(['a', 'b']);
    expect(addToHistory(['a'], '  ')).toEqual(['a']);
    expect(addToHistory(['a', 'b'], 'c', 2)).toEqual(['c', 'a']);
  });
});
