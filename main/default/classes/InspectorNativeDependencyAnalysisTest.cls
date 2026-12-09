@IsTest
private class InspectorNativeDependencyAnalysisTest {
    // Answers by the queried object; remembers every query so tests can check what was asked.
    private class DispatchingMock implements HttpCalloutMock {
        List<String> queries = new List<String>();
        String entityBody = '{"records":[{"DurableId":"01I000000000001"}]}';
        String fieldBody =
            '{"records":[{"DurableId":"01I000000000001.00N000000000001","QualifiedApiName":"Rating__c","Label":"Rating"},' +
            '{"DurableId":"Account.Name","QualifiedApiName":"Name","Label":"Name"}]}';
        String dependencyBody =
            '{"records":[{"MetadataComponentId":"301000000000001","MetadataComponentName":"MyFlow","MetadataComponentType":"Flow",' +
            '"RefMetadataComponentId":"00N000000000001","RefMetadataComponentName":"Rating","RefMetadataComponentType":"CustomField"},' +
            '{"MetadataComponentId":"01p000000000001","MetadataComponentName":"MyClass","MetadataComponentType":"ApexClass",' +
            '"RefMetadataComponentId":"01I000000000001","RefMetadataComponentName":"Thing","RefMetadataComponentType":"CustomObject"}]}';
        String componentBody = '{"records":[{"Id":"01p000000000001","Name":"MyClass","NamespacePrefix":null},{"Id":"01p000000000002","Name":"Other","NamespacePrefix":"ns"}]}';
        String customFieldBody = '{"records":[{"Id":"00N000000000001AAA","TableEnumOrId":"01I000000000001AAA"}]}';
        String flowVersionBody ='{"records":[{"Id":"301000000000001"},{"Id":"301000000000002"}]}';

        public HttpResponse respond(HttpRequest request) {
            String query = EncodingUtil.urlDecode(request.getEndpoint().substringAfter('?q='), 'UTF-8');
            queries.add(query);
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            if (query.contains('FROM MetadataComponentDependency')) {
                response.setBody(dependencyBody);
            } else if (query.contains('FROM CustomField')) {
                if (customFieldBody == null) {
                    response.setStatusCode(403);
                    response.setBody('[{"message":"Insufficient access"}]');
                } else {
                    response.setBody(customFieldBody);
                }
            } else if (query.contains('FROM EntityDefinition WHERE DurableId IN')) {
                response.setBody('{"records":[{"DurableId":"01I000000000001","QualifiedApiName":"Thing__c"}]}');
            } else if (query.contains('FROM EntityDefinition')) {
                response.setBody(entityBody);
            } else if (query.contains('FROM FieldDefinition')) {
                response.setBody(fieldBody);
            } else if (query.contains('FROM Flow WHERE')) {
                response.setBody(flowVersionBody);
            } else {
                response.setBody(componentBody);
            }
            return response;
        }

        String dependencyQuery() {
            for (String query : queries) {
                if (query.contains('FROM MetadataComponentDependency')) {
                    return query;
                }
            }
            return null;
        }
    }

    // Skips the Visualforce session page, which doesn't render in tests.
    private static DispatchingMock setUpMock() {
        InspectorNativeDependencyAnalysis.cachedApiSessionId = 'test-session-id';
        DispatchingMock mock = new DispatchingMock();
        Test.setMock(HttpCalloutMock.class, mock);
        return mock;
    }

    @IsTest
    static void shouldListComponentsWithNamespacedNames_WhenTypeIsSupported() {
        setUpMock();

        Test.startTest();
        InspectorNativeDependencyAnalysis.ComponentList result = InspectorNativeDependencyAnalysis.listComponents('ApexClass');
        Test.stopTest();

        Assert.areEqual(2, result.components.size(), 'Both classes are listed');
        Assert.areEqual('MyClass', result.components[0].name, 'No namespace, no prefix');
        Assert.areEqual('ns__Other', result.components[1].name, 'Namespaced names get the prefix');
        Assert.areEqual(new List<String>{ '01p000000000001' }, result.components[0].ids, 'The Id is returned');
        Assert.isFalse(result.isTruncated, 'Two components are under the cap');
    }

    @IsTest
    static void shouldThrow_WhenTypeIsUnknown() {
        setUpMock();
        Test.startTest();
        try {
            InspectorNativeDependencyAnalysis.listComponents('NotAType');
            Assert.fail('Expected AuraHandledException');
        } catch (AuraHandledException e) {
            Assert.isNotNull(e, 'Unknown types are rejected');
        }
        Test.stopTest();
    }

    @IsTest
    static void shouldMarkCustomFields_WhenListingObjectFields() {
        setUpMock();

        Test.startTest();
        List<InspectorNativeDependencyAnalysis.FieldOption> fields = InspectorNativeDependencyAnalysis.listObjectFields('Thing__c');
        Test.stopTest();

        Assert.areEqual(2, fields.size(), 'Every field is listed');
        Assert.isTrue(fields[0].isCustom, 'A 00N field is custom');
        Assert.isFalse(fields[1].isCustom, 'A standard field is not');
    }

