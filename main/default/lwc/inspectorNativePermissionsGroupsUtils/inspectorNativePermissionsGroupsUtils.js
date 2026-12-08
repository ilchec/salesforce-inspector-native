/**
 * Pure functions behind the Permissions and Groups tab's dry run.
 */

const TYPE_LABELS = {
  PermissionSet: 'Permission Set',
  PermissionSetGroup: 'Permission Set Group',
  PublicGroup: 'Public Group'
};

const ACTION_LABELS = {
  assign: 'Assign',
  updateExpiration: 'Change expiration',
  unchanged: 'No change',
  addToGroup: 'Add to group',
  alreadyMember: 'Already a member'
};

/** Columns of the assignment dry run table (inspectorNativeChangeReview, issuesAfter 2). */
export const ASSIGNMENT_DRY_RUN_COLUMNS = [
  { key: 'user', label: 'User' },
  { key: 'target', label: 'Permission set or group' },
  { key: 'type', label: 'Type' },
  { key: 'action', label: 'Action' },
  { key: 'expiration', label: 'Expires' }
];

const expiryText = (date) => date || 'Never';

/**
 * Dry run rows from InspectorNativePermissionAssignment.previewAssignments. Needs attention:
 * changing the expiration date of an existing assignment (red when access gets shorter or becomes
 * permanent) and an expiration date that isn't in the future.
 * @param {Array} previews - [{ userLabel, targetLabel, targetType, action, currentExpirationDate, newExpirationDate }].
 * @param {string} today - Today as YYYY-MM-DD.
 * @returns {{ rows: Array, summary: { assigns, groupAdds, expirationChanges, unchanged } }}
 */
export function buildAssignmentDryRun(previews, today) {
  const summary = { assigns: 0, groupAdds: 0, expirationChanges: 0, unchanged: 0 };
  const rows = (previews ?? []).map((preview, index) => {
    const issues = [];
    const isGroup = preview.targetType === 'PublicGroup';
    const current = preview.currentExpirationDate || null;
    const next = preview.newExpirationDate || null;
    let expiration = { key: 'expiration' };
    let problem = false;

    if (preview.action === 'assign') summary.assigns += 1;
    else if (preview.action === 'addToGroup') summary.groupAdds += 1;
    else if (preview.action === 'updateExpiration') summary.expirationChanges += 1;
    else summary.unchanged += 1;

    if (!isGroup) {
      if (preview.action === 'updateExpiration') {
        if (!next) {
          issues.push('Removes the expiration date: the assignment becomes permanent.');
          problem = true;
        } else if (!current) {
          issues.push(`Permanent now; would expire on ${next}.`);
          problem = true;
        } else if (next < current) {
          issues.push(`Shortens access: ends on ${next} instead of ${current}.`);
          problem = true;
        } else {
          issues.push(`Extends the assignment from ${current} to ${next}.`);
        }
        expiration = { key: 'expiration', oldValue: expiryText(current), newValue: expiryText(next), problem };
      } else {
        expiration = { key: 'expiration', value: expiryText(preview.action === 'assign' ? next : current) };
      }
      if (next && today && next <= today && preview.action !== 'unchanged') {
        issues.push(`The expiration date ${next} isn't in the future, so the access would end right away.`);
        expiration = { ...expiration, problem: true };
      }
    }

    return {
      key: `${index}`,
      issues,
      cells: [
        { key: 'user', value: preview.userLabel ?? '' },
        { key: 'target', value: preview.targetLabel ?? '' },
        { key: 'type', value: TYPE_LABELS[preview.targetType] ?? preview.targetType },
        { key: 'action', value: ACTION_LABELS[preview.action] ?? preview.action },
        expiration
      ]
    };
  });
  return { rows, summary };
}
