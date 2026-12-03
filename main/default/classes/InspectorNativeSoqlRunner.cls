/**
 * Runs SOQL for the Data Export & Query tab (SOQL editor and Query Builder) and describes objects
 * for the editor's suggestions and the builder's field lists.
 *
 * Database.query and Database.countQuery run with AccessLevel.USER_MODE, enforcing the running
 * user's object access, field access and sharing. Database.query only runs SELECT statements. The
 * describe only returns fields the user can read.
 *
 * No LIMIT is added; the client decides how many rows to fetch and pages through larger results
 * (see inspectorNativeSoqlUtils).
 */
public with sharing class InspectorNativeSoqlRunner {
    private static final Pattern COUNT_ONLY = Pattern.compile('(?is)^\\s*select\\s+count\\s*\\(\\s*\\)\\s+from\\b.*');

    public class SoqlQueryResult {
        @AuraEnabled
        public String objectApiName;
        @AuraEnabled
        public List<String> fieldApiNames = new List<String>();
        @AuraEnabled
        public List<Map<String, Object>> records = new List<Map<String, Object>>();
        // GROUP BY / aggregate-function queries return AggregateResult rows, which can't be edited.
        @AuraEnabled
        public Boolean isAggregate = false;
        // SELECT COUNT() FROM ... returns no rows, only a number.
        @AuraEnabled
        public Boolean isCountOnly = false;
        @AuraEnabled
        public Integer totalSize;
    }

    public class FieldDescription {
        @AuraEnabled
        public String name;
        @AuraEnabled
        public String label;
        @AuraEnabled
        public String type;
        @AuraEnabled
        public String relationshipName;
        @AuraEnabled
        public List<String> referenceTo = new List<String>();
        @AuraEnabled
        public Boolean groupable;
        @AuraEnabled
        public Boolean sortable;
        @AuraEnabled
        public Boolean filterable;
        @AuraEnabled
        public List<String> picklistValues = new List<String>();
    }

    @AuraEnabled
    public static SoqlQueryResult runQuery(String soql) {
        SoqlQueryResult result = new SoqlQueryResult();
        if (COUNT_ONLY.matcher(soql).matches()) {
            result.isCountOnly = true;
            result.totalSize = Database.countQuery(soql, AccessLevel.USER_MODE);
            return result;
        }

        List<SObject> queryResults = Database.query(soql, AccessLevel.USER_MODE);
        Set<String> fieldNameSet = new Set<String>();
        for (SObject record : queryResults) {
            Map<String, Object> fields = flattenRecord(record);
            fieldNameSet.addAll(fields.keySet());
            result.records.add(fields);
        }
        result.totalSize = queryResults.size();
        if (!queryResults.isEmpty()) {
            if (queryResults[0] instanceof AggregateResult) {
                result.isAggregate = true;
            } else {
                result.objectApiName = queryResults[0].getSObjectType().getDescribe().getName();
            }
        }
        result.fieldApiNames = sortFieldNamesIdFirst(fieldNameSet);
        return result;
    }

    /**
     * The readable fields of one object, for the editor's suggestions and the builder's pickers.
     * Throws an AuraHandledException for an unknown or unreadable object.
     */
    @AuraEnabled(cacheable=true)
    public static List<FieldDescription> describeFields(String objectApiName) {
        Schema.DescribeSObjectResult objectDescribe;
        try {
            objectDescribe = Schema.describeSObjects(new List<String>{ objectApiName })[0];
        } catch (Exception e) {
            throw new AuraHandledException('Unknown object: ' + objectApiName);
        }
        if (!objectDescribe.isAccessible()) {
            throw new AuraHandledException('You do not have access to ' + objectApiName + '.');
        }

        List<FieldDescription> fields = new List<FieldDescription>();
        for (Schema.SObjectField field : objectDescribe.fields.getMap().values()) {
            Schema.DescribeFieldResult fieldDescribe = field.getDescribe();
            if (!fieldDescribe.isAccessible()) {
                continue;
            }
            FieldDescription description = new FieldDescription();
            description.name = fieldDescribe.getName();
            description.label = fieldDescribe.getLabel();
            description.type = String.valueOf(fieldDescribe.getType());
            description.relationshipName = fieldDescribe.getRelationshipName();
            for (Schema.SObjectType target : fieldDescribe.getReferenceTo()) {
                description.referenceTo.add(target.getDescribe().getName());
            }
            description.groupable = fieldDescribe.isGroupable();
            description.sortable = fieldDescribe.isSortable();
            description.filterable = fieldDescribe.isFilterable();
            for (Schema.PicklistEntry entry : fieldDescribe.getPicklistValues()) {
                if (entry.isActive()) {
                    description.picklistValues.add(entry.getValue());
                }
            }
            fields.add(description);
        }
        return fields;
    }

    // Flattens parent relationships into dot-path keys to any depth ("Account.Owner.Name").
    // Child subqueries ("(SELECT Id FROM Contacts)") come back as lists and are skipped: the grid
    // shows one row per top-level record.
    private static Map<String, Object> flattenRecord(SObject record) {
        Map<String, Object> flat = new Map<String, Object>();
        Map<String, Object> populated = record.getPopulatedFieldsAsMap();
        for (String fieldName : populated.keySet()) {
            Object value = populated.get(fieldName);
            if (value instanceof SObject) {
                Map<String, Object> nested = flattenRecord((SObject) value);
                for (String nestedFieldName : nested.keySet()) {
                    flat.put(fieldName + '.' + nestedFieldName, nested.get(nestedFieldName));
                }
            } else if (!(value instanceof List<Object>)) {
                flat.put(fieldName, value);
            }
        }
        return flat;
    }

    // Map/Set order isn't the SELECT order, so this returns Id first, then alphabetical; the client
    // re-orders columns to match the SELECT list (inspectorNativeSoqlUtils.orderColumns).
    private static List<String> sortFieldNamesIdFirst(Set<String> fieldNameSet) {
        List<String> fieldNames = new List<String>(fieldNameSet);
        fieldNames.sort();
        Integer idIndex = fieldNames.indexOf('Id');
        if (idIndex > 0) {
            fieldNames.remove(idIndex);
            fieldNames.add(0, 'Id');
        }
        return fieldNames;
    }
}
