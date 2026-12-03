/**
 * One permission set's desired object-level access for the FLS Matrix's object, for
 * InspectorNativeFlsMatrix.saveFieldPermissions (sent from the LWC as JSON).
 */
public class InspectorNativeObjectPermissionGrant {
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
