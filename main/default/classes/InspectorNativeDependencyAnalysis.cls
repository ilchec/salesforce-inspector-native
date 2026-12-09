/**
 * Impact Analysis: what references a piece of metadata ("where is it used"), or what it references
 * ("what does it use"), from the Tooling API's MetadataComponentDependency. Read-only.
 *
 * The Dependency API looks components up by Id only, so the tab works in three steps:
 * listComponents gives the names of one metadata type (with the Ids each name stands for),
 * listObjectFields gives an object's fields, and analyze queries the dependencies of those Ids.
 *
 * Objects and fields: a custom object's Id is its 01I... Id, a standard object's is its API name
 * (both from EntityDefinition.DurableId); a custom field's is its 00N... Id (FieldDefinition). The
 * Dependency API doesn't track standard fields; for one, analyze says so and returns what references
 * its object. Analysing an object covers the object and every custom field on it. Analysing a field
 * also returns what references its object without naming the field (for example a Flow that creates
 * records of the object, which breaks when the field becomes required).
 *
 * Queries go through REST on the org's own domain, with the session from the
 * InspectorNativeSessionId page: MetadataComponentDependency isn't available in Apex SOQL.
 * Results are what the Dependency API knows: at most 2,000 rows per query, and Flow references
 * are less complete than Apex and formula references.
 */
