@IsTest
private class InspectorNativeTraceFlagsTest {
    private static final String FLAG_ID = '7tf000000000001';
    private static final String LEVEL_ID = '7dl000000000001';
    private static final String NEW_LEVEL_ID = '7dl000000000002';

    private static String levelRecord(String id, String developerName, String label) {
        return '{"Id":"' + id + '","DeveloperName":"' + developerName + '","MasterLabel":"' + label + '","ApexCode":"FINEST","ApexProfiling":"INFO",'
            + '"Callout":"NONE","Database":"INFO","Nba":"NONE","System":"DEBUG","Validation":"INFO","Visualforce":"NONE","Wave":"NONE","Workflow":"INFO"}';
    }

    private static Map<String, Object> sentBody(InspectorNativeRestMock mock, String endpointPart) {
        return (Map<String, Object>) JSON.deserializeUntyped(mock.find(endpointPart).getBody());
    }

    @IsTest
    static void getLoggingState_listsFlagsAndLevelsWithPresetsFirst() {
        Datetime expiration = Datetime.now().addHours(1);
        InspectorNativeRestMock.install()
            .answer('GET', 'FROM DebugLevel', 200, '{"records":[' + levelRecord(LEVEL_ID, 'SFDC_DevConsole', 'SFDC_DevConsole') + ',' + levelRecord(NEW_LEVEL_ID, 'SIN_Light', 'Inspector Native: Light') + ']}')
            .answer('GET', 'FROM TraceFlag', 200, '{"records":[{"Id":"' + FLAG_ID + '","TracedEntityId":"' + UserInfo.getUserId() + '","LogType":"USER_DEBUG",'
                + '"DebugLevelId":"' + LEVEL_ID + '","DebugLevel":{"MasterLabel":"SFDC_DevConsole"},"StartDate":"2026-12-16T10:00:00.000+0000",'
                + '"ExpirationDate":"' + InspectorNativeRestClient.toApiDatetime(expiration).replace('Z', '+0000') + '"}]}');

        Test.startTest();
        InspectorNativeTraceFlags.LoggingState state = InspectorNativeTraceFlags.getLoggingState();
        Test.stopTest();

        Assert.areEqual(1, state.flags.size(), 'The active flag is listed');
        InspectorNativeTraceFlags.TraceFlagRow flag = state.flags[0];
        Assert.areEqual(UserInfo.getName(), flag.entityName, 'The traced user is named');
        Assert.areEqual('User', flag.entityType, 'A user flag says User');
        Assert.areEqual('SFDC_DevConsole', flag.debugLevelName, 'The debug level is named');

        Assert.areEqual(3, state.debugLevels.size(), 'Two presets and one other level');
        Assert.areEqual('preset:SIN_Detailed', state.debugLevels[0].key, 'A missing preset is offered by name');
        Assert.isTrue(state.debugLevels[0].isPreset, 'Presets are marked');
        Assert.areEqual(NEW_LEVEL_ID, state.debugLevels[1].key, 'An existing preset uses its Id');
        Assert.areEqual(LEVEL_ID, state.debugLevels[2].key, 'Other levels follow');
        Assert.areEqual('Apex FINEST · ApexProfiling INFO · Database INFO · System DEBUG · Validation INFO · Workflow INFO', state.debugLevels[2].levels, 'NONE levels are left out');
    }

