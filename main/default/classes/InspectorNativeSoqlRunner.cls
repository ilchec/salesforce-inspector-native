/**
 * Runs SOQL for the Data Export tab (its SOQL editor and its point-and-click Query Builder) and
 * describes objects for the editor's suggestions and the builder's field lists. Arbitrary SOQL
 * execution isn't reachable client-side, so this is one of the app's deliberate Apex exceptions.
 *
 * Security: Database.query / Database.countQuery run with AccessLevel.USER_MODE, which enforces the
 * running user's own CRUD, FLS and sharing - this can only ever see what the calling user could
 * already see through any other query tool (Data Loader, Workbench, Developer Console). Only SELECT
 * statements can run through Database.query, so there's no way to reach DML from here. The
 * describe only returns fields the user can read.
 *
 * No LIMIT is injected here - the client decides how many rows it wants (the editor caps what it
 * displays and pages through larger exports itself, see inspectorNativeSoqlUtils).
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

    // Relationship traversal (e.g. "SELECT Id, Account.Name FROM Contact"): getPopulatedFieldsAsMap()
    // returns a parent relationship (e.g. "Account") as a nested SObject rather than a flat
    // "Account.Name" key - this walks that nesting and flattens it into dot-path keys instead, to
    // arbitrary depth (e.g. "Account.Owner.Name"), so the client can treat every populated field the
    // same way regardless of whether it came from the base object or a traversed relationship. A
    // child-relationship subquery (e.g. "(SELECT Id FROM Contacts)") surfaces as a List rather than an
    // SObject and is skipped entirely - a list of records can't flatten into one scalar column, and
    // this app's grid only ever renders one row per top-level queried record anyway.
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

    // Apex Map/Set iteration order isn't guaranteed to match the SELECT clause's written order, so
    // this returns a deterministic order (alphabetical, Id first); the client re-orders the columns
    // to match the SELECT list (inspectorNativeSoqlUtils.orderColumns).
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
