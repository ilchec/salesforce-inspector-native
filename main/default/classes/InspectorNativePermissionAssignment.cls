/**
 * Bulk-assigns permission sets, permission set groups and public groups to users, for the
 * Permissions and Groups tab, with PermissionSetAssignment (PermissionSetId or
 * PermissionSetGroupId) and GroupMember DML.
 *
 * Only permission set and group assignments can expire; GroupMember has no expiration field.
 *
 * Assigning something a user already has updates that assignment's ExpirationDate. An existing
 * public group membership is reported as already in place.
 */
public with sharing class InspectorNativePermissionAssignment {
    public class AssignableItem {
        @AuraEnabled
        public String id;
        @AuraEnabled
        public String label;
        @AuraEnabled
        public String type; // 'PermissionSet' | 'PermissionSetGroup' | 'PublicGroup'
    }

    // Excludes profile-owned permission sets. Group Type = 'Regular' means public groups only, not
    // queues, roles or other internal group types.
    @AuraEnabled(cacheable=true)
    public static List<AssignableItem> getAssignableItems() {
        List<AssignableItem> items = new List<AssignableItem>();
        for (PermissionSet permissionSet : [SELECT Id, Label FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Label]) {
            items.add(buildAssignableItem(permissionSet.Id, permissionSet.Label, 'PermissionSet'));
        }
        for (PermissionSetGroup permissionSetGroup : [SELECT Id, MasterLabel FROM PermissionSetGroup ORDER BY MasterLabel]) {
            items.add(buildAssignableItem(permissionSetGroup.Id, permissionSetGroup.MasterLabel, 'PermissionSetGroup'));
        }
        for (Group publicGroup : [SELECT Id, Name FROM Group WHERE Type = 'Regular' ORDER BY Name]) {
            items.add(buildAssignableItem(publicGroup.Id, publicGroup.Name, 'PublicGroup'));
        }
        return items;
    }

    private static AssignableItem buildAssignableItem(Id id, String label, String type) {
        AssignableItem item = new AssignableItem();
        item.id = id;
        item.label = label;
        item.type = type;
        return item;
    }

    public class UserOption {
        @AuraEnabled
        public String id;
        @AuraEnabled
        public String name;
        @AuraEnabled
        public String username;
        @AuraEnabled
        public String email;
    }

    // Needs 2+ characters, so an empty search box doesn't scan every active user.
    @AuraEnabled
    public static List<UserOption> searchUsers(String searchTerm) {
        List<UserOption> options = new List<UserOption>();
        if (String.isBlank(searchTerm) || searchTerm.trim().length() < 2) {
            return options;
        }
        String likeTerm = '%' + searchTerm.trim() + '%';
        for (User user : [
            SELECT Id, Name, Username, Email
            FROM User
            WHERE IsActive = true AND (Name LIKE :likeTerm OR Username LIKE :likeTerm OR Email LIKE :likeTerm)
            ORDER BY Name
            LIMIT 50
        ]) {
            UserOption option = new UserOption();
            option.id = user.Id;
            option.name = user.Name;
            option.username = user.Username;
            option.email = user.Email;
            options.add(option);
        }
        return options;
    }

    public class AssignmentResult {
        @AuraEnabled
        public String userLabel;
        @AuraEnabled
        public String targetLabel;
        @AuraEnabled
        public String targetType;
        @AuraEnabled
        public Boolean success;
        @AuraEnabled
        public String message;
    }

    // A user/target pair waiting for DML. Database.SaveResult rows come back in order, so this
    // matches each result back to its user and target.
    private class PendingAssignment {
        Id userId;
        Id targetId;
        String targetType;
        SObject record;
    }

    @AuraEnabled
    public static List<AssignmentResult> assignPermissions(
        List<String> permissionSetIds,
        List<String> permissionSetGroupIds,
        List<String> publicGroupIds,
        List<String> userIds,
        Date expirationDate
    ) {
        List<AssignmentResult> results = new List<AssignmentResult>();
        if (userIds == null || userIds.isEmpty()) {
            return results;
        }

        Set<Id> permissionSetIdSet = toIdSet(permissionSetIds);
        Set<Id> permissionSetGroupIdSet = toIdSet(permissionSetGroupIds);
        Set<Id> publicGroupIdSet = toIdSet(publicGroupIds);
        if (!permissionSetIdSet.isEmpty() || !permissionSetGroupIdSet.isEmpty()) {
            InspectorNativeAccess.require('AssignPermissionSets', 'Assigning permission sets');
        }

        Map<Id, String> labelByTargetId = new Map<Id, String>();
        if (!permissionSetIdSet.isEmpty()) {
            for (PermissionSet permissionSet : [SELECT Id, Label FROM PermissionSet WHERE Id IN :permissionSetIdSet]) {
                labelByTargetId.put(permissionSet.Id, permissionSet.Label);
            }
        }
        if (!permissionSetGroupIdSet.isEmpty()) {
            for (PermissionSetGroup permissionSetGroup : [SELECT Id, MasterLabel FROM PermissionSetGroup WHERE Id IN :permissionSetGroupIdSet]) {
                labelByTargetId.put(permissionSetGroup.Id, permissionSetGroup.MasterLabel);
            }
        }
        if (!publicGroupIdSet.isEmpty()) {
            for (Group publicGroup : [SELECT Id, Name FROM Group WHERE Id IN :publicGroupIdSet]) {
                labelByTargetId.put(publicGroup.Id, publicGroup.Name);
            }
        }
        Map<Id, String> labelByUserId = new Map<Id, String>();
        for (User user : [SELECT Id, Name FROM User WHERE Id IN :userIds]) {
            labelByUserId.put(user.Id, user.Name);
        }

        results.addAll(
            assignPermissionSetsAndGroups(permissionSetIdSet, permissionSetGroupIdSet, userIds, expirationDate, labelByTargetId, labelByUserId)
        );
        results.addAll(assignPublicGroups(publicGroupIdSet, userIds, labelByTargetId, labelByUserId));
        return results;
    }

    private static List<AssignmentResult> assignPermissionSetsAndGroups(
        Set<Id> permissionSetIds,
        Set<Id> permissionSetGroupIds,
        List<String> userIds,
        Date expirationDate,
        Map<Id, String> labelByTargetId,
        Map<Id, String> labelByUserId
    ) {
        List<AssignmentResult> results = new List<AssignmentResult>();
        if (permissionSetIds.isEmpty() && permissionSetGroupIds.isEmpty()) {
            return results;
        }

        Map<String, PermissionSetAssignment> existingByKey = new Map<String, PermissionSetAssignment>();
        for (PermissionSetAssignment assignment : [
            SELECT Id, AssigneeId, PermissionSetId, PermissionSetGroupId, ExpirationDate
            FROM PermissionSetAssignment
            WHERE AssigneeId IN :userIds AND (PermissionSetId IN :permissionSetIds OR PermissionSetGroupId IN :permissionSetGroupIds)
        ]) {
            Id targetId = assignment.PermissionSetGroupId != null ? assignment.PermissionSetGroupId : assignment.PermissionSetId;
            existingByKey.put(assignmentKey(assignment.AssigneeId, targetId), assignment);
        }

        List<PendingAssignment> toInsert = new List<PendingAssignment>();
        List<PendingAssignment> toUpdate = new List<PendingAssignment>();
        for (String userIdStr : userIds) {
            Id userId = Id.valueOf(userIdStr);
            for (Id targetId : permissionSetIds) {
                bucketPermissionAssignment(
                    userId,
                    targetId,
                    'PermissionSet',
                    expirationDate,
                    existingByKey,
                    toInsert,
                    toUpdate,
                    results,
                    labelByTargetId,
                    labelByUserId
                );
            }
            for (Id targetId : permissionSetGroupIds) {
                bucketPermissionAssignment(
                    userId,
                    targetId,
                    'PermissionSetGroup',
                    expirationDate,
                    existingByKey,
                    toInsert,
                    toUpdate,
                    results,
                    labelByTargetId,
                    labelByUserId
                );
            }
        }

        if (!toInsert.isEmpty()) {
            List<Database.SaveResult> saveResults = Database.insert(recordsOf(toInsert), false);
            for (Integer i = 0; i < toInsert.size(); i++) {
                results.add(buildResult(toInsert[i], 'Assigned', saveResults[i], labelByTargetId, labelByUserId));
            }
        }
        if (!toUpdate.isEmpty()) {
            List<Database.SaveResult> saveResults = Database.update(recordsOf(toUpdate), false);
            for (Integer i = 0; i < toUpdate.size(); i++) {
                results.add(buildResult(toUpdate[i], 'Expiration date updated', saveResults[i], labelByTargetId, labelByUserId));
            }
        }
        return results;
    }

    private static void bucketPermissionAssignment(
        Id userId,
        Id targetId,
        String targetType,
        Date expirationDate,
        Map<String, PermissionSetAssignment> existingByKey,
        List<PendingAssignment> toInsert,
        List<PendingAssignment> toUpdate,
        List<AssignmentResult> unchangedResults,
        Map<Id, String> labelByTargetId,
        Map<Id, String> labelByUserId
    ) {
        PermissionSetAssignment existing = existingByKey.get(assignmentKey(userId, targetId));
        if (existing == null) {
            PermissionSetAssignment record = targetType == 'PermissionSet'
                ? new PermissionSetAssignment(AssigneeId = userId, PermissionSetId = targetId, ExpirationDate = expirationDate)
                : new PermissionSetAssignment(AssigneeId = userId, PermissionSetGroupId = targetId, ExpirationDate = expirationDate);
            toInsert.add(pendingAssignment(userId, targetId, targetType, record));
        } else if (existing.ExpirationDate != expirationDate) {
            toUpdate.add(pendingAssignment(userId, targetId, targetType, new PermissionSetAssignment(Id = existing.Id, ExpirationDate = expirationDate)));
        } else {
            unchangedResults.add(buildStaticResult(userId, targetId, targetType, true, 'Already assigned', labelByTargetId, labelByUserId));
        }
    }

    private static List<AssignmentResult> assignPublicGroups(
        Set<Id> publicGroupIds, List<String> userIds, Map<Id, String> labelByTargetId, Map<Id, String> labelByUserId
    ) {
        List<AssignmentResult> results = new List<AssignmentResult>();
        if (publicGroupIds.isEmpty()) {
            return results;
        }

        Set<String> existingKeys = new Set<String>();
        for (GroupMember member : [SELECT GroupId, UserOrGroupId FROM GroupMember WHERE GroupId IN :publicGroupIds AND UserOrGroupId IN :userIds]) {
            existingKeys.add(assignmentKey(member.UserOrGroupId, member.GroupId));
        }

        List<PendingAssignment> toInsert = new List<PendingAssignment>();
        for (String userIdStr : userIds) {
            Id userId = Id.valueOf(userIdStr);
            for (Id groupId : publicGroupIds) {
                if (existingKeys.contains(assignmentKey(userId, groupId))) {
                    results.add(buildStaticResult(userId, groupId, 'PublicGroup', true, 'Already a member', labelByTargetId, labelByUserId));
                    continue;
                }
                toInsert.add(pendingAssignment(userId, groupId, 'PublicGroup', new GroupMember(GroupId = groupId, UserOrGroupId = userId)));
            }
        }

        if (!toInsert.isEmpty()) {
            List<Database.SaveResult> saveResults = Database.insert(recordsOf(toInsert), false);
            for (Integer i = 0; i < toInsert.size(); i++) {
                results.add(buildResult(toInsert[i], 'Added to group', saveResults[i], labelByTargetId, labelByUserId));
            }
        }
        return results;
    }

    private static PendingAssignment pendingAssignment(Id userId, Id targetId, String targetType, SObject record) {
        PendingAssignment pending = new PendingAssignment();
        pending.userId = userId;
        pending.targetId = targetId;
        pending.targetType = targetType;
        pending.record = record;
        return pending;
    }

    private static List<SObject> recordsOf(List<PendingAssignment> pendingAssignments) {
        List<SObject> records = new List<SObject>();
        for (PendingAssignment pending : pendingAssignments) {
            records.add(pending.record);
        }
        return records;
    }

    private static AssignmentResult buildResult(
        PendingAssignment pending, String successMessage, Database.SaveResult saveResult, Map<Id, String> labelByTargetId, Map<Id, String> labelByUserId
    ) {
        String message = saveResult.isSuccess()
            ? successMessage
            : (saveResult.getErrors().isEmpty() ? 'Unknown error' : saveResult.getErrors()[0].getMessage());
        return buildStaticResult(pending.userId, pending.targetId, pending.targetType, saveResult.isSuccess(), message, labelByTargetId, labelByUserId);
    }

    private static AssignmentResult buildStaticResult(
        Id userId, Id targetId, String targetType, Boolean success, String message, Map<Id, String> labelByTargetId, Map<Id, String> labelByUserId
    ) {
        AssignmentResult result = new AssignmentResult();
        result.userLabel = labelByUserId.get(userId);
        result.targetLabel = labelByTargetId.get(targetId);
        result.targetType = targetType;
        result.success = success;
        result.message = message;
        return result;
    }

    private static String assignmentKey(Id userId, Id targetId) {
        return String.valueOf(userId) + '|' + String.valueOf(targetId);
    }

    // The loop variable isn't named "id": identifiers are case-insensitive, so "id" would shadow the
    // Id type and break Id.valueOf().
    private static Set<Id> toIdSet(List<String> ids) {
        Set<Id> idSet = new Set<Id>();
        if (ids != null) {
            for (String rawId : ids) {
                if (String.isNotBlank(rawId)) {
                    idSet.add(Id.valueOf(rawId));
                }
            }
        }
        return idSet;
    }
}
