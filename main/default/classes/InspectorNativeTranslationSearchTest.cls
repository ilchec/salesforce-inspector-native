@IsTest
private class InspectorNativeTranslationSearchTest {
    // Canned ExternalString (custom label) query response, so results don't depend on the org.
    private class ExternalStringMock implements HttpCalloutMock {
        String responseBody = '{"records":[]}';

        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody(responseBody);
            return response;
        }
    }

    // Skips the Visualforce session page, which doesn't render in tests.
    private static void stubApiSessionId() {
        InspectorNativeTranslationSearch.cachedApiSessionId = 'test-session-id';
    }

    @IsTest
    static void searchReturnsEmptyForBlankOrTooShortSearchTerm() {
        Test.startTest();
        List<InspectorNativeTranslationSearch.SearchResult> blankResults = InspectorNativeTranslationSearch.search(null);
        List<InspectorNativeTranslationSearch.SearchResult> shortResults = InspectorNativeTranslationSearch.search('a');
        Test.stopTest();

        System.assertEquals(0, blankResults.size());
        System.assertEquals(0, shortResults.size());
    }

    @IsTest
    static void searchNeverReturnsAStandardObjectAsAnObjectMatch() {
        stubApiSessionId();
        Test.setMock(HttpCalloutMock.class, new ExternalStringMock());

        Test.startTest();
        List<InspectorNativeTranslationSearch.SearchResult> results = InspectorNativeTranslationSearch.search('Account');
        Test.stopTest();

        for (InspectorNativeTranslationSearch.SearchResult result : results) {
            if (result.itemType == 'Object') {
                System.assert(
                    result.objectApiName.endsWithIgnoreCase('__c'),
                    'Only custom objects are translatable via Translation Workbench - a standard object should never appear as an Object match: ' + result.objectApiName
                );
            }
            if (result.itemType == 'Field') {
                System.assert(
                    result.fieldApiName.endsWithIgnoreCase('__c'),
                    'Only custom fields are translatable via Translation Workbench - a standard field should never appear as a Field match: ' + result.fieldApiName
                );
            }
        }
    }

    @IsTest
    static void searchIncludesCustomLabelMatchesFromTheToolingQuery() {
        stubApiSessionId();
        ExternalStringMock mock = new ExternalStringMock();
        mock.responseBody = '{"records":[{"Id":"01e000000000001AAA","Name":"My_Test_Label","MasterLabel":"My Test Label","Value":"Some translatable text","Category":"Test"}]}';
        Test.setMock(HttpCalloutMock.class, mock);

        // A term that won't match anything in the describe scan, so only the mocked label matches.
        Test.startTest();
        List<InspectorNativeTranslationSearch.SearchResult> results = InspectorNativeTranslationSearch.search('zzzqqqnonexistentxyz123');
        Test.stopTest();

        System.assertEquals(1, results.size());
        System.assertEquals('Custom Label', results[0].itemType);
        System.assertEquals('Some translatable text', results[0].matchedText);
        System.assertEquals('01e000000000001AAA', results[0].labelId);
        System.assertEquals('My_Test_Label', results[0].labelName);
        System.assertEquals('Test', results[0].labelCategory);
    }

    // A label matched by Name/MasterLabel can have no Value in the response; results must still
    // sort without a null dereference.
    @IsTest
    static void searchHandlesACustomLabelWithNoValueWithoutThrowing() {
        stubApiSessionId();
        ExternalStringMock mock = new ExternalStringMock();
        mock.responseBody = '{"records":[{"Id":"01e000000000001AAA","Name":"Address_Related_Label","MasterLabel":"Address Related Label","Category":"Test"}]}';
        Test.setMock(HttpCalloutMock.class, mock);

        Test.startTest();
        List<InspectorNativeTranslationSearch.SearchResult> results = InspectorNativeTranslationSearch.search('zzzqqqnonexistentxyz123');
        Test.stopTest();

        System.assertEquals(1, results.size());
        System.assertEquals('', results[0].matchedText);
        System.assertEquals('Address_Related_Label', results[0].labelName);
    }

    @IsTest
    static void searchHandlesSpecialCharactersInTheSearchTermWithoutThrowing() {
        stubApiSessionId();
        Test.setMock(HttpCalloutMock.class, new ExternalStringMock());

        Boolean threw = false;
        Test.startTest();
        try {
            InspectorNativeTranslationSearch.search('50%_off\'s "text"');
        } catch (Exception e) {
            threw = true;
        }
        Test.stopTest();

        System.assert(!threw, 'A search term containing SOQL LIKE wildcards/quotes should be escaped, not thrown on');
    }

    @IsTest
    static void skipsStandardHistoryShareAndFeedObjects() {
        System.assert(InspectorNativeTranslationSearch.hasExcludedSuffix('AccountHistory'));
        System.assert(InspectorNativeTranslationSearch.hasExcludedSuffix('OpportunityFieldHistory'));
        System.assert(InspectorNativeTranslationSearch.hasExcludedSuffix('AccountShare'));
        System.assert(InspectorNativeTranslationSearch.hasExcludedSuffix('AccountFeed'));
        System.assert(!InspectorNativeTranslationSearch.hasExcludedSuffix('Account'));
        System.assert(!InspectorNativeTranslationSearch.hasExcludedSuffix('FeedItem'));
        System.assert(InspectorNativeTranslationSearch.isApiNamePicklist('SobjectType'));
        System.assert(!InspectorNativeTranslationSearch.isApiNamePicklist('Industry'));
    }

    @IsTest
    static void shouldSkipNonTranslatableObjects_WhenSearchingPicklistValues() {
        InspectorNativeTranslationSearch.cachedApiSessionId = 'test-session-id';
        Test.setMock(HttpCalloutMock.class, new EmptyToolingMock());
        InspectorNativeTranslationSearch.customizableObjectsForTest = new Set<String>{ 'account' };

        Test.startTest();
        List<InspectorNativeTranslationSearch.SearchResult> results = InspectorNativeTranslationSearch.search('Active');
        Test.stopTest();

        for (InspectorNativeTranslationSearch.SearchResult result : results) {
            Assert.isTrue(
                result.itemType == 'Custom Label' || result.objectApiName == 'Account',
                'Only translatable objects are scanned, found ' + result.objectApiName
            );
        }
    }

    private class EmptyToolingMock implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody('{"records":[]}');
            return response;
        }
    }
}
