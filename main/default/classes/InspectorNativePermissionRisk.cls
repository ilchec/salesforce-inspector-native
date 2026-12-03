/**
 * Data for the Permission Risk tab: which active users hold a "dangerous" system permission, where
 * it comes from (profile, permission set or permission set group), and since when. The tab rates
 * each row red/amber/green client-side (inspectorNativePermissionRiskUtils), so thresholds can be
 * changed without another server round trip.
 *
 * Apex because the UI API doesn't expose PermissionSet or PermissionSetAssignment, and the set of
 * permission fields to query has to be checked against this org's describe first (fields vary by
 * edition, licenses and API version). Read-only: no DML, no callouts. Queries run in user mode, so
 * the running user needs to be able to see permission sets and users (View Setup and
 * Configuration).
 *
 * "Held since" is the assignment's SystemModstamp. PermissionSetAssignment has no CreatedDate;
 * SystemModstamp is when the assignment was made, or last changed (e.g. its expiry date edited), so
 * it's a lower bound on how long the user has held the permission. For profile-granted permissions
 * it's when the user got the profile.
 */
public with sharing class InspectorNativePermissionRisk {
    // A cap on assignment rows so a very large org can't blow the heap; the tab says when it's hit.
    @TestVisible
    private static Integer maxAssignmentRows = 10000;

    // Permission API name (without the "Permissions" prefix) => severity and why it's dangerous.
    // Only the ones that exist in this org's PermissionSet describe are used.
    @TestVisible
    private static final List<List<String>> DANGEROUS_PERMISSIONS = new List<List<String>>{
        new List<String>{ 'ModifyAllData', 'Critical', 'Read, edit and delete every record in the org, ignoring sharing.' },
        new List<String>{ 'AuthorApex', 'Critical', 'Write and run Apex, which runs in system mode and can bypass all security.' },
        new List<String>{ 'ManageUsers', 'Critical', 'Create and edit users, reset passwords and change their profiles - a path to any permission.' },
        new List<String>{ 'ManageProfilesPermissionsets', 'Critical', 'Edit profiles and permission sets, including granting themselves anything.' },
        new List<String>{ 'ModifyMetadata', 'Critical', 'Change any metadata through the API, including security settings.' },
        new List<String>{ 'ManageEncryptionKeys', 'Critical', 'Manage Shield encryption keys - can make encrypted data unreadable.' },
        new List<String>{ 'ViewAllData', 'High', 'Read every record in the org, ignoring sharing.' },
        new List<String>{ 'CustomizeApplication', 'High', 'Change objects, fields, automation and many org settings.' },
        new List<String>{ 'AssignPermissionSets', 'High', 'Assign permission sets to any user, including themselves.' },
        new List<String>{ 'ManageSharing', 'High', 'Change org-wide defaults and sharing rules.' },
        new List<String>{ 'ManageInternalUsers', 'High', 'Create and edit internal users.' },
        new List<String>{ 'ResetPasswords', 'High', 'Reset other users\' passwords and unlock them.' },
        new List<String>{ 'ManageRemoteAccess', 'High', 'Create and change connected apps (OAuth access into the org).' },
        new List<String>{ 'ManageAuthProviders', 'High', 'Change single sign-on and authentication providers.' },
        new List<String>{ 'ManageIpAddresses', 'High', 'Change trusted IP ranges and login IP restrictions.' },
        new List<String>{ 'ManageLoginAccessPolicies', 'High', 'Control who can log in as other users.' },
        new List<String>{ 'ManagePasswordPolicies', 'High', 'Weaken password policies for the whole org.' },
        new List<String>{ 'ManageTwoFactor', 'High', 'Disconnect other users\' multi-factor authentication.' },
        new List<String>{ 'ManageCertificates', 'High', 'Create and change certificates and keys.' },
        new List<String>{ 'ManageNamedCredentials', 'High', 'Change stored credentials for external systems.' },
        new List<String>{ 'ViewEncryptedData', 'High', 'See encrypted field values in clear text.' },
        new List<String>{ 'InstallPackaging', 'High', 'Install AppExchange and other packages, which can contain any code.' },
        new List<String>{ 'BulkApiHardDelete', 'High', 'Permanently delete records, skipping the Recycle Bin.' },
        new List<String>{ 'QueryAllFiles', 'High', 'Query all files in the org, ignoring sharing.' },
        new List<String>{ 'ViewSetup', 'Medium', 'See the whole Setup configuration, including security settings.' },
        new List<String>{ 'ExportReport', 'Medium', 'Export report data - the easiest way to take data out of the org.' },
        new List<String>{ 'ManageRoles', 'Medium', 'Change the role hierarchy, which drives record access.' },
        new List<String>{ 'TransferAnyEntity', 'Medium', 'Transfer ownership of records they don\'t own.' },
        new List<String>{ 'ViewAllUsers', 'Medium', 'See every user in the org.' },
        new List<String>{ 'ViewAllProfiles', 'Medium', 'See every profile and its permissions.' },
        new List<String>{ 'EditReadonlyFields', 'Medium', 'Edit fields that page layouts mark read-only.' },
        new List<String>{ 'PasswordNeverExpires', 'Medium', 'Their password never expires.' },
        new List<String>{ 'ManageDataIntegrations', 'Medium', 'Create and change data integrations.' },
        new List<String>{ 'ViewEventLogFiles', 'Medium', 'Read event log files, which contain other users\' activity.' }
    };

    public class PermissionDefinition {
        @AuraEnabled
        public String apiName;
        @AuraEnabled
        public String label;
        @AuraEnabled
        public String severity;
        @AuraEnabled
        public String description;
    }

    public class RiskRow {
        @AuraEnabled
        public String key;
        @AuraEnabled
        public String userId;
        @AuraEnabled
        public String fullName;
        @AuraEnabled
        public String username;
        @AuraEnabled
        public String profileName;
        @AuraEnabled
        public Boolean isAdmin;
        @AuraEnabled
        public String userType;
        // Users Salesforce creates and runs itself (Automated Process, Platform Integration User,
        // Analytics Cloud integration/security users, Chatter Expert). They never log in, so
        // "dormant" means nothing for them; the tab hides them by default.
        @AuraEnabled
        public Boolean isSystemUser;
        @AuraEnabled
        public Datetime lastLoginDate;
        @AuraEnabled
        public String permissionApiName;
        @AuraEnabled
        public String sourceType; // Profile | Permission Set | Permission Set Group
        @AuraEnabled
        public String sourceName;
        @AuraEnabled
        public String sourceId;
        @AuraEnabled
        public Datetime heldSince;
        @AuraEnabled
        public Datetime expirationDate;
    }

    public class RiskReport {
        @AuraEnabled
        public List<PermissionDefinition> permissions = new List<PermissionDefinition>();
        @AuraEnabled
        public List<RiskRow> rows = new List<RiskRow>();
        @AuraEnabled
        public Boolean isTruncated = false;
        @AuraEnabled
        public Datetime generatedAt = System.now();
    }

    @AuraEnabled
    public static RiskReport getRiskReport() {
        RiskReport report = new RiskReport();
        report.permissions = availablePermissions();
        if (report.permissions.isEmpty()) {
            return report;
        }

        List<String> permissionFields = new List<String>();
        for (PermissionDefinition permission : report.permissions) {
            permissionFields.add('Permissions' + permission.apiName);
        }

        Map<Id, PermissionSet> riskySets = new Map<Id, PermissionSet>(
            (List<PermissionSet>) Database.query(
                'SELECT Id, Label, Type, IsOwnedByProfile, ProfileId, Profile.Name, PermissionSetGroupId, PermissionSetGroup.MasterLabel, ' +
                    String.join(permissionFields, ', ') +
                    ' FROM PermissionSet WHERE ' +
                    String.join(permissionFields, ' = true OR ') +
                    ' = true',
                AccessLevel.USER_MODE
            )
        );
        if (riskySets.isEmpty()) {
            return report;
        }

        Set<Id> riskySetIds = riskySets.keySet();
        Integer rowLimit = maxAssignmentRows + 1;
        List<PermissionSetAssignment> assignments = Database.query(
            'SELECT Id, AssigneeId, PermissionSetId, ExpirationDate, SystemModstamp, Assignee.Name, Assignee.Username, ' +
                'Assignee.Profile.Name, Assignee.Profile.UserLicense.Name, Assignee.UserType, Assignee.LastLoginDate ' +
                'FROM PermissionSetAssignment ' +
                'WHERE PermissionSetId IN :riskySetIds AND Assignee.IsActive = true AND IsActive = true ' +
                'ORDER BY AssigneeId LIMIT :rowLimit',
            AccessLevel.USER_MODE
        );
        if (assignments.size() > maxAssignmentRows) {
            report.isTruncated = true;
            assignments.remove(assignments.size() - 1);
        }

        Set<Id> adminUserIds = permissionFields.contains('PermissionsModifyAllData')
            ? findAdminUserIds(assignments, riskySets)
            : new Set<Id>();
        for (PermissionSetAssignment assignment : assignments) {
            PermissionSet source = riskySets.get(assignment.PermissionSetId);
            for (PermissionDefinition permission : report.permissions) {
                if (source.get('Permissions' + permission.apiName) == true) {
                    report.rows.add(buildRow(assignment, source, permission, adminUserIds.contains(assignment.AssigneeId)));
                }
            }
        }
        return report;
    }

    // A user counts as an admin when their profile grants Modify All Data - the usual definition of
    // "System Administrator". Permission sets don't make someone an admin here: a permission set
    // granting Modify All Data to a non-admin is exactly what this tab should flag.
    private static Set<Id> findAdminUserIds(List<PermissionSetAssignment> assignments, Map<Id, PermissionSet> riskySets) {
        Set<Id> adminUserIds = new Set<Id>();
        for (PermissionSetAssignment assignment : assignments) {
            PermissionSet source = riskySets.get(assignment.PermissionSetId);
            if (source.IsOwnedByProfile && source.get('PermissionsModifyAllData') == true) {
                adminUserIds.add(assignment.AssigneeId);
            }
        }
        return adminUserIds;
    }

    private static RiskRow buildRow(PermissionSetAssignment assignment, PermissionSet source, PermissionDefinition permission, Boolean isAdmin) {
        RiskRow row = new RiskRow();
        row.key = assignment.Id + ':' + permission.apiName;
        row.userId = assignment.AssigneeId;
        row.fullName = assignment.Assignee.Name;
        row.username = assignment.Assignee.Username;
        row.profileName = assignment.Assignee.Profile?.Name;
        row.isAdmin = isAdmin;
        row.userType = assignment.Assignee.UserType;
        row.isSystemUser = isSystemUser(
            assignment.Assignee.UserType,
            assignment.Assignee.Username,
            assignment.Assignee.Profile?.UserLicense?.Name
        );
        row.lastLoginDate = assignment.Assignee.LastLoginDate;
        row.permissionApiName = permission.apiName;
        row.heldSince = assignment.SystemModstamp;
        row.expirationDate = assignment.ExpirationDate;
        if (source.IsOwnedByProfile) {
            row.sourceType = 'Profile';
            row.sourceName = source.Profile?.Name;
            row.sourceId = source.ProfileId;
        } else if (source.Type == 'Group') {
            row.sourceType = 'Permission Set Group';
            row.sourceName = source.PermissionSetGroup?.MasterLabel;
            row.sourceId = source.PermissionSetGroupId;
        } else {
            row.sourceType = 'Permission Set';
            row.sourceName = source.Label;
            row.sourceId = source.Id;
        }
        return row;
    }

    private static final Set<String> SYSTEM_USER_TYPES = new Set<String>{ 'AutomatedProcess', 'CloudIntegrationUser' };
    private static final String ANALYTICS_INTEGRATION_LICENSE = 'Analytics Cloud Integration User';

    @TestVisible
    private static Boolean isSystemUser(String userType, String username, String licenseName) {
        return SYSTEM_USER_TYPES.contains(userType) ||
            licenseName == ANALYTICS_INTEGRATION_LICENSE ||
            (userType == 'CsnOnly' && username != null && username.startsWith('chatty.'));
    }

    @TestVisible
    private static List<PermissionDefinition> availablePermissions() {
        Map<String, Schema.SObjectField> fields = Schema.SObjectType.PermissionSet.fields.getMap();
        List<PermissionDefinition> permissions = new List<PermissionDefinition>();
        for (List<String> entry : DANGEROUS_PERMISSIONS) {
            Schema.SObjectField field = fields.get('Permissions' + entry[0]);
            if (field == null) {
                continue;
            }
            PermissionDefinition permission = new PermissionDefinition();
            permission.apiName = entry[0];
            permission.label = field.getDescribe().getLabel();
            permission.severity = entry[1];
            permission.description = entry[2];
            permissions.add(permission);
        }
        return permissions;
    }
}
