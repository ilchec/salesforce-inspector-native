/**
 * Impact Analysis: what references a custom field or object, from the Tooling API's
 * MetadataComponentDependency (REST query on the org's own domain, session from the
 * InspectorNativeSessionId page; this object isn't available in Apex SOQL). Read-only.
 *
 * Custom fields and objects only: the Dependency API keys on their 00N.../01I... Ids, which come
 * from FieldDefinition/EntityDefinition DurableId (see queryDurableId).
 *
 * Results are what the Dependency API knows, not a guarantee: at most 2,000 rows, no reports, and
 * Flow references are less complete than Apex and formula references.
 */
public with sharing class InspectorNativeDependencyAnalysis {
    private static final String API_VERSION = '67.0';

    public class ComponentReference {
        @AuraEnabled
        public String componentName;
        @AuraEnabled
        public String componentType;
    }

    @AuraEnabled
    public static List<ComponentReference> getFieldReferences(String objectApiName, String fieldApiName) {
        InspectorNativeAccess.require('ViewSetup', 'Impact Analysis');
        // DurableId is "<object>.<field id>": "Account.00N..." or "01I....00N..." on a custom object.
        String customFieldId = queryDurableId(
            'SELECT DurableId FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = \''
                + String.escapeSingleQuotes(objectApiName) + '\' AND QualifiedApiName = \'' + String.escapeSingleQuotes(fieldApiName) + '\''
        ).substringAfterLast('.');
        if (!customFieldId.startsWith('00N')) {
            throw new AuraHandledException(
                'Could not find a custom field definition for ' + objectApiName + '.' + fieldApiName
                    + ' via the Tooling API - only custom fields are supported here.'
            );
        }
        return queryDependencies(customFieldId);
    }

    @AuraEnabled
    public static List<ComponentReference> getObjectReferences(String objectApiName) {
        InspectorNativeAccess.require('ViewSetup', 'Impact Analysis');
        // A custom object's DurableId is its 01I... Id; a standard object's is its name.
        String customObjectId = queryDurableId(
            'SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = \'' + String.escapeSingleQuotes(objectApiName) + '\''
        );
        if (!customObjectId.startsWith('01I')) {
            throw new AuraHandledException(
                'Could not find a custom object definition for ' + objectApiName + ' via the Tooling API - only custom objects are supported here.'
            );
        }
        return queryDependencies(customObjectId);
    }

    // FieldDefinition/EntityDefinition, not the CustomField/CustomObject Tooling objects: those two
    // are hidden from anyone without View All Data or Modify All Data, which a delegated admin
    // usually lacks. FieldDefinition/EntityDefinition only need View Setup.
    private static String queryDurableId(String soql) {
        Map<String, Object> parsed = runToolingQuery(soql);
        List<Object> records = (List<Object>) parsed.get('records');
        if (records == null || records.isEmpty()) {
            return '';
        }
        Object durableId = ((Map<String, Object>) records[0]).get('DurableId');
        return durableId == null ? '' : (String) durableId;
    }

    // 2,000 is the Dependency API's per-query cap, applied explicitly so the client can say when
    // it was reached.
    private static List<ComponentReference> queryDependencies(String refMetadataComponentId) {
        String soql = 'SELECT MetadataComponentName, MetadataComponentType FROM MetadataComponentDependency WHERE RefMetadataComponentId = \''
            + String.escapeSingleQuotes(refMetadataComponentId) + '\' ORDER BY MetadataComponentType, MetadataComponentName LIMIT 2000';
        Map<String, Object> parsed = runToolingQuery(soql);
        List<Object> records = (List<Object>) parsed.get('records');
        List<ComponentReference> results = new List<ComponentReference>();
        if (records != null) {
            for (Object record : records) {
                Map<String, Object> row = (Map<String, Object>) record;
                ComponentReference ref = new ComponentReference();
                ref.componentName = (String) row.get('MetadataComponentName');
                ref.componentType = (String) row.get('MetadataComponentType');
                results.add(ref);
            }
        }
        return results;
    }

    private static Map<String, Object> runToolingQuery(String soql) {
        HttpRequest request = new HttpRequest();
        request.setEndpoint(
            URL.getOrgDomainUrl().toExternalForm() + '/services/data/v' + API_VERSION + '/tooling/query/?q=' + EncodingUtil.urlEncode(soql, 'UTF-8')
        );
        request.setMethod('GET');
        request.setHeader('Authorization', 'Bearer ' + getApiSessionId());

        HttpResponse response = new Http().send(request);
        if (response.getStatusCode() != 200) {
            throw new AuraHandledException('Error querying dependency data: ' + extractErrorMessage(response.getBody()));
        }
        return (Map<String, Object>) JSON.deserializeUntyped(response.getBody());
    }

    // Cached per transaction. Rendered from the InspectorNativeSessionId page because
    // UserInfo.getSessionId() from a Lightning request isn't valid for API calls.
    @TestVisible
    private static String cachedApiSessionId;

    private static String getApiSessionId() {
        if (cachedApiSessionId == null) {
            cachedApiSessionId = Page.InspectorNativeSessionId.getContent().toString().trim();
        }
        return cachedApiSessionId;
    }

    private static String extractErrorMessage(String responseBody) {
        try {
            Object parsed = JSON.deserializeUntyped(responseBody);
            if (parsed instanceof List<Object>) {
                List<Object> errors = (List<Object>) parsed;
                if (!errors.isEmpty() && errors[0] instanceof Map<String, Object>) {
                    Object message = ((Map<String, Object>) errors[0]).get('message');
                    if (message != null) {
                        return String.valueOf(message);
                    }
                }
            }
        } catch (Exception parseError) {
            // Falls back to the raw response body below.
        }
        return responseBody;
    }
}
