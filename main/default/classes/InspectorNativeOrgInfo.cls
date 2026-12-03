/**
 * Org usage for the Limits and Licenses tab: user and permission set license consumption
 * (UserLicense, PermissionSetLicense) and org limits (System.OrgLimits.getMap()).
 *
 * Not cacheable: the tabs show current numbers and call these imperatively, with a Refresh button.
 */
public with sharing class InspectorNativeOrgInfo {
    public class LicenseUsage {
        @AuraEnabled
        public String label;
        @AuraEnabled
        public String type; // 'UserLicense' | 'PermissionSetLicense'
        @AuraEnabled
        public Integer used;
        @AuraEnabled
        public Integer total;
        @AuraEnabled
        public String status;
    }

    // TotalLicenses > 0 leaves out license types the org isn't provisioned for.
    @AuraEnabled
    public static List<LicenseUsage> getLicenseUsage() {
        List<LicenseUsage> usages = new List<LicenseUsage>();
        for (UserLicense license : [SELECT MasterLabel, UsedLicenses, TotalLicenses, Status FROM UserLicense WHERE TotalLicenses > 0]) {
            usages.add(buildLicenseUsage(license.MasterLabel, 'UserLicense', license.UsedLicenses, license.TotalLicenses, license.Status));
        }
        for (PermissionSetLicense license : [
            SELECT MasterLabel, UsedLicenses, TotalLicenses, Status
            FROM PermissionSetLicense
            WHERE TotalLicenses > 0
        ]) {
            usages.add(buildLicenseUsage(license.MasterLabel, 'PermissionSetLicense', license.UsedLicenses, license.TotalLicenses, license.Status));
        }
        usages.sort(new LicenseUsageByUsageDesc());
        return usages;
    }

    private static LicenseUsage buildLicenseUsage(String label, String type, Integer used, Integer total, String status) {
        LicenseUsage usage = new LicenseUsage();
        usage.label = label;
        usage.type = type;
        usage.used = used;
        usage.total = total;
        usage.status = status;
        return usage;
    }

    private class LicenseUsageByUsageDesc implements Comparator<LicenseUsage> {
        public Integer compare(LicenseUsage a, LicenseUsage b) {
            // Cross-multiplied so integer division can't round two different usages to the same value.
            Long left = (Long) b.used * a.total;
            Long right = (Long) a.used * b.total;
            return left > right ? 1 : (left < right ? -1 : 0);
        }
    }

    public class OrgLimitUsage {
        @AuraEnabled
        public String name;
        @AuraEnabled
        public Integer used;
        @AuraEnabled
        public Integer max;
    }

    // getLimit() == 0 means the limit doesn't apply to this org; those are left out.
    @AuraEnabled
    public static List<OrgLimitUsage> getOrgLimits() {
        List<OrgLimitUsage> usages = new List<OrgLimitUsage>();
        Map<String, System.OrgLimit> limitsByName = OrgLimits.getMap();
        for (String name : limitsByName.keySet()) {
            System.OrgLimit orgLimit = limitsByName.get(name);
            if (orgLimit.getLimit() == 0) {
                continue;
            }
            OrgLimitUsage usage = new OrgLimitUsage();
            usage.name = name;
            usage.used = orgLimit.getValue();
            usage.max = orgLimit.getLimit();
            usages.add(usage);
        }
        usages.sort(new OrgLimitUsageByUsageDesc());
        return usages;
    }

    private class OrgLimitUsageByUsageDesc implements Comparator<OrgLimitUsage> {
        public Integer compare(OrgLimitUsage a, OrgLimitUsage b) {
            Long left = (Long) b.used * a.max;
            Long right = (Long) a.used * b.max;
            return left > right ? 1 : (left < right ? -1 : 0);
        }
    }
}
