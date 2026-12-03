@IsTest
private class InspectorNativePicklistManagerTest {
    // Answers readMetadata with a fixed field and updateMetadata with a fixed result, recording
    // what was sent so tests can assert on the outgoing XML.
    private class MetadataMock implements HttpCalloutMock {
        String fieldXml = fieldWithValues();
        String updateResultXml = '<fullName>Account.My_Picklist__c</fullName><success>true</success>';
        String lastUpdateBody;

        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            if (request.getBody().contains('<readMetadata')) {
                response.setBody(envelope('readMetadataResponse', '<result>' + fieldXml + '</result>'));
            } else {
                lastUpdateBody = request.getBody();
                response.setBody(envelope('updateMetadataResponse', '<result>' + updateResultXml + '</result>'));
            }
            return response;
        }
    }

    private static String envelope(String responseName, String content) {
        return '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"'
            + ' xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><'
            + responseName + '>' + content + '</' + responseName + '></soapenv:Body></soapenv:Envelope>';
    }

    private static String fieldWithValues() {
        return '<records xsi:type="CustomField"><fullName>Account.My_Picklist__c</fullName><label>My Picklist</label><type>Picklist</type>'
            + '<valueSet><restricted>true</restricted><valueSetDefinition><sorted>false</sorted>'
            + '<value><fullName>Open</fullName><default>true</default><label>Open</label></value>'
            + '<value><fullName>Closed</fullName><default>false</default><isActive>false</isActive><label>Closed</label></value>'
            + '</valueSetDefinition></valueSet></records>';
    }

    private static void stubApiSessionId() {
        InspectorNativeMetadataApi.cachedApiSessionId = 'test-session-id';
    }

    private static InspectorNativePicklistManager.PicklistValueOption option(String value, Boolean isActive) {
        InspectorNativePicklistManager.PicklistValueOption result = new InspectorNativePicklistManager.PicklistValueOption();
        result.value = value;
        result.label = value;
        result.isActive = isActive;
        return result;
    }

    @IsTest
    static void getPicklistValuesReturnsActiveAndInactiveValues() {
        stubApiSessionId();
        Test.setMock(HttpCalloutMock.class, new MetadataMock());

        Test.startTest();
        InspectorNativePicklistManager.PicklistValuesResult result = InspectorNativePicklistManager.getPicklistValues('Account', 'My_Picklist__c');
        Test.stopTest();

        System.assertEquals('Account.My_Picklist__c', result.customFieldId);
        System.assertEquals(2, result.values.size());
        System.assertEquals('Open', result.values[0].value);
        System.assertEquals(true, result.values[0].isActive, 'A value without <isActive> is active');
        System.assertEquals(true, result.values[0].isDefault);
        System.assertEquals('Closed', result.values[1].value);
        System.assertEquals(false, result.values[1].isActive);
    }

    @IsTest
    static void getPicklistValuesThrowsWhenTheFieldDoesNotExist() {
        stubApiSessionId();
        MetadataMock mock = new MetadataMock();
        mock.fieldXml = '<records xsi:nil="true"/>';
        Test.setMock(HttpCalloutMock.class, mock);

        String message;
        Test.startTest();
        try {
            InspectorNativePicklistManager.getPicklistValues('Account', 'Missing__c');
        } catch (AuraHandledException e) {
            message = e.getMessage();
        }
        Test.stopTest();

        System.assert(message != null && message.startsWith('Could not find a custom field definition'), message);
    }

    @IsTest
    static void getPicklistValuesThrowsForAFieldOnAGlobalValueSet() {
        stubApiSessionId();
        MetadataMock mock = new MetadataMock();
        mock.fieldXml = '<records xsi:type="CustomField"><fullName>Account.My_Picklist__c</fullName>'
            + '<valueSet><restricted>true</restricted><valueSetName>SomeGlobalValueSet</valueSetName></valueSet></records>';
        Test.setMock(HttpCalloutMock.class, mock);

        String message;
        Test.startTest();
        try {
            InspectorNativePicklistManager.getPicklistValues('Account', 'My_Picklist__c');
        } catch (AuraHandledException e) {
            message = e.getMessage();
        }
        Test.stopTest();

        System.assert(message != null && message.contains('Global Value Set'), message);
    }

    @IsTest
    static void savePicklistValuesWritesTheWholeFieldWithTheNewValueList() {
        stubApiSessionId();
        MetadataMock mock = new MetadataMock();
        Test.setMock(HttpCalloutMock.class, mock);

        Test.startTest();
        InspectorNativePicklistManager.SaveResult result = InspectorNativePicklistManager.savePicklistValues(
            'Account.My_Picklist__c',
            JSON.serialize(new List<InspectorNativePicklistManager.PicklistValueOption>{ option('Closed', true), option('Escalated & Urgent', null) })
        );
        Test.stopTest();

        System.assertEquals(true, result.success);
        String body = mock.lastUpdateBody;
        System.assert(body.contains('<metadata xsi:type="CustomField"><fullName>Account.My_Picklist__c</fullName><label>My Picklist</label>'), body);
        System.assert(!body.contains('<fullName>Open</fullName>'), 'Values left out of the list are removed: ' + body);
        System.assert(
            body.contains(
                '<valueSetDefinition><sorted>false</sorted>'
                    + '<value><fullName>Closed</fullName><default>false</default><isActive>true</isActive><label>Closed</label></value>'
                    + '<value><fullName>Escalated &amp; Urgent</fullName><default>false</default><isActive>true</isActive>'
                    + '<label>Escalated &amp; Urgent</label></value></valueSetDefinition>'
            ),
            'Values in the given order, escaped, in schema order: ' + body
        );
    }

    @IsTest
    static void savePicklistValuesReportsTheRealErrorMessage() {
        stubApiSessionId();
        MetadataMock mock = new MetadataMock();
        mock.updateResultXml = '<errors><message>Value set entry is invalid</message></errors><success>false</success>';
        Test.setMock(HttpCalloutMock.class, mock);

        Test.startTest();
        InspectorNativePicklistManager.SaveResult result = InspectorNativePicklistManager.savePicklistValues(
            'Account.My_Picklist__c',
            JSON.serialize(new List<InspectorNativePicklistManager.PicklistValueOption>{ option('Open', true) })
        );
        Test.stopTest();

        System.assertEquals(false, result.success);
        System.assertEquals('Value set entry is invalid', result.message);
    }

    @IsTest
    static void aSoapFaultBecomesAReadableError() {
        stubApiSessionId();
        Test.setMock(HttpCalloutMock.class, new FaultMock());

        String message;
        Test.startTest();
        try {
            InspectorNativePicklistManager.getPicklistValues('Account', 'My_Picklist__c');
        } catch (AuraHandledException e) {
            message = e.getMessage();
        }
        Test.stopTest();

        System.assertEquals('Metadata API error: INSUFFICIENT_ACCESS: no access', message);
    }

    private class FaultMock implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(500);
            response.setBody(
                '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>'
                    + '<soapenv:Fault><faultcode>sf:INSUFFICIENT_ACCESS</faultcode><faultstring>INSUFFICIENT_ACCESS: no access</faultstring>'
                    + '</soapenv:Fault></soapenv:Body></soapenv:Envelope>'
            );
            return response;
        }
    }

    @IsTest
    static void savePicklistValuesThrowsWhenCustomFieldIdIsBlank() {
        stubApiSessionId();
        // No mock set: an attempted callout would fail the test, proving the guard short-circuits.
        Boolean threw = false;
        Test.startTest();
        try {
            InspectorNativePicklistManager.savePicklistValues(null, '[]');
        } catch (AuraHandledException e) {
            threw = true;
        }
        Test.stopTest();

        System.assert(threw, 'A blank customFieldId should be rejected before attempting a callout');
    }
}
