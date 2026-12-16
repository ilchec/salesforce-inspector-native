/**
 * Debug Logs tab, logs side: lists debug logs, reads and deletes them. Trace flags (turning
 * logging on and off) are in InspectorNativeTraceFlags.
 *
 * Calls go through the org's own REST and Tooling APIs with the running user's session (see
 * InspectorNativeRestClient), so Salesforce applies the user's own permissions: debug logs need
 * View All Data.
 *
 * - getLogs: the latest logs plus how much of the org's debug log storage is used.
 * - getLogSummaries: what each log ran (its code units: classes, triggers, flows, anonymous Apex),
 *   its first error and its debug/SOQL/DML counts, read from the log body.
 * - getLogBody: one log's text, for the viewer (logs above MAX_VIEW_BYTES are only downloaded).
 * - deleteLogs / deleteAllLogs: delete logs, 200 per API call.
 */
public with sharing class InspectorNativeDebugLogs {
    private static final Integer MAX_LOGS = 1000;
    private static final Integer MAX_STORAGE_PAGES = 25;
    @TestVisible
    private static final Integer MAX_VIEW_BYTES = 3000000;
    @TestVisible
    private static final Integer MAX_SUMMARY_BYTES = 2000000;
    private static final Integer MAX_SUMMARIES_PER_CALL = 10;
    private static final Integer MAX_CODE_UNITS = 8;
    private static final Integer DELETE_BATCH = 200;
    private static final Integer MAX_DELETES_PER_CALL = 2000;
    private static final Long STORAGE_LIMIT_BYTES = 1000L * 1024 * 1024;
    private static final Pattern RECORD_ID = Pattern.compile('^0[0-9a-zA-Z]{14}([0-9a-zA-Z]{3})?$');

    public class LogRow {
        @AuraEnabled public Id id;
        @AuraEnabled public Datetime startTime;
        @AuraEnabled public Id userId;
        @AuraEnabled public String userName;
        @AuraEnabled public String operation;
        @AuraEnabled public String request;
        @AuraEnabled public String application;
        @AuraEnabled public String status;
        @AuraEnabled public String location;
        @AuraEnabled public Integer sizeBytes;
        @AuraEnabled public Integer durationMs;
        @AuraEnabled public String downloadUrl;
    }

    public class LogPage {
        @AuraEnabled public List<LogRow> rows = new List<LogRow>();
        @AuraEnabled public Boolean isTruncated = false;
        @AuraEnabled public Integer totalCount = 0;
        @AuraEnabled public Long totalBytes = 0;
        @AuraEnabled public Boolean isStorageEstimate = false;
        @AuraEnabled public Long storageLimitBytes = STORAGE_LIMIT_BYTES;
        @AuraEnabled public Integer maxViewBytes = MAX_VIEW_BYTES;
        @AuraEnabled public Integer maxSummaryBytes = MAX_SUMMARY_BYTES;
    }

    public class LogSummary {
        @AuraEnabled public Id id;
        @AuraEnabled public List<String> codeUnits = new List<String>();
        @AuraEnabled public Integer codeUnitCount = 0;
        @AuraEnabled public String errorText;
        @AuraEnabled public Integer debugCount = 0;
        @AuraEnabled public Integer soqlCount = 0;
        @AuraEnabled public Integer dmlCount = 0;
        @AuraEnabled public String readError;
    }

    public class DeleteResult {
        @AuraEnabled public Integer deleted = 0;
        @AuraEnabled public Integer failed = 0;
        @AuraEnabled public Boolean hasMore = false;
        @AuraEnabled public List<String> messages = new List<String>();
    }

    /**
     * @param userId Only this user's logs, or null for everyone's.
     * @return The latest logs, newest first, and the org's debug log storage use.
     */
    @AuraEnabled
    public static LogPage getLogs(Id userId) {
        String userFilter = userId == null ? '' : ' WHERE LogUserId = \'' + String.valueOf(userId) + '\'';
        List<Object> records = InspectorNativeRestClient.query(
            true,
            'SELECT Id, LogUserId, Operation, Request, Application, Status, Location, LogLength, DurationMilliseconds, StartTime FROM ApexLog'
                + userFilter + ' ORDER BY StartTime DESC LIMIT ' + (MAX_LOGS + 1)
        );
        LogPage page = new LogPage();
        page.isTruncated = records.size() > MAX_LOGS;
        Set<Id> userIds = new Set<Id>();
        String downloadBase = URL.getOrgDomainUrl().toExternalForm() + '/servlet/servlet.FileDownload?file=';
        for (Integer i = 0; i < Math.min(records.size(), MAX_LOGS); i++) {
            Map<String, Object> record = (Map<String, Object>) records[i];
            LogRow row = new LogRow();
            row.id = InspectorNativeRestClient.toId(record.get('Id'));
            row.userId = InspectorNativeRestClient.toId(record.get('LogUserId'));
            row.operation = (String) record.get('Operation');
            row.request = (String) record.get('Request');
            row.application = (String) record.get('Application');
            row.status = (String) record.get('Status');
            row.location = (String) record.get('Location');
            row.sizeBytes = InspectorNativeRestClient.toInteger(record.get('LogLength'));
            row.durationMs = InspectorNativeRestClient.toInteger(record.get('DurationMilliseconds'));
            row.startTime = InspectorNativeRestClient.toDatetime(record.get('StartTime'));
            row.downloadUrl = downloadBase + row.id;
            page.rows.add(row);
            userIds.add(row.userId);
        }
        Map<Id, String> names = InspectorNativeTraceFlags.entityNames(userIds);
        for (LogRow row : page.rows) {
            row.userName = names.get(row.userId);
        }
        addStorageUse(page);
        return page;
    }

    // Storage counts every log in the org, not only the listed ones.
    private static void addStorageUse(LogPage page) {
        InspectorNativeRestClient.QueryPage storagePage = InspectorNativeRestClient.fetchPage(true, 'SELECT LogLength FROM ApexLog', null);
        Integer pages = 0;
        while (storagePage != null) {
            for (Object record : storagePage.records) {
                page.totalCount++;
                page.totalBytes += InspectorNativeRestClient.toInteger(((Map<String, Object>) record).get('LogLength'));
            }
            pages++;
            if (storagePage.nextRecordsUrl == null) {
                break;
            }
            if (pages >= MAX_STORAGE_PAGES) {
                page.isStorageEstimate = true;
                break;
            }
            storagePage = InspectorNativeRestClient.fetchPage(true, null, storagePage.nextRecordsUrl);
        }
    }

    /**
     * @param logIds Up to 10 log Ids; logs bigger than MAX_SUMMARY_BYTES aren't read.
     * @return One summary per log: code units run, first error, and event counts, or readError
     *     when the log is gone, too large or couldn't be read.
     */
    @AuraEnabled
    public static List<LogSummary> getLogSummaries(List<Id> logIds) {
        List<LogSummary> summaries = new List<LogSummary>();
        if (logIds == null || logIds.isEmpty()) {
            return summaries;
        }
        List<String> quotedIds = new List<String>();
        for (Integer i = 0; i < Math.min(logIds.size(), MAX_SUMMARIES_PER_CALL); i++) {
            quotedIds.add('\'' + String.valueOf(logIds[i]) + '\'');
        }
        Map<Id, Integer> sizes = new Map<Id, Integer>();
        for (Object record : InspectorNativeRestClient.query(true, 'SELECT Id, LogLength FROM ApexLog WHERE Id IN (' + String.join(quotedIds, ',') + ')')) {
            Map<String, Object> fields = (Map<String, Object>) record;
            sizes.put(InspectorNativeRestClient.toId(fields.get('Id')), InspectorNativeRestClient.toInteger(fields.get('LogLength')));
        }
        for (Integer i = 0; i < quotedIds.size(); i++) {
            summaries.add(summarizeLog(logIds[i], sizes.get(logIds[i])));
        }
        return summaries;
    }

    private static LogSummary summarizeLog(Id logId, Integer size) {
        LogSummary summary;
        if (size == null) {
            summary = new LogSummary();
            summary.readError = 'This log no longer exists.';
        } else if (size > MAX_SUMMARY_BYTES) {
            summary = new LogSummary();
            summary.readError = 'Too large to summarize; open or download it.';
        } else {
            try {
                summary = summarize(readBody(logId));
            } catch (AuraHandledException readError) {
                summary = new LogSummary();
                summary.readError = readError.getMessage();
            }
        }
        summary.id = logId;
        return summary;
    }

    /**
     * @param logId The log to read.
     * @return The log's full text.
     */
    @AuraEnabled
    public static String getLogBody(Id logId) {
        if (logId == null) {
            throw InspectorNativeRestClient.error('Pick a log to open.');
        }
        List<Object> records = InspectorNativeRestClient.query(true, 'SELECT LogLength FROM ApexLog WHERE Id = \'' + String.valueOf(logId) + '\'');
        if (records.isEmpty()) {
            throw InspectorNativeRestClient.error('This log no longer exists. Salesforce may have deleted it.');
        }
        if (InspectorNativeRestClient.toInteger(((Map<String, Object>) records[0]).get('LogLength')) > MAX_VIEW_BYTES) {
            throw InspectorNativeRestClient.error('This log is too large to open here. Download it instead.');
        }
        return readBody(logId);
    }

    private static String readBody(Id logId) {
        return InspectorNativeRestClient.send('GET', '/tooling/sobjects/ApexLog/' + logId + '/Body', null).getBody();
    }

    @TestVisible
    private static LogSummary summarize(String body) {
        LogSummary summary = new LogSummary();
        Set<String> seen = new Set<String>();
        String marker = '|CODE_UNIT_STARTED|';
        Integer position = body.indexOf(marker);
        while (position >= 0) {
            String name = codeUnitName(restOfLine(body, position + marker.length()));
            summary.codeUnitCount++;
            if (String.isNotBlank(name) && !seen.contains(name) && seen.size() < MAX_CODE_UNITS) {
                seen.add(name);
                summary.codeUnits.add(name);
            }
            position = body.indexOf(marker, position + marker.length());
        }
        summary.errorText = firstError(body);
        summary.debugCount = body.countMatches('|USER_DEBUG|');
        summary.soqlCount = body.countMatches('|SOQL_EXECUTE_BEGIN|');
        summary.dmlCount = body.countMatches('|DML_BEGIN|');
        return summary;
    }

    // "[EXTERNAL]|01p...|MyClass.myMethod()" -> "MyClass.myMethod()"; a trigger's name is followed by
    // "__sfdc_trigger/..."; anonymous Apex, flows and validations have no Id.
    @TestVisible
    private static String codeUnitName(String fields) {
        List<String> parts = fields.split('\\|');
        for (Integer i = 0; i < parts.size() - 1; i++) {
            if (RECORD_ID.matcher(parts[i]).matches()) {
                return parts[i + 1];
            }
        }
        for (Integer i = parts.size() - 1; i >= 0; i--) {
            if (String.isNotBlank(parts[i]) && parts[i] != '[EXTERNAL]') {
                return parts[i];
            }
        }
        return null;
    }

    private static String firstError(String body) {
        for (String marker : new List<String>{ '|FATAL_ERROR|', '|EXCEPTION_THROWN|', '|VALIDATION_FAIL|', '|FLOW_ELEMENT_ERROR|' }) {
            Integer position = body.indexOf(marker);
            if (position >= 0) {
                String text = restOfLine(body, position + marker.length());
                return text.startsWith('[') && text.contains('|') ? text.substringAfter('|') : text;
            }
        }
        return null;
    }

    private static String restOfLine(String body, Integer start) {
        Integer lineEnd = body.indexOf('\n', start);
        return (lineEnd < 0 ? body.substring(start) : body.substring(start, lineEnd)).trim();
    }

    /**
     * @param logIds Up to 2,000 logs to delete.
     * @return How many were deleted and why any weren't.
     */
    @AuraEnabled
    public static DeleteResult deleteLogs(List<Id> logIds) {
        DeleteResult result = new DeleteResult();
        if (logIds == null || logIds.isEmpty()) {
            return result;
        }
        List<Id> batch = new List<Id>();
        for (Integer i = 0; i < Math.min(logIds.size(), MAX_DELETES_PER_CALL); i++) {
            batch.add(logIds[i]);
            if (batch.size() == DELETE_BATCH) {
                deleteBatch(batch, result);
                batch = new List<Id>();
            }
        }
        if (!batch.isEmpty()) {
            deleteBatch(batch, result);
        }
        result.hasMore = logIds.size() > MAX_DELETES_PER_CALL;
        return result;
    }

    /**
     * Deletes up to 2,000 logs per call; hasMore says to call again.
     * @param userId Only this user's logs, or null for everyone's.
     * @return How many were deleted.
     */
    @AuraEnabled
    public static DeleteResult deleteAllLogs(Id userId) {
        String userFilter = userId == null ? '' : ' WHERE LogUserId = \'' + String.valueOf(userId) + '\'';
        List<Object> records = InspectorNativeRestClient.query(true, 'SELECT Id FROM ApexLog' + userFilter + ' LIMIT ' + (MAX_DELETES_PER_CALL + 1));
        List<Id> logIds = new List<Id>();
        for (Object record : records) {
            logIds.add(InspectorNativeRestClient.toId(((Map<String, Object>) record).get('Id')));
        }
        return deleteLogs(logIds);
    }

    private static void deleteBatch(List<Id> logIds, DeleteResult result) {
        HttpResponse response = InspectorNativeRestClient.send('DELETE', '/composite/sobjects?allOrNone=false&ids=' + String.join(logIds, ','), null);
        for (Object item : (List<Object>) JSON.deserializeUntyped(response.getBody())) {
            Map<String, Object> outcome = (Map<String, Object>) item;
            if (outcome.get('success') == true) {
                result.deleted++;
            } else {
                result.failed++;
                String message = InspectorNativeRestClient.firstErrorMessage(outcome.get('errors'));
                if (message != null && result.messages.size() < 5 && !result.messages.contains(message)) {
                    result.messages.add(message);
                }
            }
        }
    }
}
