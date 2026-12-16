# Changelog

## Unreleased

- **New: Debug Logs** (Org Info). Turn on debug logging for a user, or set log levels for an Apex
  class or trigger, with two ready-made debug levels (Detailed and Light) and a duration up to 24
  hours; extend or turn off running trace flags. The log list shows what each log actually ran
  (classes, triggers, flows, anonymous Apex), its first error and its debug/SOQL/DML counts, and
  how much of the org's 1,000 MB log storage is used; filter by user, text or errors, with auto
  refresh. Logs made only by this app are hidden unless you ask for them. Open a log for an overview (errors, limit use), a tree of what ran with times, debug
  output, queries with repeated ones first, DML, and the full log with search and "Show in log".
  Download or delete logs. Needs View All Data. Changes are recorded in Audit Logs.
- The Apex tests now pass in a newly created org and in orgs in other languages.
- **Less sideways scrolling, and no more accidental "back" from a trackpad swipe.**
  - While the app is open, a sideways swipe never turns into browser back/forward. Wide tables
    scroll inside their own area, with a shadow on the edge that has more columns.
  - Long tables (Permission Risk, Audit Logs, Schema Explorer, FLS Matrix, Picklist Manager, Data
    Masking) are capped at the window height with a sticky header, so the horizontal scrollbar and
    column names stay on screen. FLS Matrix, User Comparison and the Data Masking preview keep
    their first column in place while scrolling sideways.
  - Fewer, wrapping columns: Permission Risk shows the expiry under "Held For"; Audit Logs puts the
    user under the date; Schema Explorer shows the API name under the label and the referenced
    object under the type; User Comparison and Translation Finder wrap long values.
  - Field Creator turns each field into a card when there isn't room for the table, instead of
    needing 800 pixels.
  - "Hide menu" (top of the left menu) gives the tools the full width; "Compact tables" (bottom of
    the menu) tightens every table. Both are remembered.
- **Columns menu** in Permission Risk and Schema Explorer to hide columns you don't need.
- **Filters are remembered** per tool: Permission Risk (thresholds, filters, sort, columns), Audit
  Logs (tool, status, section, "only mine") and Schema Explorer (last object, columns).
- **Shorter introductions**: Permission Risk, Impact Analysis and Translation Finder show one line,
  with the details behind "How this works" (remembered when opened).
- Filter rows of Permission Risk, Audit Logs and Schema Explorer stay visible while scrolling.
- **Search in long dropdowns.** Object and field pickers in every tool, picklist values in Create
  Records, the column mapping, Field Creator's field type, Impact Analysis' metadata type and field,
  and the Permission Risk and Audit Logs filters now filter as you type, like the name search in
  Impact Analysis. Arrow keys and Enter pick an entry; object and field lists show the API name
  beside the label. The lists are no longer cut off inside tables. Short lists (status, operator,
  sort direction and similar) stay plain dropdowns.
- **FLS Matrix remembers** the object and the permission sets you picked. Its checkboxes say which
  field, permission and permission set they belong to when read by a screen reader. The picker
  button is shorter ("Hide Picker"), so the buttons fit beside the summary.
- **Change Review** opens the list of unchanged-but-checked rows by itself when it is short (10 or
  fewer) and nothing needs attention.
- Fixes found while testing in the browser:
  - The left menu no longer shrinks to half the window height on first load, and stays put while
    scrolling.
  - Data Masking shows "original → masked" without splitting the arrow onto its own line.
  - Picklist Manager's Active switch no longer prints "Active"/"Inactive" beside every value.
  - Create Records: cells you can't edit (Id, dates set by Salesforce) aren't marked required, cells
    have a name for screen readers, and the table view's cell borders are lighter.
  - Permission Risk: long usernames wrap, dates stay on one line, and the note under the table has
    its missing space back. Same fix for the Tab Settings text.
  - The Columns button is no longer announced twice.
  - FLS Matrix's save review showed a field's Edit change under "Create"; it's now under "Edit".
  - A search dropdown now shows a value that isn't one of its options (for example "Transport" pasted
    into Create Records' Industry), so you can see what needs fixing next to the red cell.
