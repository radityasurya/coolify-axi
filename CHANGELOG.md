# Changelog

## [0.1.9](https://github.com/radityasurya/coolify-axi/compare/v0.1.8...v0.1.9) (2026-12-25)


### Features

* app task and db backup commands ([6bdfc60](https://github.com/radityasurya/coolify-axi/commit/6bdfc605c11a61a4c92c3288418d288c39dba4da))
* app task and db backup commands ([b5c0d23](https://github.com/radityasurya/coolify-axi/commit/b5c0d233caf098e1d1172cab49c68d9207556a19))
* **app:** container labels, domain --clear, db create --destination, richer app get ([6eb27cc](https://github.com/radityasurya/coolify-axi/commit/6eb27ccda4217f54757a927344966bed648b26c8))


### Bug Fixes

* read the backup time from the file name ([495854d](https://github.com/radityasurya/coolify-axi/commit/495854d8946bdff9f77546743de64d8fd4cae83b))

## [0.1.8](https://github.com/radityasurya/coolify-axi/compare/v0.1.7...v0.1.8) (2026-10-17)


### Features

* **app:** add --build-secrets and --inject-build-args to app set ([a234b2a](https://github.com/radityasurya/coolify-axi/commit/a234b2a9e2db7ace6282d53280ae21cd2715da54))

## [0.1.7](https://github.com/radityasurya/coolify-axi/compare/v0.1.6...v0.1.7) (2026-10-17)


### Features

* **app:** pass --destination to app create ([6540c5b](https://github.com/radityasurya/coolify-axi/commit/6540c5bff77f3053e61027b739e283b8f6c09bd2))
* **app:** pass --destination to app create ([f7fe205](https://github.com/radityasurya/coolify-axi/commit/f7fe205a28f3a7e37b6c8272e539ba5cb561cabb))

## [0.1.6](https://github.com/radityasurya/coolify-axi/compare/v0.1.5...v0.1.6) (2026-10-16)


### Features

* **app:** set build pack and Dockerfile location ([d136290](https://github.com/radityasurya/coolify-axi/commit/d136290af3a631723be47734eff6daf7278ecc08))
* **db:** create mariadb and mysql databases ([f6af09a](https://github.com/radityasurya/coolify-axi/commit/f6af09a900790eae95c2951754874ce92a2fa761))
* MariaDB/MySQL create and build-pack switch ([fdb6b4a](https://github.com/radityasurya/coolify-axi/commit/fdb6b4ae95f053dfeea15bb0da6c461feef20499))

## [0.1.5](https://github.com/radityasurya/coolify-axi/compare/v0.1.4...v0.1.5) (2026-10-16)


### Features

* **app:** set compose-service domains and create from a deploy key ([a8b6f9f](https://github.com/radityasurya/coolify-axi/commit/a8b6f9f01ee5529ec551d7c20b03078f8e45d9ce))
* **service:** set sub-service domains with service domain ([274fd42](https://github.com/radityasurya/coolify-axi/commit/274fd42bf024f4353fda60005f4597252e8ab63a))

## [0.1.4](https://github.com/radityasurya/coolify-axi/compare/v0.1.3...v0.1.4) (2026-10-11)


### Features

* add app set, env set/delete, app create, and db create ([8a58970](https://github.com/radityasurya/coolify-axi/commit/8a589707ed7603d189a2b7457b147986c9b0c84b))
* add REST client and log redaction, collapse, and summary helpers ([9284e07](https://github.com/radityasurya/coolify-axi/commit/9284e072214d089a15c0bbcba2c8707a7230e3c7))
* close raw CLI gaps with redacted diagnostics and write commands ([8d97f61](https://github.com/radityasurya/coolify-axi/commit/8d97f6158c854576c55d3d4ceb70b9b46ca92c9e))
* **deploy:** add history, logs, watch, and run --wait; fix app logs ([312cdbb](https://github.com/radityasurya/coolify-axi/commit/312cdbbe4e99aff7fa197588510c7bd8ab433e0e))
* **env:** show shared-variable references, mask every other value ([042bbbb](https://github.com/radityasurya/coolify-axi/commit/042bbbb49c6b2a934e97b6aa9a8d1445cb234eb0))
* **project:** add project list and project get ([042bbbb](https://github.com/radityasurya/coolify-axi/commit/042bbbb49c6b2a934e97b6aa9a8d1445cb234eb0))
* **service:** clone a service end to end through coolify-axi ([62c1188](https://github.com/radityasurya/coolify-axi/commit/62c11882048211c8defc95f8b9c027a7a2fbd3dd))
* **service:** clone a service end to end through coolify-axi ([042bbbb](https://github.com/radityasurya/coolify-axi/commit/042bbbb49c6b2a934e97b6aa9a8d1445cb234eb0))
* **shared-env:** list shared variable keys without values ([042bbbb](https://github.com/radityasurya/coolify-axi/commit/042bbbb49c6b2a934e97b6aa9a8d1445cb234eb0))


### Bug Fixes

* agent-experience polish for deploy help, health path error, log arrays, app logs hint ([2ad760a](https://github.com/radityasurya/coolify-axi/commit/2ad760acc3f042c81511013f26fde562bee355b3))
* **app:** report a successful start, stop, or restart as success ([042bbbb](https://github.com/radityasurya/coolify-axi/commit/042bbbb49c6b2a934e97b6aa9a8d1445cb234eb0))
* close secret leak paths found in final-gate review ([b508cb5](https://github.com/radityasurya/coolify-axi/commit/b508cb55a0494e8b12b6e3f6de87b279e53fd522))
* **service:** report a successful start, stop, or restart as success ([042bbbb](https://github.com/radityasurya/coolify-axi/commit/042bbbb49c6b2a934e97b6aa9a8d1445cb234eb0))

## [0.1.3](https://github.com/radityasurya/coolify-axi/compare/v0.1.2...v0.1.3) (2026-09-22)


### Features

* add service lifecycle commands (create, delete, start, stop, restart, env) ([#4](https://github.com/radityasurya/coolify-axi/issues/4)) ([83c4d22](https://github.com/radityasurya/coolify-axi/commit/83c4d22f3316a9522b25453a715b3714b8210e36))
* app domain and env writes ([f92884a](https://github.com/radityasurya/coolify-axi/commit/f92884a38c411441ce402ee78d40591cf153944a))
* coolify-axi — AXI-compliant Coolify CLI ([194fe13](https://github.com/radityasurya/coolify-axi/commit/194fe1341ff212981c11298c89159efb188bcf1e))


### Bug Fixes

* add repository, homepage, and bugs metadata ([e223f8d](https://github.com/radityasurya/coolify-axi/commit/e223f8d3173d354548a3f0fa67b89df47e289c7d))
* raise NOT_FOUND on a lookup miss for db, service, and server ([ebfe68a](https://github.com/radityasurya/coolify-axi/commit/ebfe68a2234a59cf48b6c72e56fa2e46ac4428b6))
* run the test suite on Node 20 ([3f1a2cb](https://github.com/radityasurya/coolify-axi/commit/3f1a2cb22932b76fa2eb4b657296fd0ff2adfccd))

## [0.1.2](https://github.com/radityasurya/coolify-axi/compare/v0.1.1...v0.1.2) (2026-09-22)


### Features

* add service lifecycle commands (create, delete, start, stop, restart, env) ([#4](https://github.com/radityasurya/coolify-axi/issues/4)) ([83c4d22](https://github.com/radityasurya/coolify-axi/commit/83c4d22f3316a9522b25453a715b3714b8210e36))
* app domain and env writes ([f92884a](https://github.com/radityasurya/coolify-axi/commit/f92884a38c411441ce402ee78d40591cf153944a))


### Bug Fixes

* raise NOT_FOUND on a lookup miss for db, service, and server ([ebfe68a](https://github.com/radityasurya/coolify-axi/commit/ebfe68a2234a59cf48b6c72e56fa2e46ac4428b6))

## [0.1.1](https://github.com/radityasurya/coolify-axi/compare/v0.1.0...v0.1.1) (2026-09-02)


### Features

* coolify-axi — AXI-compliant Coolify CLI ([e11df7c](https://github.com/radityasurya/coolify-axi/commit/e11df7c55a0a3d931db139c55e81a31fb0d00c98))


### Bug Fixes

* add repository, homepage, and bugs metadata ([c5e263c](https://github.com/radityasurya/coolify-axi/commit/c5e263cff2b36ab18f9c0186e064f57cc253b5c3))
* run the test suite on Node 20 ([e2120aa](https://github.com/radityasurya/coolify-axi/commit/e2120aa4aed839c874c3448d50b551dd2ae3d5b1))
