# Scripts overview

What is in `scripts/`, and how to start it. Run everything from the project folder.

## Before a release

`npm run release:ready` runs `master-test.sh`: code quality, settings, packages, tests, health,
documentation and files, one after the other. It ends with 0 when nothing blocks a release, and lists
what it found. `npm run release:ready:fast` leaves out the whole test run with
coverage.

```bash
npm run version:set -- 4.7.0 # The new version, everywhere it is named
npm run release:ready
npm run release:patch        # Needs the maintainer's private/release-push.sh
```

## Checks

| Script                       | Command                            | What it does                                                                                                       |
| ---------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `master-test.sh`             | `npm run release:ready`            | Everything before a release, see above                                                                             |
| `health-check.sh`            | `npm run health`                   | Tools, settings, code quality, all tests and the security check. Asks no running server                            |
| `health-check-quick.sh`      | `npm run health:quick`             | Only the tools, the settings and ESLint                                                                            |
| `check-tests-clean.js`       | `npm run test:hygiene`             | Finds tests that are skipped, or that keep the others from running                                                 |
| `verify-swagger-docs.js`     | `npm run test:hygiene`             | Every route is in the API documentation, and the other way round. The work is in `lib/swaggerVerifier.js`          |
| `check-versions.js`          | `npm run version:check`            | Every place that names the version or the oldest Node.js agrees with `package.json`. `version:set` writes them     |
| `validate-config.js`         | `npm run config:validate`          | `config.json` fits `config.schema.json`                                                                            |
| `validate-config-example.js` | `npm run config:validate:example`  | The same for `config.example.json`                                                                                 |
| `validate-openapi.js`        | `npm run openapi:validate`         | `docs/openapi-latest.json` is a valid OpenAPI 3.0 document                                                         |
| `validate-runtime.js`        | `node scripts/validate-runtime.js` | The logger, the cache, the errors and the Plex helpers load and work                                               |
| `deps-unused.js`             | `npm run deps:unused`              | Finds packages that nothing uses                                                                                   |
| `security-audit-filtered.sh` | `npm run deps:security-audit`      | Fails on packages with a high or critical vulnerability, and when it could not check. Needs a network and `jq`     |
| `endurance.js`               | `npm run test:endurance`           | A server with made-up titles, screens and faults, for a minute or for days. Reports with `lib/endurance-report.js` |

## Checks of a running server

Set `TEST_URL` when it is not `http://localhost:4000`.

| Script                              | Command                            | What it does                                                                       |
| ----------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| `validation/api-contract-tests.js`  | `npm run test:contract:live`       | The endpoints answer in the expected form                                          |
| `validation/performance-monitor.js` | `npm run test:performance`         | Compares the speed with the baseline. `test:performance:baseline` writes a new one |
| `validation/smoke-test-live.sh`     | `npm run test:smoke:live -- <url>` | A quick look after an update                                                       |
| `test-memory.js`                    | `npm run perf:memory`              | Memory of the admin and the displays in a browser, always on `localhost:4000`      |

## Looking after an installation

| Script                        | Command                                               | What it does                                                                         |
| ----------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `manual-update.sh`            | `sudo bash scripts/manual-update.sh [version]`        | Updates by hand when updating from the admin does not work. Keeps settings and media |
| `reset-admin-password.js`     | `node scripts/reset-admin-password.js [new password]` | A new admin password. Without one it makes one up                                    |
| `generate-secrets.js`         | `node scripts/generate-secrets.js --session`          | A random secret for `.env`. Also `--hex`, `--base64` and `--all`                     |
| `deploy-production.sh`        | `./scripts/deploy-production.sh`                      | Starts Posterrama again in PM2 and saves the PM2 list                                |
| `restart-with-env.sh`         | `./scripts/restart-with-env.sh`                       | Starts Posterrama again in PM2 so that it reads `.env` again                         |
| `mqtt-republish-discovery.js` | `node scripts/mqtt-republish-discovery.js`            | Offers all screens to Home Assistant again                                           |
| `mqtt-cleanup-entities.js`    | `node scripts/mqtt-cleanup-entities.js [--dry-run]`   | Removes old entities from Home Assistant. The options are at the top of the file     |

## Making files

| Script                        | Command                               | What it does                                                   |
| ----------------------------- | ------------------------------------- | -------------------------------------------------------------- |
| `export-openapi.js`           | `npm run openapi:sync`                | Writes `docs/openapi-latest.json`, see `OPENAPI-WORKFLOW.md`   |
| `generate-icons.js`           | `npm run icons:generate`              | All icons and logos, from `public/icons/posterrama-icon.svg`   |
| `build-demo.js`               | `node scripts/build-demo.js [folder]` | The online demo, with the made-up library from `scripts/demo/` |
| `build-help.js`               | `node scripts/build-help.js [folder]` | The help of the website, from `public/help/help.html`          |
| `generate-coverage-table.js`  | `npm run coverage:table`              | `coverage/COVERAGE.md`, after `npm run test:coverage`          |
| `generate-release-summary.js` | `npm run release:summary`             | `private/release-check-summary.md`, from the last test results |
| `cleanup-test-artifacts.sh`   | `npm run test:cleanup`                | Removes files that tests left behind                           |

## Experiments

| Script                        | Command                                    | What it does                                                      |
| ----------------------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| `measure-tiered-cache.js`     | `node scripts/measure-tiered-cache.js`     | Compares the cache with and without its tiers                     |
| `poc-generate-motion-pack.js` | `node scripts/poc-generate-motion-pack.js` | A posterpack with a moving poster. Needs the development packages |
