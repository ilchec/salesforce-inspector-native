/**
 * Object lists for the app's object pickers, from Schema.getGlobalDescribe() - every object the
 * running user can see, with labels. Read-only and cacheable.
 */
public with sharing class InspectorNativeObjectPicker {
    // Internal object suffixes never offered in a picker; filtered before the per-object describe
    // to keep a cold call cheap in orgs with many packages.
    private static final Set<String> EXCLUDED_SUFFIXES = new Set<String>{
        '__History', '__Share', '__Feed', '__Tag', '__ChangeEvent', '__e', '__mdt', '__x', '__b'
    };

    public class ObjectOption {
        @AuraEnabled
        public String apiName;
        @AuraEnabled
        public String label;

        public ObjectOption(String apiName, String label) {
            this.apiName = apiName;
            this.label = label;
        }
    }

    @AuraEnabled(cacheable=true)
    public static List<ObjectOption> getCreatableObjects() {
        List<ObjectOption> options = new List<ObjectOption>();
        for (Schema.SObjectType sObjType : Schema.getGlobalDescribe().values()) {
            String apiName = String.valueOf(sObjType);
            if (hasExcludedSuffix(apiName)) {
                continue;
            }
            Schema.DescribeSObjectResult describeResult = sObjType.getDescribe();
            if (describeResult.isCreateable() && describeResult.isQueryable() && !describeResult.isCustomSetting()) {
                options.add(new ObjectOption(apiName, describeResult.getLabel()));
            }
        }
        options.sort(new ObjectOptionByLabel());
        return options;
    }

    // For the read-oriented tools (Schema Explorer, Relationship Map, Data Export, FLS Matrix):
    // every queryable object, not only createable ones.
    @AuraEnabled(cacheable=true)
    public static List<ObjectOption> getQueryableObjects() {
        List<ObjectOption> options = new List<ObjectOption>();
        for (Schema.SObjectType sObjType : Schema.getGlobalDescribe().values()) {
            String apiName = String.valueOf(sObjType);
            if (hasExcludedSuffix(apiName)) {
                continue;
            }
            Schema.DescribeSObjectResult describeResult = sObjType.getDescribe();
            if (describeResult.isQueryable() && !describeResult.isCustomSetting()) {
                options.add(new ObjectOption(apiName, describeResult.getLabel()));
            }
        }
        options.sort(new ObjectOptionByLabel());
        return options;
    }

    private static Boolean hasExcludedSuffix(String apiName) {
        for (String suffix : EXCLUDED_SUFFIXES) {
            if (apiName.endsWithIgnoreCase(suffix)) {
                return true;
            }
        }
        return false;
    }

    private class ObjectOptionByLabel implements Comparator<ObjectOption> {
        public Integer compare(ObjectOption a, ObjectOption b) {
            return a.label.compareTo(b.label);
        }
    }
}
