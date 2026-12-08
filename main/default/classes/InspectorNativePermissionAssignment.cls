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

        Map<Id, String> labelByTargetId = loadTargetLabels(permissionSetIdSet, permissionSetGroupIdSet, publicGroupIdSet);
        Map<Id, String> labelByUserId = loadUserLabels(userIds);

        results.addAll(
            assignPermissionSetsAndGroups(permissionSetIdSet, permissionSetGroupIdSet, userIds, expirationDate, labelByTargetId, labelByUserId)
        );
        results.addAll(assignPublicGroups(publicGroupIdSet, userIds, labelByTargetId, labelByUserId));
        return results;
    }

    /**
     * One row per user and item of a preview: what assignPermissions would do with it.
     * action is 'assign', 'updateExpiration' or 'unchanged' for permission sets and groups, and
     * 'addToGroup' or 'alreadyMember' for public groups.
     */
    public class AssignmentPreview {
        @AuraEnabled
        public String userLabel;
        @AuraEnabled
        public String targetLabel;
        @AuraEnabled
        public String targetType;
        @AuraEnabled
        public String action;
        @AuraEnabled
        public Date currentExpirationDate;
        @AuraEnabled
        public Date newExpirationDate;
    }

    /**
     * The dry run of assignPermissions: reads the existing assignments and memberships and says,
     * per user and item, what assigning would do. Writes nothing.
     * @param permissionSetIds Permission sets to assign
     * @param permissionSetGroupIds Permission set groups to assign
     * @param publicGroupIds Public groups to add the users to
     * @param userIds Users to assign to
     * @param expirationDate Expiration date for permission set and group assignments, or null
     * @return One preview per user and item, users in the given order
     */
    @AuraEnabled
    public static List<AssignmentPreview> previewAssignments(
        List<String> permissionSetIds,
        List<String> permissionSetGroupIds,
        List<String> publicGroupIds,
        List<String> userIds,
        Date expirationDate
    ) {
        List<AssignmentPreview> previews = new List<AssignmentPreview>();
        if (userIds == null || userIds.isEmpty()) {
            return previews;
        }
        Set<Id> permissionSetIdSet = toIdSet(permissionSetIds);
        Set<Id> permissionSetGroupIdSet = toIdSet(permissionSetGroupIds);
        Set<Id> publicGroupIdSet = toIdSet(publicGroupIds);
        Map<Id, String> labelByTargetId = loadTargetLabels(permissionSetIdSet, permissionSetGroupIdSet, publicGroupIdSet);
        Map<Id, String> labelByUserId = loadUserLabels(userIds);

        Map<String, PermissionSetAssignment> existingByKey = new Map<String, PermissionSetAssignment>();
        if (!permissionSetIdSet.isEmpty() || !permissionSetGroupIdSet.isEmpty()) {
            for (PermissionSetAssignment assignment : [
                SELECT AssigneeId, PermissionSetId, PermissionSetGroupId, ExpirationDate
                FROM PermissionSetAssignment
                WHERE AssigneeId IN :userIds AND (PermissionSetId IN :permissionSetIdSet OR PermissionSetGroupId IN :permissionSetGroupIdSet)
            ]) {
                Id targetId = assignment.PermissionSetGroupId != null ? assignment.PermissionSetGroupId : assignment.PermissionSetId;
                existingByKey.put(assignmentKey(assignment.AssigneeId, targetId), assignment);
            }
        }
        Set<String> existingMemberKeys = new Set<String>();
        if (!publicGroupIdSet.isEmpty()) {
            for (GroupMember member : [SELECT GroupId, UserOrGroupId FROM GroupMember WHERE GroupId IN :publicGroupIdSet AND UserOrGroupId IN :userIds]) {
                existingMemberKeys.add(assignmentKey(member.UserOrGroupId, member.GroupId));
            }
        }

        for (String userIdStr : userIds) {
            Id userId = Id.valueOf(userIdStr);
            for (Id targetId : permissionSetIdSet) {
                previews.add(previewPermissionAssignment(userId, targetId, 'PermissionSet', expirationDate, existingByKey, labelByTargetId, labelByUserId));
            }
            for (Id targetId : permissionSetGroupIdSet) {
                previews.add(previewPermissionAssignment(userId, targetId, 'PermissionSetGroup', expirationDate, existingByKey, labelByTargetId, labelByUserId));
            }
            for (Id groupId : publicGroupIdSet) {
                AssignmentPreview preview = basePreview(userId, groupId, 'PublicGroup', labelByTargetId, labelByUserId);
                preview.action = existingMemberKeys.contains(assignmentKey(userId, groupId)) ? 'alreadyMember' : 'addToGroup';
                previews.add(preview);
            }
        }
        return previews;
    }

    // Mirrors bucketPermissionAssignment: new, expiration date changed, or already in place.
    private static AssignmentPreview previewPermissionAssignment(
        Id userId,
        Id targetId,
        String targetType,
        Date expirationDate,
        Map<String, PermissionSetAssignment> existingByKey,
        Map<Id, String> labelByTargetId,
        Map<Id, String> labelByUserId
    ) {
        AssignmentPreview preview = basePreview(userId, targetId, targetType, labelByTargetId, labelByUserId);
        PermissionSetAssignment existing = existingByKey.get(assignmentKey(userId, targetId));
        preview.newExpirationDate = expirationDate;
        if (existing == null) {
            preview.action = 'assign';
        } else {
            // ExpirationDate is a Datetime at midnight GMT; the UI works in dates.
            preview.currentExpirationDate = existing.ExpirationDate?.dateGmt();
            preview.action = existing.ExpirationDate != expirationDate ? 'updateExpiration' : 'unchanged';
        }
        return preview;
    }

    private static AssignmentPreview basePreview(Id userId, Id targetId, String targetType, Map<Id, String> labelByTargetId, Map<Id, String> labelByUserId) {
        AssignmentPreview preview = new AssignmentPreview();
        preview.userLabel = labelByUserId.get(userId);
        preview.targetLabel = labelByTargetId.get(targetId);
        preview.targetType = targetType;
        return preview;
    }

    private static Map<Id, String> loadTargetLabels(Set<Id> permissionSetIds, Set<Id> permissionSetGroupIds, Set<Id> publicGroupIds) {
        Map<Id, String> labelByTargetId = new Map<Id, String>();
        if (!permissionSetIds.isEmpty()) {
            for (PermissionSet permissionSet : [SELECT Id, Label FROM PermissionSet WHERE Id IN :permissionSetIds]) {
                labelByTargetId.put(permissionSet.Id, permissionSet.Label);
            }
        }
        if (!permissionSetGroupIds.isEmpty()) {
            for (PermissionSetGroup permissionSetGroup : [SELECT Id, MasterLabel FROM PermissionSetGroup WHERE Id IN :permissionSetGroupIds]) {
                labelByTargetId.put(permissionSetGroup.Id, permissionSetGroup.MasterLabel);
            }
        }
        if (!publicGroupIds.isEmpty()) {
            for (Group publicGroup : [SELECT Id, Name FROM Group WHERE Id IN :publicGroupIds]) {
                labelByTargetId.put(publicGroup.Id, publicGroup.Name);
            }
        }
        return labelByTargetId;
    }

    private static Map<Id, String> loadUserLabels(List<String> userIds) {
        Map<Id, String> labelByUserId = new Map<Id, String>();
        for (User user : [SELECT Id, Name FROM User WHERE Id IN :userIds]) {
            labelByUserId.put(user.Id, user.Name);
        }
        return labelByUserId;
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