    @IsTest
    static void startLogging_createsAUserFlagWithAPresetLevel() {
        InspectorNativeRestMock mock = InspectorNativeRestMock.install()
            .answer('GET', 'FROM DebugLevel WHERE DeveloperName', 200, '{"records":[]}')
            .answer('POST', '/tooling/sobjects/DebugLevel', 201, '{"id":"' + NEW_LEVEL_ID + '","success":true}')
            .answer('GET', 'FROM TraceFlag WHERE TracedEntityId', 200, '{"records":[]}')
            .answer('POST', '/tooling/sobjects/TraceFlag', 201, '{"id":"' + FLAG_ID + '","success":true}');

        Test.startTest();
        Id flagId = InspectorNativeTraceFlags.startLogging(UserInfo.getUserId(), 'preset:SIN_Detailed', 30);
        Test.stopTest();

        Assert.areEqual(Id.valueOf(FLAG_ID), flagId, 'The new flag Id is returned');
        Map<String, Object> level = sentBody(mock, '/tooling/sobjects/DebugLevel');
        Assert.areEqual('SIN_Detailed', level.get('DeveloperName'), 'The preset is created');
        Assert.areEqual('FINEST', level.get('ApexCode'), 'With the preset levels');
        Map<String, Object> flag = sentBody(mock, '/tooling/sobjects/TraceFlag');
        Assert.areEqual('USER_DEBUG', flag.get('LogType'), 'A user gets a USER_DEBUG flag');
        Assert.areEqual(String.valueOf(Id.valueOf(NEW_LEVEL_ID)), flag.get('DebugLevelId'), 'With the new level');
        Datetime startDate = InspectorNativeRestClient.toDatetime(flag.get('StartDate'));
        Datetime expiration = InspectorNativeRestClient.toDatetime(flag.get('ExpirationDate'));
        Assert.areEqual(30, (expiration.getTime() - startDate.getTime()) / 60000, 'It lasts the requested minutes');
    }

    @IsTest
    static void startLogging_updatesTheExistingFlagForAClass() {
        ApexClass apexClass = [SELECT Id FROM ApexClass WHERE Name = 'InspectorNativeTraceFlags' LIMIT 1];
        InspectorNativeRestMock mock = InspectorNativeRestMock.install()
            .answer('GET', 'FROM TraceFlag WHERE TracedEntityId', 200, '{"records":[{"Id":"' + FLAG_ID + '"}]}')
            .answer('POST', '/tooling/sobjects/TraceFlag/' + Id.valueOf(FLAG_ID), 204, '');

        Test.startTest();
        Id flagId = InspectorNativeTraceFlags.startLogging(apexClass.Id, LEVEL_ID, 5000);
        Test.stopTest();

        Assert.areEqual(Id.valueOf(FLAG_ID), flagId, 'The existing flag is reused');
        HttpRequest patch = mock.find('_HttpMethod=PATCH');
        Assert.isNotNull(patch, 'The flag is patched');
        Map<String, Object> fields = (Map<String, Object>) JSON.deserializeUntyped(patch.getBody());
        Datetime startDate = InspectorNativeRestClient.toDatetime(fields.get('StartDate'));
        Datetime expiration = InspectorNativeRestClient.toDatetime(fields.get('ExpirationDate'));
        Assert.areEqual(24 * 60 - 1, (expiration.getTime() - startDate.getTime()) / 60000, 'Duration is capped below 24 hours');
    }

    @IsTest
    static void startLogging_createsAClassTracingFlag() {
        ApexClass apexClass = [SELECT Id FROM ApexClass WHERE Name = 'InspectorNativeTraceFlags' LIMIT 1];
        InspectorNativeRestMock mock = InspectorNativeRestMock.install()
            .answer('GET', 'FROM TraceFlag WHERE TracedEntityId', 200, '{"records":[]}')
            .answer('POST', '/tooling/sobjects/TraceFlag', 201, '{"id":"' + FLAG_ID + '","success":true}');

        Test.startTest();
        InspectorNativeTraceFlags.startLogging(apexClass.Id, LEVEL_ID, null);
        Test.stopTest();

        Assert.areEqual('CLASS_TRACING', sentBody(mock, '/tooling/sobjects/TraceFlag').get('LogType'), 'A class gets a CLASS_TRACING flag');
    }

