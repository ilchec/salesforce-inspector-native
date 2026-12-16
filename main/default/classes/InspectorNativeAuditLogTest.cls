@IsTest
private class InspectorNativeAuditLogTest {
    private static String entryJson(Integer succeeded, Integer failed) {
        InspectorNativeAuditLog.ChangeEntry entry = new InspectorNativeAuditLog.ChangeEntry();
        entry.tool = 'Create Records';
        entry.action = 'Save records';
        entry.target = 'Account';
        entry.summary = 'Saved Account records';
        for (Integer i = 0; i < succeeded + failed; i++) {
            InspectorNativeAuditLog.ChangeItem item = new InspectorNativeAuditLog.ChangeItem();
            item.name = 'Row ' + i;
            item.operation = 'create';
            item.success = i < succeeded;
            item.message = i < succeeded ? null : 'Required field missing';
            entry.items.add(item);
        }
        return JSON.serialize(entry);
    }

    // Reading the change log runs in user mode, so these tests need a user who has the app's permission set.
    private static User createAppUser() {
        Profile plain = [
            SELECT Id FROM Profile
            WHERE UserLicense.Name = 'Salesforce' AND PermissionsCustomizeApplication = false
            LIMIT 1
        ];
        String unique = String.valueOf(Crypto.getRandomInteger()).remove('-');
        User user = new User(
            ProfileId = plain.Id, LastName = 'Audit Test', Alias = 'audtest',
            Email = 'audit.test@example.com', Username = 'audit.test.' + unique + '@example.com',
            TimeZoneSidKey = 'GMT', LocaleSidKey = 'en_US', EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US'
        );
        insert user;
        PermissionSet appAccess = [SELECT Id FROM PermissionSet WHERE Name = 'Salesforce_Inspector_Native' AND IsOwnedByProfile = false LIMIT 1];
        insert new PermissionSetAssignment(AssigneeId = user.Id, PermissionSetId = appAccess.Id);
        return user;
    }

    @IsTest
    static void shouldStoreSucceededEntry_WhenEveryItemSucceeded() {
        Test.startTest();
        Id logId = InspectorNativeAuditLog.recordChange(entryJson(3, 0));
        Test.stopTest();

        Salesforce_Inspector_Native_Audit_Log__c log = [
            SELECT Tool__c, Action__c, Target__c, Status__c, Succeeded_Count__c, Failed_Count__c, Details__c, Details_Truncated__c, OwnerId
            FROM Salesforce_Inspector_Native_Audit_Log__c
            WHERE Id = :logId WITH SYSTEM_MODE
        ];
        Assert.areEqual('Create Records', log.Tool__c, 'Tool should be stored');
        Assert.areEqual('Save records', log.Action__c, 'Action should be stored');
        Assert.areEqual('Account', log.Target__c, 'Target should be stored');
        Assert.areEqual('Succeeded', log.Status__c, 'All items succeeded');
        Assert.areEqual(3, log.Succeeded_Count__c, 'Three items succeeded');
        Assert.areEqual(0, log.Failed_Count__c, 'No item failed');
        Assert.areEqual(3, ((List<Object>) JSON.deserializeUntyped(log.Details__c)).size(), 'Details list every item');
        Assert.isFalse(log.Details_Truncated__c, 'Small details are not truncated');
        Assert.areEqual(UserInfo.getUserId(), log.OwnerId, 'The running user owns the entry');
    }

    @IsTest
    static void shouldMarkPartlyFailed_WhenSomeItemsFailed() {
        Test.startTest();
        Id logId = InspectorNativeAuditLog.recordChange(entryJson(2, 1));
        Test.stopTest();

        Salesforce_Inspector_Native_Audit_Log__c log = [SELECT Status__c, Failed_Count__c FROM Salesforce_Inspector_Native_Audit_Log__c WHERE Id = :logId WITH SYSTEM_MODE];
        Assert.areEqual('Partly failed', log.Status__c, 'Mixed results are Partly failed');
        Assert.areEqual(1, log.Failed_Count__c, 'One item failed');
    }

    @IsTest
    static void shouldMarkFailed_WhenEveryItemFailed() {
        Test.startTest();
        Id logId = InspectorNativeAuditLog.recordChange(entryJson(0, 2));
        Test.stopTest();

        Salesforce_Inspector_Native_Audit_Log__c log = [SELECT Status__c FROM Salesforce_Inspector_Native_Audit_Log__c WHERE Id = :logId WITH SYSTEM_MODE];
        Assert.areEqual('Failed', log.Status__c, 'No successes means Failed');
    }

