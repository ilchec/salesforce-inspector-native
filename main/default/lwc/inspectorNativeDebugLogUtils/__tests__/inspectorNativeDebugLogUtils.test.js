import {
  codeUnitName,
  describeWhatRan,
  eventCategory,
  filterEntries,
  filterLogs,
  formatBytes,
  formatDuration,
  formatTimeLeft,
  groupQueries,
  hasError,
  isOwnLog,
  parseEntries,
  parseHeader,
  parseLog
} from 'c/inspectorNativeDebugLogUtils';

const SAMPLE_LOG = [
  '67.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;DB,INFO',
  'Execute Anonymous: insert new Account(Name = \'x\');',
  '10:00:00.0 (1000000)|EXECUTION_STARTED',
  '10:00:00.0 (2000000)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex',
  '10:00:00.0 (3000000)|USER_DEBUG|[1]|DEBUG|first line',
  'second line',
  '10:00:00.0 (4000000)|SOQL_EXECUTE_BEGIN|[2]|Aggregations:0|SELECT Id FROM Contact WHERE AccountId = :tmpVar1',
  '10:00:00.0 (6000000)|SOQL_EXECUTE_END|[2]|Rows:3',
  '10:00:00.0 (7000000)|SOQL_EXECUTE_BEGIN|[2]|Aggregations:0|SELECT Id FROM Contact WHERE AccountId = :tmpVar1',
  '10:00:00.0 (8000000)|SOQL_EXECUTE_END|[2]|Rows:1',
  '10:00:00.0 (9000000)|DML_BEGIN|[3]|Op:Insert|Type:Account|Rows:1',
  '10:00:00.0 (10000000)|CODE_UNIT_STARTED|[EXTERNAL]|01q000000000001|AccountTrigger on Account trigger event BeforeInsert|__sfdc_trigger/AccountTrigger',
  '10:00:00.0 (11000000)|EXCEPTION_THROWN|[7]|System.NullPointerException: Attempt to de-reference a null object',
  '10:00:00.0 (12000000)|CODE_UNIT_FINISHED|AccountTrigger on Account trigger event BeforeInsert|__sfdc_trigger/AccountTrigger',
  '10:00:00.0 (13000000)|DML_END|[3]',
  '10:00:00.0 (14000000)|FATAL_ERROR|System.DmlException: Insert failed',
  '',
  'AnonymousBlock: line 3, column 1',
  '10:00:00.0 (15000000)|LIMIT_USAGE_FOR_NS|(default)|',
  '  Number of SOQL queries: 2 out of 100',
  '  Maximum CPU time: 9000 out of 10000',
  '10:00:00.0 (16000000)|CODE_UNIT_FINISHED|execute_anonymous_apex',
  '10:00:00.0 (17000000)|EXECUTION_FINISHED',
  ''
].join('\n');

describe('codeUnitName', () => {
  it('takes the name after an Id', () => {
    expect(codeUnitName('[EXTERNAL]|01p000000000001|MyClass.run()')).toBe('MyClass.run()');
    expect(codeUnitName('[EXTERNAL]|01q000000000001AAA|T on Account trigger event BeforeInsert|__sfdc_trigger/T')).toBe('T on Account trigger event BeforeInsert');
  });

  it('takes the last field without an Id', () => {
    expect(codeUnitName('[EXTERNAL]|execute_anonymous_apex')).toBe('execute_anonymous_apex');
    expect(codeUnitName('[EXTERNAL]|Flow:Account')).toBe('Flow:Account');
    expect(codeUnitName('[EXTERNAL]')).toBeUndefined();
    expect(codeUnitName(undefined)).toBeUndefined();
  });
});

describe('parseEntries', () => {
  it('joins continuation lines to the entry before them', () => {
    const { header, entries } = parseEntries(SAMPLE_LOG);
    expect(header).toBe("67.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;DB,INFO\nExecute Anonymous: insert new Account(Name = 'x');");
    const debug = entries.find((entry) => entry.event === 'USER_DEBUG');
    expect(debug.detail).toBe('[1]|DEBUG|first line\nsecond line');
    expect(debug.lineNumber).toBe(5);
    expect(debug.nanos).toBe(3000000);
    expect(entries[entries.length - 1].event).toBe('EXECUTION_FINISHED');
  });

  it('handles empty text', () => {
    expect(parseEntries('')).toEqual({ header: '', entries: [] });
    expect(parseEntries(undefined).entries).toEqual([]);
  });
});

