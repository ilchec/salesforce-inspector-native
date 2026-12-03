/**
 * One (field, permission set) cell's desired Read/Edit state, for
 * InspectorNativeFlsMatrix.saveFieldPermissions (sent from the LWC as JSON).
 */
public class InspectorNativeFlsGrant {
    @AuraEnabled
    public String fieldApiName;
    @AuraEnabled
    public String permissionSetId;
    @AuraEnabled
    public Boolean readAccess;
    @AuraEnabled
    public Boolean editAccess;
}
