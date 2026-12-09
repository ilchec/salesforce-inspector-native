/**
 * Translation Finder: searches free text across custom labels, custom object labels, custom field
 * labels and help text, and picklist values, to find what to pick in Translation Workbench.
 * Read-only.
 *
 * Custom labels come from the Tooling API's ExternalString object (REST query on the org's own
 * domain, session from the InspectorNativeSessionId page). Everything else comes from Schema
 * describes, which don't count against the SOQL limit.
 *
 * Object and field matches cover custom objects and fields only (Translation Workbench translates
 * only those); picklist value matches cover standard and custom fields.
 *
 * Results stop at 100, and the describe scan stops early on a CPU or time budget, since it scans
 * every object in the org on each search.
 */
public with sharing class InspectorNativeTranslationSearch {
    private static final String API_VERSION = '67.0';
    private static final Integer MAX_RESULTS = 100;

    // The describe scan stops at this share of the CPU limit, leaving room for the custom label
    // query and sorting afterwards. shouldStopScanning also checks TIME_BUDGET_MILLIS.
    private static final Integer CPU_TIME_BUDGET_PERCENT = 70;

    // Wall-clock budget for the describe scan: describe() calls cost time beyond CPU, and a long
    // request fails with a generic server error.
    private static final Long TIME_BUDGET_MILLIS = 5000L;
    private static Long scanStartTimeMillis;

    // Internal object suffixes never shown as matches (same list as InspectorNativeObjectPicker).
    private static final Set<String> EXCLUDED_SUFFIXES = new Set<String>{
        '__History', '__Share', '__Feed', '__Tag', '__ChangeEvent', '__e', '__mdt', '__x', '__b'
    };

    // History, share and feed objects: their picklists hold field names and sharing causes, not
    // translatable text, and would fill the result cap.
    private static final Set<String> SYSTEM_OBJECT_SUFFIXES = new Set<String>{ 'History', 'Share', 'Feed', 'ChangeEvent' };

    public class SearchResult {
        @AuraEnabled
        public String itemType; // 'Custom Label' | 'Object' | 'Field' | 'Picklist Value'
        @AuraEnabled
        public String matchedOn; // 'Label' | 'Help Text' | 'Value' - which text actually matched
        @AuraEnabled
        public String matchedText;
        @AuraEnabled
        public String labelId; // Custom Label's own record Id - its own detail page has a per-language Override related list
        @AuraEnabled
        public String objectApiName;
        @AuraEnabled
        public String objectLabel;
        @AuraEnabled
        public String fieldApiName;
        @AuraEnabled
        public String fieldLabel;
        @AuraEnabled
        public String valueApiName; // A picklist value's API name, shown when it differs from its label
        @AuraEnabled
        public String labelName;
        @AuraEnabled
        public String labelCategory;
    }

    // AuraHandledExceptions pass through unchanged; anything else is rethrown as one, so the tab
    // shows the message instead of a generic "internal server error".
    @AuraEnabled
    public static List<SearchResult> search(String searchTerm) {
        try {
            List<SearchResult> results = new List<SearchResult>();
            if (String.isBlank(searchTerm) || searchTerm.trim().length() < 2) {
                return results;
            }
            String term = searchTerm.trim();
            String lowerTerm = term.toLowerCase();

            addDescribeScanResults(results, lowerTerm);
            if (results.size() < MAX_RESULTS) {
                addCustomLabelResults(results, term);
            }

            results.sort(new SearchResultByTypeThenText());
            return results;
        } catch (AuraHandledException e) {
            throw e;
        } catch (Exception e) {
            throw new AuraHandledException('Unexpected error during search (' + e.getTypeName() + '): ' + e.getMessage());
        }
    }

    // Translation Workbench offers only the objects Object Manager lists (EntityDefinition.IsCustomizable).
    // The rest - Apex Class, User License, Site and other Setup objects - have picklists such as
    // Status = Active that can't be translated and would bury the real matches.
    // Null means "don't filter": the query failed, or hit its 2,000-row cap and may be incomplete.
    private static final Integer MAX_ENTITY_ROWS = 2000;

    // Tests set this: EntityDefinition can come back empty in a test context.
    @TestVisible
    private static Set<String> customizableObjectsForTest;

    private static Set<String> customizableObjects() {
        if (customizableObjectsForTest != null) {
            return customizableObjectsForTest;
        }
        Set<String> apiNames = new Set<String>();
        try {
            // Into a list first: a SOQL for loop fetches in batches of 200 through queryMore, which
            // EntityDefinition doesn't support.
            List<EntityDefinition> entities = [SELECT QualifiedApiName FROM EntityDefinition WHERE IsCustomizable = TRUE LIMIT :MAX_ENTITY_ROWS];
            for (EntityDefinition entity : entities) {
                apiNames.add(entity.QualifiedApiName.toLowerCase());
            }
        } catch (QueryException queryError) {
            return null;
        }
        return apiNames.size() >= MAX_ENTITY_ROWS || apiNames.isEmpty() ? null : apiNames;
    }

    // Each object and field is processed in its own try/catch: one unusual managed-package object
    // or field is skipped rather than failing the whole search.
    private static void addDescribeScanResults(List<SearchResult> results, String lowerTerm) {
        scanStartTimeMillis = System.now().getTime();
        Set<String> translatableObjects = customizableObjects();
        for (Schema.SObjectType sObjType : Schema.getGlobalDescribe().values()) {
            if (results.size() >= MAX_RESULTS || shouldStopScanning()) {
                return;
            }
            String objectApiName = String.valueOf(sObjType);
            if (hasExcludedSuffix(objectApiName)) {
                continue;
            }
            if (translatableObjects != null && !translatableObjects.contains(objectApiName.toLowerCase())) {
                continue;
            }
            try {
                addObjectAndFieldMatches(results, lowerTerm, sObjType, objectApiName);
            } catch (Exception scanError) {
                continue;
            }
        }
    }

    private static void addObjectAndFieldMatches(List<SearchResult> results, String lowerTerm, Schema.SObjectType sObjType, String objectApiName) {
        Schema.DescribeSObjectResult describeResult = sObjType.getDescribe();
        if (!describeResult.isAccessible()) {
            return;
        }
        Boolean isCustomObject = objectApiName.endsWithIgnoreCase('__c');
        String objectLabel = String.valueOf(describeResult.getLabel());
        if (isCustomObject && objectLabel.toLowerCase().contains(lowerTerm)) {
            SearchResult result = new SearchResult();
            result.itemType = 'Object';
            result.matchedOn = 'Label';
            result.matchedText = objectLabel;
            result.objectApiName = objectApiName;
            result.objectLabel = objectLabel;
            results.add(result);
        }

        for (Schema.SObjectField field : describeResult.fields.getMap().values()) {
            if (results.size() >= MAX_RESULTS || shouldStopScanning()) {
                return;
            }
            try {
                Schema.DescribeFieldResult fieldDescribe = field.getDescribe();
                if (!fieldDescribe.isAccessible()) {
                    continue;
                }
                addFieldMatches(results, lowerTerm, describeResult, fieldDescribe, objectApiName);
            } catch (Exception fieldError) {
                continue;
            }
        }
    }

    private static void addFieldMatches(
        List<SearchResult> results,
        String lowerTerm,
        Schema.DescribeSObjectResult describeResult,
        Schema.DescribeFieldResult fieldDescribe,
        String objectApiName
    ) {
        Boolean isCustomField = fieldDescribe.getName().endsWithIgnoreCase('__c');
        String fieldLabel = String.valueOf(fieldDescribe.getLabel());
        if (isCustomField) {
            if (fieldLabel.toLowerCase().contains(lowerTerm)) {
                results.add(buildFieldResult('Field', 'Label', fieldLabel, describeResult, fieldDescribe, objectApiName));
            }
            String helpText = fieldDescribe.getInlineHelpText();
            if (String.isNotBlank(helpText) && helpText.toLowerCase().contains(lowerTerm)) {
                results.add(buildFieldResult('Field', 'Help Text', helpText, describeResult, fieldDescribe, objectApiName));
            }
        }

        Schema.DisplayType fieldType = fieldDescribe.getType();
        if ((fieldType == Schema.DisplayType.PICKLIST || fieldType == Schema.DisplayType.MULTIPICKLIST) && !isApiNamePicklist(fieldDescribe.getName())) {
            for (Schema.PicklistEntry entry : fieldDescribe.getPicklistValues()) {
                if (results.size() >= MAX_RESULTS || shouldStopScanning()) {
                    return;
                }
                String entryLabel = String.valueOf(entry.getLabel());
                if (entryLabel.toLowerCase().contains(lowerTerm)) {
                    SearchResult result = buildFieldResult('Picklist Value', 'Value', entryLabel, describeResult, fieldDescribe, objectApiName);
                    result.valueApiName = entry.getValue();
                    results.add(result);
                }
            }
        }
    }

    private static SearchResult buildFieldResult(
        String itemType,
        String matchedOn,
        String matchedText,
        Schema.DescribeSObjectResult describeResult,
        Schema.DescribeFieldResult fieldDescribe,
        String objectApiName
    ) {
        SearchResult result = new SearchResult();
        result.itemType = itemType;
        result.matchedOn = matchedOn;
        result.matchedText = matchedText;
        result.objectApiName = objectApiName;
        result.objectLabel = describeResult.getLabel();
        result.fieldApiName = fieldDescribe.getName();
        result.fieldLabel = fieldDescribe.getLabel();
        return result;
    }

    private static Boolean shouldStopScanning() {
        if (Limits.getCpuTime() > (Limits.getLimitCpuTime() * CPU_TIME_BUDGET_PERCENT / 100)) {
            return true;
        }
        return (System.now().getTime() - scanStartTimeMillis) > TIME_BUDGET_MILLIS;
    }

    // Picklists such as ObjectPermissions.SobjectType list every object or field name in the org -
    // not translatable text - and are skipped.
    @TestVisible
    private static Boolean isApiNamePicklist(String fieldApiName) {
        return fieldApiName == 'SobjectType' || fieldApiName == 'Field';
    }

    @TestVisible
    private static Boolean hasExcludedSuffix(String apiName) {
        for (String suffix : EXCLUDED_SUFFIXES) {
            if (apiName.endsWithIgnoreCase(suffix)) {
                return true;
            }
        }
        for (String suffix : SYSTEM_OBJECT_SUFFIXES) {
            if (apiName.endsWith(suffix)) {
                return true;
            }
        }
        return false;
    }

    private static void addCustomLabelResults(List<SearchResult> results, String term) {
        String likeTerm = '\'%' + escapeLikeValue(term) + '%\'';
        String soql = 'SELECT Id, Name, MasterLabel, Value, Category FROM ExternalString WHERE (Value LIKE '
            + likeTerm + ' OR MasterLabel LIKE ' + likeTerm + ' OR Name LIKE ' + likeTerm + ') LIMIT '
            + (MAX_RESULTS - results.size());
        Map<String, Object> parsed = runToolingQuery(soql);
        List<Object> records = (List<Object>) parsed.get('records');
        if (records == null) {
            return;
        }
        for (Object record : records) {
            Map<String, Object> row = (Map<String, Object>) record;
            SearchResult result = new SearchResult();
            result.itemType = 'Custom Label';
            result.matchedOn = 'Value';
            // Value can be missing when the match was on Name/MasterLabel; '' keeps the sort null-safe.
            result.matchedText = (String) row.get('Value') ?? '';
            result.labelId = (String) row.get('Id');
            result.labelName = (String) row.get('Name') ?? '';
            result.labelCategory = (String) row.get('Category') ?? '';
            results.add(result);
        }
    }

    // Escapes the backslash first, then the LIKE wildcards, then the single quote.
    private static String escapeLikeValue(String value) {
        return value.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_').replace('\'', '\\\'');
    }

    // Callout and JSON errors are rethrown as AuraHandledExceptions so the tab shows the message.
    private static Map<String, Object> runToolingQuery(String soql) {
        HttpRequest request = new HttpRequest();
        request.setEndpoint(
            URL.getOrgDomainUrl().toExternalForm() + '/services/data/v' + API_VERSION + '/tooling/query/?q=' + EncodingUtil.urlEncode(soql, 'UTF-8')
        );
        request.setMethod('GET');
        request.setHeader('Authorization', 'Bearer ' + getApiSessionId());

        HttpResponse response;
        try {
            response = new Http().send(request);
        } catch (Exception calloutError) {
            throw new AuraHandledException('Error calling the Tooling API for Custom Label search: ' + calloutError.getMessage());
        }
        if (response.getStatusCode() != 200) {
            throw new AuraHandledException('Error searching Custom Labels (status ' + response.getStatusCode() + '): ' + extractErrorMessage(response.getBody()));
        }
        try {
            return (Map<String, Object>) JSON.deserializeUntyped(response.getBody());
        } catch (Exception parseError) {
            throw new AuraHandledException('Error parsing the Custom Label search response: ' + parseError.getMessage());
        }
    }

    // Cached per transaction. Rendered from the InspectorNativeSessionId page because
    // UserInfo.getSessionId() from a Lightning request isn't valid for API calls.
    @TestVisible
    private static String cachedApiSessionId;

    private static String getApiSessionId() {
        if (cachedApiSessionId == null) {
            Blob content = Page.InspectorNativeSessionId.getContent();
            if (content == null) {
                throw new AuraHandledException('Could not read the internal session bridge page (InspectorNativeSessionId) needed for the Custom Label search.');
            }
            cachedApiSessionId = content.toString().trim();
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

    // By type, then object, then field, then text, so every match on one field sits together.
    // Null-safe: blank values sort first.
    private class SearchResultByTypeThenText implements Comparator<SearchResult> {
        public Integer compare(SearchResult a, SearchResult b) {
            List<String> left = new List<String>{ a.itemType, a.objectLabel, a.fieldLabel, a.matchedText };
            List<String> right = new List<String>{ b.itemType, b.objectLabel, b.fieldLabel, b.matchedText };
            for (Integer i = 0; i < left.size(); i++) {
                Integer comparison = (left[i] ?? '').compareTo(right[i] ?? '');
                if (comparison != 0) {
                    return comparison;
                }
            }
            return 0;
        }
    }
}
