# docs package tests

Specs the docs package runs on its own parser of the test suite. spec-prose.test.ts checks that every spec file, `describe` and `test` carries the doc comment its internals page shows, and that every test area has a README for its intro page (#1969, #2370). It is a unit spec for agents' own use and never runs in CI (#2361).
