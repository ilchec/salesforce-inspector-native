/**
 * Field-level security matrix for the FLS Matrix tab: every FLS-eligible field on an object against
 * every assignable permission set, with current Read/Edit state, saved in bulk. Also edits
 * object-level access (ObjectPermissions) for the same object, shown as a header row per
 * permission set.
 *
 * Saving is authoritative: unchecking removes access. A FieldPermissions row with neither Read nor
 * Edit is deleted. ObjectPermissions rows are only upserted; a row with every flag off is removed
 * by the platform. A new row that would grant nothing is never inserted (the platform rejects it).
 *
 * The platform refuses a field grant for a permission set without Read on the object. The client
 * therefore calls ensureObjectReadForFieldGrants first and saveFieldPermissions after it: they must
 * be separate transactions, because the field upsert checks committed object access.
 *
 * With Person Accounts enabled, Account Read also requires Contact Read; addRequiredContactRead
 * grants it in the same DML statement, as Setup's Object Settings page does.
 */
public with sharing class InspectorNativeFlsMatrix {
    public class FieldOption {
        @AuraEnabled
        public String apiName;
        @AuraEnabled
        public String label;
    }

    public class FlsGrantState {
        @AuraEnabled
        public String fieldApiName;
        @AuraEnabled
        public String permissionSetId;
        @AuraEnabled
        public Boolean readAccess;
        @AuraEnabled
        public Boolean editAccess;
    }

    public class ObjectPermissionState {
        @AuraEnabled
        public String permissionSetId;
        @AuraEnabled
        public Boolean readAccess;
        @AuraEnabled
        public Boolean createAccess;
        @AuraEnabled
        public Boolean editAccess;
        @AuraEnabled
        public Boolean deleteAccess;
        @AuraEnabled
        public Boolean viewAllAccess;
        @AuraEnabled
        public Boolean modifyAllAccess;
    }

    public class FlsMatrixResult {
        @AuraEnabled
        public List<FieldOption> fields;
        @AuraEnabled
        public List<InspectorNativeFieldPermissions.PermissionSetOption> permissionSets;
        @AuraEnabled
        public List<FlsGrantState> existingGrants;
        @AuraEnabled
        public List<ObjectPermissionState> existingObjectPermissions;
    }

    // Only fields where isPermissionable() is true: the others (Id and similar) can't have field
    // permissions at all.
    @AuraEnabled(cacheable=true)
    public static FlsMatrixResult getFieldPermissionMatrix(String objectApiName) {
        Schema.SObjectType sObjType = Schema.getGlobalDescribe().get(objectApiName);
        if (sObjType == null) {
            throw new AuraHandledException('Unknown object: ' + objectApiName);
        }

        FlsMatrixResult result = new FlsMatrixResult();
        result.permissionSets = InspectorNativeFieldPermissions.getAssignablePermissionSets();

        result.fields = new List<FieldOption>();
        for (Schema.SObjectField sObjField : sObjType.getDescribe().fields.getMap().values()) {
            Schema.DescribeFieldResult fieldDescribe = sObjField.getDescribe();
            if (fieldDescribe.isPermissionable()) {
                FieldOption option = new FieldOption();
                option.apiName = fieldDescribe.getName();
                option.label = fieldDescribe.getLabel();
                result.fields.add(option);
            }
        }
        result.fields.sort(new FieldOptionByLabel());

        Set<Id> permissionSetIds = new Set<Id>();
        for (InspectorNativeFieldPermissions.PermissionSetOption option : result.permissionSets) {
            permissionSetIds.add(option.id);
        }
        result.existingGrants = new List<FlsGrantState>();
        result.existingObjectPermissions = new List<ObjectPermissionState>();
        if (!permissionSetIds.isEmpty()) {
            for (FieldPermissions existing : [
                SELECT Field, ParentId, PermissionsRead, PermissionsEdit
                FROM FieldPermissions
                WHERE SobjectType = :objectApiName AND ParentId IN :permissionSetIds
            ]) {
                FlsGrantState state = new FlsGrantState();
                // Field is stored as "Object.Field"; the client keys by field API name.
                List<String> parts = existing.Field.split('\\.');
                state.fieldApiName = parts.size() > 1 ? parts[1] : existing.Field;
                state.permissionSetId = existing.ParentId;
                state.readAccess = existing.PermissionsRead;
                state.editAccess = existing.PermissionsEdit;
                result.existingGrants.add(state);
            }

            for (ObjectPermissions existing : [
                SELECT ParentId, PermissionsRead, PermissionsCreate, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords
                FROM ObjectPermissions
                WHERE SobjectType = :objectApiName AND ParentId IN :permissionSetIds
            ]) {
                ObjectPermissionState state = new ObjectPermissionState();
                state.permissionSetId = existing.ParentId;
                state.readAccess = existing.PermissionsRead;
                state.createAccess = existing.PermissionsCreate;
                state.editAccess = existing.PermissionsEdit;
                state.deleteAccess = existing.PermissionsDelete;
                state.viewAllAccess = existing.PermissionsViewAllRecords;
                state.modifyAllAccess = existing.PermissionsModifyAllRecords;
                result.existingObjectPermissions.add(state);
            }
        }
        return result;
    }

    // Grants object-level Read where a field grant needs it. A separate @AuraEnabled call so it
    // commits before saveFieldPermissions runs (see the class comment). Takes the same grantsJson.
    @AuraEnabled
    public static void ensureObjectReadForFieldGrants(String objectApiName, String grantsJson) {
        InspectorNativeAccess.require('ManageProfilesPermissionsets', 'Saving field access');
        List<InspectorNativeFlsGrant> grants = new List<InspectorNativeFlsGrant>();
        if (String.isNotBlank(grantsJson)) {
            grants = (List<InspectorNativeFlsGrant>) JSON.deserialize(grantsJson, List<InspectorNativeFlsGrant>.class);
        }
        if (grants.isEmpty()) {
            return;
        }

        Set<Id> permissionSetIds = new Set<Id>();
        // Only permission sets gaining field access need object Read; revoking needs nothing.
        Set<Id> permissionSetIdsNeedingObjectRead = new Set<Id>();
        for (InspectorNativeFlsGrant grant : grants) {
            if (String.isBlank(grant.permissionSetId)) {
                continue;
            }
            permissionSetIds.add(grant.permissionSetId);
            if (grant.readAccess == true || grant.editAccess == true) {
                permissionSetIdsNeedingObjectRead.add(grant.permissionSetId);
            }
        }
        if (permissionSetIdsNeedingObjectRead.isEmpty()) {
            return;
        }

        Map<Id, ObjectPermissions> existingByPermissionSetId = new Map<Id, ObjectPermissions>();
        for (ObjectPermissions existing : [
            SELECT Id, ParentId, PermissionsRead
            FROM ObjectPermissions
            WHERE SobjectType = :objectApiName AND ParentId IN :permissionSetIds
        ]) {
            existingByPermissionSetId.put(existing.ParentId, existing);
        }

        List<ObjectPermissions> toUpsert = new List<ObjectPermissions>();
        for (Id permissionSetId : permissionSetIdsNeedingObjectRead) {
            ObjectPermissions existing = existingByPermissionSetId.get(permissionSetId);
            if (existing != null) {
                // Only switches Read on; other flags on an existing row are left alone.
                if (existing.PermissionsRead != true) {
                    existing.PermissionsRead = true;
                    toUpsert.add(existing);
                }
                continue;
            }
            ObjectPermissions newObjectPermission = new ObjectPermissions();
            newObjectPermission.ParentId = permissionSetId;
            newObjectPermission.SobjectType = objectApiName;
            newObjectPermission.PermissionsRead = true;
            toUpsert.add(newObjectPermission);
        }
        if (toUpsert.isEmpty()) {
            return;
        }
        addRequiredContactRead(objectApiName, toUpsert);

        try {
            upsert toUpsert;
        } catch (DmlException dmlError) {
            throw new AuraHandledException(
                'Error ensuring object-level read access: ' + dmlError.getMessage() + '. First grant attempted: ' + JSON.serialize(toUpsert[0])
            );
        }
    }

    // grantsJson and objectGrantsJson are JSON arrays of InspectorNativeFlsGrant and
    // InspectorNativeObjectPermissionGrant.
    @AuraEnabled
    public static void saveFieldPermissions(String objectApiName, String grantsJson, String objectGrantsJson) {
        InspectorNativeAccess.require('ManageProfilesPermissionsets', 'Saving field access');
        List<InspectorNativeFlsGrant> grants = new List<InspectorNativeFlsGrant>();
        if (String.isNotBlank(grantsJson)) {
            grants = (List<InspectorNativeFlsGrant>) JSON.deserialize(grantsJson, List<InspectorNativeFlsGrant>.class);
        }
        List<InspectorNativeObjectPermissionGrant> objectGrants = new List<InspectorNativeObjectPermissionGrant>();
        if (String.isNotBlank(objectGrantsJson)) {
            objectGrants = (List<InspectorNativeObjectPermissionGrant>) JSON.deserialize(objectGrantsJson, List<InspectorNativeObjectPermissionGrant>.class);
        }

        if (grants.isEmpty() && objectGrants.isEmpty()) {
            return;
        }

        Set<Id> permissionSetIds = new Set<Id>();
        for (InspectorNativeFlsGrant grant : grants) {
            if (String.isNotBlank(grant.permissionSetId)) {
                permissionSetIds.add(grant.permissionSetId);
            }
        }
        for (InspectorNativeObjectPermissionGrant grant : objectGrants) {
            if (String.isNotBlank(grant.permissionSetId)) {
                permissionSetIds.add(grant.permissionSetId);
            }
        }
        if (permissionSetIds.isEmpty()) {
            throw new AuraHandledException('None of the changes named a permission set, so nothing was saved.');
        }

        // Explicit object-level grants only; the Read that field grants depend on was already
        // committed by ensureObjectReadForFieldGrants.
        Map<Id, ObjectPermissions> existingObjectPermissionsByPermissionSetId = new Map<Id, ObjectPermissions>();
        if (!objectGrants.isEmpty()) {
            for (ObjectPermissions existing : [
                SELECT Id, ParentId
                FROM ObjectPermissions
                WHERE SobjectType = :objectApiName AND ParentId IN :permissionSetIds
            ]) {
                existingObjectPermissionsByPermissionSetId.put(existing.ParentId, existing);
            }
        }
        Map<Id, ObjectPermissions> objectPermissionsToUpsertByPermissionSetId = new Map<Id, ObjectPermissions>();

        List<FieldPermissions> toUpsertFields = new List<FieldPermissions>();
        List<FieldPermissions> toDeleteFields = new List<FieldPermissions>();
        if (!grants.isEmpty()) {
            Map<String, FieldPermissions> existingByKey = new Map<String, FieldPermissions>();
            for (FieldPermissions existing : [
                SELECT Id, ParentId, Field
                FROM FieldPermissions
                WHERE SobjectType = :objectApiName AND ParentId IN :permissionSetIds
            ]) {
                existingByKey.put(existing.ParentId + '.' + existing.Field, existing);
            }

            Integer skippedForBlankFields = 0;
            for (InspectorNativeFlsGrant grant : grants) {
                if (String.isBlank(grant.fieldApiName) || String.isBlank(grant.permissionSetId)) {
                    skippedForBlankFields++;
                    continue;
                }
                String fullFieldName = objectApiName + '.' + grant.fieldApiName;
                String key = grant.permissionSetId + '.' + fullFieldName;
                FieldPermissions existing = existingByKey.get(key);
                Boolean wantsAnyAccess = grant.readAccess == true || grant.editAccess == true;

                if (!wantsAnyAccess) {
                    if (existing != null) {
                        toDeleteFields.add(existing);
                    }
                    continue;
                }

                FieldPermissions fieldPermission = existing != null ? existing : new FieldPermissions();
                if (existing == null) {
                    fieldPermission.ParentId = grant.permissionSetId;
                    fieldPermission.SobjectType = objectApiName;
                    fieldPermission.Field = fullFieldName;
                }
                // Edit implies Read, as in the standard field-level security UI.
                fieldPermission.PermissionsEdit = grant.editAccess == true;
                fieldPermission.PermissionsRead = grant.readAccess == true || fieldPermission.PermissionsEdit;
                toUpsertFields.add(fieldPermission);
            }

            if (skippedForBlankFields == grants.size()) {
                throw new AuraHandledException(
                    'Received ' + grants.size() + ' field grant(s), but every one had a blank fieldApiName or permissionSetId. First grant as received: '
                        + JSON.serialize(grants[0])
                );
            }
        }

        if (!objectGrants.isEmpty()) {
            Integer skippedForBlankPermissionSet = 0;
            for (InspectorNativeObjectPermissionGrant grant : objectGrants) {
                if (String.isBlank(grant.permissionSetId)) {
                    skippedForBlankPermissionSet++;
                    continue;
                }
                ObjectPermissions objectPermission = existingObjectPermissionsByPermissionSetId.get(grant.permissionSetId);
                Boolean isNew = objectPermission == null;
                if (isNew) {
                    objectPermission = new ObjectPermissions();
                    objectPermission.ParentId = grant.permissionSetId;
                    objectPermission.SobjectType = objectApiName;
                }
                // The same dependencies the client enforces (toggleObjectPermissionState), applied
                // again so a stale payload can't save an inconsistent combination.
                objectPermission.PermissionsModifyAllRecords = grant.modifyAllAccess == true;
                objectPermission.PermissionsDelete = grant.deleteAccess == true || objectPermission.PermissionsModifyAllRecords;
                objectPermission.PermissionsEdit = grant.editAccess == true || objectPermission.PermissionsDelete;
                objectPermission.PermissionsViewAllRecords = grant.viewAllAccess == true;
                objectPermission.PermissionsRead = grant.readAccess == true || objectPermission.PermissionsEdit || objectPermission.PermissionsViewAllRecords;
                objectPermission.PermissionsCreate = grant.createAccess == true;
                // The platform rejects inserting a row with every flag off (updating to all-off is
                // fine), so a new row that grants nothing is skipped.
                if (isNew && !objectPermission.PermissionsRead && !objectPermission.PermissionsCreate) {
                    continue;
                }
                objectPermissionsToUpsertByPermissionSetId.put(grant.permissionSetId, objectPermission);
            }

            if (skippedForBlankPermissionSet == objectGrants.size()) {
                throw new AuraHandledException(
                    'Received ' + objectGrants.size() + ' object grant(s), but every one had a blank permissionSetId. First grant as received: '
                        + JSON.serialize(objectGrants[0])
                );
            }
        }

        List<ObjectPermissions> toUpsertObjects = objectPermissionsToUpsertByPermissionSetId.values();
        addRequiredContactRead(objectApiName, toUpsertObjects);

        // DmlExceptions are rethrown as AuraHandledExceptions, so the client gets the platform's
        // message instead of a masked "Unknown error".
        if (!toUpsertObjects.isEmpty()) {
            try {
                upsert toUpsertObjects;
            } catch (DmlException dmlError) {
                throw new AuraHandledException('Error saving object permissions: ' + dmlError.getDmlMessage(0));
            }
        }
        try {
            if (!toUpsertFields.isEmpty()) {
                upsert toUpsertFields;
            }
            if (!toDeleteFields.isEmpty()) {
                delete toDeleteFields;
            }
        } catch (DmlException dmlError) {
            throw new AuraHandledException('Error saving field permissions: ' + dmlError.getDmlMessage(0));
        }
    }

    // Person Accounts only: for every permission set about to hold Account Read, adds Contact Read
    // to the same list when missing. Existing Contact rows only get Read switched on.
    @TestVisible
    private static void addRequiredContactRead(String objectApiName, List<ObjectPermissions> objectPermissions) {
        if (objectApiName != 'Account' || !isPersonAccountsEnabled()) {
            return;
        }
        Set<Id> permissionSetIds = new Set<Id>();
        for (ObjectPermissions objectPermission : objectPermissions) {
            if (objectPermission.SobjectType == 'Account' && objectPermission.PermissionsRead == true) {
                permissionSetIds.add(objectPermission.ParentId);
            }
        }
        if (permissionSetIds.isEmpty()) {
            return;
        }

        Map<Id, ObjectPermissions> contactByPermissionSetId = new Map<Id, ObjectPermissions>();
        for (ObjectPermissions existing : [
            SELECT Id, ParentId, PermissionsRead
            FROM ObjectPermissions
            WHERE SobjectType = 'Contact' AND ParentId IN :permissionSetIds
        ]) {
            contactByPermissionSetId.put(existing.ParentId, existing);
        }
        for (Id permissionSetId : permissionSetIds) {
            ObjectPermissions contactPermission = contactByPermissionSetId.get(permissionSetId);
            if (contactPermission == null) {
                contactPermission = new ObjectPermissions(ParentId = permissionSetId, SobjectType = 'Contact');
            } else if (contactPermission.PermissionsRead == true) {
                continue;
            }
            contactPermission.PermissionsRead = true;
            objectPermissions.add(contactPermission);
        }
    }

    @TestVisible
    private static Boolean isPersonAccountsEnabled() {
        return Schema.SObjectType.Account.fields.getMap().containsKey('IsPersonAccount');
    }

    private class FieldOptionByLabel implements Comparator<FieldOption> {
        public Integer compare(FieldOption a, FieldOption b) {
            return a.label.compareTo(b.label);
        }
    }
}
