@IsTest
private class InspectorNativePermissionRiskTest {
    private static User createStandardUser() {
        // Standard profile names are translated, so 'Standard User' isn't found in every org.
        Profile standardProfile = [
            SELECT Id FROM Profile
            WHERE UserLicense.Name = 'Salesforce' AND PermissionsCustomizeApplication = false
            LIMIT 1
        ];
        String uniqueSuffix = String.valueOf(System.currentTimeMillis());
        User user = new User(
            FirstName = 'Test',
            LastName = 'PermRisk',
            Email = 'test.permrisk.' + uniqueSuffix + '@example.com.invalid',
            Username = 'test.permrisk.' + uniqueSuffix + '@example.com.invalid',
            Alias = 'tprisk',
            TimeZoneSidKey = 'America/Los_Angeles',
            LocaleSidKey = 'en_US',
            EmailEncodingKey = 'UTF-8',
            LanguageLocaleKey = 'en_US',
            ProfileId = standardProfile.Id
        );
        insert user;
        return user;
    }

    private static List<InspectorNativePermissionRisk.RiskRow> rowsFor(InspectorNativePermissionRisk.RiskReport report, Id userId) {
        List<InspectorNativePermissionRisk.RiskRow> rows = new List<InspectorNativePermissionRisk.RiskRow>();
        for (InspectorNativePermissionRisk.RiskRow row : report.rows) {
            if (row.userId == userId) {
                rows.add(row);
            }
        }
        return rows;
    }

    @IsTest
    static void reportsADangerousPermissionGrantedThroughAPermissionSet() {
        User user = createStandardUser();
        PermissionSet permissionSet = new PermissionSet(Name = 'Test_Perm_Risk', Label = 'Test Perm Risk', PermissionsExportReport = true, PermissionsRunReports = true);
        insert permissionSet;
        Datetime expiry = Datetime.newInstance(Date.today().addDays(10), Time.newInstance(0, 0, 0, 0));
        insert new PermissionSetAssignment(AssigneeId = user.Id, PermissionSetId = permissionSet.Id, ExpirationDate = expiry);

        Test.startTest();
        InspectorNativePermissionRisk.RiskReport report = InspectorNativePermissionRisk.getRiskReport();
        Test.stopTest();

        InspectorNativePermissionRisk.RiskRow found;
        for (InspectorNativePermissionRisk.RiskRow row : rowsFor(report, user.Id)) {
            if (row.sourceName == 'Test Perm Risk') {
                found = row;
            }
        }
        System.assertNotEquals(null, found, 'The permission set grant should be reported');
        System.assertEquals('ExportReport', found.permissionApiName);
        System.assertEquals('Permission Set', found.sourceType);
        System.assertEquals(permissionSet.Id, found.sourceId);
        System.assertEquals(false, found.isAdmin, 'A profile without Customize Application is not an admin');
        System.assertEquals(expiry.date(), found.expirationDate.date());
        System.assertNotEquals(null, found.heldSince);
        System.assertEquals([SELECT Profile.Name FROM User WHERE Id = :user.Id].Profile.Name, found.profileName);
        System.assertEquals(false, found.isSystemUser);
        System.assertEquals('Standard', found.userType);
    }

    @IsTest
    static void recognisesSalesforceManagedSystemUsers() {
        System.assert(InspectorNativePermissionRisk.isSystemUser('AutomatedProcess', 'autoproc@x', null));
        System.assert(InspectorNativePermissionRisk.isSystemUser('CloudIntegrationUser', 'cloud@x', null));
        System.assert(InspectorNativePermissionRisk.isSystemUser('CsnOnly', 'chatty.00d.abc@chatter.salesforce.com', null));
        System.assert(!InspectorNativePermissionRisk.isSystemUser('CsnOnly', 'maya@example.com', null));
        System.assert(!InspectorNativePermissionRisk.isSystemUser('Guest', 'site@example.com', null));
        System.assert(!InspectorNativePermissionRisk.isSystemUser('Standard', 'pat@example.com', null));
        System.assert(InspectorNativePermissionRisk.isSystemUser('Standard', 'integration@x', 'Analytics Cloud Integration User'));
    }

