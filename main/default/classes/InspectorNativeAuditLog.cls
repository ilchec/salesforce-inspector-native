/**
 * Audit Logs tab, and the change log every writing tool records into.
 *
 * - recordChange: called by a tool after a save (records, fields, permissions...). Stores one
 *   Salesforce_Inspector_Native_Audit_Log__c row owned by the running user. The insert runs in system
 *   mode, so users need only Read on the object and can't edit or delete their entries.
 * - getChanges: the change log, in user mode, so users see their own entries and holders of View All
 *   (the Admin permission set) see everyone's.
 * - getSetupAuditTrail: Salesforce's Setup Audit Trail (last 180 days), in user mode, which needs
 *   View Setup and Configuration.
 */
public with sharing class InspectorNativeAuditLog {
    private static final Integer MAX_ROWS = 2000;
    private static final Integer DETAILS_LIMIT = Salesforce_Inspector_Native_Audit_Log__c.Details__c.getDescribe().getLength();

    public class ChangeItem {
        @AuraEnabled
        public String name;
        @AuraEnabled
        public String recordId;
        @AuraEnabled
        public String operation;
        @AuraEnabled
        public Boolean success;
        @AuraEnabled
        public String message;
    }

    public class ChangeEntry {
        @AuraEnabled
        public String tool;
        @AuraEnabled
        public String action;
        @AuraEnabled
        public String target;
        @AuraEnabled
        public String summary;
        @AuraEnabled
        public List<ChangeItem> items = new List<ChangeItem>();
    }

    public class ChangeRow {
        @AuraEnabled
        public Id id;
        @AuraEnabled
        public String name;
        @AuraEnabled
        public Datetime createdDate;
        @AuraEnabled
        public Id userId;
        @AuraEnabled
        public String userName;
        @AuraEnabled
        public String tool;
        @AuraEnabled
        public String action;
        @AuraEnabled
        public String target;
        @AuraEnabled
        public String status;
        @AuraEnabled
        public Integer succeeded;
        @AuraEnabled
        public Integer failed;
        @AuraEnabled
        public String summary;
        @AuraEnabled
        public String details;
        @AuraEnabled
        public Boolean detailsTruncated;
    }

    public class TrailRow {
        @AuraEnabled
        public Id id;
        @AuraEnabled
        public Datetime createdDate;
        @AuraEnabled
        public Id userId;
        @AuraEnabled
        public String userName;
        @AuraEnabled
        public String delegateUser;
        @AuraEnabled
        public String section;
        @AuraEnabled
        public String action;
        @AuraEnabled
        public String display;
        @AuraEnabled
        public String namespace;
    }

    public class LogPage {
        @AuraEnabled
        public List<Object> rows = new List<Object>();
        @AuraEnabled
        public Boolean isTruncated = false;
    }

    /**
     * Stores one change log entry for the running user.
     * @param entryJson A serialized ChangeEntry: tool, action, target, summary and items.
     * @return The Id of the new log record.
     * @throws AuraHandledException when the JSON is invalid or has no tool or action.
     */
    @AuraEnabled
    public static Id recordChange(String entryJson) {
        ChangeEntry entry;
        try {
            entry = (ChangeEntry) JSON.deserialize(entryJson, ChangeEntry.class);
        } catch (JSONException e) {
            throw new AuraHandledException('The change log entry is not valid JSON.');
        }
        if (entry == null || String.isBlank(entry.tool) || String.isBlank(entry.action)) {
            throw new AuraHandledException('A change log entry needs a tool and an action.');
        }
        Salesforce_Inspector_Native_Audit_Log__c log = buildLog(entry);
        insert as system log;
        return log.Id;
    }

    @TestVisible
    private static Salesforce_Inspector_Native_Audit_Log__c buildLog(ChangeEntry entry) {
        List<ChangeItem> items = entry.items == null ? new List<ChangeItem>() : entry.items;
        Integer succeeded = 0;
        for (ChangeItem item : items) {
            if (item.success == true) {
                succeeded++;
            }
        }
        Integer failed = items.size() - succeeded;

        Salesforce_Inspector_Native_Audit_Log__c log = new Salesforce_Inspector_Native_Audit_Log__c(
            Tool__c = entry.tool.abbreviate(80),
            Action__c = entry.action.abbreviate(80),
            Target__c = entry.target?.abbreviate(255),
            Summary__c = entry.summary?.abbreviate(255),
            Succeeded_Count__c = succeeded,
            Failed_Count__c = failed,
            Status__c = failed == 0 ? 'Succeeded' : (succeeded == 0 ? 'Failed' : 'Partly failed')
        );

        // Keep as many whole items as fit, so Details always stays valid JSON.
        String details = JSON.serialize(items);
        if (details.length() > DETAILS_LIMIT) {
            List<ChangeItem> kept = new List<ChangeItem>(items);
            while (!kept.isEmpty() && details.length() > DETAILS_LIMIT) {
                Integer drop = Math.max(1, kept.size() / 10);
                for (Integer i = 0; i < drop && !kept.isEmpty(); i++) {
                    kept.remove(kept.size() - 1);
                }
                details = JSON.serialize(kept);
            }
            log.Details_Truncated__c = true;
        }
        log.Details__c = details;
        return log;
    }

    /**
     * Change log entries the running user can see, newest first, at most 2,000.
     * @param fromDate First day (default 30 days ago).
     * @param toDate Last day, inclusive (default today).
     * @param tool Only this tool, when set.
     * @param userId Only this user's changes, when set.
     * @return The rows, and whether there were more.
     */
    @AuraEnabled
    public static LogPage getChanges(Date fromDate, Date toDate, String tool, Id userId) {
        Datetime fromTime = startOf(fromDate, Date.today().addDays(-30));
        Datetime toTime = startOf(toDate, Date.today()).addDays(1);
        Integer rowLimit = MAX_ROWS + 1;
        String soql =
            'SELECT Id, Name, CreatedDate, CreatedById, CreatedBy.Name, Tool__c, Action__c, Target__c, Status__c, ' +
            'Succeeded_Count__c, Failed_Count__c, Summary__c, Details__c, Details_Truncated__c ' +
            'FROM Salesforce_Inspector_Native_Audit_Log__c WHERE CreatedDate >= :fromTime AND CreatedDate < :toTime';
        Map<String, Object> binds = new Map<String, Object>{ 'fromTime' => fromTime, 'toTime' => toTime, 'rowLimit' => rowLimit };
        if (String.isNotBlank(tool)) {
            soql += ' AND Tool__c = :tool';
            binds.put('tool', tool);
        }
        if (userId != null) {
            soql += ' AND CreatedById = :userId';
            binds.put('userId', userId);
        }
        soql += ' ORDER BY CreatedDate DESC, Name DESC LIMIT :rowLimit';

        LogPage page = new LogPage();
        for (Salesforce_Inspector_Native_Audit_Log__c log : (List<Salesforce_Inspector_Native_Audit_Log__c>) Database.queryWithBinds(
            soql,
            binds,
            AccessLevel.USER_MODE
        )) {
            ChangeRow row = new ChangeRow();
            row.id = log.Id;
            row.name = log.Name;
            row.createdDate = log.CreatedDate;
            row.userId = log.CreatedById;
            row.userName = log.CreatedBy?.Name;
            row.tool = log.Tool__c;
            row.action = log.Action__c;
            row.target = log.Target__c;
            row.status = log.Status__c;
            row.succeeded = log.Succeeded_Count__c == null ? 0 : log.Succeeded_Count__c.intValue();
            row.failed = log.Failed_Count__c == null ? 0 : log.Failed_Count__c.intValue();
            row.summary = log.Summary__c;
            row.details = log.Details__c;
            row.detailsTruncated = log.Details_Truncated__c;
            page.rows.add(row);
        }
        trim(page);
        return page;
    }

    /**
     * Setup Audit Trail entries, newest first, at most 2,000.
     * @param fromDate First day (default 7 days ago). Salesforce keeps 180 days.
     * @param toDate Last day, inclusive (default today).
     * @param section Only this Setup section, when set.
     * @param userId Only this user's changes, when set.
     * @return The rows, and whether there were more.
     * @throws AuraHandledException when the user can't read the trail.
     */
    @AuraEnabled
    public static LogPage getSetupAuditTrail(Date fromDate, Date toDate, String section, Id userId) {
        Datetime fromTime = startOf(fromDate, Date.today().addDays(-7));
        Datetime toTime = startOf(toDate, Date.today()).addDays(1);
        Integer rowLimit = MAX_ROWS + 1;
        String soql =
            'SELECT Id, CreatedDate, CreatedById, CreatedBy.Name, DelegateUser, Section, Action, Display, ResponsibleNamespacePrefix ' +
            'FROM SetupAuditTrail WHERE CreatedDate >= :fromTime AND CreatedDate < :toTime';
        Map<String, Object> binds = new Map<String, Object>{ 'fromTime' => fromTime, 'toTime' => toTime, 'rowLimit' => rowLimit };
        if (String.isNotBlank(section)) {
            soql += ' AND Section = :section';
            binds.put('section', section);
        }
        if (userId != null) {
            soql += ' AND CreatedById = :userId';
            binds.put('userId', userId);
        }
        soql += ' ORDER BY CreatedDate DESC LIMIT :rowLimit';

        List<SetupAuditTrail> entries;
        try {
            entries = (List<SetupAuditTrail>) Database.queryWithBinds(soql, binds, AccessLevel.USER_MODE);
        } catch (QueryException e) {
            throw new AuraHandledException('Could not read the Setup Audit Trail. It needs the View Setup and Configuration permission. (' + e.getMessage() + ')');
        }
        LogPage page = new LogPage();
        for (SetupAuditTrail entry : entries) {
            TrailRow row = new TrailRow();
            row.id = entry.Id;
            row.createdDate = entry.CreatedDate;
            row.userId = entry.CreatedById;
            row.userName = entry.CreatedBy?.Name;
            row.delegateUser = entry.DelegateUser;
            row.section = entry.Section;
            row.action = entry.Action;
            row.display = entry.Display;
            row.namespace = entry.ResponsibleNamespacePrefix;
            page.rows.add(row);
        }
        trim(page);
        return page;
    }

    private static Datetime startOf(Date value, Date fallback) {
        Date day = value == null ? fallback : value;
        return Datetime.newInstance(day, Time.newInstance(0, 0, 0, 0));
    }

    private static void trim(LogPage page) {
        if (page.rows.size() > MAX_ROWS) {
            page.isTruncated = true;
            page.rows.remove(page.rows.size() - 1);
        }
    }
}
