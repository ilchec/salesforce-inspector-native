/**
 * Reads what two users are assigned - permission sets, permission set groups, public groups and
 * queues - for the User Comparison tab. Read-only. Basic user fields (Username, Profile, Role,
 * Manager) are read by the LWC through GraphQL, not here.
 *
 * A PermissionSetAssignment for a permission set group can also carry a PermissionSetId (the
 * group's internal aggregate permission set). PermissionSetGroupId is checked first, so such a row
 * is always counted as a group.
 *
 * Every user also has an assignment to their profile's own permission set (IsOwnedByProfile =
 * true). The profile is shown separately, so those rows are left out.
 *
 * Every directly assigned permission set is listed regardless of Type, including Standard ones.
 */
public with sharing class InspectorNativeUserComparison {
    public class UserAssignments {
        @AuraEnabled
        public String userId;
        @AuraEnabled
        public List<String> permissionSetLabels;
        @AuraEnabled
        public List<String> permissionSetGroupLabels;
        @AuraEnabled
        public List<String> publicGroupNames;
        @AuraEnabled
        public List<String> queueNames;
    }

    // Returned in (firstUserId, secondUserId) order.
    @AuraEnabled(cacheable=true)
    public static List<UserAssignments> getUserAssignments(String firstUserId, String secondUserId) {
        Set<Id> userIds = new Set<Id>();
        if (String.isNotBlank(firstUserId)) {
            userIds.add(firstUserId);
        }
        if (String.isNotBlank(secondUserId)) {
            userIds.add(secondUserId);
        }

        Map<Id, UserAssignments> assignmentsByUserId = new Map<Id, UserAssignments>();
        for (Id userId : userIds) {
            UserAssignments assignments = new UserAssignments();
            assignments.userId = userId;
            assignments.permissionSetLabels = new List<String>();
            assignments.permissionSetGroupLabels = new List<String>();
            assignments.publicGroupNames = new List<String>();
            assignments.queueNames = new List<String>();
            assignmentsByUserId.put(userId, assignments);
        }

        if (!userIds.isEmpty()) {
            for (PermissionSetAssignment assignment : [
                SELECT AssigneeId, PermissionSetGroupId, PermissionSetGroup.MasterLabel, PermissionSet.Label
                FROM PermissionSetAssignment
                WHERE AssigneeId IN :userIds AND PermissionSet.IsOwnedByProfile = false
            ]) {
                UserAssignments assignments = assignmentsByUserId.get(assignment.AssigneeId);
                if (assignment.PermissionSetGroupId != null) {
                    assignments.permissionSetGroupLabels.add(assignment.PermissionSetGroup.MasterLabel);
                } else {
                    assignments.permissionSetLabels.add(assignment.PermissionSet.Label);
                }
            }

            for (GroupMember member : [
                SELECT UserOrGroupId, Group.Name, Group.Type
                FROM GroupMember
                WHERE UserOrGroupId IN :userIds AND Group.Type IN ('Regular', 'Queue')
            ]) {
                UserAssignments assignments = assignmentsByUserId.get(member.UserOrGroupId);
                if (member.Group.Type == 'Queue') {
                    assignments.queueNames.add(member.Group.Name);
                } else {
                    assignments.publicGroupNames.add(member.Group.Name);
                }
            }
        }

        List<UserAssignments> results = new List<UserAssignments>();
        for (String userId : new List<String>{ firstUserId, secondUserId }) {
            UserAssignments assignments = String.isNotBlank(userId) ? assignmentsByUserId.get(userId) : null;
            results.add(assignments != null ? assignments : buildEmptyAssignments());
        }
        return results;
    }

    private static UserAssignments buildEmptyAssignments() {
        UserAssignments assignments = new UserAssignments();
        assignments.permissionSetLabels = new List<String>();
        assignments.permissionSetGroupLabels = new List<String>();
        assignments.publicGroupNames = new List<String>();
        assignments.queueNames = new List<String>();
        return assignments;
    }
}