    @IsTest
    static void marksUsersWhoseProfileGrantsModifyAllDataAsAdmins() {
        User runningUser = [SELECT Id, Profile.PermissionsModifyAllData FROM User WHERE Id = :UserInfo.getUserId()];

        InspectorNativePermissionRisk.RiskReport report = InspectorNativePermissionRisk.getRiskReport();

        List<InspectorNativePermissionRisk.RiskRow> rows = rowsFor(report, runningUser.Id);
        for (InspectorNativePermissionRisk.RiskRow row : rows) {
            System.assertEquals(runningUser.Profile.PermissionsModifyAllData, row.isAdmin);
        }
        if (runningUser.Profile.PermissionsModifyAllData) {
            Boolean hasProfileRow = false;
            for (InspectorNativePermissionRisk.RiskRow row : rows) {
                hasProfileRow = hasProfileRow || (row.sourceType == 'Profile' && row.permissionApiName == 'ModifyAllData');
            }
            System.assert(hasProfileRow, 'An admin profile granting Modify All Data should be reported');
        }
    }

    @IsTest
    static void flagsTruncationWhenThereAreMoreAssignmentsThanTheCap() {
        User user = createStandardUser();
        PermissionSet permissionSet = new PermissionSet(Name = 'Test_Perm_Risk_Cap', Label = 'Test Perm Risk Cap', PermissionsExportReport = true, PermissionsRunReports = true);
        insert permissionSet;
        insert new PermissionSetAssignment(AssigneeId = user.Id, PermissionSetId = permissionSet.Id);
        InspectorNativePermissionRisk.maxAssignmentRows = 1;

        InspectorNativePermissionRisk.RiskReport report = InspectorNativePermissionRisk.getRiskReport();

        System.assertEquals(true, report.isTruncated);
    }

    @IsTest
    static void onlyOffersPermissionsThatExistWithLabelsAndSeverities() {
        Map<String, Schema.SObjectField> fields = Schema.SObjectType.PermissionSet.fields.getMap();
        List<InspectorNativePermissionRisk.PermissionDefinition> permissions = InspectorNativePermissionRisk.availablePermissions(new List<String>());

        System.assert(!permissions.isEmpty());
        for (InspectorNativePermissionRisk.PermissionDefinition permission : permissions) {
            System.assert(fields.containsKey('Permissions' + permission.apiName), permission.apiName + ' must exist');
            System.assert(String.isNotBlank(permission.label));
            System.assert(new Set<String>{ 'Critical', 'High', 'Medium' }.contains(permission.severity));
        }
    }

    @IsTest
    static void readsPermissionsFromCustomMetadataAndReportsUnknownOnes() {
        InspectorNativePermissionRisk.configuredPermissions = new List<Inspector_Native_Risky_Permission__mdt>{
            new Inspector_Native_Risky_Permission__mdt(Permission_Name__c = 'PermissionsExportReport', Risk_Level__c = 'Critical', Description__c = 'Custom reason', Is_Active__c = true),
            new Inspector_Native_Risky_Permission__mdt(Permission_Name__c = 'ViewSetup', Risk_Level__c = 'Medium', Is_Active__c = true),
            new Inspector_Native_Risky_Permission__mdt(Permission_Name__c = 'ModifyAllData', Risk_Level__c = 'Critical', Is_Active__c = false),
            new Inspector_Native_Risky_Permission__mdt(Permission_Name__c = 'NotARealPermission', Risk_Level__c = 'High', Is_Active__c = true)
        };
        List<String> unknown = new List<String>();

        List<InspectorNativePermissionRisk.PermissionDefinition> permissions = InspectorNativePermissionRisk.availablePermissions(unknown);

        System.assertEquals(2, permissions.size(), 'Inactive and unknown permissions are left out');
        System.assertEquals('ExportReport', permissions[0].apiName, 'The prefix is optional; Critical sorts first');
        System.assertEquals('Critical', permissions[0].severity);
        System.assertEquals('Custom reason', permissions[0].description);
        System.assertEquals('ViewSetup', permissions[1].apiName);
        System.assertEquals(new List<String>{ 'NotARealPermission' }, unknown);
    }

    @IsTest
    static void shipsTheDefaultRiskyPermissionRecords() {
        Map<String, Inspector_Native_Risky_Permission__mdt> records = Inspector_Native_Risky_Permission__mdt.getAll();
        System.assert(records.containsKey('ModifyAllData'), 'The packaged records should be deployed');
        System.assertEquals('Critical', records.get('ModifyAllData').Risk_Level__c);
    }
}
