/**
 * Lists assignable permission sets and grants field-level Read/Edit on them, for Field Creator's
 * Permissions dialog. Plain SOQL and DML on PermissionSet and FieldPermissions.
 */
public with sharing class InspectorNativeFieldPermissions {
    public class PermissionSetOption {
        @AuraEnabled
        public String id;
        @AuraEnabled
        public String label;
    }

    // Only Regular permission sets: profile-owned ones are managed through the profile, and the
    // platform refuses FieldPermissions/ObjectPermissions DML on other types (such as Standard,
    // provisioned with permission set licenses).
    @AuraEnabled(cacheable=true)
    public static List<PermissionSetOption> getAssignablePermissionSets() {
        List<PermissionSetOption> options = new List<PermissionSetOption>();
        for (PermissionSet permissionSet : [SELECT Id, Label FROM PermissionSet WHERE IsOwnedByProfile = false AND Type = 'Regular' ORDER BY Label]) {
            PermissionSetOption option = new PermissionSetOption();
            option.id = permissionSet.Id;
            option.label = permissionSet.Label;
            options.add(option);
        }
        return options;
    }

    /** Object-level Read and Edit of one permission set, for Field Creator's dry run. */
    public class ObjectAccess {
        @AuraEnabled
        public String permissionSetId;
        @AuraEnabled
        public String label;
        @AuraEnabled
        public Boolean readAccess;
        @AuraEnabled
        public Boolean editAccess;
    }

    /**
     * Read and Edit on an object for the given permission sets (false when they have no
     * ObjectPermissions row), so the dry run can warn when a field grant would be unusable.
     * @param objectApiName The object the new fields go on
     * @param permissionSetIds Permission sets that would get field access
     * @return One entry per permission set found
     */
    @AuraEnabled
    public static List<ObjectAccess> getObjectAccess(String objectApiName, List<String> permissionSetIds) {
        List<ObjectAccess> accessList = new List<ObjectAccess>();
        if (String.isBlank(objectApiName) || permissionSetIds == null || permissionSetIds.isEmpty()) {
            return accessList;
        }
        Map<Id, ObjectPermissions> objectPermissionByParentId = new Map<Id, ObjectPermissions>();
        for (ObjectPermissions objectPermission : [
            SELECT ParentId, PermissionsRead, PermissionsEdit
            FROM ObjectPermissions
            WHERE SobjectType = :objectApiName AND ParentId IN :permissionSetIds
        ]) {
            objectPermissionByParentId.put(objectPermission.ParentId, objectPermission);
        }
        for (PermissionSet permissionSet : [SELECT Id, Label FROM PermissionSet WHERE Id IN :permissionSetIds ORDER BY Label]) {
            ObjectPermissions objectPermission = objectPermissionByParentId.get(permissionSet.Id);
            ObjectAccess access = new ObjectAccess();
            access.permissionSetId = permissionSet.Id;
            access.label = permissionSet.Label;
            access.readAccess = objectPermission?.PermissionsRead == true;
            access.editAccess = objectPermission?.PermissionsEdit == true;
            accessList.add(access);
        }
        return accessList;
    }

    @AuraEnabled
    // grantsJson is a JSON array of InspectorNativeFieldPermissionGrant.
    public static void grantFieldPermissions(String objectApiName, String fieldApiName, String grantsJson) {
        InspectorNativeAccess.require('ManageProfilesPermissionsets', 'Granting field access');
        List<InspectorNativeFieldPermissionGrant> grants = String.isNotBlank(grantsJson)
            ? (List<InspectorNativeFieldPermissionGrant>) JSON.deserialize(grantsJson, List<InspectorNativeFieldPermissionGrant>.class)
            : new List<InspectorNativeFieldPermissionGrant>();
        String fullFieldName = objectApiName + '.' + fieldApiName;
        Set<Id> permissionSetIds = new Set<Id>();
        for (InspectorNativeFieldPermissionGrant grant : grants) {
            if (String.isBlank(grant.permissionSetId)) {
                throw new AuraHandledException('A field permission grant arrived without a permission set Id.');
            }
            permissionSetIds.add(grant.permissionSetId);
        }
        if (permissionSetIds.isEmpty()) {
            return;
        }

        Map<Id, FieldPermissions> existingByPermissionSetId = new Map<Id, FieldPermissions>();
        for (FieldPermissions existing : [
            SELECT Id, ParentId
            FROM FieldPermissions
            WHERE SobjectType = :objectApiName AND Field = :fullFieldName AND ParentId IN :permissionSetIds
        ]) {
            existingByPermissionSetId.put(existing.ParentId, existing);
        }

        List<FieldPermissions> toUpsert = new List<FieldPermissions>();
        for (InspectorNativeFieldPermissionGrant grant : grants) {
            if (grant.readAccess != true && grant.editAccess != true) {
                continue; // nothing checked for this permission set - leave any existing grant alone
            }
            FieldPermissions fieldPermission = existingByPermissionSetId.get(grant.permissionSetId);
            if (fieldPermission == null) {
                fieldPermission = new FieldPermissions();
                fieldPermission.ParentId = grant.permissionSetId;
                fieldPermission.SobjectType = objectApiName;
                fieldPermission.Field = fullFieldName;
            }
            // Edit implies Read, as in the standard field-level security UI.
            fieldPermission.PermissionsEdit = grant.editAccess == true;
            fieldPermission.PermissionsRead = grant.readAccess == true || fieldPermission.PermissionsEdit;
            toUpsert.add(fieldPermission);
        }
        if (!toUpsert.isEmpty()) {
            upsert toUpsert;
        }
    }
}