- **Re-recorded demo and setup videos** for the current app: the new Create Records check, the
  search dropdowns, Impact Analysis in both directions, the review steps before saving, and Audit
  Logs. The project site has an Audit Logs section and counts seventeen tools.

- **New: Impact Analysis covers all metadata the Dependency API tracks, in both directions.** Pick a
  metadata type (Object, Field, Apex Class, Trigger, Flow, Lightning Web Component, Aura Component,
  Visualforce, Custom Label, Static Resource, Lightning Page, Button or Link, Field Set, Validation
  Rule, Record Type, Quick Action, Global Value Set, Tab, App, Email Template, Permission Set and
  Group, Profile, Queue, User), then search for its name, then, for objects, a field. "Where is it
  used?" lists what references it; "What does it use?" lists what it references.
  - Whole-object analysis works for standard objects too, and covers every custom field on the
    object, naming the fields each result touches.
  - A field analysis also lists what works with the object without naming the field (for example a
    Flow that creates its records, which fails once the field is required).
  - Every result links to the component: Flow Builder, App Builder, Object Manager or Setup.
  - Flows are analysed through all their versions, because Salesforce records dependencies on the
    version that made them, not always the active one.
  - Standard fields, which the Dependency API doesn't track, get a clear note and their object's
    references instead of an error. Results can be filtered and exported as CSV.
- **New: Audit Logs** (Users & Security). "Inspector Changes" lists every save made through this
  app's tools (records saved, deleted or masked, fields created, picklist values, field access,
  permission assignments) with who, when, and the result of each item; entries are stored in the new
  Inspector Native Audit Log object. "Setup Audit Trail" shows Salesforce's own Setup changes for the
  last 180 days. Both have date, tool or section, status and text filters and a CSV export. Users see
  their own changes; the Admin permission set sees everyone's.
- Issue and pull request templates, tags and GitHub releases for every version, and a release
  workflow that publishes a release from this changelog when a version tag is pushed.
- **New: choose which permissions Permission Risk checks.** The dangerous permissions and their risk
  level are now records of the **Inspector Native Risky Permission** custom metadata type
  (Permission Name, Risk Level, Description, Is Active), so you can add, re-rate or switch off a
  permission in Setup without a deploy. The 34 built-in permissions ship as records. Permissions
  that don't exist in the org are named in a warning instead of being skipped silently.
- **New: Create Records and Data Export & Query check every save in the grid itself.** After an
  import (or when you click "Check N Rows") the existing records are read again and each row shows
  what saving it would do: New, Update, No changes or Can't be saved. Problem cells are red, with an
  i icon whose tooltip explains the problem: values that didn't import, picklist values that don't
  exist, fields that would be cleared, renamed records, required fields missing on new records, rows
  that match several records or update the same record. Changed fields show the current value
  struck through under the new one. "Show only these rows" lists just the rows that need attention.
  The button then reads "Save N Records" and writes exactly what was shown; editing a row asks for
  a new check first. The check can be downloaded as CSV, and deleting selected rows has its own dry
  run.
- Create Records is simpler: after an import the grid shows only the imported fields (plus match
  fields and fields with a problem). "Add Field" adds another one; "View All Fields" / "Hide Unused
  Fields" switch between the two. The separate save-options screen is gone: "If a row fails" sits
  next to the Save button. Required fields only block new records, not updates.
- **Fixed:** changing the Layout in Create Records after picking one (for example while choosing
  match fields) didn't load the new layout. It now switches and keeps the rows.
