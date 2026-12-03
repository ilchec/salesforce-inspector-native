@IsTest
private class InspectorNativeFieldPermissionsTest {
    @IsTest
    static void returnsPermissionSetOptionsWithIdAndLabel() {
        Test.startTest();
        List<InspectorNativeFieldPermissions.PermissionSetOption> options = InspectorNativeFieldPermissions.getAssignablePermissionSets();
        Test.stopTest();

        // A fresh scratch org isn't guaranteed to have any non-profile-owned permission sets, so
        // this only asserts the shape is correct for whatever comes back, not a minimum count.
        for (InspectorNativeFieldPermissions.PermissionSetOption option : options) {
            System.assert(String.isNotBlank(option.id), 'Every option should have an id');
            System.assert(String.isNotBlank(option.label), 'Every option should have a label');
        }
    }

    @IsTest
    static void grantsReadAndEditAccessOnANewFieldPermissionRecord() {
        PermissionSet permissionSet = new PermissionSet(Name = 'Test_Field_Perm_Set', Label = 'Test Field Perm Set');
        insert permissionSet;

        InspectorNativeFieldPermissionGrant grant = new InspectorNativeFieldPermissionGrant();
        grant.permissionSetId = permissionSet.Id;
        grant.readAccess = true;
        grant.editAccess = true;

        Test.startTest();
        InspectorNativeFieldPermissions.grantFieldPermissions(
            'Opportunity',
            'Description',
            JSON.serialize(new List<InspectorNativeFieldPermissionGrant>{ grant })
        );
        Test.stopTest();

        FieldPermissions created = [
            SELECT PermissionsRead, PermissionsEdit
            FROM FieldPermissions
            WHERE ParentId = :permissionSet.Id AND SobjectType = 'Opportunity' AND Field = 'Opportunity.Description'
        ];
        System.assertEquals(true, created.PermissionsRead);
        System.assertEquals(true, created.PermissionsEdit);
    }

    @IsTest
    static void editAccessImpliesReadAccessEvenIfReadWasNotExplicitlyChecked() {
        PermissionSet permissionSet = new PermissionSet(Name = 'Test_Field_Perm_Set2', Label = 'Test Field Perm Set 2');
        insert permissionSet;

        InspectorNativeFieldPermissionGrant grant = new InspectorNativeFieldPermissionGrant();
        grant.permissionSetId = permissionSet.Id;
        grant.readAccess = false;
        grant.editAccess = true;

        Test.startTest();
        InspectorNativeFieldPermissions.grantFieldPermissions(
            'Opportunity',
            'NextStep',
            JSON.serialize(new List<InspectorNativeFieldPermissionGrant>{ grant })
        );
        Test.stopTest();

        FieldPermissions created = [
            SELECT PermissionsRead, PermissionsEdit
            FROM FieldPermissions
            WHERE ParentId = :permissionSet.Id AND SobjectType = 'Opportunity' AND Field = 'Opportunity.NextStep'
        ];
        System.assertEquals(true, created.PermissionsRead, 'Edit access should imply read access');
        System.assertEquals(true, created.PermissionsEdit);
    }

    @IsTest
    static void skipsGrantsWithNeitherReadNorEditChecked() {
        PermissionSet permissionSet = new PermissionSet(Name = 'Test_Field_Perm_Set3', Label = 'Test Field Perm Set 3');
        insert permissionSet;

        InspectorNativeFieldPermissionGrant grant = new InspectorNativeFieldPermissionGrant();
        grant.permissionSetId = permissionSet.Id;
        grant.readAccess = false;
        grant.editAccess = false;

        Test.startTest();
        InspectorNativeFieldPermissions.grantFieldPermissions(
            'Opportunity',
            'LeadSource',
            JSON.serialize(new List<InspectorNativeFieldPermissionGrant>{ grant })
        );
        Test.stopTest();

        List<FieldPermissions> created = [
            SELECT Id
            FROM FieldPermissions
            WHERE ParentId = :permissionSet.Id AND SobjectType = 'Opportunity' AND Field = 'Opportunity.LeadSource'
        ];
        System.assertEquals(0, created.size(), 'Nothing should be created when neither box is checked');
    }

    @IsTest
    static void rejectsAGrantWithoutAPermissionSetIdInsteadOfSilentlyDoingNothing() {
        Boolean threw = false;
        try {
            InspectorNativeFieldPermissions.grantFieldPermissions('Opportunity', 'Description', '[{"readAccess":true}]');
        } catch (AuraHandledException e) {
            threw = true;
        }
        System.assert(threw, 'A grant with no permission set Id must fail loudly');
    }
}
