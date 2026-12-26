'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');

const PACKAGE_NAME = 'settings-tui';

// Match stable SemVer tags only, not branch names, prereleases or loose prefixes.
function releaseVersion(ref, npmPackage, cargoMetadata, manifestPath) {
  const match = /^refs\/tags\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(ref || '');
  if (!match || match[0] !== ref) throw new Error('Release requires an exact vX.Y.Z Git tag.');
  const version = match[1];

  if (npmPackage?.name !== PACKAGE_NAME || npmPackage.version !== version) {
    throw new Error('Git tag must match the settings-tui npm package name and version.');
  }

  const cargoPackages = cargoMetadata?.packages;
  const matches = Array.isArray(cargoPackages)
    ? cargoPackages.filter(pkg => pkg?.manifest_path === manifestPath)
    : [];
  if (matches.length !== 1 || matches[0].name !== PACKAGE_NAME || matches[0].version !== version) {
    throw new Error('Git tag must match the root settings-tui Cargo package name and version.');
  }
  return version;
}

if (require.main === module) {
  try {
    const version = releaseVersion(
      process.env.GITHUB_REF,
      JSON.parse(readFileSync('package.json', 'utf8')),
      JSON.parse(readFileSync(0, 'utf8')),
      path.resolve('Cargo.toml')
    );
    process.stdout.write(version + '\n');
  } catch (error) {
    console.error('Release preflight failed: ' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { releaseVersion };
