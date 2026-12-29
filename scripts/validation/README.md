# Live checks

These scripts ask a server that is running. They use `http://localhost:4000`, unless told otherwise.
Run them from the project folder:

```bash
TEST_URL=http://localhost:4000 npm run test:contract:live # Do the endpoints answer as expected
TEST_URL=http://localhost:4000 npm run test:performance   # Is it as fast as before
npm run test:smoke:live http://localhost:4000             # A quick look after an update
```

Checks that need no server are `npm run config:validate`, `npm run config:validate:example`,
`npm run openapi:validate` and `npm run test:hygiene`.