    @IsTest
    static void shouldKeepDetailsValidJson_WhenItemsExceedTheFieldLength() {
        InspectorNativeAuditLog.ChangeEntry entry = (InspectorNativeAuditLog.ChangeEntry) JSON.deserialize(
            entryJson(0, 0),
            InspectorNativeAuditLog.ChangeEntry.class
        );
        String longMessage = 'x'.repeat(5000);
        for (Integer i = 0; i < 40; i++) {
            InspectorNativeAuditLog.ChangeItem item = new InspectorNativeAuditLog.ChangeItem();
            item.name = 'Row ' + i;
            item.success = true;
            item.message = longMessage;
            entry.items.add(item);
        }

        Test.startTest();
        Salesforce_Inspector_Native_Audit_Log__c log = InspectorNativeAuditLog.buildLog(entry);
        Test.stopTest();

        Integer fieldLength = Salesforce_Inspector_Native_Audit_Log__c.Details__c.getDescribe().getLength();
        Assert.isTrue(log.Details_Truncated__c, 'Oversized details are flagged');
        Assert.isTrue(log.Details__c.length() <= fieldLength, 'Details fit the field');
        List<Object> kept = (List<Object>) JSON.deserializeUntyped(log.Details__c);
        Assert.isTrue(kept.size() < 40, 'Some items were dropped');
        Assert.areEqual(40, log.Succeeded_Count__c, 'Counts include dropped items');
    }

    @IsTest
    static void shouldThrow_WhenToolIsMissing() {
        Test.startTest();
        try {
            InspectorNativeAuditLog.recordChange('{"action":"Save records"}');
            Assert.fail('Expected AuraHandledException');
        } catch (AuraHandledException e) {
            Assert.isNotNull(e, 'A missing tool is rejected');
        }
        Test.stopTest();
    }

    @IsTest
    static void shouldThrow_WhenJsonIsInvalid() {
        Test.startTest();
        try {
            InspectorNativeAuditLog.recordChange('not json');
            Assert.fail('Expected AuraHandledException');
        } catch (AuraHandledException e) {
            Assert.isNotNull(e, 'Invalid JSON is rejected');
        }
        Test.stopTest();
    }

    @IsTest
    static void shouldReturnOwnChanges_WhenFilteredByToolAndUser() {
        System.runAs(createAppUser()) {
            InspectorNativeAuditLog.recordChange(entryJson(1, 0));
            InspectorNativeAuditLog.ChangeEntry other = new InspectorNativeAuditLog.ChangeEntry();
            other.tool = 'Field Creator';
            other.action = 'Create fields';
            InspectorNativeAuditLog.recordChange(JSON.serialize(other));

            Test.startTest();
            InspectorNativeAuditLog.LogPage page = InspectorNativeAuditLog.getChanges(null, null, 'Create Records', UserInfo.getUserId());
            Test.stopTest();

            Assert.areEqual(1, page.rows.size(), 'Only the Create Records entry matches');
            InspectorNativeAuditLog.ChangeRow row = (InspectorNativeAuditLog.ChangeRow) page.rows[0];
            Assert.areEqual('Create Records', row.tool, 'Tool filter applies');
            Assert.areEqual(1, row.succeeded, 'Counts are returned');
            Assert.isFalse(page.isTruncated, 'Two entries are under the cap');
        }
    }

    @IsTest
    static void shouldExcludeChanges_WhenOutsideTheDateRange() {
        System.runAs(createAppUser()) {
            InspectorNativeAuditLog.recordChange(entryJson(1, 0));

            Test.startTest();
            InspectorNativeAuditLog.LogPage page = InspectorNativeAuditLog.getChanges(Date.today().addDays(-10), Date.today().addDays(-5), null, null);
            Test.stopTest();

            Assert.areEqual(0, page.rows.size(), 'Today\'s entry is outside the range');
        }
    }

    @IsTest
    static void shouldReadSetupAuditTrail_WhenUserCanViewSetup() {
        Test.startTest();
        InspectorNativeAuditLog.LogPage page = InspectorNativeAuditLog.getSetupAuditTrail(Date.today().addDays(-1), Date.today(), null, null);
        Test.stopTest();

        Assert.isNotNull(page.rows, 'The trail query runs and returns a list');
        for (Object row : page.rows) {
            Assert.isNotNull(((InspectorNativeAuditLog.TrailRow) row).createdDate, 'Each row has a date');
        }
    }
}
