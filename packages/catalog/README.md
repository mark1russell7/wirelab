# @wirelab/catalog

This package holds the catalog of wirelab: the browser clients of the wire protocols, as tables. A formula over the tables gives the order of the test campaign.

## The tables

Each table is one JSON file in `src/data`. A row names a row of another table by its key, as a foreign key does in SQL.

| Table | File | Key | What a row is |
| --- | --- | --- | --- |
| `families` | `families.json` | `order` | A group of protocols, as the catalog shows them. |
| `transports` | `transports.json` | `id` | A browser API that carries bytes, for example WebSocket or `fetch`. |
| `transportGlobals` | `transport-globals.json` | `transport`, `global` | A global name that shows the use of a transport, for example `WebSocket`. |
| `protocols` | `protocols.json` | `id` | A protocol or a codec, with its family, its spec and how a page speaks it. |
| `packages` | `packages.json` | `name` | An npm package of a client. |
| `packageProtocols` | `package-protocols.json` | `package`, `protocol` | A package speaks a protocol. |
| `packageLinks` | `package-links.json` | `from`, `relation`, `to` | A fork, a new name or a replacement. |
| `sources` | `sources.json` | `at`, `id` | One read of outside data at one time. |
| `registry` | `registry.json` | `package`, `source` | What the npm registry said about a package. |
| `usage` | `usage.json` | `package`, `source`, `metric` | One measure of the use of a package. |
| `moduleImports` | `module-imports.json` | `package`, `source` | The public files that name the client module of a package, and the manifests that name the package. |
| `repositories` | `repositories.json` | `id` | The home of the source of a package. The id is `owner/name` on GitHub. A closed source has the site of its vendor. |
| `packageRepositories` | `package-repositories.json` | `package` | The repository of a package, and the folder of the package in it. |
| `policies` | `policies.json` | `repository`, `topic`, `checked` | One rule of a repository on one topic, with the day of the check and the page that shows it. |
| `packageTransports` | `package-transports.json` | `package`, `transport`, `file`, `global`, `use` | A use of a transport global in a published file of a package, with its first line. |
| `dependencyTransports` | `dependency-transports.json` | `package`, `dependency`, `dependencyVersion`, `transport` | A transport that a package can use through a dependency, with the path of names to it. |

- The field `client` of a protocol is `library`, `native` or `none`. A protocol with `none` often has a gateway, which the field `gateway` names.
- A package with the field `runtime` set to `node` operates only on Node. It does not count for the field `client` of its protocols.
- `packumentModified` is the day of the last change of the registry document. A deprecation also changes it, so it is not the day of the last release.
- The policy topics are `ai`, `cla`, `security` and `contributions`. Each topic has its own set of values, in `POLICY_VALUES`.
- The topic `ai` gives the rule for contributions that an AI made: `none-stated`, `allowed`, `disclosure` or `refused`.
- The topic `cla` gives the agreement of a contributor: `none`, `dco` or `cla`.
- The topic `security` gives the private channel for a security fault: `github-advisory`, `email`, `platform` or `none-stated`.
- The topic `contributions` tells if the repository takes pull requests: `open`, `collaborators-only`, `archived`, `closed` or `unmaintained`. A `closed` source is not public, so only its vendor changes the code. An `unmaintained` repository has an owner who states that they keep no maintenance.
- A new check of a policy adds a row. The latest row of a topic gives the current rule.
- The workflow `transports.yml` scans the published files of each package with codeatlas. A new scan replaces the rows of each scanned package.
- The same workflow scans each package that a manifest names in `dependencies`, and the dependencies of each dependency. The field `path` has the shortest path, as `a > b`.
- The scan does not read `peerDependencies` and `optionalDependencies`.
- When the scan cannot read a dependency, the older rows whose path goes through it stay.
- `TRANSPORT_PROOFS` names transports that a scan must find. A trial of a pull request fails when one is not in its rows.
- The transports `iframe`, `jsonp` and `rtc-media` have no global name, so the scan does not find them.
- An observed row names its source. A new read adds a source and new rows, and the old rows stay. Thus the tables keep the history.

## The ledger

The ledger records the tests of the campaign, the faults that they find, and the state of each fix upstream.

| Table | File | Key | What a row is |
| --- | --- | --- | --- |
| `suites` | `suites.json` | `id` | A suite of tests, with what it tests: the clients, the servers or both. |
| `suiteProtocols` | `suite-protocols.json` | `suite`, `protocol` | A suite tests a protocol. |
| `runs` | `runs.json` | `at`, `id` | One run of a suite on one version of a package, in CI, with its counts. |
| `findings` | `findings.json` | `id` | One fault of one version of a package, with its kind and how the campaign found it. |
| `upstream` | `upstream.json` | `finding`, `at`, `state` | One change of the state of a finding upstream. The latest row is the current state. Each finding has a row. The states `report-waits` and `no-report` give their reason in `note`. |

- A run tests a package that speaks a protocol of its suite.
- A finding of a suite names its run. The run tested the same package.
- An issue, a pull request, a merge and a release each need their URL. A held fix and a private report have no URL.
- A security finding goes only through the private channel of the project. It does not go into a public issue.
- A security finding is in these public tables only after its advisory is public. Before that, it is only in the private repository `wirelab-held`.

## The bug classes