describe('parseHeader', () => {
  it('reads the API version and levels', () => {
    expect(parseHeader('67.0 APEX_CODE,FINEST;DB,INFO')).toEqual({
      apiVersion: '67.0',
      levels: [
        { category: 'APEX_CODE', level: 'FINEST' },
        { category: 'DB', level: 'INFO' }
      ]
    });
    expect(parseHeader('')).toEqual({ apiVersion: undefined, levels: [] });
  });
});

describe('parseLog', () => {
  const log = parseLog(SAMPLE_LOG);

  it('builds the code unit tree with durations and counts', () => {
    expect(log.codeUnits.map((unit) => [unit.name, unit.depth, unit.ms])).toEqual([
      ['execute_anonymous_apex', 0, 14],
      ['AccountTrigger on Account trigger event BeforeInsert', 1, 2]
    ]);
    expect(log.codeUnits[0]).toMatchObject({ soql: 2, dml: 1, debug: 1, errors: 1, isOpen: false });
    expect(log.codeUnits[1]).toMatchObject({ errors: 1, soql: 0 });
  });

  it('collects debug statements with their code unit', () => {
    expect(log.debugs).toEqual([
      expect.objectContaining({ line: '1', level: 'DEBUG', message: 'first line\nsecond line', codeUnit: 'execute_anonymous_apex', lineNumber: 5 })
    ]);
  });

  it('pairs queries with their row counts and times', () => {
    expect(log.queries.map((query) => [query.query, query.rows, query.ms, query.line])).toEqual([
      ['SELECT Id FROM Contact WHERE AccountId = :tmpVar1', 3, 2, '2'],
      ['SELECT Id FROM Contact WHERE AccountId = :tmpVar1', 1, 1, '2']
    ]);
    expect(log.queryGroups).toEqual([expect.objectContaining({ count: 2, rows: 4, ms: 3, firstLineNumber: 7 })]);
  });

  it('reads DML operations', () => {
    expect(log.dmls).toEqual([expect.objectContaining({ operation: 'Insert', objectType: 'Account', rows: 1, ms: 4, line: '3' })]);
  });

  it('collects errors, with the stack trace of a fatal error', () => {
    expect(log.errors.map((error) => [error.event, error.message, error.codeUnit])).toEqual([
      ['EXCEPTION_THROWN', 'System.NullPointerException: Attempt to de-reference a null object', 'AccountTrigger on Account trigger event BeforeInsert'],
      ['FATAL_ERROR', 'System.DmlException: Insert failed\n\nAnonymousBlock: line 3, column 1', 'execute_anonymous_apex']
    ]);
  });

  it('reads limit usage and flags high usage', () => {
    expect(log.limits).toEqual([
      {
        namespace: 'default',
        rows: [
          { name: 'Number of SOQL queries', used: 2, max: 100, percent: 2, isHigh: false },
          { name: 'Maximum CPU time', used: 9000, max: 10000, percent: 90, isHigh: true }
        ]
      }
    ]);
  });

  it('counts events and the total time', () => {
    expect(log.totalMs).toBe(17);
    expect(log.eventCounts.find((count) => count.event === 'SOQL_EXECUTE_BEGIN').count).toBe(2);
    expect(log.apiVersion).toBe('67.0');
    expect(log.isTruncated).toBe(false);
  });

  it('marks a code unit that never finished as open', () => {
    const open = parseLog('10:00:00.0 (1000000)|CODE_UNIT_STARTED|[EXTERNAL]|x\n10:00:00.0 (5000000)|USER_DEBUG|[1]|DEBUG|y');
    expect(open.codeUnits[0]).toMatchObject({ isOpen: true, ms: 4 });
  });

  it('notices a log Salesforce cut short', () => {
    expect(parseLog('*** Skipped 1234 bytes of detailed log').isTruncated).toBe(true);
  });
});

describe('groupQueries', () => {
  it('sorts the most repeated query first and ignores whitespace', () => {
    const groups = groupQueries([
      { query: 'SELECT Id FROM A', rows: 1, ms: 1, lineNumber: 1 },
      { query: 'SELECT  Id FROM B', rows: 2, ms: 1, lineNumber: 2 },
      { query: 'SELECT Id FROM B', rows: 3, ms: 2, lineNumber: 3 }
    ]);
    expect(groups.map((group) => [group.query, group.count, group.rows])).toEqual([
      ['SELECT Id FROM B', 2, 5],
      ['SELECT Id FROM A', 1, 1]
    ]);
  });
});

describe('filterEntries', () => {
  const { entries } = parseLog(SAMPLE_LOG);

  it('filters by text, event and category', () => {
    expect(filterEntries(entries, { search: 'nullpointer' }).map((entry) => entry.event)).toEqual(['EXCEPTION_THROWN']);
    expect(filterEntries(entries, { event: 'DML_BEGIN' })).toHaveLength(1);
    expect(filterEntries(entries, { category: 'error' }).map((entry) => entry.event)).toEqual(['EXCEPTION_THROWN', 'FATAL_ERROR']);
    expect(filterEntries(entries, {})).toHaveLength(entries.length);
  });
});

