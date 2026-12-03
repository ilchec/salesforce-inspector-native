/**
 * Backs the Record Access Inspector tab: whether user X can read, edit, delete or transfer record
 * Y, from UserRecordAccess. Its query rules: the WHERE clause filters on one UserId and one RecordId
 * (or a list of them), only RecordId, the Has*Access fields and MaxAccessLevel can be selected, and
 * RecordId must be in the SELECT list.
 *
 * UserRecordAccess only reports on records the running user can see, so the result is only
 * meaningful for records visible to whoever is using the tool.
 */
public with sharing class InspectorNativeRecordAccess {
    public class AccessResult {
        @AuraEnabled
        public String objectLabel;
        @AuraEnabled
        public String maxAccessLevel;
        @AuraEnabled
        public Boolean hasReadAccess;
        @AuraEnabled
        public Boolean hasEditAccess;
        @AuraEnabled
        public Boolean hasDeleteAccess;
        @AuraEnabled
        public Boolean hasTransferAccess;
    }

    @AuraEnabled
    public static AccessResult getRecordAccess(String recordId, String userId) {
        Id parsedRecordId;
        try {
            parsedRecordId = Id.valueOf(recordId);
        } catch (Exception e) {
            throw new AuraHandledException('"' + recordId + '" is not a valid record Id.');
        }

        AccessResult result = new AccessResult();
        result.objectLabel = parsedRecordId.getSObjectType().getDescribe().getLabel();

        List<UserRecordAccess> rows = [
            SELECT RecordId, MaxAccessLevel, HasReadAccess, HasEditAccess, HasDeleteAccess, HasTransferAccess
            FROM UserRecordAccess
            WHERE UserId = :userId AND RecordId = :parsedRecordId
        ];

        if (rows.isEmpty()) {
            // No row from UserRecordAccess means no access.
            result.maxAccessLevel = 'None';
            result.hasReadAccess = false;
            result.hasEditAccess = false;
            result.hasDeleteAccess = false;
            result.hasTransferAccess = false;
        } else {
            UserRecordAccess row = rows[0];
            result.maxAccessLevel = row.MaxAccessLevel;
            result.hasReadAccess = row.HasReadAccess;
            result.hasEditAccess = row.HasEditAccess;
            result.hasDeleteAccess = row.HasDeleteAccess;
            result.hasTransferAccess = row.HasTransferAccess;
        }
        return result;
    }
}
