/**
 * Debug Logs tab, logging side: trace flags and debug levels. A user trace flag makes Salesforce
 * save debug logs for that user's activity; a class or trigger trace flag only changes the log
 * levels while that code runs (it doesn't save logs by itself).
 *
 * Calls go through the Tooling API with the running user's session (see InspectorNativeRestClient).
 * Two preset debug levels (PRESETS) are offered first and created the first time they're used.
 */
public with sharing class InspectorNativeTraceFlags {
    private static final Integer MAX_FLAG_MINUTES = 24 * 60 - 1;
    private static final String PRESET_PREFIX = 'preset:';

    // The two debug levels the tab offers first. Levels: ApexCode, ApexProfiling, Callout, Database,
    // Nba, System, Validation, Visualforce, Wave, Workflow.
    @TestVisible
    private static final Map<String, List<String>> PRESETS = new Map<String, List<String>>{
        'SIN_Detailed' => new List<String>{ 'Inspector Native: Detailed', 'FINEST', 'INFO', 'INFO', 'FINEST', 'INFO', 'DEBUG', 'INFO', 'INFO', 'INFO', 'FINER' },
        'SIN_Light' => new List<String>{ 'Inspector Native: Light', 'DEBUG', 'INFO', 'NONE', 'INFO', 'NONE', 'NONE', 'INFO', 'NONE', 'NONE', 'INFO' }
    };
    private static final List<String> LEVEL_FIELDS = new List<String>{
        'ApexCode', 'ApexProfiling', 'Callout', 'Database', 'Nba', 'System', 'Validation', 'Visualforce', 'Wave', 'Workflow'
    };

    public class TraceFlagRow {
        @AuraEnabled public Id id;
        @AuraEnabled public Id tracedEntityId;
        @AuraEnabled public String entityName;
        @AuraEnabled public String entityType;
        @AuraEnabled public String logType;
        @AuraEnabled public Id debugLevelId;
        @AuraEnabled public String debugLevelName;
        @AuraEnabled public Datetime startDate;
        @AuraEnabled public Datetime expirationDate;
    }

    public class DebugLevelOption {
        @AuraEnabled public String key;
        @AuraEnabled public String label;
        @AuraEnabled public String levels;
        @AuraEnabled public Boolean isPreset = false;
    }

    public class LoggingState {
        @AuraEnabled public List<TraceFlagRow> flags = new List<TraceFlagRow>();
        @AuraEnabled public List<DebugLevelOption> debugLevels = new List<DebugLevelOption>();
    }

    public class EntityOption {
        @AuraEnabled public Id id;
        @AuraEnabled public String label;
        EntityOption(Id id, String label) {
            this.id = id;
            this.label = label;
        }
    }

    /**
     * @return Trace flags that haven't expired, and the debug levels to choose from (presets first).
     */
    @AuraEnabled
    public static LoggingState getLoggingState() {
        LoggingState state = new LoggingState();
        Map<String, DebugLevelOption> levelsByName = new Map<String, DebugLevelOption>();
        for (Object item : InspectorNativeRestClient.query(true, 'SELECT Id, DeveloperName, MasterLabel, ' + String.join(LEVEL_FIELDS, ', ') + ' FROM DebugLevel ORDER BY MasterLabel')) {
            Map<String, Object> record = (Map<String, Object>) item;
            DebugLevelOption option = new DebugLevelOption();
            option.key = (String) record.get('Id');
            option.label = (String) record.get('MasterLabel');
            option.levels = describeLevels(record);
            levelsByName.put((String) record.get('DeveloperName'), option);
        }
        for (String name : PRESETS.keySet()) {
            DebugLevelOption preset = levelsByName.remove(name);
            if (preset == null) {
                preset = new DebugLevelOption();
                preset.key = PRESET_PREFIX + name;
                preset.label = PRESETS.get(name)[0];
                preset.levels = describeLevels(presetFields(name));
            }
            preset.isPreset = true;
            state.debugLevels.add(preset);
        }
        state.debugLevels.addAll(levelsByName.values());

        String now = InspectorNativeRestClient.toApiDatetime(Datetime.now());
        List<Object> flags = InspectorNativeRestClient.query(
            true,
            'SELECT Id, TracedEntityId, LogType, DebugLevelId, DebugLevel.MasterLabel, StartDate, ExpirationDate FROM TraceFlag WHERE ExpirationDate > ' + now + ' ORDER BY ExpirationDate DESC'
        );
        Set<Id> entityIds = new Set<Id>();
        for (Object item : flags) {
            TraceFlagRow row = toFlagRow((Map<String, Object>) item);
            state.flags.add(row);
            entityIds.add(row.tracedEntityId);
        }
        Map<Id, String> names = entityNames(entityIds);
        for (TraceFlagRow row : state.flags) {
            row.entityName = names.containsKey(row.tracedEntityId) ? names.get(row.tracedEntityId) : String.valueOf(row.tracedEntityId);
        }
        return state;
    }

    private static TraceFlagRow toFlagRow(Map<String, Object> record) {
        TraceFlagRow row = new TraceFlagRow();
        row.id = InspectorNativeRestClient.toId(record.get('Id'));
        row.tracedEntityId = InspectorNativeRestClient.toId(record.get('TracedEntityId'));
        row.entityType = entityType(row.tracedEntityId);
        row.logType = (String) record.get('LogType');
        row.debugLevelId = InspectorNativeRestClient.toId(record.get('DebugLevelId'));
        Object level = record.get('DebugLevel');
        row.debugLevelName = level instanceof Map<String, Object> ? (String) ((Map<String, Object>) level).get('MasterLabel') : null;
        row.startDate = InspectorNativeRestClient.toDatetime(record.get('StartDate'));
        row.expirationDate = InspectorNativeRestClient.toDatetime(record.get('ExpirationDate'));
        return row;
    }

    /**
     * @param targetType User, ApexClass or ApexTrigger.
     * @return What can be traced, sorted by name.
     */
    @AuraEnabled
    public static List<EntityOption> getTraceTargets(String targetType) {
        List<EntityOption> options = new List<EntityOption>();
        if (targetType == 'User') {
            for (User person : [
                SELECT Id, Name, Username FROM User
                WHERE IsActive = TRUE OR UserType = 'AutomatedProcess'
                WITH USER_MODE ORDER BY Name LIMIT 5000
            ]) {
                options.add(new EntityOption(person.Id, person.Name + ' (' + person.Username + ')'));
            }
        } else if (targetType == 'ApexClass') {
            for (ApexClass apexClass : [SELECT Id, Name, NamespacePrefix FROM ApexClass WITH USER_MODE ORDER BY Name LIMIT 5000]) {
                options.add(new EntityOption(apexClass.Id, qualified(apexClass.NamespacePrefix, apexClass.Name)));
            }
        } else if (targetType == 'ApexTrigger') {
            for (ApexTrigger apexTrigger : [SELECT Id, Name, NamespacePrefix, TableEnumOrId FROM ApexTrigger WITH USER_MODE ORDER BY Name LIMIT 5000]) {
                options.add(new EntityOption(apexTrigger.Id, qualified(apexTrigger.NamespacePrefix, apexTrigger.Name) + ' (on ' + apexTrigger.TableEnumOrId + ')'));
            }
        } else {
            throw InspectorNativeRestClient.error('Unknown trace target type: ' + targetType);
        }
        return options;
    }

    /**
     * Turns on logging for a user, or sets log levels for an Apex class or trigger. An existing
     * trace flag for the same user, class or trigger is updated instead of adding a second one.
     * @param tracedEntityId A user, Apex class or Apex trigger.
     * @param debugLevelKey A DebugLevel Id, or "preset:" and a preset name (created if missing).
     * @param minutes How long, at most 24 hours.
     * @return The trace flag Id.
     */
    @AuraEnabled
    public static Id startLogging(Id tracedEntityId, String debugLevelKey, Integer minutes) {
        if (tracedEntityId == null || String.isBlank(debugLevelKey)) {
            throw InspectorNativeRestClient.error('Pick who or what to trace and a debug level.');
        }
        Id debugLevelId = resolveDebugLevel(debugLevelKey);
        Datetime startDate = Datetime.now();
        Map<String, Object> fields = new Map<String, Object>{
            'DebugLevelId' => debugLevelId,
            'StartDate' => InspectorNativeRestClient.toApiDatetime(startDate),
            'ExpirationDate' => InspectorNativeRestClient.toApiDatetime(startDate.addMinutes(clampMinutes(minutes)))
        };
        List<Object> existing = InspectorNativeRestClient.query(true, 'SELECT Id FROM TraceFlag WHERE TracedEntityId = \'' + String.valueOf(tracedEntityId) + '\' LIMIT 1');
        if (!existing.isEmpty()) {
            Id flagId = InspectorNativeRestClient.toId(((Map<String, Object>) existing[0]).get('Id'));
            InspectorNativeRestClient.send('PATCH', '/tooling/sobjects/TraceFlag/' + flagId, JSON.serialize(fields));
            return flagId;
        }
        fields.put('TracedEntityId', tracedEntityId);
        fields.put('LogType', entityType(tracedEntityId) == 'User' ? 'USER_DEBUG' : 'CLASS_TRACING');
        return InspectorNativeRestClient.createRecord('/tooling/sobjects/TraceFlag', JSON.serialize(fields));
    }

    /**
     * Restarts the trace flag now and adds time, keeping it within the 24-hour limit.
     * @param traceFlagId The trace flag.
     * @param minutes Minutes to add to the time left.
     */
    @AuraEnabled
    public static void extendLogging(Id traceFlagId, Integer minutes) {
        List<Object> records = InspectorNativeRestClient.query(true, 'SELECT ExpirationDate FROM TraceFlag WHERE Id = \'' + String.valueOf(traceFlagId) + '\'');
        if (records.isEmpty()) {
            throw InspectorNativeRestClient.error('This trace flag no longer exists.');
        }
        Datetime now = Datetime.now();
        Datetime expiration = InspectorNativeRestClient.toDatetime(((Map<String, Object>) records[0]).get('ExpirationDate'));
        Long minutesLeft = expiration == null || expiration < now ? 0 : (expiration.getTime() - now.getTime()) / 60000;
        Integer total = clampMinutes(minutesLeft.intValue() + (minutes == null ? 60 : minutes));
        InspectorNativeRestClient.send(
            'PATCH',
            '/tooling/sobjects/TraceFlag/' + traceFlagId,
            JSON.serialize(new Map<String, Object>{ 'StartDate' => InspectorNativeRestClient.toApiDatetime(now), 'ExpirationDate' => InspectorNativeRestClient.toApiDatetime(now.addMinutes(total)) })
        );
    }

    /**
     * @param traceFlagId The trace flag to delete, which stops the logging it turned on.
     */
    @AuraEnabled
    public static void stopLogging(Id traceFlagId) {
        InspectorNativeRestClient.send('DELETE', '/tooling/sobjects/TraceFlag/' + traceFlagId, null);
    }

    private static Id resolveDebugLevel(String key) {
        if (!key.startsWith(PRESET_PREFIX)) {
            return Id.valueOf(key);
        }
        String name = key.removeStart(PRESET_PREFIX);
        if (!PRESETS.containsKey(name)) {
            throw InspectorNativeRestClient.error('Unknown debug level preset: ' + name);
        }
        List<Object> existing = InspectorNativeRestClient.query(true, 'SELECT Id FROM DebugLevel WHERE DeveloperName = \'' + name + '\'');
        if (!existing.isEmpty()) {
            return InspectorNativeRestClient.toId(((Map<String, Object>) existing[0]).get('Id'));
        }
        Map<String, Object> fields = presetFields(name);
        fields.put('DeveloperName', name);
        fields.put('MasterLabel', PRESETS.get(name)[0]);
        return InspectorNativeRestClient.createRecord('/tooling/sobjects/DebugLevel', JSON.serialize(fields));
    }

    private static Map<String, Object> presetFields(String name) {
        List<String> values = PRESETS.get(name);
        Map<String, Object> fields = new Map<String, Object>();
        for (Integer i = 0; i < LEVEL_FIELDS.size(); i++) {
            fields.put(LEVEL_FIELDS[i], values[i + 1]);
        }
        return fields;
    }

    // "Apex FINEST · Database FINEST · ..." with NONE levels left out.
    private static String describeLevels(Map<String, Object> record) {
        List<String> parts = new List<String>();
        for (String field : LEVEL_FIELDS) {
            Object value = record.get(field);
            if (value != null && value != 'NONE') {
                parts.add(field.replace('ApexCode', 'Apex') + ' ' + value);
            }
        }
        return String.join(parts, ' · ');
    }

    @TestVisible
    private static Integer clampMinutes(Integer minutes) {
        if (minutes == null || minutes < 1) {
            return 60;
        }
        return Math.min(minutes, MAX_FLAG_MINUTES);
    }

    private static String entityType(Id entityId) {
        Schema.SObjectType type = entityId?.getSObjectType();
        if (type == User.SObjectType) {
            return 'User';
        }
        if (type == ApexClass.SObjectType) {
            return 'Apex class';
        }
        if (type == ApexTrigger.SObjectType) {
            return 'Apex trigger';
        }
        return String.valueOf(type);
    }

    /**
     * @param entityIds Users, Apex classes and Apex triggers.
     * @return Their names; Ids the user can't see are left out.
     */
    public static Map<Id, String> entityNames(Set<Id> entityIds) {
        Map<Id, String> names = new Map<Id, String>();
        Set<Id> userIds = new Set<Id>();
        Set<Id> classIds = new Set<Id>();
        Set<Id> triggerIds = new Set<Id>();
        for (Id entityId : entityIds) {
            String type = entityType(entityId);
            if (type == 'User') {
                userIds.add(entityId);
            } else if (type == 'Apex class') {
                classIds.add(entityId);
            } else if (type == 'Apex trigger') {
                triggerIds.add(entityId);
            }
        }
        if (!userIds.isEmpty()) {
            for (User person : [SELECT Id, Name FROM User WHERE Id IN :userIds WITH USER_MODE]) {
                names.put(person.Id, person.Name);
            }
        }
        if (!classIds.isEmpty()) {
            for (ApexClass apexClass : [SELECT Id, Name, NamespacePrefix FROM ApexClass WHERE Id IN :classIds WITH USER_MODE]) {
                names.put(apexClass.Id, qualified(apexClass.NamespacePrefix, apexClass.Name));
            }
        }
        if (!triggerIds.isEmpty()) {
            for (ApexTrigger apexTrigger : [SELECT Id, Name, NamespacePrefix FROM ApexTrigger WHERE Id IN :triggerIds WITH USER_MODE]) {
                names.put(apexTrigger.Id, qualified(apexTrigger.NamespacePrefix, apexTrigger.Name));
            }
        }
        return names;
    }

    private static String qualified(String namespacePrefix, String name) {
        return String.isBlank(namespacePrefix) ? name : namespacePrefix + '.' + name;
    }
}
