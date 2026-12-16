@IsTest
private class InspectorNativeDebugLogsTest {
    private static final String LOG_ID = String.valueOf(Id.valueOf('07L000000000001'));
    private static final String OTHER_LOG_ID = String.valueOf(Id.valueOf('07L000000000002'));
    private static final String SAMPLE_LOG = String.join(
        new List<String>{
            '67.0 APEX_CODE,FINEST;APEX_PROFILING,INFO',
            '10:00:00.0 (100)|CODE_UNIT_STARTED|[EXTERNAL]|01p000000000001|AccountService.run()',
            '10:00:00.0 (200)|USER_DEBUG|[12]|DEBUG|hello',
            '10:00:00.0 (300)|SOQL_EXECUTE_BEGIN|[14]|Aggregations:0|SELECT Id FROM Account',
            '10:00:00.0 (400)|DML_BEGIN|[20]|Op:Insert|Type:Contact|Rows:1',
            '10:00:00.0 (500)|CODE_UNIT_STARTED|[EXTERNAL]|01q000000000001|ContactTrigger on Contact trigger event BeforeInsert|__sfdc_trigger/ContactTrigger',
            '10:00:00.0 (600)|EXCEPTION_THROWN|[7]|System.NullPointerException: Attempt to de-reference a null object',
            '10:00:00.0 (700)|CODE_UNIT_STARTED|[EXTERNAL]|01p000000000001|AccountService.run()',
            '10:00:00.0 (800)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex'
        },
        '\n'
    );

    private static String logRecord(String id, Integer size) {
        return '{"Id":"' + id + '","LogUserId":"' + UserInfo.getUserId() + '","Operation":"/aura","Request":"Application","Application":"Browser",'
            + '"Status":"Success","Location":"SystemLog","LogLength":' + size + ',"DurationMilliseconds":42,"StartTime":"2026-12-16T10:00:00.000+0000"}';
    }

    @IsTest
    static void getLogs_listsLogsWithUserNamesAndStorage() {
        InspectorNativeRestMock mock = InspectorNativeRestMock.install()
            .answer('GET', 'SELECT Id, LogUserId', 200, '{"records":[' + logRecord(LOG_ID, 1500) + ']}')
            .answer('GET', '/query/01gNEXT', 200, '{"records":[{"LogLength":500}]}')
            .answer('GET', 'SELECT LogLength FROM ApexLog', 200, '{"records":[{"LogLength":1500}],"nextRecordsUrl":"/services/data/v67.0/tooling/query/01gNEXT-2000"}');

        Test.startTest();
        InspectorNativeDebugLogs.LogPage page = InspectorNativeDebugLogs.getLogs(UserInfo.getUserId());
        Test.stopTest();

        Assert.areEqual(1, page.rows.size(), 'One log is listed');
        InspectorNativeDebugLogs.LogRow row = page.rows[0];
        Assert.areEqual(UserInfo.getName(), row.userName, 'The user Id is resolved to a name');
        Assert.areEqual(1500, row.sizeBytes, 'LogLength becomes sizeBytes');
        Assert.areEqual(42, row.durationMs, 'DurationMilliseconds becomes durationMs');
        Assert.areEqual(Datetime.newInstanceGmt(2026, 12, 16, 10, 0, 0), row.startTime, 'StartTime is parsed');
        Assert.isTrue(row.downloadUrl.endsWith('/servlet/servlet.FileDownload?file=' + LOG_ID), 'The download link points at the log');
        Assert.areEqual(2, page.totalCount, 'Storage counts logs on every page');
        Assert.areEqual(2000, page.totalBytes, 'Storage adds up every page');
        Assert.isFalse(page.isTruncated, 'One log is not truncated');
        Assert.isTrue(mock.find('WHERE LogUserId = \'' + UserInfo.getUserId() + '\'') != null, 'The user filter is sent');
    }

    @IsTest
    static void getLogs_showsTheApiErrorMessage() {
        InspectorNativeRestMock.install().answer('GET', 'FROM ApexLog', 403, '[{"message":"Insufficient privileges"}]');

        Test.startTest();
        try {
            InspectorNativeDebugLogs.getLogs(null);
            Assert.fail('An API error should be thrown');
        } catch (AuraHandledException error) {
            Assert.areEqual('Insufficient privileges', error.getMessage(), 'The API message is passed on');
        }
        Test.stopTest();
    }

    @IsTest
    static void getLogSummaries_readsCodeUnitsErrorsAndCounts() {
        InspectorNativeRestMock.install()
            .answer('GET', 'SELECT Id, LogLength FROM ApexLog', 200, '{"records":[{"Id":"' + LOG_ID + '","LogLength":900},{"Id":"' + OTHER_LOG_ID + '","LogLength":' + (InspectorNativeDebugLogs.MAX_SUMMARY_BYTES + 1) + '}]}')
            .answer('GET', '/ApexLog/' + LOG_ID + '/Body', 200, SAMPLE_LOG);

        Test.startTest();
        List<InspectorNativeDebugLogs.LogSummary> summaries = InspectorNativeDebugLogs.getLogSummaries(new List<Id>{ LOG_ID, OTHER_LOG_ID, '07L000000000003' });
        Test.stopTest();

        Assert.areEqual(3, summaries.size(), 'One summary per requested log');
        InspectorNativeDebugLogs.LogSummary summary = summaries[0];
        Assert.areEqual(
            new List<String>{ 'AccountService.run()', 'ContactTrigger on Contact trigger event BeforeInsert', 'execute_anonymous_apex' },
            summary.codeUnits,
            'Each code unit is named once, in order'
        );
        Assert.areEqual(4, summary.codeUnitCount, 'Every code unit start is counted');
        Assert.areEqual('System.NullPointerException: Attempt to de-reference a null object', summary.errorText, 'The first error is kept without its line number');
        Assert.areEqual(1, summary.debugCount, 'Debug statements are counted');
        Assert.areEqual(1, summary.soqlCount, 'Queries are counted');
        Assert.areEqual(1, summary.dmlCount, 'DML is counted');
        Assert.areEqual('Too large to summarize; open or download it.', summaries[1].readError, 'Large logs are not read');
        Assert.areEqual('This log no longer exists.', summaries[2].readError, 'Missing logs are reported');
    }