Each finding is an instance of a bug class. A probe of the class finds the same fault again, and each permutation of it, in each package of its formats. `docs/W26-RIG.md` tells how the rig starts the probes.

| Table | File | Key | What a row is |
| --- | --- | --- | --- |
| `formats` | `formats.json` | `id` | A wire format of the rig. One adapter of the rig writes each format. |
| `classes` | `classes.json` | `id` | A bug class: the rule that a client must obey, the oracle of a run, its security flag and its layer. |
| `classFormats` | `class-formats.json` | `class`, `format` | A class applies to a format. |
| `protocolFormats` | `protocol-formats.json` | `protocol`, `format` | The clients of a protocol read or write a format. |
| `classDimensions` | `class-dimensions.json` | `class`, `dimension`, `order` | One value of one dimension of a class. A probe examines the combinations of the values. |
| `findingClasses` | `finding-classes.json` | `finding`, `class` | A finding is an instance of a class, as its primary class or as a secondary class. |
| `probes` | `probes.json` | `class` | The probe of a class: planned, written or proven, with its file. |

- Each finding has exactly one primary class.
- Each class has a format, a dimension and a probe.
- Each protocol has a format. Each package has the formats `api-surface` and `package-files`, so no protocol has them.
- A class has the layer `wire` or `in-process`. A class with no `layer` has the layer `wire`. A class with the layer `in-process` gives its `layerReason`, and only such a class. The probe map of the rig reads the layer.
- A written or a proven probe names its file, and the file exists.
- A proven probe finds each known instance of its class again on the bad version. It passes on the fixed version.
- From `RIG_GATE_DAY` (2026-11-27), a finding is valid only when the probe of its primary class is proven. Thus each new fault comes with a probe of its class.
- A run of a class with the security flag `yes` gives its result only in private, until the disclosure.

## The check

`catalogProblems` gives one text for each problem, and `parseCatalog` throws an error that lists them. The import of the package checks the tables.

The fields, the keys and the references are data in `TABLE_SPECS`. `@mark1russell7/sqlite/tables` checks them first. The rules of the catalog run only when the tables have no such problem.

- Each field has a kind: a text, a value, an https URL, a day, a UTC time, a count, or a value of a set.
- A value is any text that is not empty. A space is also a value.
- A row with an unknown field is a problem. So is a duplicate key or a key that names a missing row.
- Each package speaks a protocol. Each protocol with the client kind `library` has a package, and the other protocols have none.
- `tableText` gives the canonical text of a file: the rows in the order of the key. A test holds each file in that form.

## The priority order

`priorityOrder` gives the packages in the order of the campaign, with the parts of each score.

1. For each measure, the latest value of a package comes from its newest source.
   - The measures of a package count all its users. When its field `entry` names a client module, the client share multiplies each value.
   - The client share is `moduleFiles / packageFiles` of the newest import counts, with the limit 1. A project can import a module in more than one file, so the share is an upper estimate.
2. The share of a package on a measure is `(rank - 0.5) / n` among the packages with that measure. Equal values get the mean rank. A share does not depend on the unit of the measure.
3. The reach of a package is the mean of its shares. A package with no measure goes last.
4. The chance that a fix lands multiplies the reach. Each factor of `LANDING` that applies multiplies the chance:
   - A deprecated package has the factor `LANDING.deprecated`, which is 0.1.
   - A package in an archived repository has the factor `LANDING.archived`, which is 0.1. A deprecated package does not get this factor too.
   - A package of an unmaintained repository has the factor `LANDING.unmaintained`, which is 0.1. Nobody releases a fix. A deprecated package does not get this factor too.
   - A dormant package has the factor `LANDING.dormant`, which is 0.1. Its npm document did not change for `DORMANT_DAYS` (3 years) before its registry source, so npm got no release in that time. A deprecated package, or a package of an archived or unmaintained repository, does not get this factor too.
   - A repository that takes pull requests only from its collaborators has the factor `LANDING.collaboratorsOnly`, which is 0.3. The issue links the fix branch, and a maintainer must apply the fix.
   - A package with a closed source has the factor `LANDING.closed`, which is 0.2. The fix goes to the vendor as a report with no fix branch, and only the vendor can apply it.
   - A repository that refuses contributions that an AI made has the factor `LANDING.aiRefused`, which is 0.2. The fix stays held until the rule changes.
   - A repository with a CLA has the factor `LANDING.cla`, which is 0.5. The fix stays held until Mark decides about the CLA.

The ranks come from `ranks` of `@mark1russell7/rigor-statistics`.

## A new read of the measures

`addReadings` adds a new source and one usage row for each reading. The old rows stay.

- The workflow `measures.yml` starts `scripts/measures.ts` in CI. The script reads the four measures of each package through polite-crawler.
- The sources are the npm downloads API, the dependents of deps.dev, the hits of jsDelivr and the code search of GitHub. Each is free.
- The code search gives the import counts of each client module. A refused or incomplete search writes no row, so the older counts stay.
- The workflow keeps the new `sources.json`, `usage.json` and `module-imports.json` as an artifact. Commit them in a pull request.
- Each Tuesday, a scheduled run reads all packages. When the tables change, it pushes them to a new branch `measures/<date>-<run id>`.
- A workflow of this repository cannot open a pull request. Open it from that branch, with the link in the summary of the run.
- The summary of the run gives the packages without a repository, by weekly downloads. This list gives the order of the next batch of policy checks.
