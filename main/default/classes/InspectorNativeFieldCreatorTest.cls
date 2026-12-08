@IsTest
private class InspectorNativeFieldCreatorTest {
    // buildPayload is tested directly for the per-type mapping; deployCustomFields is tested with a
    // mocked Metadata API response.

    private static String createResponse(String resultXml) {
        return '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"'
            + ' xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><createMetadataResponse><result>' + resultXml
            + '</result></createMetadataResponse></soapenv:Body></soapenv:Envelope>';
    }

    private class SuccessMock implements HttpCalloutMock {
        public String lastRequestBody;
        public HttpResponse respond(HttpRequest request) {
            lastRequestBody = request.getBody();
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody(createResponse('<fullName>Account.My_Field__c</fullName><success>true</success>'));
            return response;
        }
    }

    private class FailureMock implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody(
                createResponse('<errors><message>Field name is not valid</message><statusCode>INVALID_FIELD</statusCode></errors><success>false</success>')
            );
            return response;
        }
    }

    // Skips the Visualforce session page, which doesn't render in tests.
    private static void stubApiSessionId() {
        InspectorNativeMetadataApi.cachedApiSessionId = 'test-session-id';
    }

    @IsTest
    static void deploysFieldsSuccessfullyWhenTheCalloutSucceeds() {
        stubApiSessionId();
        SuccessMock mock = new SuccessMock();
        Test.setMock(HttpCalloutMock.class, mock);
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Field';
        spec.label = 'My Field';
        spec.fieldType = 'Text';
        spec.length = 100;

        Test.startTest();
        List<InspectorNativeFieldCreator.FieldDeployResult> results = InspectorNativeFieldCreator.deployCustomFields(
            JSON.serialize(new List<InspectorNativeFieldSpec>{ spec })
        );
        Test.stopTest();

        System.assertEquals(1, results.size());
        System.assertEquals('My_Field__c', results[0].apiName);
        System.assertEquals(true, results[0].success);
        System.assert(
            mock.lastRequestBody.contains('<metadata xsi:type="CustomField"><fullName>Account.My_Field__c</fullName><label>My Field</label><length>100</length>'),
            'fullName first, then the other elements alphabetically: ' + mock.lastRequestBody
        );
    }

    // A hand-written JSON literal, the same shape the client sends.
    @IsTest
    static void deploysFieldsSuccessfullyFromARawJsonStringPayload() {
        stubApiSessionId();
        Test.setMock(HttpCalloutMock.class, new SuccessMock());
        String fieldSpecsJson = '[{"objectApiName":"Account","fieldApiName":"My_Json_Field","label":"My Json Field","fieldType":"Text","length":100}]';

        Test.startTest();
        List<InspectorNativeFieldCreator.FieldDeployResult> results = InspectorNativeFieldCreator.deployCustomFields(fieldSpecsJson);
        Test.stopTest();

        System.assertEquals(1, results.size());
        System.assertEquals('My_Json_Field__c', results[0].apiName);
        System.assertEquals(true, results[0].success);
    }

    @IsTest
    static void reportsTheRealErrorMessageWhenTheCalloutFails() {
        stubApiSessionId();
        Test.setMock(HttpCalloutMock.class, new FailureMock());
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'Bad_Field';
        spec.label = 'Bad Field';
        spec.fieldType = 'Text';
        spec.length = 100;

        Test.startTest();
        List<InspectorNativeFieldCreator.FieldDeployResult> results = InspectorNativeFieldCreator.deployCustomFields(
            JSON.serialize(new List<InspectorNativeFieldSpec>{ spec })
        );
        Test.stopTest();

        System.assertEquals(false, results[0].success);
        System.assertEquals('Field name is not valid', results[0].message);
    }

    @IsTest
    static void reportsAClearErrorInsteadOfAttemptingACalloutWhenRequiredFieldDataIsMissing() {
        stubApiSessionId();
        // No mock set: an attempted callout would fail the test.
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = null;
        spec.label = 'My Field';
        spec.fieldType = 'Text';

        Test.startTest();
        List<InspectorNativeFieldCreator.FieldDeployResult> results = InspectorNativeFieldCreator.deployCustomFields(
            JSON.serialize(new List<InspectorNativeFieldSpec>{ spec })
        );
        Test.stopTest();

        System.assertEquals(1, results.size());
        System.assertEquals(false, results[0].success);
        System.assertEquals('(missing API name)__c', results[0].apiName);
        System.assert(results[0].message.contains('Missing required field data'), 'Actual message: ' + results[0].message);
    }

    @IsTest
    static void buildsAPayloadWithFullNameAndBasicMetadataForATextField() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Field';
        spec.label = 'My Field';
        spec.fieldType = 'Text';
        spec.length = 100;
        spec.isRequired = true;

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);

        System.assertEquals('Account.My_Field__c', payload.get('FullName'));
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');
        System.assertEquals('My Field', metadata.get('label'));
        System.assertEquals('Text', metadata.get('type'));
        System.assertEquals(100, metadata.get('length'));
        System.assertEquals(true, metadata.get('required'));
    }

    @IsTest
    static void buildsAPayloadWithPrecisionAndScaleForANumberField() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Number';
        spec.label = 'My Number';
        spec.fieldType = 'Number';
        spec.precision = 18;
        spec.scale = 2;

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');

        System.assertEquals(18, metadata.get('precision'));
        System.assertEquals(2, metadata.get('scale'));
    }

    @IsTest
    static void buildsALongTextAreaFieldWithLengthAndDefaultVisibleLines() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Notes';
        spec.label = 'My Notes';
        spec.fieldType = 'LongTextArea';
        spec.length = 32768;

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');

        System.assertEquals(32768, metadata.get('length'));
        System.assertEquals(3, metadata.get('visibleLines'), 'Should default visibleLines when not given');
    }

    @IsTest
    static void checkboxFieldsIgnoreRequiredAndGetADefaultValue() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Checkbox';
        spec.label = 'My Checkbox';
        spec.fieldType = 'Checkbox';
        spec.isRequired = true; // should be ignored - a Checkbox can't be required

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');

        System.assertEquals(null, metadata.get('required'));
        System.assertEquals(false, metadata.get('defaultValue'));
    }

    @IsTest
    static void buildsAPicklistFieldWithPicklistValuesSkippingBlankOnes() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Picklist';
        spec.label = 'My Picklist';
        spec.fieldType = 'Picklist';
        spec.picklistValues = new List<String>{ 'Open', '', 'Closed', null };

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');
        // Values go in valueSet.valueSetDefinition, not the old picklist element.
        System.assertEquals(null, metadata.get('picklist'));
        Map<String, Object> valueSet = (Map<String, Object>) metadata.get('valueSet');
        Map<String, Object> definition = (Map<String, Object>) valueSet.get('valueSetDefinition');
        List<Object> values = (List<Object>) definition.get('value');

        System.assertEquals(2, values.size(), 'Blank/null values should be skipped');
        Map<String, Object> firstValue = (Map<String, Object>) values[0];
        System.assertEquals('Open', firstValue.get('fullName'));
        System.assertEquals('Open', firstValue.get('label'));
        System.assertEquals(false, definition.get('sorted'));
    }

    @IsTest
    static void emailAndUrlFieldsGetNoLength() {
        // Salesforce fixes the length of Email and URL fields; sending one fails the deploy.
        for (String fieldType : new List<String>{ 'Email', 'Url' }) {
            InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
            spec.objectApiName = 'Account';
            spec.fieldApiName = 'My_' + fieldType;
            spec.label = 'My ' + fieldType;
            spec.fieldType = fieldType;
            spec.length = 255;

            Map<String, Object> metadata = (Map<String, Object>) InspectorNativeFieldCreator.buildPayload(spec).get('Metadata');
            System.assertEquals(null, metadata.get('length'), fieldType + ' must not carry a length');
        }
    }

    @IsTest
    static void plainTypesLikeDateGetNoTypeSpecificFields() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Date';
        spec.label = 'My Date';
        spec.fieldType = 'Date';

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');

        System.assertEquals(null, metadata.get('length'));
        System.assertEquals(null, metadata.get('precision'));
        System.assertEquals(null, metadata.get('valueSet'));
    }

    @IsTest
    static void includesHelpTextWhenGiven() {
        InspectorNativeFieldSpec spec = new InspectorNativeFieldSpec();
        spec.objectApiName = 'Account';
        spec.fieldApiName = 'My_Field';
        spec.label = 'My Field';
        spec.fieldType = 'Text';
        spec.length = 100;
        spec.helpText = 'Explains what this field is for';

        Map<String, Object> payload = InspectorNativeFieldCreator.buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');

        System.assertEquals('Explains what this field is for', metadata.get('inlineHelpText'));
    }

    @IsTest
    static void allowsUniqueAndExternalIdOnlyOnEligibleTypes() {
        InspectorNativeFieldSpec textSpec = new InspectorNativeFieldSpec();
        textSpec.objectApiName = 'Account';
        textSpec.fieldApiName = 'My_Field';
        textSpec.label = 'My Field';
        textSpec.fieldType = 'Text';
        textSpec.length = 100;
        textSpec.isUnique = true;
        textSpec.isExternalId = true;

        Map<String, Object> textMetadata = (Map<String, Object>) InspectorNativeFieldCreator.buildPayload(textSpec).get('Metadata');
        System.assertEquals(true, textMetadata.get('unique'));
        System.assertEquals(true, textMetadata.get('externalId'));

        InspectorNativeFieldSpec dateSpec = new InspectorNativeFieldSpec();
        dateSpec.objectApiName = 'Account';
        dateSpec.fieldApiName = 'My_Date';
        dateSpec.label = 'My Date';
        dateSpec.fieldType = 'Date';
        dateSpec.isUnique = true;
        dateSpec.isExternalId = true;

        Map<String, Object> dateMetadata = (Map<String, Object>) InspectorNativeFieldCreator.buildPayload(dateSpec).get('Metadata');
        System.assertEquals(null, dateMetadata.get('unique'), 'Date does not support unique - should be silently dropped, not sent');
        System.assertEquals(null, dateMetadata.get('externalId'));
    }

    @IsTest
    static void getExistingFieldApiNamesListsTheObjectsFields() {
        Test.startTest();
        List<String> apiNames = InspectorNativeFieldCreator.getExistingFieldApiNames('Account');
        List<String> unknown = InspectorNativeFieldCreator.getExistingFieldApiNames('Not_An_Object__x');
        Test.stopTest();

        System.assert(new Set<String>(apiNames).contains('Name'), 'Account has a Name field');
        System.assertEquals(0, unknown.size(), 'An unknown object has no fields');
    }
}
