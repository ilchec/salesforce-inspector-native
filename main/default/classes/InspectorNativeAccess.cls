/**
 * Checks the running user's system permissions before an admin action, so a user without them
 * gets a plain message naming what is missing instead of a raw platform error ("sObject type
 * 'CustomField' is not supported", "DML operation INSERT not allowed on ...").
 *
 * Profiles are permission sets too (IsOwnedByProfile), so one PermissionSetAssignment query
 * covers permissions granted by the profile, a permission set or a permission set group.
 * Modify All Data implies every permission checked here.
 */
public with sharing class InspectorNativeAccess {
    private static final Map<String, String> LABEL_BY_PERMISSION = new Map<String, String>{
        'ViewSetup' => 'View Setup and Configuration',
        'CustomizeApplication' => 'Customize Application',
        'ModifyMetadata' => 'Modify Metadata Through Metadata API Functions',
        'ManageProfilesPermissionsets' => 'Manage Profiles and Permission Sets',
        'AssignPermissionSets' => 'Assign Permission Sets'
    };
    private static final Map<String, Boolean> CACHE = new Map<String, Boolean>();

    public static Boolean has(String permission) {
        if (!LABEL_BY_PERMISSION.containsKey(permission)) {
            throw new IllegalArgumentException('Unknown permission: ' + permission);
        }
        if (!CACHE.containsKey(permission)) {
            Id userId = UserInfo.getUserId();
            CACHE.put(
                permission,
                // System mode: some profiles can't read PermissionSetAssignment. Only the running
                // user's own assignments are read, and permission is checked against the map above.
                Database.countQueryWithBinds(
                    'SELECT COUNT() FROM PermissionSetAssignment WHERE AssigneeId = :userId AND (PermissionSet.Permissions'
                        + permission + ' = true OR PermissionSet.PermissionsModifyAllData = true)',
                    new Map<String, Object>{ 'userId' => userId },
                    AccessLevel.SYSTEM_MODE
                ) > 0
            );
        }
        return CACHE.get(permission);
    }

    // action reads as the start of a sentence: "Saving picklist values".
    public static void require(String permission, String action) {
        if (has(permission)) {
            return;
        }
        String message = action + ' needs the "' + LABEL_BY_PERMISSION.get(permission)
            + '" permission, which you do not have. Ask your Salesforce admin for the'
            + ' "Salesforce Inspector Native Admin" permission set.';
        AuraHandledException error = new AuraHandledException(message);
        error.setMessage(message); // otherwise getMessage() is "Script-thrown exception"
        throw error;
    }
}
