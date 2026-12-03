@IsTest
private class InspectorNativeRecordAccessTest {
    @IsTest
    static void returnsFullAccessAndObjectLabelForTheRecordOwner() {
        Account acc = new Account(Name = 'Test Account');
        insert acc;

        Test.startTest();
        InspectorNativeRecordAccess.AccessResult result = InspectorNativeRecordAccess.getRecordAccess(acc.Id, UserInfo.getUserId());
        Test.stopTest();

        System.assertEquals('Account', result.objectLabel);
        System.assertEquals(true, result.hasReadAccess, 'The owner of a record always has read access to it');
        System.assert(String.isNotBlank(result.maxAccessLevel), 'MaxAccessLevel should always be populated for a visible record');
        System.assertNotEquals('None', result.maxAccessLevel);
    }

    // A deleted record's Id gets no UserRecordAccess row, which reads as no access, without
    // depending on the org's sharing setup.
    @IsTest
    static void returnsNoAccessForARecordThatNoLongerExists() {
        Account acc = new Account(Name = 'To Be Deleted');
        insert acc;
        Id deletedRecordId = acc.Id;
        delete acc;

        Test.startTest();
        InspectorNativeRecordAccess.AccessResult result = InspectorNativeRecordAccess.getRecordAccess(deletedRecordId, UserInfo.getUserId());
        Test.stopTest();

        System.assertEquals('None', result.maxAccessLevel);
        System.assertEquals(false, result.hasReadAccess);
        System.assertEquals(false, result.hasEditAccess);
        System.assertEquals(false, result.hasDeleteAccess);
        System.assertEquals(false, result.hasTransferAccess);
    }

    @IsTest
    static void throwsAFriendlyErrorForAnInvalidRecordId() {
        Boolean threw = false;
        String message;
        Test.startTest();
        try {
            InspectorNativeRecordAccess.getRecordAccess('not-a-real-id', UserInfo.getUserId());
        } catch (AuraHandledException e) {
            threw = true;
            message = e.getMessage();
        }
        Test.stopTest();

        System.assert(threw, 'An invalid record Id should surface as a thrown AuraHandledException');
    }
}
