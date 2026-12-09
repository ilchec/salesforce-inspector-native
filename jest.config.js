const { jestConfig } = require('@salesforce/sfdx-lwc-jest/config');

module.exports = {
  ...jestConfig,
  // CSS-only modules have no .js for the LWC resolver to find; point Jest at the stylesheet.
  moduleNameMapper: {
    '^c/inspectorNativeTableStyles$': '<rootDir>/main/default/lwc/inspectorNativeTableStyles/inspectorNativeTableStyles.css'
  },
  modulePathIgnorePatterns: ['<rootDir>/.localdevserver']
};
