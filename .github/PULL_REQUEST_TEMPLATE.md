## What changed

<!-- What the change does, from a user's point of view. Link the issue it closes: "Closes #123". -->

## How it was tested

<!-- Org type (scratch, Developer Edition, sandbox) and the steps you ran. Screenshots for UI changes. -->

## Checklist

- [ ] `npm run test:unit` passes
- [ ] Apex tests pass in an org (`sf apex run test --wait 20`), if Apex changed
- [ ] `CHANGELOG.md` has a line under **Unreleased**
- [ ] `APP_VERSION` in `inspectorNativeApp.js` bumped, if this is a release
- [ ] New tools: tab metadata record, `TABS` entry, permission set access, Jest tests for `*Utils`
- [ ] Tools that write show a dry run and write only on an explicit Save/Apply
- [ ] Docs (`README.md`, `docs/ARCHITECTURE.md`) updated if behaviour changed
