export PATH := './node_modules/.bin:' + env_var('PATH')

default:
    @just --list

compile:
    tsc --build
    tsc -b integration-tests/tsconfig.json

eslint *OPTIONS:
    eslint --config tool-configurations/eslint.config.js . .github --cache --cache-location './target/.eslintcache' --cache-strategy content --max-warnings 0 {{OPTIONS}}

eslint-fix: (eslint '--fix')

lint-filename:
    ls-lint -config tool-configurations/ls-lint.yml

lint-dependencies:
    depcruise source tool-configurations --config tool-configurations/dependency-cruiser.config.js

lint-unused-code:
    knip --config tool-configurations/knip.json

lint-duplication:
    jscpd source --config tool-configurations/jscpd.json

lint: eslint lint-filename lint-dependencies lint-unused-code lint-duplication

lint-fix: eslint-fix

test-unit:
    mt target/build/source

test-unit-with-coverage: compile
    c8 --config tool-configurations/c8.json mt target/build/source

test-types:
    tstyche --config tool-configurations/tstyche.json

test-integration: compile
    mt target/build/integration-tests

test: test-unit-with-coverage test-types test-integration

packtory-dry-run: compile
    packtory publish --config tool-configurations/packtory.config.js

packtory-publish: compile
    packtory publish --config tool-configurations/packtory.config.js --no-dry-run

release-gate: compile
    github-release-gate --config tool-configurations/packtory.config.js