    @IsTest
    static void startLogging_requiresATarget() {
        Test.startTest();
        try {
            InspectorNativeTraceFlags.startLogging(null, LEVEL_ID, 60);
            Assert.fail('A missing target should be refused');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().startsWith('Pick who or what'), 'The message says what is missing');
        }
        Test.stopTest();
    }

    @IsTest
    static void startLogging_refusesUnknownPresets() {
        InspectorNativeRestMock.install();
        Test.startTest();
        try {
            InspectorNativeTraceFlags.startLogging(UserInfo.getUserId(), 'preset:Nope', 60);
            Assert.fail('An unknown preset should be refused');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().contains('Nope'), 'The message names the preset');
        }
        Test.stopTest();
    }

    @IsTest
    static void extendLogging_addsToTheTimeLeft() {
        Datetime expiration = Datetime.now().addMinutes(30);
        InspectorNativeRestMock mock = InspectorNativeRestMock.install()
            .answer('GET', 'SELECT ExpirationDate FROM TraceFlag', 200, '{"records":[{"ExpirationDate":"' + InspectorNativeRestClient.toApiDatetime(expiration).replace('Z', '+0000') + '"}]}')
            .answer('POST', '_HttpMethod=PATCH', 204, '');

        Test.startTest();
        InspectorNativeTraceFlags.extendLogging(FLAG_ID, 60);
        Test.stopTest();

        Map<String, Object> fields = (Map<String, Object>) JSON.deserializeUntyped(mock.find('_HttpMethod=PATCH').getBody());
        Long minutes = (InspectorNativeRestClient.toDatetime(fields.get('ExpirationDate')).getTime() - InspectorNativeRestClient.toDatetime(fields.get('StartDate')).getTime()) / 60000;
        Assert.isTrue(minutes == 89 || minutes == 90, 'About 30 minutes left plus 60: ' + minutes);
    }

    @IsTest
    static void extendLogging_reportsAMissingFlag() {
        InspectorNativeRestMock.install().answer('GET', 'SELECT ExpirationDate FROM TraceFlag', 200, '{"records":[]}');

        Test.startTest();
        try {
            InspectorNativeTraceFlags.extendLogging(FLAG_ID, 60);
            Assert.fail('A missing flag should be reported');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().contains('no longer exists'), 'The message says why');
        }
        Test.stopTest();
    }

    @IsTest
    static void stopLogging_deletesTheFlag() {
        InspectorNativeRestMock mock = InspectorNativeRestMock.install().answer('DELETE', '/tooling/sobjects/TraceFlag/', 204, '');

        Test.startTest();
        InspectorNativeTraceFlags.stopLogging(FLAG_ID);
        Test.stopTest();

        Assert.areEqual('DELETE', mock.requests[0].getMethod(), 'The flag is deleted');
    }

    @IsTest
    static void getTraceTargets_listsUsersClassesAndTriggers() {
        Test.startTest();
        List<InspectorNativeTraceFlags.EntityOption> users = InspectorNativeTraceFlags.getTraceTargets('User');
        List<InspectorNativeTraceFlags.EntityOption> classes = InspectorNativeTraceFlags.getTraceTargets('ApexClass');
        List<InspectorNativeTraceFlags.EntityOption> triggers = InspectorNativeTraceFlags.getTraceTargets('ApexTrigger');
        Test.stopTest();

        Boolean hasMe = false;
        for (InspectorNativeTraceFlags.EntityOption option : users) {
            hasMe = hasMe || option.id == UserInfo.getUserId();
        }
        Assert.isTrue(hasMe, 'The running user can be traced');
        Boolean hasThisClass = false;
        for (InspectorNativeTraceFlags.EntityOption option : classes) {
            hasThisClass = hasThisClass || option.label == 'InspectorNativeTraceFlags';
        }
        Assert.isTrue(hasThisClass, 'Apex classes are listed by name');
        Assert.areEqual([SELECT COUNT() FROM ApexTrigger LIMIT 5000], triggers.size(), 'Every trigger is listed');
    }

    @IsTest
    static void getTraceTargets_refusesUnknownTypes() {
        Test.startTest();
        try {
            InspectorNativeTraceFlags.getTraceTargets('Flow');
            Assert.fail('An unknown type should be refused');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().contains('Flow'), 'The message names the type');
        }
        Test.stopTest();
    }

    @IsTest
    static void clampMinutes_defaultsAndCaps() {
        Assert.areEqual(60, InspectorNativeTraceFlags.clampMinutes(null), 'No value means an hour');
        Assert.areEqual(60, InspectorNativeTraceFlags.clampMinutes(0), 'Zero means an hour');
        Assert.areEqual(15, InspectorNativeTraceFlags.clampMinutes(15), 'A valid value is kept');
        Assert.areEqual(24 * 60 - 1, InspectorNativeTraceFlags.clampMinutes(10000), 'Capped below 24 hours');
    }
}