    @IsTest
    static void getLogSummaries_returnsNothingForNoIds() {
        Test.startTest();
        List<InspectorNativeDebugLogs.LogSummary> summaries = InspectorNativeDebugLogs.getLogSummaries(null);
        Test.stopTest();

        Assert.isTrue(summaries.isEmpty(), 'No Ids give no summaries');
    }

    @IsTest
    static void codeUnitName_usesTheLastFieldWithoutAnId() {
        Assert.areEqual('Flow:Account', InspectorNativeDebugLogs.codeUnitName('[EXTERNAL]|Flow:Account'), 'A flow has no Id');
        Assert.areEqual('Validation:Account:001000000000001', InspectorNativeDebugLogs.codeUnitName('[EXTERNAL]|Validation:Account:001000000000001'), 'A validation keeps its text');
        Assert.isNull(InspectorNativeDebugLogs.codeUnitName('[EXTERNAL]'), 'Nothing to name');
    }

    @IsTest
    static void getLogBody_returnsTheText() {
        InspectorNativeRestMock.install()
            .answer('GET', 'SELECT LogLength FROM ApexLog WHERE Id', 200, '{"records":[{"LogLength":900}]}')
            .answer('GET', '/ApexLog/' + LOG_ID + '/Body', 200, SAMPLE_LOG);

        Test.startTest();
        String body = InspectorNativeDebugLogs.getLogBody(LOG_ID);
        Test.stopTest();

        Assert.areEqual(SAMPLE_LOG, body, 'The log text is returned as is');
    }

    @IsTest
    static void getLogBody_refusesLargeLogs() {
        InspectorNativeRestMock.install()
            .answer('GET', 'SELECT LogLength FROM ApexLog WHERE Id', 200, '{"records":[{"LogLength":' + (InspectorNativeDebugLogs.MAX_VIEW_BYTES + 1) + '}]}');

        Test.startTest();
        try {
            InspectorNativeDebugLogs.getLogBody(LOG_ID);
            Assert.fail('A large log should be refused');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().contains('too large'), 'The message says why');
        }
        Test.stopTest();
    }

    @IsTest
    static void getLogBody_reportsMissingLogs() {
        InspectorNativeRestMock.install().answer('GET', 'SELECT LogLength FROM ApexLog WHERE Id', 200, '{"records":[]}');

        Test.startTest();
        try {
            InspectorNativeDebugLogs.getLogBody(LOG_ID);
            Assert.fail('A missing log should be reported');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().contains('no longer exists'), 'The message says why');
        }
        Test.stopTest();
    }

    @IsTest
    static void deleteLogs_countsSuccessesAndFailures() {
        InspectorNativeRestMock mock = InspectorNativeRestMock.install()
            .answer('DELETE', '/composite/sobjects', 200, '[{"id":"' + LOG_ID + '","success":true,"errors":[]},{"id":"' + OTHER_LOG_ID + '","success":false,"errors":[{"message":"entity is deleted"}]}]');

        Test.startTest();
        InspectorNativeDebugLogs.DeleteResult result = InspectorNativeDebugLogs.deleteLogs(new List<Id>{ LOG_ID, OTHER_LOG_ID });
        Test.stopTest();

        Assert.areEqual(1, result.deleted, 'One log was deleted');
        Assert.areEqual(1, result.failed, 'One log failed');
        Assert.areEqual(new List<String>{ 'entity is deleted' }, result.messages, 'The failure reason is kept');
        Assert.isFalse(result.hasMore, 'Everything was attempted');
        String endpoint = mock.find('/composite/sobjects').getEndpoint();
        Assert.isTrue(endpoint.contains(LOG_ID) && endpoint.contains(OTHER_LOG_ID), 'Both Ids are sent in one call');
        Assert.areEqual(1, mock.requests.size(), 'One API call deletes both');
    }

    @IsTest
    static void deleteLogs_doesNothingForNoIds() {
        Test.startTest();
        InspectorNativeDebugLogs.DeleteResult result = InspectorNativeDebugLogs.deleteLogs(new List<Id>());
        Test.stopTest();

        Assert.areEqual(0, result.deleted, 'Nothing to delete');
    }

    @IsTest
    static void deleteAllLogs_deletesTheQueriedLogs() {
        InspectorNativeRestMock.install()
            .answer('GET', 'SELECT Id FROM ApexLog', 200, '{"records":[{"Id":"' + LOG_ID + '"}]}')
            .answer('DELETE', '/composite/sobjects', 200, '[{"id":"' + LOG_ID + '","success":true,"errors":[]}]');

        Test.startTest();
        InspectorNativeDebugLogs.DeleteResult result = InspectorNativeDebugLogs.deleteAllLogs(UserInfo.getUserId());
        Test.stopTest();

        Assert.areEqual(1, result.deleted, 'The user\'s log was deleted');
    }
}