- **New: dry runs in FLS Matrix, Permissions and Groups, and Field Creator.** Each now shows a
  review table before anything is written, with the same layout: changes that need attention first,
  in red, and the rest collapsed below.
  - FLS Matrix: "Save" first lists every permission and field-access change, flagging removals,
    View All / Modify All grants and the object Read access that is added automatically.
  - Permissions and Groups: "Review Changes" lists each user and permission set or group with the
    action (assign, change expiration, add to group, already assigned). Assignments that would lose
    their expiration date, become temporary or expire sooner are flagged.
  - Field Creator: "Review Fields" lists the fields with their field permissions, flagging API
    names that already exist, names repeated in the list, fields visible to admins only, and
    permission sets without object access.
- **Fixed:** updating existing records from an import wrote every column on the layout, so fields
  not in the file were blanked and Owner was set to the importer. Updates now write only the
  fields the row supplies that actually change. Blank imported cells leave the current value alone
  unless "Clear fields where the imported cell is blank" is checked.
- **Fixed:** match fields compared text case-sensitively, so matching rows became duplicates. A row
  that matches several records is now skipped instead of updating the first one.
- Errors are shown on the page in a red box, as a numbered list, instead of in a toast. Validation
  errors are grouped per row ("Row 1: Active, SLA — Complete this field.").

- The demo and setup videos now have a spoken voiceover (Kokoro, open-source text-to-speech). The picture
  pauses briefly where the narration needs more time, so both videos are a little longer.
- Added a security policy (private vulnerability reporting) and a CI workflow that runs the Jest
  tests on every push and pull request.
- `jsconfig.json` and editor settings are no longer tracked; they are generated per machine.
- **New: Salesforce Inspector Native Admin permission set.** Assign it with the base permission set
  to people who administer the org with the app. It adds Customize Application, Modify Metadata,
  Manage Profiles and Permission Sets, Assign Permission Sets and View Setup, with no object or
  record access.
- Admin tools check the user's permissions first and name the missing permission (and the Admin
  permission set) instead of failing with a platform error.
- **Fixed:** Field Creator, Picklist Manager and Impact Analysis failed for users without View All
  Data or Modify All Data, because the Tooling API hides `CustomField` from them. Field Creator and
  Picklist Manager now use the Metadata API, and Impact Analysis looks up Ids through
  `FieldDefinition`/`EntityDefinition`.
- **Fixed:** Impact Analysis named fields, validation rules, field sets, buttons and record types
  without their object ("Level" instead of "Contact.Level"), and merged same-named fields on
  different objects into one result. Users without View All Data still see the bare name for fields.
- **Fixed:** Translation Finder results were hard to tell apart. Each now shows where it lives
  ("Account › Clean Status", with `Account.CleanStatus` under it), matches on one field sit
  together, picklist values show their API name when it differs from the label, and picklists on
  Setup objects Translation Workbench can't translate (Apex Class, User License, Site...) are left out.
- **Fixed:** deleting or editing a record you have no sharing access to said "Unknown error". It
  now says you don't have permission and who usually does. Edit and Delete are disabled, with a
  note, on objects you can't edit or delete.
- **Fixed:** Create Records rejected website values without `https://` (such as `example.com`), with
  the error "Website — null". URL fields now accept any text, as Salesforce does.
- Data Export & Query shows up to 10,000 rows (was 200), 100 per page. Data Masking handles up to
  10,000 records per run (was 200).
- In orgs with Translation Workbench on, Salesforce requires Manage Translation alongside Customize
  Application, so the Admin set needs it added before deploying. Orgs without Translation Workbench
  reject that permission, so the set doesn't include it; the README shows the lines to add.
- Code comments describe what the code does, without history.
- Re-recorded the demo and setup videos against the current version. The setup video assigns the
  bundled Admin permission set instead of editing system permissions by hand.
- The demo video's Create Records, Field Creator, Permissions and Groups and FLS Matrix parts were
  re-recorded to show the new checks and dry runs.

## 0.9.0 - 2026-12-03

