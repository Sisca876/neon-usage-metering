# neon-usage-metering

[![CI](https://github.com/Sisca876/neon-usage-metering/actions/workflows/ci.yml/badge.svg)](https://github.com/Sisca876/neon-usage-metering/actions/workflows/ci.yml)

Neon usage metering sample with PGlite CI.

See [ARTICLE.md](ARTICLE.md) for the article, [meter.js](meter.js) for the implementation, and [test.js](test.js) for the test.

## Run the test

```sh
npm install
npm test
```

The test uses [PGlite](https://pglite.dev/) (`@electric-sql/pglite`) as an in-process Postgres, so no Neon database or credentials are needed to run it. GitHub Actions runs the same test on every push and pull request (see [`.github/workflows/ci.yml`](.github/workflows/ci.yml)).
