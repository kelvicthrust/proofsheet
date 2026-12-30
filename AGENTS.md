# Proofsheet

Use README.md for project overview and usage, docs/tech/ for wire contracts, schemas, OpenAPI, and architecture, and docs/release.md for the release contract and workflow.

Node 26.15.x and pnpm 10.34.10. Run pnpm install --frozen-lockfile --ignore-scripts. Use pnpm generate before running source tests directly. JSON schemas and OpenAPI under docs/tech own the wire contracts. Generated files are ignored and replaced by scripts/generate.mjs.

Synchronized release version files: `package.json`, `packages/cli/src/protocol.ts`, and `skills/proofsheet/SKILL.md` (pinned `npx -y proofsheet-cli@<X.Y.Z>`). Never bump one without the others; `scripts/prepare-label-release.ts` updates all three together and `scripts/check-release-version.ts` enforces exact parity in CI and Release.

| Change | Focused checks | Final gates |
| --- | --- | --- |
| Docs and examples | Local links, JSON schema validation, relevant rendered pages | Check the affected packet and links |
| CLI, state, contracts | pnpm typecheck, pnpm lint and affected node --test tests/NAME.test.ts | pnpm build, pnpm format:check and relevant recovery tests |
| Browser or release | Build and run the focused Playwright path | pnpm test and pnpm test:browser, [D7 comparison](docs/tech/quality.md) and applicable parity cases |

Host, CLI and browser tests need native loopback and Unix socket access. Use isolated short PROOFSHEET_HOME paths and await owned teardown. No live agent sends or external publishing during tests. Keep proof of the exact candidate, executable version, inputs and checks. Never log access tokens. Revisions and approved decisions stay immutable. Installation, live pickup evidence and cutover are owner gates.
