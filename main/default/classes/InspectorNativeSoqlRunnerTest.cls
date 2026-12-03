@IsTest
private class InspectorNativeSoqlRunnerTest {
    @IsTest
    static void returnsObjectApiNameAndFieldsSortedWithIdFirst() {
        Account acc = new Account(Name = 'Test Account', Phone = '555-1234');
        insert acc;

        Test.startTest();
        InspectorNativeSoqlRunner.SoqlQueryResult result = InspectorNativeSoqlRunner.runQuery(
            'SELECT Phone, Name, Id FROM Account WHERE Id = \'' + acc.Id + '\''
        );
        Test.stopTest();

        System.assertEquals('Account', result.objectApiName, 'Should report the queried object api name');
        System.assertEquals(new List<String>{ 'Id', 'Name', 'Phone' }, result.fieldApiNames, 'Id first, rest alphabetical');
        System.assertEquals(1, result.records.size());
        System.assertEquals('Test Account', (String) result.records[0].get('Name'));
    }

    @IsTest
    static void returnsEmptyResultWithoutErrorWhenNothingMatches() {
        Test.startTest();
        InspectorNativeSoqlRunner.SoqlQueryResult result = InspectorNativeSoqlRunner.runQuery(
            'SELECT Id FROM Account WHERE Name = \'Definitely Does Not Exist 12345\''
        );
        Test.stopTest();

        System.assertEquals(null, result.objectApiName, 'No rows means no object to report');
        System.assertEquals(0, result.fieldApiNames.size());
        System.assertEquals(0, result.records.size());
    }

    @IsTest
    static void flattensParentRelationshipFieldsIntoDotPathKeys() {
        Account acc = new Account(Name = 'Parent Co', Industry = 'Technology');
        insert acc;
        Contact con = new Contact(LastName = 'Smith', AccountId = acc.Id);
        insert con;

        Test.startTest();
        InspectorNativeSoqlRunner.SoqlQueryResult result = InspectorNativeSoqlRunner.runQuery(
            'SELECT Id, LastName, Account.Name, Account.Industry FROM Contact WHERE Id = \'' + con.Id + '\''
        );
        Test.stopTest();

        System.assertEquals('Contact', result.objectApiName);
        System.assert(result.fieldApiNames.contains('Account.Name'), 'Flattened dot-path key should be reported');
        System.assert(result.fieldApiNames.contains('Account.Industry'), 'Flattened dot-path key should be reported');
        System.assertEquals('Parent Co', (String) result.records[0].get('Account.Name'));
        System.assertEquals('Technology', (String) result.records[0].get('Account.Industry'));
        System.assertEquals('Smith', (String) result.records[0].get('LastName'));
    }

    @IsTest
    static void throwsOnAnInvalidQuery() {
        Boolean threw = false;
        Test.startTest();
        try {
            InspectorNativeSoqlRunner.runQuery('SELECT NotARealField FROM Account');
        } catch (Exception e) {
            threw = true;
        }
        Test.stopTest();

        System.assert(threw, 'An invalid field/query should surface as a thrown exception, not silently succeed');
    }

    @IsTest
    static void runsCountOnlyQueriesThroughCountQuery() {
        insert new List<Account>{ new Account(Name = 'Count A'), new Account(Name = 'Count B') };

        InspectorNativeSoqlRunner.SoqlQueryResult result = InspectorNativeSoqlRunner.runQuery(
            'select count() from Account where Name LIKE \'Count %\''
        );

        System.assertEquals(true, result.isCountOnly);
        System.assertEquals(2, result.totalSize);
        System.assertEquals(0, result.records.size());
    }

    @IsTest
    static void returnsAggregateRowsFlaggedAsAggregate() {
        insert new List<Account>{
            new Account(Name = 'Agg A', Industry = 'Technology'),
            new Account(Name = 'Agg B', Industry = 'Technology'),
            new Account(Name = 'Agg C', Industry = 'Banking')
        };

        InspectorNativeSoqlRunner.SoqlQueryResult result = InspectorNativeSoqlRunner.runQuery(
            'SELECT Industry, COUNT(Id) total FROM Account WHERE Name LIKE \'Agg %\' GROUP BY Industry ORDER BY Industry'
        );

        System.assertEquals(true, result.isAggregate);
        System.assertEquals(null, result.objectApiName, 'Aggregate rows are not records of an object');
        System.assertEquals(2, result.records.size());
        System.assertEquals('Banking', result.records[0].get('Industry'));
        System.assertEquals(1, result.records[0].get('total'));
        System.assertEquals(2, result.records[1].get('total'));
        System.assert(result.fieldApiNames.contains('total'));
    }

    @IsTest
    static void describesReadableFieldsWithRelationshipsAndPicklistValues() {
        List<InspectorNativeSoqlRunner.FieldDescription> fields = InspectorNativeSoqlRunner.describeFields('Contact');

        Map<String, InspectorNativeSoqlRunner.FieldDescription> byName = new Map<String, InspectorNativeSoqlRunner.FieldDescription>();
        for (InspectorNativeSoqlRunner.FieldDescription field : fields) {
            byName.put(field.name, field);
        }
        System.assert(byName.containsKey('Id'));
        System.assertEquals('Account', byName.get('AccountId').relationshipName);
        System.assertEquals(new List<String>{ 'Account' }, byName.get('AccountId').referenceTo);
        System.assertEquals('REFERENCE', byName.get('AccountId').type);
        if (byName.containsKey('LeadSource')) {
            System.assertEquals('PICKLIST', byName.get('LeadSource').type);
        }
    }

    @IsTest
    static void rejectsAnUnknownObject() {
        Boolean threw = false;
        try {
            InspectorNativeSoqlRunner.describeFields('Definitely_Not_An_Object__c');
        } catch (AuraHandledException e) {
            threw = true;
        }
        System.assert(threw, 'An unknown object should be reported, not return an empty list');
    }
}