- **New: Permission Risk** (Users & Security). Lists every active user holding one of 34 dangerous
  system permissions (Modify All Data, Author Apex, Manage Users, View All Data, Export Reports...),
  how they got it (profile, permission set or permission set group) and for how long. Each grant is
  rated red, amber or green: red when a non-admin has held a critical or high permission longer than
  the threshold with no expiry date. Thresholds ("too long", "dormant") are adjustable. Includes
  filters, sorting and a CSV export. Salesforce's own system users are hidden by default. Needs View
  Setup and Configuration.
- **Data Export & Query** replaces the Query Records and Data Export tabs, with two inner tabs:
  - **SOQL Query**: an editor with suggestions as you type, like Salesforce Inspector. It suggests
    objects, fields and relationships, functions and keywords, and picklist values, date literals and
    booleans after an operator. Recent queries are kept. Ctrl/⌘+Enter runs the query.
  - **Query Builder**: point and click. Pick an object and fields, give each field a function (COUNT,
    COUNT_DISTINCT, SUM, AVG, MIN, MAX) or Group by, and add filters, a sort and a limit. A live SOQL
    preview can be run or opened in the editor.
  - Aggregate and `COUNT()` queries now work. **Export all rows** downloads every matching record
    (up to 50,000), paging by Id.
- **Fixed:** the query results grid showed "Select an Option" instead of the value in picklist
  columns.
- **Fixed:** Field Creator didn't apply field permissions chosen in its Permissions dialog, so new
  fields stayed invisible. It also offered a Length setting for Email, Phone and URL fields, which
  Salesforce rejects.
- **Fixed:** Field Creator picklists are created with their values (restricted value set).
- **Fixed:** Create Records' Required Only layout left out Account Name in Person Accounts orgs.
- **Fixed:** CSV import detects comma, semicolon or tab separators and maps headers by field label
  as well as API name. The results CSV now has a "Record Name" column.
- **Fixed:** Data Masking no longer fills fields that were blank.
- **Fixed:** Translation Finder skips History, Share, Feed and Change Event objects, and picklists
  whose values are object or field API names.
- **Fixed:** Impact Analysis offers "Whole object" only for custom objects, the only ones the
  Dependency API supports.
- **Fixed:** GraphQL errors returned alongside data are now reported instead of being ignored.

## 0.8.1 - 2026-10-30

- **FLS Matrix:** saving Account access in an org with Person Accounts no longer fails with "Read
  Account depends on Read Contact". Contact Read is now granted alongside Account Read, as Setup
  does.
- **FLS Matrix:** saving object access for a permission set with no access yet, with every box
  left unchecked, no longer fails with "You must enable at least one permission".
- **User Comparison:** no longer lists each user's internal profile permission set (shown as a raw
  Id like `00e...`) among their permission sets.
- **Picklist Manager:** the "Global Value Set" error now carries its message to Apex callers too.
- Docs: a setup video and expanded Install steps on the project site (assigning access, granting
  admins Customize Application and Assign Permission Sets, hiding tools). Public groups need the
  right to manage groups (normally Manage Users); there's no "Manage Public Groups" permission.
- Apex tests now pass in any org: they use standard fields instead of custom fields that only
  existed in the original dev org, and cover Person Accounts orgs.

## 0.8.0 - 2026-10-29

First standalone release, split out from a larger monorepo of Lightning components.

- Sixteen tools in four sections: **Data** (Create Records, Query Records, Data Export, Data
  Masking), **Schema** (Schema Explorer, Relationship Map, Field Creator, Picklist Manager, Impact
  Analysis, Translation Finder), **Users & Security** (Permissions and Groups, FLS Matrix, Org
  Chart, Record Access Inspector, User Comparison) and **Org Info** (Limits and Licenses).
- Per-tool visibility through the `Salesforce_Inspector_Native_Tab__mdt` custom metadata type.
