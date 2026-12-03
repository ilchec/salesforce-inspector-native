@IsTest
private class InspectorNativeAccessTest {
    @IsTest
    static void requirePassesForAnAdmin() {
        // Tests run as the deploying admin, who always has View Setup.
        InspectorNativeAccess.require('ViewSetup', 'Anything');
        System.assert(InspectorNativeAccess.has('ViewSetup'), 'The running admin should have View Setup');
    }

    @IsTest
    static void requireExplainsWhatIsMissing() {
        Profile plain = [
            SELECT Id FROM Profile
            WHERE UserLicense.Name = 'Salesforce' AND PermissionsCustomizeApplication = false
            LIMIT 1
        ];
        String unique = String.valueOf(Crypto.getRandomInteger()).remove('-');
        User user = new User(
            ProfileId = plain.Id, LastName = 'Access Test', Alias = 'acctest',
            Email = 'access.test@example.com', Username = 'access.test.' + unique + '@example.com',
            TimeZoneSidKey = 'GMT', LocaleSidKey = 'en_US', EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US'
        );
        insert user;

        System.runAs(user) {
            try {
                InspectorNativeAccess.require('CustomizeApplication', 'Saving picklist values');
                System.assert(false, 'Expected an exception');
            } catch (AuraHandledException e) {
                System.assert(e.getMessage().startsWith('Saving picklist values needs the "Customize Application" permission'), e.getMessage());
                System.assert(e.getMessage().contains('Salesforce Inspector Native Admin'), e.getMessage());
            }
        }
    }

    @IsTest
    static void hasRejectsUnknownPermissions() {
        try {
            InspectorNativeAccess.has('ModifyAllData; DELETE');
            System.assert(false, 'Expected an exception');
        } catch (IllegalArgumentException e) {
            System.assert(e.getMessage().contains('Unknown permission'), e.getMessage());
        }
    }
}
