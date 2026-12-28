# Testing Guide

**Version:** 3.0.0
**Last Updated:** 2025-12-14
**Test runner:** Jest

This document covers how to run Posterrama’s tests and validation scripts.

---

## Quick Start

### Daily development

```bash
npm test
npm run test:watch
npm run lint
npm run format
```

### Release readiness

```bash
npm run release:ready
npm run release:ready:fast
```

---

## Core Test Commands

### Unit/integration (Jest)

- Run all tests:

```bash
npm test
```

- Run with coverage:

```bash
npm run test:coverage
```

- Run a focused subset:

```bash
npm test -- devices
npm test -- mqtt
```

### Real browser

Opens the login, the admin home and the three displays in Chrome, against a started server and a made-up Plex, and looks for a visible poster and errors in the console:

```bash
npm run test:browser
```

It is not part of `npm test`. It uses the Chrome on your machine; set `CHROME_PATH` when that is somewhere else. With `BROWSER_TEST_PICTURES=/some/folder` it saves a picture of every page.

### Endurance

Shows whether Posterrama stays healthy for days: a real server with 1500 made-up titles, six imitated screens and two real display pages in Chrome, and faults that come and go (the media server away, slow or broken, screens without network, another library, restarts).

```bash
npm run test:endurance                                    # a minute or two: does the test itself work
node scripts/endurance.js --hours 24 --background --folder /some/empty/folder
node scripts/endurance.js report /some/empty/folder       # also while it runs
node scripts/endurance.js stop /some/empty/folder
```

`.github/workflows/endurance.yml` runs it every week for five hours, with twenty screens and a library of 20,000 films. The report is on the page of the run, and GitHub mails when something is wrong.

The report says whether memory, connections or files keep growing, and how long every fault took to recover from. Below about two hours it cannot say anything about memory. It has its own folder, port and settings, and uses a small part of one core. A computer that sleeps is no problem: the time that it slept does not count.

### Regression suites

- Full regression folder:

```bash
npm run test:regression
```

- Targeted regression runs:

```bash
npm run test:regression:contracts
npm run test:regression:config
```

---

## Security Regression Invariants

These tests are intended to prevent accidental security regressions when refactoring routes.

- **Admin auth boundary:** `__tests__/security/admin-auth-boundary.test.js` asserts that every `/api/admin/*` route definition includes admin auth middleware.
    - Optional tightening: require the auth middleware to appear before the handler (not just present in the argument list).

---

## Live Environment Validation

These scripts hit a running Posterrama server. Set `TEST_URL` if it’s not `http://localhost:4000`.

```bash
TEST_URL=http://localhost:4000 npm run test:contract:live
TEST_URL=http://localhost:4000 npm run test:performance
```

Update / create a performance baseline:

```bash
TEST_URL=http://localhost:4000 npm run test:performance:baseline
```

Smoke test a live server:

```bash
npm run test:smoke:live http://localhost:4000
```

---

## Release Readiness Script

`npm run release:ready` runs `scripts/master-test.sh` (multi-phase). It typically covers:

- Lint/format checks
- Config validation
- Test hygiene (focused/skipped tests, docs data validation)
- Jest test suite
- OpenAPI sync + validation
- Dependency hygiene and security audit

Some phases may depend on local-only files (for example `private/test-credentials.json`). If that file isn’t present, those checks may be skipped.

---

## Coverage Outputs

- Jest coverage: `npm run test:coverage`
- Generate the per-file coverage table:

```bash
npm run coverage:table
```

This writes `coverage/COVERAGE.md`. It is not kept in Git.

---

## Related Docs

- `SCRIPTS-OVERVIEW.md`
- `PERFORMANCE-BASELINE.md`