public with sharing class InspectorNativeDependencyAnalysis {
    private static final String API_VERSION = '67.0';
    private static final Integer MAX_COMPONENTS = 2000;
    private static final Integer MAX_DEPENDENCY_ROWS = 2000;
    private static final Integer IDS_PER_QUERY = 100;

    public static final String TYPE_OBJECT = 'Object';
    public static final String TYPE_FIELD = 'Field';

    // Metadata type key => how to list its components: the API (tooling or data), the query, the
    // fields that make up the shown name (joined with "."), and the fields holding the Ids the
    // Dependency API uses for it.
    private class TypeSource {
        String api;
        String soql;
        List<String> nameFields;
        List<String> idFields;
        TypeSource(String api, String soql, List<String> nameFields, List<String> idFields) {
            this.api = api;
            this.soql = soql;
            this.nameFields = nameFields;
            this.idFields = idFields;
        }
    }

    private static final String TOOLING = 'tooling';
    private static final String DATA = 'data';

    @TestVisible
    private static final Map<String, TypeSource> SOURCES = new Map<String, TypeSource>{
        'ApexClass' => new TypeSource(TOOLING, 'SELECT Id, Name, NamespacePrefix FROM ApexClass ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'ApexTrigger' => new TypeSource(TOOLING, 'SELECT Id, Name, NamespacePrefix FROM ApexTrigger ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'Flow' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, NamespacePrefix FROM FlowDefinition ORDER BY DeveloperName', new List<String>{ 'NamespacePrefix', 'DeveloperName' }, new List<String>{ 'Id' }),
        'LightningComponentBundle' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, NamespacePrefix FROM LightningComponentBundle ORDER BY DeveloperName', new List<String>{ 'NamespacePrefix', 'DeveloperName' }, new List<String>{ 'Id' }),
        'AuraDefinitionBundle' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, NamespacePrefix FROM AuraDefinitionBundle ORDER BY DeveloperName', new List<String>{ 'NamespacePrefix', 'DeveloperName' }, new List<String>{ 'Id' }),
        'ApexPage' => new TypeSource(TOOLING, 'SELECT Id, Name, NamespacePrefix FROM ApexPage ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'ApexComponent' => new TypeSource(TOOLING, 'SELECT Id, Name, NamespacePrefix FROM ApexComponent ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'CustomLabel' => new TypeSource(TOOLING, 'SELECT Id, Name, NamespacePrefix FROM ExternalString ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'StaticResource' => new TypeSource(TOOLING, 'SELECT Id, Name, NamespacePrefix FROM StaticResource ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'FlexiPage' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, NamespacePrefix FROM FlexiPage ORDER BY DeveloperName', new List<String>{ 'NamespacePrefix', 'DeveloperName' }, new List<String>{ 'Id' }),
        'WebLink' => new TypeSource(TOOLING, 'SELECT Id, Name, EntityDefinition.QualifiedApiName FROM WebLink ORDER BY Name', new List<String>{ 'EntityDefinition.QualifiedApiName', 'Name' }, new List<String>{ 'Id' }),
        'FieldSet' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, EntityDefinition.QualifiedApiName FROM FieldSet ORDER BY DeveloperName', new List<String>{ 'EntityDefinition.QualifiedApiName', 'DeveloperName' }, new List<String>{ 'Id' }),
        'ValidationRule' => new TypeSource(TOOLING, 'SELECT Id, ValidationName, EntityDefinition.QualifiedApiName FROM ValidationRule ORDER BY ValidationName', new List<String>{ 'EntityDefinition.QualifiedApiName', 'ValidationName' }, new List<String>{ 'Id' }),
        'RecordType' => new TypeSource(DATA, 'SELECT Id, DeveloperName, SobjectType FROM RecordType ORDER BY SobjectType, DeveloperName', new List<String>{ 'SobjectType', 'DeveloperName' }, new List<String>{ 'Id' }),
        'QuickAction' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, SobjectType FROM QuickActionDefinition ORDER BY DeveloperName', new List<String>{ 'SobjectType', 'DeveloperName' }, new List<String>{ 'Id' }),
        'GlobalValueSet' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName FROM GlobalValueSet ORDER BY DeveloperName', new List<String>{ 'DeveloperName' }, new List<String>{ 'Id' }),
        'CustomTab' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName FROM CustomTab ORDER BY DeveloperName', new List<String>{ 'DeveloperName' }, new List<String>{ 'Id' }),
        'CustomApplication' => new TypeSource(TOOLING, 'SELECT Id, DeveloperName, NamespacePrefix FROM CustomApplication ORDER BY DeveloperName', new List<String>{ 'NamespacePrefix', 'DeveloperName' }, new List<String>{ 'Id' }),
        'EmailTemplate' => new TypeSource(DATA, 'SELECT Id, DeveloperName FROM EmailTemplate ORDER BY DeveloperName', new List<String>{ 'DeveloperName' }, new List<String>{ 'Id' }),
        'PermissionSet' => new TypeSource(DATA, 'SELECT Id, Name, NamespacePrefix FROM PermissionSet WHERE IsOwnedByProfile = false AND Type = \'Regular\' ORDER BY Name', new List<String>{ 'NamespacePrefix', 'Name' }, new List<String>{ 'Id' }),
        'PermissionSetGroup' => new TypeSource(DATA, 'SELECT Id, DeveloperName, NamespacePrefix FROM PermissionSetGroup ORDER BY DeveloperName', new List<String>{ 'NamespacePrefix', 'DeveloperName' }, new List<String>{ 'Id' }),
        'Profile' => new TypeSource(DATA, 'SELECT Id, Name FROM Profile ORDER BY Name', new List<String>{ 'Name' }, new List<String>{ 'Id' }),
        'Queue' => new TypeSource(DATA, 'SELECT Id, DeveloperName FROM Group WHERE Type = \'Queue\' ORDER BY DeveloperName', new List<String>{ 'DeveloperName' }, new List<String>{ 'Id' }),
        'User' => new TypeSource(DATA, 'SELECT Id, Username FROM User WHERE IsActive = true ORDER BY Username', new List<String>{ 'Username' }, new List<String>{ 'Id' })
    };

    // Types the Dependency API names without their object ("Level", not "Contact.Level"): where to
    // read each one's object, looked up by Id after the dependencies are in.
    private class ObjectLookup {
        String api;
        String soql;
        String objectPath;
        ObjectLookup(String api, String soql, String objectPath) {
            this.api = api;
            this.soql = soql;
            this.objectPath = objectPath;
        }
    }

    private static final Map<String, ObjectLookup> OBJECT_LOOKUPS = new Map<String, ObjectLookup>{
        // TableEnumOrId is a standard object's API name or a custom object's 01I... Id.
        'CustomField' => new ObjectLookup(TOOLING, 'SELECT Id, TableEnumOrId FROM CustomField', 'TableEnumOrId'),
        'ValidationRule' => new ObjectLookup(TOOLING, 'SELECT Id, EntityDefinition.QualifiedApiName FROM ValidationRule', 'EntityDefinition.QualifiedApiName'),
        'WebLink' => new ObjectLookup(TOOLING, 'SELECT Id, EntityDefinition.QualifiedApiName FROM WebLink', 'EntityDefinition.QualifiedApiName'),
        'FieldSet' => new ObjectLookup(TOOLING, 'SELECT Id, EntityDefinition.QualifiedApiName FROM FieldSet', 'EntityDefinition.QualifiedApiName'),
        'RecordType' => new ObjectLookup(DATA, 'SELECT Id, SobjectType FROM RecordType', 'SobjectType')
    };

    public class ComponentOption {
        @AuraEnabled
        public String name;
        @AuraEnabled
        public List<String> ids = new List<String>();
    }

    public class ComponentList {
        @AuraEnabled
        public List<ComponentOption> components = new List<ComponentOption>();
        @AuraEnabled
        public Boolean isTruncated = false;
    }

    public class FieldOption {
        @AuraEnabled
        public String apiName;
        @AuraEnabled
        public String label;
        @AuraEnabled
        public Boolean isCustom;
    }

    public class Dependency {
        @AuraEnabled
        public String componentId;
        @AuraEnabled
        public String componentName;
        @AuraEnabled
        public String componentType;
        @AuraEnabled
        public String namespace;
        @AuraEnabled
        public String refComponentId;
        @AuraEnabled
        public String refComponentName;
        @AuraEnabled
        public String refComponentType;
        // The object a field, validation rule, field set, button or record type belongs to, on each
        // side; null for other types, or when the user may not read that type.
        @AuraEnabled
        public String componentObject;
        @AuraEnabled
        public String refComponentObject;
        // Which part of the analysed subject this row is about: "field" (the chosen field or, for a
        // whole object, one of its fields), "object" (the object itself) or "component".
        @AuraEnabled
        public String scope;
        // The analysed field or object this row refers to, by API name, when known.
        @AuraEnabled
        public String subjectName;
    }

    public class AnalysisResult {
        @AuraEnabled
        public List<Dependency> dependencies = new List<Dependency>();
        @AuraEnabled
        public Boolean isTruncated = false;
        @AuraEnabled
        public List<String> notes = new List<String>();
    }

    /**
     * The components of one metadata type, sorted by name, for the Name picker.
     * @param typeKey A key of SOURCES (Object and Field use the object picker instead).
     * @return Up to 2,000 names with the Ids each stands for.
     * @throws AuraHandledException for an unknown type or a failed query.
     */
    @AuraEnabled
    public static ComponentList listComponents(String typeKey) {
        InspectorNativeAccess.require('ViewSetup', 'Impact Analysis');
        TypeSource source = SOURCES.get(typeKey);
        if (source == null) {
            throw new AuraHandledException('Impact Analysis doesn\'t support the metadata type ' + typeKey + '.');
        }
        List<Object> records = query(source.api, source.soql + ' LIMIT ' + (MAX_COMPONENTS + 1));
        ComponentList result = new ComponentList();
        for (Object record : records) {
            if (result.components.size() == MAX_COMPONENTS) {
                result.isTruncated = true;
                break;
            }
            Map<String, Object> row = (Map<String, Object>) record;
            ComponentOption option = new ComponentOption();
            List<String> nameParts = new List<String>();
            for (String field : source.nameFields) {
                String value = readPath(row, field);
                if (String.isNotBlank(value)) {
                    nameParts.add(value);
                }
            }
            option.name = String.join(nameParts, field(source.nameFields, 0) == 'NamespacePrefix' ? '__' : '.');
            for (String field : source.idFields) {
                String value = readPath(row, field);
                if (String.isNotBlank(value) && !option.ids.contains(value)) {
                    option.ids.add(value);
                }
            }
            result.components.add(option);
        }
        return result;
    }

    /**
     * Every field on an object, custom ones marked, sorted by label.
     * @param objectApiName The object.
     * @return The fields.
     */
    @AuraEnabled
    public static List<FieldOption> listObjectFields(String objectApiName) {
        InspectorNativeAccess.require('ViewSetup', 'Impact Analysis');
        List<FieldOption> fields = new List<FieldOption>();
        for (Object record : fieldDefinitions(objectApiName)) {
            Map<String, Object> row = (Map<String, Object>) record;
            FieldOption option = new FieldOption();
            option.apiName = (String) row.get('QualifiedApiName');
            option.label = (String) row.get('Label');
            option.isCustom = String.valueOf(row.get('DurableId')).substringAfterLast('.').startsWith('00N');
            fields.add(option);
        }
        return fields;
    }

    /**
     * The dependencies of one component.
     * @param typeKey Object, Field, or a key of SOURCES.
     * @param componentIdsJson JSON list of the component's Ids (from listComponents); unused for Object and Field.
     * @param objectApiName The object, for Object and Field.
     * @param fieldApiName The field, for Field (blank for Object: the whole object).
     * @param direction "usedBy" (what references it) or "uses" (what it references).
     * @return The dependencies, whether a query hit the 2,000-row cap, and notes to show.
     */
    @AuraEnabled
    public static AnalysisResult analyze(String typeKey, String componentIdsJson, String objectApiName, String fieldApiName, String direction) {
        InspectorNativeAccess.require('ViewSetup', 'Impact Analysis');
        Boolean usedBy = direction != 'uses';
        AnalysisResult result = new AnalysisResult();

        if (typeKey == TYPE_OBJECT || typeKey == TYPE_FIELD) {
            analyzeObjectOrField(objectApiName, typeKey == TYPE_FIELD ? fieldApiName : null, usedBy, result);
            return result;
        }
        if (!SOURCES.containsKey(typeKey)) {
            throw new AuraHandledException('Impact Analysis doesn\'t support the metadata type ' + typeKey + '.');
        }
        List<String> ids;
        try {
            ids = (List<String>) JSON.deserialize(componentIdsJson, List<String>.class);
        } catch (JSONException e) {
            throw new AuraHandledException('The component Ids are not valid JSON.');
        }
        if (ids == null || ids.isEmpty()) {
            throw new AuraHandledException('Pick a component to analyse.');
        }
        if (typeKey == 'Flow') {
            ids = withFlowVersionIds(ids);
        }
        Map<String, String> scopeById = new Map<String, String>();
        for (String id : ids) {
            scopeById.put(id, 'component');
        }
        addDependencies(scopeById, new Map<String, String>(), usedBy, result);
        return result;
    }

    private static void analyzeObjectOrField(String objectApiName, String fieldApiName, Boolean usedBy, AnalysisResult result) {
        if (String.isBlank(objectApiName)) {
            throw new AuraHandledException('Pick an object.');
        }
        String objectId = objectDurableId(objectApiName);
        if (String.isBlank(objectId)) {
            throw new AuraHandledException('Could not find the object ' + objectApiName + '.');
        }
        Map<String, String> fieldIdByName = new Map<String, String>();
        Map<String, String> nameById = new Map<String, String>{ objectId => objectApiName };
        for (Object record : fieldDefinitions(objectApiName)) {
            Map<String, Object> row = (Map<String, Object>) record;
            String fieldId = String.valueOf(row.get('DurableId')).substringAfterLast('.');
            String apiName = (String) row.get('QualifiedApiName');
            if (fieldId.startsWith('00N')) {
                fieldIdByName.put(apiName.toLowerCase(), fieldId);
                nameById.put(fieldId, apiName);
            }
        }

        Map<String, String> scopeById = new Map<String, String>{ objectId => 'object' };
        if (String.isBlank(fieldApiName)) {
            for (String fieldId : fieldIdByName.values()) {
                scopeById.put(fieldId, 'field');
            }
        } else {
            String fieldId = fieldIdByName.get(fieldApiName.toLowerCase());
            if (fieldId == null) {
                result.notes.add(
                    fieldApiName + ' is a standard field. Salesforce\'s Dependency API doesn\'t track standard fields, so only what references ' +
                    objectApiName + ' is shown. Check those components for the field.'
                );
            } else {
                scopeById.put(fieldId, 'field');
            }
        }
        addDependencies(scopeById, nameById, usedBy, result);
    }

    private static void addDependencies(Map<String, String> scopeById, Map<String, String> nameById, Boolean usedBy, AnalysisResult result) {
        String filterField = usedBy ? 'RefMetadataComponentId' : 'MetadataComponentId';
        List<String> ids = new List<String>(scopeById.keySet());
        for (Integer start = 0; start < ids.size(); start += IDS_PER_QUERY) {
            List<String> chunk = new List<String>();
            for (Integer i = start; i < Math.min(start + IDS_PER_QUERY, ids.size()); i++) {
                chunk.add('\'' + String.escapeSingleQuotes(ids[i]) + '\'');
            }
            String soql =
                'SELECT MetadataComponentId, MetadataComponentName, MetadataComponentNamespace, MetadataComponentType, ' +
                'RefMetadataComponentId, RefMetadataComponentName, RefMetadataComponentType FROM MetadataComponentDependency WHERE ' +
                filterField + ' IN (' + String.join(chunk, ',') + ') LIMIT ' + MAX_DEPENDENCY_ROWS;
            List<Object> records = query(TOOLING, soql);
            if (records.size() >= MAX_DEPENDENCY_ROWS) {
                result.isTruncated = true;
            }
            for (Object record : records) {
                Map<String, Object> row = (Map<String, Object>) record;
                Dependency dependency = new Dependency();
                dependency.componentId = (String) row.get('MetadataComponentId');
                dependency.componentName = (String) row.get('MetadataComponentName');
                dependency.componentType = (String) row.get('MetadataComponentType');
                dependency.namespace = (String) row.get('MetadataComponentNamespace');
                dependency.refComponentId = (String) row.get('RefMetadataComponentId');
                dependency.refComponentName = (String) row.get('RefMetadataComponentName');
                dependency.refComponentType = (String) row.get('RefMetadataComponentType');
                String subjectId = usedBy ? dependency.refComponentId : dependency.componentId;
                dependency.scope = lookup(scopeById, subjectId);
                dependency.subjectName = lookup(nameById, subjectId);
                result.dependencies.add(dependency);
            }
        }
        addObjectNames(result.dependencies);
    }

    /**
     * Fills componentObject and refComponentObject for the types in OBJECT_LOOKUPS, with one query per
     * type (per 100 Ids). A type the user may not read (CustomField needs View All Data or Modify All
     * Data) keeps its bare name.
     */
    @TestVisible
    private static void addObjectNames(List<Dependency> dependencies) {
        Map<String, Set<String>> idsByType = new Map<String, Set<String>>();
        for (Dependency dependency : dependencies) {
            collectLookupId(idsByType, dependency.componentType, dependency.componentId);
            collectLookupId(idsByType, dependency.refComponentType, dependency.refComponentId);
        }
        Map<String, String> objectById = new Map<String, String>();
        for (String type : idsByType.keySet()) {
            ObjectLookup lookup = OBJECT_LOOKUPS.get(type);
            for (List<String> chunk : quotedChunks(new List<String>(idsByType.get(type)))) {
                try {
                    for (Object record : query(lookup.api, lookup.soql + ' WHERE Id IN (' + String.join(chunk, ',') + ')')) {
                        Map<String, Object> row = (Map<String, Object>) record;
                        String objectName = readPath(row, lookup.objectPath);
                        if (String.isNotBlank(objectName)) {
                            objectById.put(String.valueOf(row.get('Id')).left(15), objectName);
                        }
                    }
                } catch (AuraHandledException noAccess) {
                    continue;
                }
            }
        }
        replaceCustomObjectIds(objectById);
        for (Dependency dependency : dependencies) {
            dependency.componentObject = dependency.componentId == null ? null : objectById.get(dependency.componentId.left(15));
            dependency.refComponentObject = dependency.refComponentId == null ? null : objectById.get(dependency.refComponentId.left(15));
        }
    }

    private static void collectLookupId(Map<String, Set<String>> idsByType, String type, String id) {
        if (id == null || !OBJECT_LOOKUPS.containsKey(type)) {
            return;
        }
        if (!idsByType.containsKey(type)) {
            idsByType.put(type, new Set<String>());
        }
        idsByType.get(type).add(id);
    }

    // CustomField.TableEnumOrId gives a custom object as its 01I... Id; EntityDefinition turns that
    // into the API name.
    private static void replaceCustomObjectIds(Map<String, String> objectById) {
        Set<String> objectIds = new Set<String>();
        for (String value : objectById.values()) {
            if (value.startsWith('01I')) {
                objectIds.add(value.left(15));
            }
        }
        if (objectIds.isEmpty()) {
            return;
        }
        Map<String, String> apiNameByObjectId = new Map<String, String>();
        for (List<String> chunk : quotedChunks(new List<String>(objectIds))) {
            try {
                for (Object record : query(TOOLING, 'SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE DurableId IN (' + String.join(chunk, ',') + ')')) {
                    Map<String, Object> row = (Map<String, Object>) record;
                    apiNameByObjectId.put(String.valueOf(row.get('DurableId')).left(15), (String) row.get('QualifiedApiName'));
                }
            } catch (AuraHandledException noAccess) {
                continue;
            }
        }
        for (String id : new List<String>(objectById.keySet())) {
            String value = objectById.get(id);
            if (value.startsWith('01I')) {
                String apiName = apiNameByObjectId.get(value.left(15));
                if (apiName == null) {
                    objectById.remove(id);
                } else {
                    objectById.put(id, apiName);
                }
            }
        }
    }

    // Ids quoted for an IN list, IDS_PER_QUERY at a time.
    private static List<List<String>> quotedChunks(List<String> ids) {
        List<List<String>> chunks = new List<List<String>>();
        for (Integer start = 0; start < ids.size(); start += IDS_PER_QUERY) {
            List<String> chunk = new List<String>();
            for (Integer i = start; i < Math.min(start + IDS_PER_QUERY, ids.size()); i++) {
                chunk.add('\'' + String.escapeSingleQuotes(ids[i]) + '\'');
            }
            chunks.add(chunk);
        }
        return chunks;
    }

    // Dependencies are recorded per Flow version (301...), and not always on the active or latest
    // one, so a Flow is analysed through every version of its definition (300...).
    private static List<String> withFlowVersionIds(List<String> ids) {
        List<String> quotedDefinitionIds = new List<String>();
        for (String id : ids) {
            if (id.startsWith('300')) {
                quotedDefinitionIds.add('\'' + String.escapeSingleQuotes(id) + '\'');
            }
        }
        Set<String> allIds = new Set<String>(ids);
        if (!quotedDefinitionIds.isEmpty()) {
            for (Object record : query(TOOLING, 'SELECT Id FROM Flow WHERE DefinitionId IN (' + String.join(quotedDefinitionIds, ',') + ')')) {
                allIds.add((String) ((Map<String, Object>) record).get('Id'));
            }
        }
        return new List<String>(allIds);
    }

    // FieldDefinition gives 15-character Ids and the Dependency API returns 18-character ones, so Ids
    // are matched on their first 15 characters; names such as "Account" match as they are.
    @TestVisible
    private static String lookup(Map<String, String> valuesById, String id) {
        if (id == null) {
            return null;
        }
        if (valuesById.containsKey(id)) {
            return valuesById.get(id);
        }
        if (id.length() == 18) {
            return valuesById.get(id.left(15));
        }
        for (String key : valuesById.keySet()) {
            if (key.length() == 18 && key.left(15) == id) {
                return valuesById.get(key);
            }
        }
        return null;
    }

    // A custom object's DurableId is its 01I... Id, a standard object's is its API name.
    private static String objectDurableId(String objectApiName) {
        List<Object> records = query(
            TOOLING,
            'SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = \'' + String.escapeSingleQuotes(objectApiName) + '\''
        );
        return records.isEmpty() ? null : (String) ((Map<String, Object>) records[0]).get('DurableId');
    }

    // FieldDefinition/EntityDefinition, not the CustomField/CustomObject Tooling objects: those two
    // are hidden from anyone without View All Data or Modify All Data, which a delegated admin
    // usually lacks. FieldDefinition/EntityDefinition only need View Setup.
    private static List<Object> fieldDefinitions(String objectApiName) {
        return query(
            TOOLING,
            'SELECT DurableId, QualifiedApiName, Label FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = \'' +
                String.escapeSingleQuotes(objectApiName) + '\' ORDER BY Label'
        );
    }

    private static String field(List<String> fields, Integer index) {
        return fields.size() > index ? fields[index] : null;
    }

    // Reads "Name" or "EntityDefinition.QualifiedApiName" from a JSON record.
    @TestVisible
    private static String readPath(Map<String, Object> row, String path) {
        Object value = row;
        for (String part : path.split('\\.')) {
            if (!(value instanceof Map<String, Object>)) {
                return null;
            }
            value = ((Map<String, Object>) value).get(part);
        }
        return value == null ? null : String.valueOf(value);
    }

    private static List<Object> query(String api, String soql) {
        String path = api == TOOLING ? '/tooling/query/?q=' : '/query/?q=';
        HttpRequest request = new HttpRequest();
        request.setEndpoint(URL.getOrgDomainUrl().toExternalForm() + '/services/data/v' + API_VERSION + path + EncodingUtil.urlEncode(soql, 'UTF-8'));
        request.setMethod('GET');
        request.setHeader('Authorization', 'Bearer ' + getApiSessionId());

        HttpResponse response = new Http().send(request);
        if (response.getStatusCode() != 200) {
            throw new AuraHandledException('Error querying dependency data: ' + extractErrorMessage(response.getBody()));
        }
        Map<String, Object> parsed = (Map<String, Object>) JSON.deserializeUntyped(response.getBody());
        List<Object> records = (List<Object>) parsed.get('records');
        return records == null ? new List<Object>() : records;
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
        } catch (JSONException parseError) {
            return responseBody;
        }
        return responseBody;
    }
}
