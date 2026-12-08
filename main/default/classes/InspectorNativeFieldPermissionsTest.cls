@IsTest
private class InspectorNativeFieldPermissionsTest {
    @IsTest
    static void returnsPermissionSetOptionsWithIdAndLabel() {
        Test.startTest();
        List<InspectorNativeFieldPermissions.PermissionSetOption> options = InspectorNativeFieldPermissions.getAssignablePermissionSets();
        Test.stopTest();

        // The org may have no non-profile permission sets, so only the shape is checked.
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

    @IsTest
    static void getObjectAccessReportsReadAndEditPerPermissionSet() {
        PermissionSet withRead = new PermissionSet(Name = 'Test_Obj_Access_Read', Label = 'Test Obj Access Read');
        PermissionSet withNothing = new PermissionSet(Name = 'Test_Obj_Access_None', Label = 'Test Obj Access None');
        insert new List<PermissionSet>{ withRead, withNothing };
        insert new ObjectPermissions(ParentId = withRead.Id, SobjectType = 'Opportunity', PermissionsRead = true);

        Test.startTest();
        List<InspectorNativeFieldPermissions.ObjectAccess> accessList = InspectorNativeFieldPermissions.getObjectAccess(
            'Opportunity',
            new List<String>{ withRead.Id, withNothing.Id }
        );
        Test.stopTest();

        Map<String, InspectorNativeFieldPermissions.ObjectAccess> accessById = new Map<String, InspectorNativeFieldPermissions.ObjectAccess>();
        for (InspectorNativeFieldPermissions.ObjectAccess access : accessList) {
            accessById.put(access.permissionSetId, access);
        }
        System.assertEquals(true, accessById.get(withRead.Id).readAccess);
        System.assertEquals(false, accessById.get(withRead.Id).editAccess);
        System.assertEquals(false, accessById.get(withNothing.Id).readAccess);
        System.assertEquals(0, InspectorNativeFieldPermissions.getObjectAccess('Opportunity', new List<String>()).size());
    }
}
