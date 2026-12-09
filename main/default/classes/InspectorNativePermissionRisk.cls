/**
 * Data for the Permission Risk tab: which active users hold a dangerous system permission, where it
 * comes from (profile, permission set or permission set group), and since when. The tab rates each
 * row red/amber/green client-side (inspectorNativePermissionRiskUtils).
 *
 * Which permissions count as dangerous, and how dangerous, is configured in the
 * Salesforce_Inspector_Native_Risky_Permission__mdt custom metadata type. The permission fields are
 * checked against this org's PermissionSet describe first, since they vary by edition, licenses and
 * API version; configured ones that don't exist are returned in unknownPermissions. Read-only; queries run in user mode.
 *
 * "Held since" is the assignment's SystemModstamp (PermissionSetAssignment has no CreatedDate): when
 * the assignment was made or last changed, so a lower bound. For profile-granted permissions it's
 * when the user got the profile.
 */
public with sharing class InspectorNativePermissionRisk {
    // A cap on assignment rows so a very large org can't blow the heap; the tab says when it's hit.
    @TestVisible
    private static Integer maxAssignmentRows = 10000;

    // The permissions to report come from Salesforce_Inspector_Native_Risky_Permission__mdt (one
    // active record per permission, with its risk level). Tests set this to use their own records.
    @TestVisible
    private static List<Salesforce_Inspector_Native_Risky_Permission__mdt> configuredPermissions;

    private static final Map<String, Integer> RISK_RANK = new Map<String, Integer>{ 'Critical' => 0, 'High' => 1, 'Medium' => 2 };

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
        // Active configured permissions that this org's PermissionSet doesn't have (misspelt, or
        // not available in this edition), so the tab can say they were skipped.
        @AuraEnabled
        public List<String> unknownPermissions = new List<String>();
        @AuraEnabled
        public Boolean isTruncated = false;
        @AuraEnabled
        public Datetime generatedAt = System.now();
    }

    @AuraEnabled
    public static RiskReport getRiskReport() {
        RiskReport report = new RiskReport();
        report.permissions = availablePermissions(report.unknownPermissions);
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

    // A user counts as an admin when their profile grants Modify All Data. A permission set granting
    // Modify All Data doesn't make someone an admin here: that is what this tab should flag.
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
    private static List<PermissionDefinition> availablePermissions(List<String> unknownPermissions) {
        Map<String, Schema.SObjectField> fields = Schema.SObjectType.PermissionSet.fields.getMap();
        Map<String, PermissionDefinition> byApiName = new Map<String, PermissionDefinition>();
        for (Salesforce_Inspector_Native_Risky_Permission__mdt record : loadConfiguredPermissions()) {
            if (record.Is_Active__c != true || String.isBlank(record.Permission_Name__c)) {
                continue;
            }
            String apiName = record.Permission_Name__c.trim().removeStartIgnoreCase('Permissions');
            Schema.SObjectField field = fields.get('Permissions' + apiName);
            if (field == null || field.getDescribe().getType() != Schema.DisplayType.BOOLEAN) {
                unknownPermissions.add(record.Permission_Name__c.trim());
                continue;
            }
            // Field-map keys are case-insensitive; the describe gives the canonical spelling.
            apiName = field.getDescribe().getName().removeStart('Permissions');
            PermissionDefinition permission = new PermissionDefinition();
            permission.apiName = apiName;
            permission.label = field.getDescribe().getLabel();
            permission.severity = RISK_RANK.containsKey(record.Risk_Level__c) ? record.Risk_Level__c : 'Medium';
            permission.description = record.Description__c;
            byApiName.put(apiName, permission);
        }
        return sortByRisk(byApiName.values());
    }

    private static List<Salesforce_Inspector_Native_Risky_Permission__mdt> loadConfiguredPermissions() {
        return configuredPermissions != null ? configuredPermissions : Salesforce_Inspector_Native_Risky_Permission__mdt.getAll().values();
    }

    private static List<PermissionDefinition> sortByRisk(List<PermissionDefinition> permissions) {
        Map<String, PermissionDefinition> byKey = new Map<String, PermissionDefinition>();
        for (PermissionDefinition permission : permissions) {
            byKey.put(RISK_RANK.get(permission.severity) + '|' + permission.label.toLowerCase() + '|' + permission.apiName, permission);
        }
        List<String> keys = new List<String>(byKey.keySet());
        keys.sort();
        List<PermissionDefinition> sorted = new List<PermissionDefinition>();
        for (String key : keys) {
            sorted.add(byKey.get(key));
        }
        return sorted;
    }
}
