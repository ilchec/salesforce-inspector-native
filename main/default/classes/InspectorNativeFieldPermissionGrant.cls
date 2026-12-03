/**
 * One permission set's Read/Edit selection for a field, for
 * InspectorNativeFieldPermissions.grantFieldPermissions (sent from the LWC as JSON).
 */
public class InspectorNativeFieldPermissionGrant {
    @AuraEnabled
    public String permissionSetId;
    @AuraEnabled
    public Boolean readAccess;
    @AuraEnabled
    public Boolean editAccess;
}