describe('eventCategory', () => {
  it('groups events for colouring', () => {
    expect(eventCategory('FATAL_ERROR')).toBe('error');
    expect(eventCategory('USER_DEBUG')).toBe('debug');
    expect(eventCategory('SOQL_EXECUTE_END')).toBe('soql');
    expect(eventCategory('HEAP_ALLOCATE')).toBe('other');
  });
});

describe('filterLogs and hasError', () => {
  const rows = [
    { id: '1', userId: 'u1', userName: 'Ada', operation: '/aura', status: 'Success', summary: { codeUnits: ['AccountService.run()'] } },
    { id: '2', userId: 'u2', userName: 'Bob', operation: 'Api', status: 'Assertion Failed' },
    { id: '3', userId: 'u1', userName: 'Ada', operation: '/aura', status: 'Success', summary: { codeUnits: [], errorText: 'Caught exception' } }
  ];

  it('filters by user, errors and text including what ran', () => {
    expect(filterLogs(rows, { userId: 'u1' }).map((row) => row.id)).toEqual(['1', '3']);
    expect(filterLogs(rows, { errorsOnly: true }).map((row) => row.id)).toEqual(['2', '3']);
    expect(filterLogs(rows, { search: 'accountservice' }).map((row) => row.id)).toEqual(['1']);
    expect(filterLogs(rows, {})).toHaveLength(3);
  });

  it('treats a failed status or a found error as an error', () => {
    expect(rows.map(hasError)).toEqual([false, true, true]);
  });

  it('treats a translated success status as success', () => {
    expect(hasError({ status: 'Erfolg' })).toBe(false);
    expect(hasError({ status: 'Erfolg', summary: { codeUnits: [], errorText: 'System.DmlException' } })).toBe(true);
    expect(hasError({ status: 'Insert failed. First exception on row 0; first error: REQUIRED_FIELD_MISSING, Erforderliche Felder fehlen: [Name]' })).toBe(true);
    expect(hasError({ status: 'Attempt to de-reference a null object' })).toBe(true);
  });

  it('recognizes and hides logs where only this app ran', () => {
    const own = [
      { id: '4', operation: '/apex/inspectornativesessionid', status: 'Success' },
      { id: '5', operation: '/aura', status: 'Success', summary: { codeUnits: ['apex://InspectorNativeDebugLogs/ACTION$getLogs', 'VF: /apex/inspectornativesessionid'] } }
    ];
    const mixed = { id: '6', operation: '/aura', status: 'Success', summary: { codeUnits: ['InspectorNativeSoqlRunner.run()', 'AccountTrigger'] } };
    expect(own.map(isOwnLog)).toEqual([true, true]);
    expect(isOwnLog(mixed)).toBe(false);
    expect(filterLogs([...rows, ...own, mixed], { hideOwn: true }).map((row) => row.id)).toEqual(['1', '2', '3', '6']);
  });
});

describe('formatting', () => {
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(4300)).toBe('4.2 KB');
    expect(formatBytes(20 * 1024)).toBe('20 KB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(formatBytes(undefined)).toBe('0 B');
  });

  it('formats durations', () => {
    expect(formatDuration(42)).toBe('42 ms');
    expect(formatDuration(1300)).toBe('1.3 s');
    expect(formatDuration(125000)).toBe('2 min 5 s');
    expect(formatDuration(120000)).toBe('2 min');
  });

  it('formats time left', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    expect(formatTimeLeft('2026-12-16T10:45:00Z', now)).toBe('45 min left');
    expect(formatTimeLeft('2026-12-16T13:10:00Z', now)).toBe('3 h 10 min left');
    expect(formatTimeLeft('2026-12-16T12:00:00Z', now)).toBe('2 h left');
    expect(formatTimeLeft('2026-12-16T10:00:30Z', now)).toBe('Less than a minute left');
    expect(formatTimeLeft('2026-12-16T09:00:00Z', now)).toBe('Expired');
  });

  it('describes what ran', () => {
    expect(describeWhatRan({ operation: '/aura' })).toEqual({ title: '/aura', more: undefined });
    expect(describeWhatRan({ summary: { codeUnits: ['A', 'B', 'C'], codeUnitCount: 5 } })).toEqual({ title: 'A, B', more: '+3 more' });
    expect(describeWhatRan({ summary: { codeUnits: ['A'], codeUnitCount: 1 } })).toEqual({ title: 'A', more: undefined });
  });
});
