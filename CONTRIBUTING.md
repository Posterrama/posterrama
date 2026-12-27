# Contributing

Thanks for helping. A clear bug report is just as welcome as code. For a question or a loose idea, start in [Discussions](https://github.com/Posterrama/posterrama/discussions). Planning something big? Open an issue first, so we can agree on the direction.

## Set up

You need Node.js 22.13 or newer.

```bash
git clone https://github.com/Posterrama/posterrama.git
cd posterrama
npm install
npm start
```

Posterrama then runs on <http://localhost:4000>, with the settings at `/admin`.

## Check your change

```bash
npm test                 # all tests
npm run lint             # ESLint
npm run format           # Prettier, writes the changes
npm run type-check       # TypeScript, without output
npm run test:hygiene     # clean tests and API docs
```

The same checks run on GitHub for every pull request, on Node.js 22, 24 and 26. `CI passed` has to be green before a change can be merged.

- A fix comes with a test that fails without it.
- Changed an API route? Run `npm run openapi:sync` and commit the new `docs/openapi-latest.json`.
- Changed the configuration? Update `config.schema.json` and `config.example.json` together.
- Never commit tokens, server addresses or your own `config.json`.

## Find your way

[docs/INDEX.md](docs/INDEX.md) lists the developer documentation. Good places to start:

- [Frontend architecture](docs/FRONTEND-ARCHITECTURE.md)
- [Adding a media source](docs/ADDING-A-SOURCE.md)
- [Testing](docs/TESTING.md)

## Pull requests

Branch from `main`, keep one subject per pull request, and say what you could not test. For something visible, add a screenshot.

Found a security problem? Report it privately, as [SECURITY.md](SECURITY.md) describes.

By contributing you agree that your work is published under the GPL-3.0-or-later.