    @IsTest
    static void shouldQueryObjectAndEveryCustomField_WhenAnalysingAWholeObject() {
        DispatchingMock mock = setUpMock();

        Test.startTest();
        InspectorNativeDependencyAnalysis.AnalysisResult result = InspectorNativeDependencyAnalysis.analyze('Object', null, 'Thing__c', null, 'usedBy');
        Test.stopTest();

        String query = mock.dependencyQuery();
        Assert.isTrue(query.contains('RefMetadataComponentId IN'), 'Where-used looks up the referenced side');
        Assert.isTrue(query.contains('\'01I000000000001\''), 'The object is included');
        Assert.isTrue(query.contains('\'00N000000000001\''), 'Its custom field is included');
        Assert.areEqual(2, result.dependencies.size(), 'Both rows are returned');
        Assert.areEqual('field', result.dependencies[0].scope, 'The Flow row is about a field');
        Assert.areEqual('Rating__c', result.dependencies[0].subjectName, 'The field is named');
        Assert.areEqual('object', result.dependencies[1].scope, 'The Apex row is about the object');
        Assert.areEqual('301000000000001', result.dependencies[0].componentId, 'Component Ids are returned for links');
    }

    @IsTest
    static void shouldIncludeObjectReferences_WhenAnalysingACustomField() {
        DispatchingMock mock = setUpMock();

        Test.startTest();
        InspectorNativeDependencyAnalysis.AnalysisResult result = InspectorNativeDependencyAnalysis.analyze('Field', null, 'Thing__c', 'Rating__c', 'usedBy');
        Test.stopTest();

        String query = mock.dependencyQuery();
        Assert.isTrue(query.contains('\'00N000000000001\'') && query.contains('\'01I000000000001\''), 'Field and object are both looked up');
        Assert.isTrue(result.notes.isEmpty(), 'A custom field needs no note');
    }

    @IsTest
    static void shouldExplainAndFallBackToTheObject_WhenTheFieldIsStandard() {
        DispatchingMock mock = setUpMock();

        Test.startTest();
        InspectorNativeDependencyAnalysis.AnalysisResult result = InspectorNativeDependencyAnalysis.analyze('Field', null, 'Thing__c', 'Name', 'usedBy');
        Test.stopTest();

        Assert.areEqual(1, result.notes.size(), 'The standard-field limitation is explained');
        Assert.isFalse(mock.dependencyQuery().contains('00N000000000001'), 'Other fields are not looked up');
    }

    @IsTest
    static void shouldQueryEveryFlowVersion_WhenAnalysingAFlow() {
        DispatchingMock mock = setUpMock();

        Test.startTest();
        InspectorNativeDependencyAnalysis.analyze('Flow', '["300000000000001"]', null, null, 'uses');
        Test.stopTest();

        String query = mock.dependencyQuery();
        Assert.isTrue(query.contains('MetadataComponentId IN'), '"Uses" looks up the referencing side');
        Assert.isTrue(query.contains('301000000000001') && query.contains('301000000000002'), 'Every version is included');
    }

    @IsTest
    static void shouldNameTheFieldsObject_WhenAFlowUsesACustomField() {
        setUpMock();

        Test.startTest();
        InspectorNativeDependencyAnalysis.AnalysisResult result = InspectorNativeDependencyAnalysis.analyze('Flow', '["300000000000001"]', null, null, 'uses');
        Test.stopTest();

        Assert.areEqual('Thing__c', result.dependencies[0].refComponentObject, 'The field\'s custom object Id is turned into its API name');
        Assert.isNull(result.dependencies[1].refComponentObject, 'Objects themselves need no object name');
        Assert.isNull(result.dependencies[0].componentObject, 'A Flow has no object');
    }

    @IsTest
    static void shouldKeepBareNames_WhenTheObjectLookupIsRefused() {
        DispatchingMock mock = setUpMock();
        mock.customFieldBody = null;

        Test.startTest();
        InspectorNativeDependencyAnalysis.AnalysisResult result = InspectorNativeDependencyAnalysis.analyze('Flow', '["300000000000001"]', null, null, 'uses');
        Test.stopTest();

        Assert.areEqual(2, result.dependencies.size(), 'The dependencies still come back');
        Assert.isNull(result.dependencies[0].refComponentObject, 'Without access the field keeps its bare name');
    }

    @IsTest
    static void shouldThrow_WhenNoComponentIdsAreGiven() {
        setUpMock();
        Test.startTest();
        try {
            InspectorNativeDependencyAnalysis.analyze('ApexClass', '[]', null, null, 'usedBy');
            Assert.fail('Expected AuraHandledException');
        } catch (AuraHandledException e) {
            Assert.isNotNull(e, 'An empty selection is rejected');
        }
        Test.stopTest();
    }

    @IsTest
    static void shouldReadNestedValues_WhenPathHasADot() {
        Map<String, Object> row = (Map<String, Object>) JSON.deserializeUntyped('{"Name":"B","EntityDefinition":{"QualifiedApiName":"Account"}}');
        Assert.areEqual('Account', InspectorNativeDependencyAnalysis.readPath(row, 'EntityDefinition.QualifiedApiName'), 'Nested value');
        Assert.areEqual('B', InspectorNativeDependencyAnalysis.readPath(row, 'Name'), 'Top-level value');
        Assert.isNull(InspectorNativeDependencyAnalysis.readPath(row, 'Missing.Path'), 'Missing path');
    }

    @IsTest
    static void shouldMatch18And15CharacterIds_WhenLookingUpSubjects() {
        Map<String, String> namesById = new Map<String, String>{ '00N000000000001' => 'Rating__c', 'Account' => 'Account' };
        Assert.areEqual('Rating__c', InspectorNativeDependencyAnalysis.lookup(namesById, '00N000000000001AAA'), '18 matches 15');
        Assert.areEqual('Account', InspectorNativeDependencyAnalysis.lookup(namesById, 'Account'), 'Names match as they are');
        Assert.isNull(InspectorNativeDependencyAnalysis.lookup(namesById, '00N000000000002AAA'), 'Other Ids do not match');
        Assert.isNull(InspectorNativeDependencyAnalysis.lookup(namesById, null), 'Null is safe');
    }
}
