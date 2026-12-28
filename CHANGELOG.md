# Changelog

## [2.7.0](https://github.com/diplodoc-platform/infra/compare/v2.6.0...v2.7.0) (2026-12-28)


### Features

* retry macOS jobs cancelled before runner allocation ([1187692](https://github.com/diplodoc-platform/infra/commit/11876927b42dcc99c16c53d24b8089907d36ff5f))
* track distribution PRs in a live infra issue ([d34bd98](https://github.com/diplodoc-platform/infra/commit/d34bd980127925561db5ba41f2a97de2e0e03e38))


### Bug Fixes

* align published internal dependencies in transitive Morning groups ([b12fa9a](https://github.com/diplodoc-platform/infra/commit/b12fa9a66dc68d5d6187a9a3ea188e146c8232be))
* allow independent manual integrations alongside Morning ([1b4828c](https://github.com/diplodoc-platform/infra/commit/1b4828c7872d4a9e9bd5bc34a7c9afbf579d25ae))
* retry unassigned macOS jobs while Morning waits for source CI ([5f9b556](https://github.com/diplodoc-platform/infra/commit/5f9b556692b71a376e21da4b3005d5f427f61fbb))
* stream macOS retry requests and link new attempts in the summary ([ac676c4](https://github.com/diplodoc-platform/infra/commit/ac676c49924fc09393afef19980e79266295a380))

## [2.6.0](https://github.com/diplodoc-platform/infra/compare/v2.5.0...v2.6.0) (2026-12-21)


### Features

* **deps:** batch independent low and medium risk groups in Morning ([df22b3c](https://github.com/diplodoc-platform/infra/commit/df22b3c24de3a7eb14255697a9ec026bb354d4a4))
* **deps:** hold exact source updates and report merge readiness ([e1d62a4](https://github.com/diplodoc-platform/infra/commit/e1d62a43089f6a8e1609b962035be12dacd1aa23))
* **deps:** opt in to merging verified dependency groups after exact approvals ([bdd7faf](https://github.com/diplodoc-platform/infra/commit/bdd7faf1cfa8aa8cdf1b62b11592795cd4410c3a))
* **deps:** pause candidate train targets with a CLI label ([46f91b6](https://github.com/diplodoc-platform/infra/commit/46f91b62b5b8176e64c124cd23e948c55e0073a4))
* **deps:** prepare coordinated pin updates with deep verification ([2ecea7d](https://github.com/diplodoc-platform/infra/commit/2ecea7d7c96045eff2e47e8bdd797da924163034))
* **deps:** propose minimum coordinated groups in dry runs ([e1647ba](https://github.com/diplodoc-platform/infra/commit/e1647ba508f820e8d674c724c91b065fd2c090a6))
* **deps:** refresh stale failed checks and verify transitive lock updates ([8f655dd](https://github.com/diplodoc-platform/infra/commit/8f655dd800697f21caaeb45ac49d55ef2cc2864a))
* **deps:** require an explicit receipt for document failure merges ([c21a4ae](https://github.com/diplodoc-platform/infra/commit/c21a4ae464fe88be8e5044d6360c623d6930c18d))
* verify linked dependency updates in one candidate train ([1b2e452](https://github.com/diplodoc-platform/infra/commit/1b2e452fcc13fd5d022a85f19e96b0743763a18b))
* verify pinned cross-repository PR selections in one CLI candidate ([3161e0a](https://github.com/diplodoc-platform/infra/commit/3161e0a90aaa87ce753b61ea50c3752a6616a982))


### Bug Fixes

* accept exact Testpack evidence for manual cohorts ([9e8814e](https://github.com/diplodoc-platform/infra/commit/9e8814e84a36a6d62f576ca999f8ed91da31d982))
* **deps:** close obsolete PRs during refresh ([a97fbac](https://github.com/diplodoc-platform/infra/commit/a97fbac7e45ac67c1d23ba4f8c91f76b2d4422f5))
* **deps:** expose verified merge decisions to notification consumers ([ef647a1](https://github.com/diplodoc-platform/infra/commit/ef647a18b3aaabb60711bd69b5c85d2082fb77c3))
* **deps:** let Morning resolve eligible candidate blockers ([95b4d91](https://github.com/diplodoc-platform/infra/commit/95b4d919aaa419ac3e74de4119a85c9eac7f9722))
* **deps:** open prepared dependency PRs with the GitHub App ([3c551f9](https://github.com/diplodoc-platform/infra/commit/3c551f9d64833a83395a812b6094c1c1cf81a919))
* **deps:** pass a numeric candidate PR to automatic merge ([f56a13f](https://github.com/diplodoc-platform/infra/commit/f56a13f96633764942cdafb513a69fd5882aaa02))
* **deps:** prepare a master lock update alongside an exact-version feature PR ([5d702b3](https://github.com/diplodoc-platform/infra/commit/5d702b38429c447f6f6a94e38687f2b827734fb6))
* **deps:** prepare frozen CLI baseline alignments in Morning ([c33303d](https://github.com/diplodoc-platform/infra/commit/c33303ddeabee8514b2cf3c3afddcfbce053737d))
* **deps:** publish cohorts without existing source PRs ([987c931](https://github.com/diplodoc-platform/infra/commit/987c931d0b3c0850af40fa15ffb0a40dfe3c3db4))
* **deps:** rebuild conflicting Dependabot lock updates on current master ([ef3c623](https://github.com/diplodoc-platform/infra/commit/ef3c623095431198c31606f73f02e4a3117560aa))
* **deps:** refresh stale group targets and verify required transitive upgrades ([3f209d0](https://github.com/diplodoc-platform/infra/commit/3f209d043af8d58bb133e8201a174ce65e510377))
* **deps:** refresh stale prepared PRs after verified workspace test failures ([331b2f3](https://github.com/diplodoc-platform/infra/commit/331b2f33656bdebcd946968bf1c93c655db69f3f))
* **deps:** refresh stale PRs after verified baseline mismatch ([d16ec57](https://github.com/diplodoc-platform/infra/commit/d16ec57562f545747ecf1c4db2826b0b4670547c))
* **deps:** restore Morning preparation and verify stale Dependabot retries ([995bf7b](https://github.com/diplodoc-platform/infra/commit/995bf7bafd189d53f75107145adcc335f5f8537f))
* **deps:** retain diplodoc-bot as the alignment PR author ([7cb916d](https://github.com/diplodoc-platform/infra/commit/7cb916d56d607b421649dde441bbe6a04e9535cd))
* **deps:** show selected transitive sources in the dry-run summary ([372551e](https://github.com/diplodoc-platform/infra/commit/372551ee9231986149b8af9f9cd0092e42239cdd))
* **deps:** show source review and merge blockers in temporary CLI PRs ([1c983fe](https://github.com/diplodoc-platform/infra/commit/1c983febead56a3efa7dcd56c45e2c651dbf7af0))
* **deps:** tolerate concurrent Refresh temporary cleanup ([e0ad7dc](https://github.com/diplodoc-platform/infra/commit/e0ad7dc7d7ce8f0e109de7ebab4aba2ce1c6f88a))
* **deps:** verify alignment PRs as part of the Morning group ([459ff9c](https://github.com/diplodoc-platform/infra/commit/459ff9c65a1409487f6bddefc27ea10e6ff99637))
* **deps:** wait for GitHub to expose a completed rebase ([b8374ce](https://github.com/diplodoc-platform/infra/commit/b8374ce58a99dcf1603e6018cd887e81a81c0da3))
* **distribution:** restore auto-merge for consumer updates ([09cb4ae](https://github.com/diplodoc-platform/infra/commit/09cb4ae998ca58f67e18b04d67d602175dbcab3e))
* preserve Morning plans across metadata-only metapackage changes ([6c2af9a](https://github.com/diplodoc-platform/infra/commit/6c2af9a788026342a1e01530e7eab71c4eef5d7d))
* recover stale dependency groups and stage linked upgrades for review ([e8c8c9a](https://github.com/diplodoc-platform/infra/commit/e8c8c9a63e94edbdac81ec93efd6d1a7e502726c))
* register the verified markdown-it-directive 2.0.7 patch ([4ba592a](https://github.com/diplodoc-platform/infra/commit/4ba592ae1bba79bcbaa19771c77f39f9684b6054))
* report blocking CLI checks when automatic merge preview fails ([202d96f](https://github.com/diplodoc-platform/infra/commit/202d96f8948bb605ec59d5bc05347e2f61b58282))
* retry transient GitHub reads in candidate trains ([34a0e16](https://github.com/diplodoc-platform/infra/commit/34a0e161bca0f1bff00bd187a0bd697331574149))

## [2.5.0](https://github.com/diplodoc-platform/infra/compare/v2.4.0...v2.5.0) (2026-12-07)


### Features

* **dependabot:** allow prepared PRs in Liquid and OpenAPI ([6e5a81c](https://github.com/diplodoc-platform/infra/commit/6e5a81ca213d4e00ed28a18e98d474a4d85209de))
* **dependabot:** refresh one group from Morning ([11a4c7f](https://github.com/diplodoc-platform/infra/commit/11a4c7fb2a5b89a687eb29f2c518f1faa7d88e4d))
* **dependabot:** support all repositories for verified approvals ([e6e0289](https://github.com/diplodoc-platform/infra/commit/e6e0289d36d45f07be2772536e62163783ce4944))


### Bug Fixes

* **ci:** preserve the lockfile result contract ([0ced3c5](https://github.com/diplodoc-platform/infra/commit/0ced3c5344fe349f0bcd1e80636761c171fabd53))
* **ci:** reconsider bot approval after integration tests ([aebce33](https://github.com/diplodoc-platform/infra/commit/aebce33f54d1b8db662576a7b6aa29d40c67ee09))
* **dependabot:** build ready groups when Refresh is skipped ([2f9c3b8](https://github.com/diplodoc-platform/infra/commit/2f9c3b8c861f0697239560665341873b237f3cf5))
* **deps:** verify app reconciliation across consumer repositories ([aed9955](https://github.com/diplodoc-platform/infra/commit/aed99553c5890bbf81a270e0e28764f1f0e80f4c))
* **distribution:** wait for the published npm tarball ([5701afb](https://github.com/diplodoc-platform/infra/commit/5701afb1c9455e7ced9a892722c336a81699e49a))
* **train:** confirm the rebased PR head after a stale response ([bc35452](https://github.com/diplodoc-platform/infra/commit/bc3545293643e960771aebe9908ca248355e1beb))
* **train:** handle prerelease bounds for stable peers ([c3b0c69](https://github.com/diplodoc-platform/infra/commit/c3b0c697c5058279f4594404f92b1be45103956b))
* **train:** prepare stale cohorts and reconcile frozen runtime patches ([6e0f10f](https://github.com/diplodoc-platform/infra/commit/6e0f10f238025ec7098dcb7ba6774105b988e1d5))
* **train:** scope source archives to the package build graph ([653187f](https://github.com/diplodoc-platform/infra/commit/653187f13e5291a4e855583a15679f6548739d83))

## [2.4.0](https://github.com/diplodoc-platform/infra/compare/v2.3.0...v2.4.0) (2026-11-26)


### Features

* authorize manual candidate controls through signed App requests ([4d2f5b8](https://github.com/diplodoc-platform/infra/commit/4d2f5b804a84cbd475f9f771b6df90e80fce8be3))
* **ci:** approve verified Dependabot sources in pilot repositories ([8937890](https://github.com/diplodoc-platform/infra/commit/8937890d38774d42c86d782b7c30b449015155c3))
* **ci:** let the App open reviewed Algolia reconciliation PRs ([a262f02](https://github.com/diplodoc-platform/infra/commit/a262f02b82cbfa2fab3b496046955acaec457c5a))
* **ci:** prepare dependency group PRs in source repositories ([b9dddf4](https://github.com/diplodoc-platform/infra/commit/b9dddf4833b85f20f4164586d9ab3906bc7ef462))
* **ci:** reconcile candidate dependencies against frozen CLI pins ([37f53d3](https://github.com/diplodoc-platform/infra/commit/37f53d3a3539aef4bfe1cdaf5b22949b3a661c02))
* **distribution:** preview candidate workflow tree updates ([0413141](https://github.com/diplodoc-platform/infra/commit/0413141ecda0d0e6e447cf73fd20c9691462b833))
* model CLI build inputs and opt-in extension checks ([4bb8608](https://github.com/diplodoc-platform/infra/commit/4bb8608486942471d4a3fa7e1212c5836dda1d7c))
* prepare low-risk dependency waves without resolution drift ([642da6c](https://github.com/diplodoc-platform/infra/commit/642da6c5c086edc384f31431180e2a8271c25079))
* prepare one incomplete dependency group in Refresh ([c15d241](https://github.com/diplodoc-platform/infra/commit/c15d2416fd565dc49e35f22102aaee50b9858be8))
* refresh stale Dependabot PRs in complete candidate groups ([9c8ed2b](https://github.com/diplodoc-platform/infra/commit/9c8ed2bf783586fdb2293ac97235332b35caa3eb))
* support all risk levels in coordinated dependency trains ([69ee96f](https://github.com/diplodoc-platform/infra/commit/69ee96f33165845e5a6bbf1e14f7c381e7b385c5))
* **train:** verify explicit dependency cohorts in one CLI candidate ([873ad44](https://github.com/diplodoc-platform/infra/commit/873ad4445370ac07dc2a262224be1ff680cc9f6c))
* verify coordinated dependency groups before manual merge ([ccb1ea6](https://github.com/diplodoc-platform/infra/commit/ccb1ea65283c60114ebd1598fff5385ccacbf333))


### Bug Fixes

* **ci:** accept Any source checks in candidate trains ([74009a3](https://github.com/diplodoc-platform/infra/commit/74009a3ef4240605dada1e7c12677286636e8b5b))
* **ci:** accept reviewed infra 2.4 workflow trees ([7032cfd](https://github.com/diplodoc-platform/infra/commit/7032cfdc6c2a65ce0bac5ef2f2c57cefad7fd0f3))
* **ci:** align dependency checks for Notes and Screencaster ([bbb6c73](https://github.com/diplodoc-platform/infra/commit/bbb6c73a7bce1120dd0490e28a3efdd3dbd3c930))
* **ci:** apply configured risk ceiling to manual train merges ([f06b62f](https://github.com/diplodoc-platform/infra/commit/f06b62f5f58bd8b79b3daf0551e21984c6a73a3b))
* **ci:** detect installed candidate lock drift before CLI tests ([c551e8d](https://github.com/diplodoc-platform/infra/commit/c551e8d4a9aa7302d25fde8e24d08d14df64fd7c))
* **ci:** distribute the reviewed stable dependency policy ([7cdc7d1](https://github.com/diplodoc-platform/infra/commit/7cdc7d1b63c15ff4dc9ee0e9b55cd903516b873c))
* **ci:** expose Morning outcomes for ops notifications ([600b975](https://github.com/diplodoc-platform/infra/commit/600b97527e1524a6da2dcf5e31abce6ea5231c40))
* **ci:** preserve candidate-scoped nested dependency providers ([b9fa594](https://github.com/diplodoc-platform/infra/commit/b9fa594888d69a10bd6c08b9f926873c151ba2cc))
* **ci:** publish manual dependency reconciliation ([5337e03](https://github.com/diplodoc-platform/infra/commit/5337e03030e881cf6a888db32043329b6b3f6ae4))
* **ci:** refresh stale dependency groups and try viable alternatives ([ba42853](https://github.com/diplodoc-platform/infra/commit/ba428531629cef35146e8112d7020de6036a0352))
* **ci:** replace stale dependency candidates after rebuilding ([dd816a7](https://github.com/diplodoc-platform/infra/commit/dd816a79d2b04e2debc993abfbeb9e826f38a2bb))
* **ci:** trust the reviewed Algolia workflow tree ([ce3e696](https://github.com/diplodoc-platform/infra/commit/ce3e6967bb89c30e5ca929bb4f1b0f518e04dca1))
* compare candidate train metapackage build inputs on baseline drift ([22a0f21](https://github.com/diplodoc-platform/infra/commit/22a0f21bb9d08e642c8782eb78f891d59aff6d3a))
* compare open dependency pulls against their merge base ([f033a7c](https://github.com/diplodoc-platform/infra/commit/f033a7c72793ebd28cc08f1ffbace5a1c6bf6d92))
* **deps:** register verified Transform 5 parser pins ([535e2d2](https://github.com/diplodoc-platform/infra/commit/535e2d2ddaad5816d728275b1e3a45c0cbce558c))
* **distribution:** honor release manifest exclusions ([63e9792](https://github.com/diplodoc-platform/infra/commit/63e97925aff2474cba37f6d172fc5a82252195e7))
* **policy:** consume the approved runtime baseline registry revision ([ccff9cb](https://github.com/diplodoc-platform/infra/commit/ccff9cb8496e7d58a8da4fdfc5a468741851b0d8))
* **policy:** register coordinated runtime baseline pins ([8bd81b8](https://github.com/diplodoc-platform/infra/commit/8bd81b8bd01e89b4ccd6ac1cb95f7d63a6a726b4))
* prefer rebase and read merge settings with the preview token ([7ff742c](https://github.com/diplodoc-platform/infra/commit/7ff742c8b63a8a3fd7d7377339ba58ee64bfffed))
* preserve numeric wave inputs in manual candidate runs ([40e1daa](https://github.com/diplodoc-platform/infra/commit/40e1daa1ad5ddcf7ff22bca01b7d90407fc333ae))
* refresh submodules before closing candidate trains ([1816981](https://github.com/diplodoc-platform/infra/commit/1816981b14586ffb0fcbaf6a580d929a622bfb04))
* run candidate train overnight and make strict branch policy optional ([83ee32b](https://github.com/diplodoc-platform/infra/commit/83ee32bb1f8180a509515150b2fde77d455bf705))
* run refresh selection tests from the repo root ([23ff5f9](https://github.com/diplodoc-platform/infra/commit/23ff5f9ec9ea3126d09877eb9d572d802168fba8))
* **train:** accept valid dotted npm scopes ([d96f1d1](https://github.com/diplodoc-platform/infra/commit/d96f1d18152761c241a1c52dd6b728a80315056b))
* **train:** bind external peers to frozen CLI context ([83f46e4](https://github.com/diplodoc-platform/infra/commit/83f46e4c7c681ee6ab89a88fd32c417bbfefb98d))
* **train:** bind nested optional peers to every frozen owner context ([1880599](https://github.com/diplodoc-platform/infra/commit/18805994952ae6112e0f1b4639a92c94d839460b))
* **train:** bind optional host peers to the frozen CLI baseline ([1e32a5d](https://github.com/diplodoc-platform/infra/commit/1e32a5d28b30955a5fe88400cfbf7f148afb663e))
* **train:** install publisher tooling before cohort validation ([0baa42a](https://github.com/diplodoc-platform/infra/commit/0baa42a10e8ef688503e983bd72d18f9a2cc903e))
* **train:** keep source builds separate from frozen CLI assembly ([b017d93](https://github.com/diplodoc-platform/infra/commit/b017d93789a00e70398a09753399f5aac7fdf96e))
* **train:** preserve frozen CLI trees when substituting archives ([92dab77](https://github.com/diplodoc-platform/infra/commit/92dab7739a90a7e0487da563320b5eb8da49f9f3))
* **train:** require a passive sandbox for HTML smoke ([e7f999e](https://github.com/diplodoc-platform/infra/commit/e7f999ec652fa6826423de2339ec1c81e640c6c0))
* use the repository merge method for dependency trains ([4122cb4](https://github.com/diplodoc-platform/infra/commit/4122cb4d0e25a515dd4ed4037b8ef88818450b5d))
* validate train control requests against check start time ([c877481](https://github.com/diplodoc-platform/infra/commit/c877481b35dd2ef88a2612dc9934272ab5c98b59))
* verify rebase history while GitHub calculates rebaseability ([e6b9894](https://github.com/diplodoc-platform/infra/commit/e6b98940881314afd9dc80dae646759bc34aee56))

## [2.3.0](https://github.com/diplodoc-platform/infra/compare/v2.2.3...v2.3.0) (2026-10-23)


### Features

* **dependabot:** add dependency automation scripts and workflows ([e80c61b](https://github.com/diplodoc-platform/infra/commit/e80c61bf9d43217128f883375142bb5ff751202c))
* **dependabot:** select deep checks from dependency risk ([d0f99f9](https://github.com/diplodoc-platform/infra/commit/d0f99f9114c83e8ff90f9b8f21c04bd7a951da8c))


### Bug Fixes

* **ci:** bind pin enforcement to reviewed managed policy ([110d351](https://github.com/diplodoc-platform/infra/commit/110d35115687a71d7c26191203f08d6ed40bbf1b))
* **ci:** include optional package checks in Quality ([46d475b](https://github.com/diplodoc-platform/infra/commit/46d475bcc12dd9886980357466470b898bee6d0a))
* **ci:** pin audited dependency policy tooling ([7b23dd1](https://github.com/diplodoc-platform/infra/commit/7b23dd1546aa6055257952525f85010f5e5f31cb))
* **ci:** preserve audit evidence and discover actual checks ([19a224a](https://github.com/diplodoc-platform/infra/commit/19a224ad8f1b6d2c3b50f5db8eba46fa6a4efd4f))
* **ci:** preserve lifecycle hooks and align dependency assessments ([f18a9b1](https://github.com/diplodoc-platform/infra/commit/f18a9b1754decac26ad3e568d3104b130b47afa0))
* **ci:** read trusted candidate proof beside review badge ([a487399](https://github.com/diplodoc-platform/infra/commit/a487399804e72287e39db2b47c8a03c52ab479da))
* **ci:** restore shared Node setup without automatic installs ([a528277](https://github.com/diplodoc-platform/infra/commit/a52827744013e81a760c7734031b50c67a935e26))
* **ci:** verify candidate dependency chains across npm hoisting ([2b92e47](https://github.com/diplodoc-platform/infra/commit/2b92e4764b738e8d2095e4a3d47fe3488e5cc542))
* classify anchor generators as output-affecting dependencies ([3490adb](https://github.com/diplodoc-platform/infra/commit/3490adb3812e7da73feed6ce42702522082f63e1))
* **dependabot:** make clean CI installs deterministic ([4434d19](https://github.com/diplodoc-platform/infra/commit/4434d19f0e22f05cb6a9cc153fb00ade5b691abd))
* **deps:** align verification profiles and gate deep checks on Dependabot ([171679d](https://github.com/diplodoc-platform/infra/commit/171679ddee276ad38d4b4c9531d5b901a3f06825))
* **deps:** close infra release-audit correctness gaps ([dde6fe6](https://github.com/diplodoc-platform/infra/commit/dde6fe6f1bcdfed17cc97eaf1fcbe6d5911bef3a))
* **deps:** gate automation during stabilization ([2bb4739](https://github.com/diplodoc-platform/infra/commit/2bb4739cd0a07795b3e1ba27037977b55712726f))
* **deps:** keep auto-merge disabled during stabilization ([575c967](https://github.com/diplodoc-platform/infra/commit/575c9676077ac68c2dc2b5f3eb8f40f0a4c5ebe6))
* **deps:** pin the validated verification contract in distributed callers ([e81cde6](https://github.com/diplodoc-platform/infra/commit/e81cde6b514a44642bff0d67869ff2f81cd0a54f))
* **deps:** remove dead infra verification workflow ([8491dd4](https://github.com/diplodoc-platform/infra/commit/8491dd4282f09ff4d6c2f61ac89a7441ab8647ad))
* **deps:** remove obsolete SVGO 3 ignores ([4ff7437](https://github.com/diplodoc-platform/infra/commit/4ff743701ab5c8b6f8a7096e6a0cfae7a16928f7))
* **deps:** require browser coverage for DOMPurify updates ([9625ffc](https://github.com/diplodoc-platform/infra/commit/9625ffc7036b4f41491fe2dd6cf01ffb8dd0913d))
* **deps:** scope deep verification distribution ([a8934d4](https://github.com/diplodoc-platform/infra/commit/a8934d46a5d8e8bdabe66d00e649a21680d1054e))
* **infra:** invoke npm CLI portably ([df28086](https://github.com/diplodoc-platform/infra/commit/df2808642547118f232b5ff3ddcf023fbbe07f05))
* **infra:** unblock policy and Windows package checks ([b06a33d](https://github.com/diplodoc-platform/infra/commit/b06a33d5a6fc3408ee77d31c772ccd08c4a1da70))
* **policy:** permit scoped managed infra release pins ([8768e51](https://github.com/diplodoc-platform/infra/commit/8768e512875e98ca1fc067352aa514aafe285801))
* **security:** trust dependency evidence and preserve dry-run checkouts ([17765bf](https://github.com/diplodoc-platform/infra/commit/17765bf0ce700ad4e7681e24c0abb32dd21588d1))

## [2.2.3](https://github.com/diplodoc-platform/infra/compare/v2.2.2...v2.2.3) (2026-08-06)


### Bug Fixes

* update tsconfig.json ([49b32ca](https://github.com/diplodoc-platform/infra/commit/49b32ca635b47fccf3d8d3114831e6cf7284028f))

## [2.2.2](https://github.com/diplodoc-platform/infra/compare/v2.2.1...v2.2.2) (2026-07-28)


### Bug Fixes

* Add flag create_pr for non master branch DOCSTOOLS-6243 ([e680a44](https://github.com/diplodoc-platform/infra/commit/e680a44d0cc08f6230bb2421363a2214c26b628d))
* auto-approve ([e1a445c](https://github.com/diplodoc-platform/infra/commit/e1a445c832c12e23d3efbfb3b3bfede196e4d1b5))
* Update deps for custom brunch ([c66a6cd](https://github.com/diplodoc-platform/infra/commit/c66a6cd69e1e3f19b4f1a5c399b80f7f3f935805))

## [2.2.1](https://github.com/diplodoc-platform/infra/compare/v2.2.0...v2.2.1) (2026-07-14)


### Bug Fixes

* **ci:** naming in release, commit amend for lock file ([c0e4943](https://github.com/diplodoc-platform/infra/commit/c0e4943996984fc0738cf0dca0411d1f19554b77))
* dismiss for autoapprove ([8f89678](https://github.com/diplodoc-platform/infra/commit/8f896786d1e6f771711781df368b202eb70ba284))

## [2.2.0](https://github.com/diplodoc-platform/infra/compare/v2.1.0...v2.2.0) (2026-07-03)


### Features

* provide shared tsconfig DOCSTOOLS-4928 ([ce8b203](https://github.com/diplodoc-platform/infra/commit/ce8b203fb38dd75d63d986fa46482f34105b10ea))


### Bug Fixes

* add "unchanged" in sync gate report ([a71f60c](https://github.com/diplodoc-platform/infra/commit/a71f60ca403452aa1828d2bb2e28b8bb80068cbd))
* ci-gate get checks from workflow ([c398355](https://github.com/diplodoc-platform/infra/commit/c3983552b6a9f0c2258bfb1d11e71302f00682e7))

## [2.1.0](https://github.com/diplodoc-platform/infra/compare/v2.0.7...v2.1.0) (2026-07-01)


### Features

* Add "npm run lock" command ([33c77d9](https://github.com/diplodoc-platform/infra/commit/33c77d99a7a343a995d802f8469351442fd5636d))
* Improve pack ([8295f74](https://github.com/diplodoc-platform/infra/commit/8295f74d8f6092b277d8ee663bad3e74bbfc976b))


### Bug Fixes

* improve gate ([8b953ac](https://github.com/diplodoc-platform/infra/commit/8b953ac67661bb500d461d7a10d195926e176690))

## [2.0.7](https://github.com/diplodoc-platform/infra/compare/v2.0.6...v2.0.7) (2026-06-26)


### Bug Fixes

* **ci:** update actions versions ([b2dd111](https://github.com/diplodoc-platform/infra/commit/b2dd1115ffe2e62a0d72656aea94114cdc30f3a5))

## [2.0.6](https://github.com/diplodoc-platform/infra/compare/v2.0.5...v2.0.6) (2026-06-25)


### Bug Fixes

* enable auto_merge, optimize cli release workflow ([02c88b7](https://github.com/diplodoc-platform/infra/commit/02c88b7da62a19be9e9f2825a188996f2b986f94))

## [2.0.5](https://github.com/diplodoc-platform/infra/compare/v2.0.4...v2.0.5) (2026-06-09)


### Bug Fixes

* **infra:** set default node version 24 ([0bc8297](https://github.com/diplodoc-platform/infra/commit/0bc82978b40c9431c3e59c8ebe33cca7468ca2d5))
* Skip Sonar from fork PR ([c60f257](https://github.com/diplodoc-platform/infra/commit/c60f257c67a521f5f4116b42d7ab464b98f6ce77))

## [2.0.4](https://github.com/diplodoc-platform/infra/compare/v2.0.3...v2.0.4) (2026-06-04)


### Bug Fixes

* add diplodoc-bot ([02cdbae](https://github.com/diplodoc-platform/infra/commit/02cdbaeb4993bdefa52491e5534f1ed2ddc5a9c3))

## [2.0.3](https://github.com/diplodoc-platform/infra/compare/v2.0.2...v2.0.3) (2026-06-02)


### Bug Fixes

* **infra:** Update workflow for support PR from fork ([e8988b1](https://github.com/diplodoc-platform/infra/commit/e8988b124629dfe8c22bc9dda2b56d9b4684dd22))

## [2.0.2](https://github.com/diplodoc-platform/infra/compare/v2.0.1...v2.0.2) (2026-05-28)


### Bug Fixes

* **deps:** update node to 24 ([4999e6e](https://github.com/diplodoc-platform/infra/commit/4999e6e28beba656b108ae9e34c669e438815e0c))

## [2.0.1](https://github.com/diplodoc-platform/infra/compare/v2.0.0...v2.0.1) (2026-05-15)


### Bug Fixes

* extend report, fix automerge, wait publish package ([6c59bb7](https://github.com/diplodoc-platform/infra/commit/6c59bb70aa0b78a2f1f4cc3a6ca7acf5b319c46d))

## [2.0.0](https://github.com/diplodoc-platform/infra/compare/v1.14.2...v2.0.0) (2026-05-15)


### ⚠ BREAKING CHANGES

* package renamed from @diplodoc/lint to @diplodoc/infra. npm run lint no longer pulls infrastructure updates. Infrastructure is now distributed via automated PRs.

### Features

* rename to @diplodoc/infra, switch to push distribution model ([dcbe7c3](https://github.com/diplodoc-platform/infra/commit/dcbe7c35b35833c2be8977a89c1e41e48f6cf1b5))


### Bug Fixes

* Add ! to commit prefix ([449893e](https://github.com/diplodoc-platform/infra/commit/449893e9ddcb44bcb3d19262b899fbbaf24e3830))
* **ci:** set auto_merge -&gt; true ([10fc3d8](https://github.com/diplodoc-platform/infra/commit/10fc3d883918a7adb32476e7889231643088e677))
* **infra:** migrate legacy lint scripts during sync, not just init ([9365cbc](https://github.com/diplodoc-platform/infra/commit/9365cbc01e98eec13adb3b10af6aa102d1383bf7))
* set node version as variable ([69bf939](https://github.com/diplodoc-platform/infra/commit/69bf93918c901dacda14105bafeae88a017e270a))


### Miscellaneous Chores

* release 1.0.0 ([28c6d48](https://github.com/diplodoc-platform/infra/commit/28c6d4879d26ab280fdad77cccde4316aae80860))
* release 2.0.0 ([3c45c35](https://github.com/diplodoc-platform/infra/commit/3c45c35d158c71c09c808b9718ccc68d882ff177))

## [1.14.2](https://github.com/diplodoc-platform/lint/compare/v1.14.1...v1.14.2) (2026-03-30)


### Bug Fixes

* **ci:** pin npm version to avoid broken install on macOS ([8caac6f](https://github.com/diplodoc-platform/lint/commit/8caac6f3c8bef6266a0aa848b6cc6213434d6f59))
* Update multipackage workflow ([53357cd](https://github.com/diplodoc-platform/lint/commit/53357cd6d17a0733f3f461eaa35a3e3a471601f3))
* Update-deps change input to choice, add deprecate package in release workflow ([de8155b](https://github.com/diplodoc-platform/lint/commit/de8155b63c7a144cab972b19a84bd992c5193b7a))

## [1.14.1](https://github.com/diplodoc-platform/lint/compare/v1.14.0...v1.14.1) (2026-02-13)


### Bug Fixes

* Fix esbuild exports ([e9691ae](https://github.com/diplodoc-platform/lint/commit/e9691ae2c2c9ab2b75175c136ad3eeb85443de5a))

## [1.14.0](https://github.com/diplodoc-platform/lint/compare/v1.13.2...v1.14.0) (2026-02-13)


### Features

* Add esbuild-sass-plugin export ([a5897b9](https://github.com/diplodoc-platform/lint/commit/a5897b94939256a15250f0b03a36d4831c6f99b4))


### Bug Fixes

* Change esbuild exports ([a61105e](https://github.com/diplodoc-platform/lint/commit/a61105ebfff8b7706f8572ae704790ed6a7a2cba))

## [1.13.2](https://github.com/diplodoc-platform/lint/compare/v1.13.1...v1.13.2) (2026-02-10)


### Bug Fixes

* Merge sonar and coverage workflows ([830e36f](https://github.com/diplodoc-platform/lint/commit/830e36fd1a7391989597b404782d7be1565fb284))

## [1.13.1](https://github.com/diplodoc-platform/lint/compare/v1.13.0...v1.13.1) (2026-02-09)


### Bug Fixes

* Update sonar configs ([29e2fb1](https://github.com/diplodoc-platform/lint/commit/29e2fb11ea4eac9879f657e2e57d4dc8999023c8))

## [1.13.0](https://github.com/diplodoc-platform/lint/compare/v1.12.0...v1.13.0) (2026-02-09)


### Features

* **scaffolding:** PACKAGE_NAME substitution, sonar config, optional coverage workflow ([1da6862](https://github.com/diplodoc-platform/lint/commit/1da68629f2078382754fff26ede38ccd2a2c0b8a))

## [1.12.0](https://github.com/diplodoc-platform/lint/compare/v1.11.1...v1.12.0) (2026-02-09)


### Features

* document and test @diplodoc/lint/esbuild subpath ([c9a9b6f](https://github.com/diplodoc-platform/lint/commit/c9a9b6f4060d5abfcfce7927ead8c3c15e72dd6c))


### Bug Fixes

* Add lib files ([4561788](https://github.com/diplodoc-platform/lint/commit/456178849d647d408201db7bab3f48753d220587))

## [1.11.1](https://github.com/diplodoc-platform/lint/compare/v1.11.0...v1.11.1) (2026-02-09)


### Bug Fixes

* add files field for npm publish ([6986667](https://github.com/diplodoc-platform/lint/commit/698666777557fa272f22c4ea55d8ede2982f595a))

## [1.11.0](https://github.com/diplodoc-platform/lint/compare/v1.10.3...v1.11.0) (2026-02-09)


### Features

* add esbuild subpath export and dependency ([add2e55](https://github.com/diplodoc-platform/lint/commit/add2e5556c34e6f48ba1be8923d8dd0d820f42e9))


### Bug Fixes

* **infra:** add prerelease in workflow ([6615364](https://github.com/diplodoc-platform/lint/commit/66153649c68d297ce2ace30b71ba89db87c95dbe))

## [1.10.3](https://github.com/diplodoc-platform/lint/compare/v1.10.2...v1.10.3) (2026-01-28)


### Bug Fixes

* Add warning to autogenerated files ([3f394fa](https://github.com/diplodoc-platform/lint/commit/3f394fa9800fc622d006d12257819f7bf1a562ba))
* Fix linstaged filters ([16d2b12](https://github.com/diplodoc-platform/lint/commit/16d2b12446c059db3040a7fd3f566da39d8dbbdb))
* **lint:** simplify stylelint execution and improve hasStyleFiles ([7e37390](https://github.com/diplodoc-platform/lint/commit/7e373900d764e58abe543bd6c837e94c073eb56e))

## [1.10.2](https://github.com/diplodoc-platform/lint/compare/v1.10.1...v1.10.2) (2026-01-22)


### Bug Fixes

* **lint:** prevent stylelint hang in large projects ([8799514](https://github.com/diplodoc-platform/lint/commit/8799514e6149b21436ba5350e19d05e9f09cf591))

## [1.10.1](https://github.com/diplodoc-platform/lint/compare/v1.10.0...v1.10.1) (2026-01-22)


### Bug Fixes

* **ci:** resolve duplicate workflow runs and audit artifact upload issues ([0152390](https://github.com/diplodoc-platform/lint/commit/0152390a577a53c623924078f015dacab56db4c2))
* **ci:** resolve duplicate workflow runs and audit artifact upload issues ([c29a1c2](https://github.com/diplodoc-platform/lint/commit/c29a1c2c536c6522ebcc06d60ee7e7309ac575c2))
* **eslint:** add [@typescript-eslint](https://github.com/typescript-eslint) packages as peerDependencies ([2272609](https://github.com/diplodoc-platform/lint/commit/2272609b2b57888b3bf22d4cad80821179b96c12))

## [1.10.0](https://github.com/diplodoc-platform/lint/compare/v1.9.2...v1.10.0) (2026-01-15)


### Features

* **lint:** add commit-msg hook for validation ([06aa520](https://github.com/diplodoc-platform/lint/commit/06aa520e80c189116d891d7dc3b48535cf479d3d))


### Bug Fixes

* **lint:** remove deprecated husky lines from commit-msg hook ([6aca178](https://github.com/diplodoc-platform/lint/commit/6aca178046d0d55eceee0f3341c6b46eb1c570e4))

## [1.9.2](https://github.com/diplodoc-platform/lint/compare/v1.9.1...v1.9.2) (2025-12-29)


### Bug Fixes

* use ESLINT_USE_FLAT_CONFIG=false in lint-staged ([88a17b6](https://github.com/diplodoc-platform/lint/commit/88a17b62a791cc491f195ed66b69f63964f89f9b))

## [1.9.1](https://github.com/diplodoc-platform/lint/compare/v1.9.0...v1.9.1) (2025-12-29)


### Bug Fixes

* remove test/ and scripts/ exclusion from lint-staged ([b52804b](https://github.com/diplodoc-platform/lint/commit/b52804be7efd9833f4b17a4779c22c2df24bc9cb))

## [1.9.0](https://github.com/diplodoc-platform/lint/compare/v1.8.0...v1.9.0) (2025-12-29)


### Features

* add dependabot.yml and improve security.yml in scaffolding ([baecc39](https://github.com/diplodoc-platform/lint/commit/baecc390e6d1f7d7916da74580c1c61b50f6017c))
* add update-deps and package-lock workflows to scaffolding ([20b1064](https://github.com/diplodoc-platform/lint/commit/20b106400f83b035d225377d101b082168140d80))


### Bug Fixes

* remove trailing newlines from release-please-manifest template ([cea4d8c](https://github.com/diplodoc-platform/lint/commit/cea4d8c79b9d2a476a4bc75e68135cf6aa83e9b9))
* Skip scripts for package-lock update ([7cda090](https://github.com/diplodoc-platform/lint/commit/7cda0902140bcf0ec4f78c9f3ec95e11cb247e40))

## [1.8.0](https://github.com/diplodoc-platform/lint/compare/v1.7.2...v1.8.0) (2025-12-27)


### Features

* add .editorconfig to scaffolding ([876ac1d](https://github.com/diplodoc-platform/lint/commit/876ac1de0e48f99b607608c87a63a2dd25ff0f5e))
* add @typescript-eslint/consistent-type-imports rule ([797126d](https://github.com/diplodoc-platform/lint/commit/797126d02acfff1202cb413b4d4f5cf83cbd918a))
* add GitHub Actions workflows to scaffolding ([315614e](https://github.com/diplodoc-platform/lint/commit/315614eb288a448ffe45953b4294226b394bcfb3))
* add release-please configuration files ([22d84c7](https://github.com/diplodoc-platform/lint/commit/22d84c73fe12fe02213a47e390da881a2336fba5))
* add typecheck and build scripts to package.json ([be00b2f](https://github.com/diplodoc-platform/lint/commit/be00b2f6e003870e444fde48148bdb0b348fe7b0))
* add unit tests to pre-commit hook and fix ESLint config ([3b063db](https://github.com/diplodoc-platform/lint/commit/3b063dbfd6feb382fcab2990cd6cea04b9f0d113))
* Handle svgx extension ([56b3242](https://github.com/diplodoc-platform/lint/commit/56b3242d8fb93f2265dd2c63e8e993b21dd81cab))
* Parse import asserts ([8f314eb](https://github.com/diplodoc-platform/lint/commit/8f314ebec4ede6d48f77ea8258f2c3dfc16247a8))
* Split init and update phase ([b0e6a87](https://github.com/diplodoc-platform/lint/commit/b0e6a872624fe8c3af56ed815dee5224b7da5434))


### Bug Fixes

* add --no-warn-ignored flag to ESLint to suppress ignored file warnings ([06685b6](https://github.com/diplodoc-platform/lint/commit/06685b6d037d03607138836c110d7995b82a34f2))
* add error handling to copy-scaffolding script ([03be5a8](https://github.com/diplodoc-platform/lint/commit/03be5a8829d19675ca36cd0e93b61d94ecdffaf0))
* add eslint-env node comment to lint-staged config files ([c7516d9](https://github.com/diplodoc-platform/lint/commit/c7516d99f90b39b02ae7c788a4224da21a844fe6))
* add ignorePatterns to scaffolding/.eslintrc.js ([3a12425](https://github.com/diplodoc-platform/lint/commit/3a124252b3e41fcd4e1da337fe65305b2d252d19))
* add include-component-in-tag: false to release-please config ([30ebbd3](https://github.com/diplodoc-platform/lint/commit/30ebbd31eff2e7c3dffaa295ace02855d89adc62))
* add override for .mjs/.cjs files in ESLint config ([f494b66](https://github.com/diplodoc-platform/lint/commit/f494b661e377c0e21be86aab1f26c0d9e550fb6e))
* add releases write permission and force file overwrite on update ([c5b8684](https://github.com/diplodoc-platform/lint/commit/c5b868416e58031dded6515d06d685c3710886b0))
* Add special rules for eslintrc.json ([bb4b615](https://github.com/diplodoc-platform/lint/commit/bb4b615e75c5099f343871fb6fcbea4ab119d14a))
* add Windows .cmd wrapper for lint script ([130a79c](https://github.com/diplodoc-platform/lint/commit/130a79c468a39af31aa758a9a774a3668ed83d6a))
* always update workflows from scaffolding to ensure consistency ([ad82373](https://github.com/diplodoc-platform/lint/commit/ad823739d81624a8eb5c705650219e19960556e7))
* Change init staps sequence ([7f8aaa5](https://github.com/diplodoc-platform/lint/commit/7f8aaa54f758dbfe58adbbda6ec0a9e5cb556baa))
* configure prettier and gitattributes for cross-platform line endings ([e1dd209](https://github.com/diplodoc-platform/lint/commit/e1dd209d91f62aa8f7cabf7da02a13404bb67276))
* correct path resolution in Windows .cmd wrapper ([04fb89d](https://github.com/diplodoc-platform/lint/commit/04fb89d911449d7c693c0a1b95bfd9504f98f01e))
* Do not rewrite husky npm script ([f0b1b85](https://github.com/diplodoc-platform/lint/commit/f0b1b85e2ba86cafc85d91f844ebb09c081c8ed2))
* explicitly set GITHUB_REPOSITORY env for release-please ([7aa30a5](https://github.com/diplodoc-platform/lint/commit/7aa30a597387bd000c0729862c2cf8e216843303))
* Extend lint-staged files lists ([b0229aa](https://github.com/diplodoc-platform/lint/commit/b0229aa0bb779d26a66717326c53a620e258d277))
* Fix bin resolution for metapackage structure ([ab75994](https://github.com/diplodoc-platform/lint/commit/ab759946f7aad0cba84458bcbf3404e09c239dec))
* Fix dummy error in packages init ([a2c34f4](https://github.com/diplodoc-platform/lint/commit/a2c34f475f9463ad0dc065a64825257aa72600ba))
* Fix install script ([9ea0d07](https://github.com/diplodoc-platform/lint/commit/9ea0d07cba75b0ef736477280ce92528726e2e5a))
* Fix packagelock ([149b4d9](https://github.com/diplodoc-platform/lint/commit/149b4d94b42c7c8c667f5c6e73236b3590a87e1e))
* Fix prettier errors ([cc2ce97](https://github.com/diplodoc-platform/lint/commit/cc2ce97f2c94fed02849f99f5f2d8b13b7655e76))
* Fix release actions ([926b7bf](https://github.com/diplodoc-platform/lint/commit/926b7bf0a0c36d657e0a990a6b1488994b2680a7))
* Fix shell script ([8743493](https://github.com/diplodoc-platform/lint/commit/8743493d09b067dd06d4d16e53288a9d2f1a7763))
* Fix windows specific ([c96a28c](https://github.com/diplodoc-platform/lint/commit/c96a28c10b393ff19000e4db37ce8d3ad7cdb11a))
* Fix Windows specific ([e4531c4](https://github.com/diplodoc-platform/lint/commit/e4531c46aaae4d3d27d4f1d2ecc4e8baab373730))
* Force update prepare script ([67ee6d2](https://github.com/diplodoc-platform/lint/commit/67ee6d26718085e124b9feba50f2a04e685f7d17))
* handle .lintstagedrc.js separately in lint-staged config ([fee8678](https://github.com/diplodoc-platform/lint/commit/fee8678ae67784c2372f21f470d4aeeaa195f7f4))
* Handle jest config ([8df332d](https://github.com/diplodoc-platform/lint/commit/8df332d2c4ec1f44b01ab9b7955df23ca784cad8))
* improve cross-platform compatibility for integration tests ([d00f796](https://github.com/diplodoc-platform/lint/commit/d00f7964d4f284f727aa9ca78c0acbb9138d2a63))
* improve scaffolding path resolution in copy-scaffolding ([993fa40](https://github.com/diplodoc-platform/lint/commit/993fa4049edd79eaf621a0d8ec5d45798667b7cd))
* improve SRCDIR path resolution in bin/lint ([08b9451](https://github.com/diplodoc-platform/lint/commit/08b945135f88693c30541483cb82c90048d2108e))
* improve Windows .cmd wrapper with sh fallback ([6187a52](https://github.com/diplodoc-platform/lint/commit/6187a52cfc4f797af21fab5fa4a481bbb264e765))
* improve workflow copying to avoid overwriting existing workflows ([2245114](https://github.com/diplodoc-platform/lint/commit/224511473f253283a29868fdd0669554f823146f))
* install @diplodoc/lint in test directory for npm script test ([d0bd5f1](https://github.com/diplodoc-platform/lint/commit/d0bd5f1e3c68a918b4d828309d2c14a0401592ef))
* make integration tests cross-platform compatible ([cc59464](https://github.com/diplodoc-platform/lint/commit/cc59464eb65e3cfc0589fff68a972df45cbd2305))
* Make internal bins force executable ([d69f85e](https://github.com/diplodoc-platform/lint/commit/d69f85e1e60e0cd6fb9f7c3b0648785191eb065d))
* prevent overwriting existing workflows during scaffolding copy ([777a7ad](https://github.com/diplodoc-platform/lint/commit/777a7ade09b8af8d43ef789cc213147c9ae9626e))
* Proxy all lint binary ([e9615cd](https://github.com/diplodoc-platform/lint/commit/e9615cdba5394b5433a3e523e2468754a04724a8))
* Proxy husky bin ([3ff236a](https://github.com/diplodoc-platform/lint/commit/3ff236a6561721e769b4b242f17ede10f115de61))
* remove incorrectly copied files with absolute paths ([e1ac063](https://github.com/diplodoc-platform/lint/commit/e1ac06358c54504632e0482ca21e69aafc349508))
* remove invalid --no-warn-ignored flag from ESLint command ([1fc9a67](https://github.com/diplodoc-platform/lint/commit/1fc9a670056054dbedce90613f8c52111a1350ea))
* remove invalid --no-warn-ignored flag from ESLint commands ([644e271](https://github.com/diplodoc-platform/lint/commit/644e27123985ea2c078ffd4f632b9e4252f1a24c))
* remove invalid releases permission from workflow ([243d68e](https://github.com/diplodoc-platform/lint/commit/243d68e05434da1b05bd0fdb307be933945378b6))
* Remove overrides for [@typescript-eslint](https://github.com/typescript-eslint) ([c1f017a](https://github.com/diplodoc-platform/lint/commit/c1f017a44a0fb82609b61b75eb50ef9154180d26))
* remove package-name from release-please config ([69d9cef](https://github.com/diplodoc-platform/lint/commit/69d9cefc9309164bb1fed16e2d07bb42da6a5795))
* remove release.yml and add release-please.yml to scaffolding ([2fa48fd](https://github.com/diplodoc-platform/lint/commit/2fa48fd9e7a1facffac9af33360899c1ee2e7d4c))
* remove typecheck and build steps from lint tests workflow ([7e3a418](https://github.com/diplodoc-platform/lint/commit/7e3a418ee8a2a938119ed530630375b8ad8796ac))
* remove typecheck and build steps from lint tests workflow ([fc004b1](https://github.com/diplodoc-platform/lint/commit/fc004b1722bd845ae6e70f8d4e7347bcfbe23f95))
* Remove useless install command ([c9fce40](https://github.com/diplodoc-platform/lint/commit/c9fce40c67482ac04a145d0920c0bd1fc9edaf97))
* rename release.yml to publish.yml and update workflow ([9c29a35](https://github.com/diplodoc-platform/lint/commit/9c29a35f85dfb2b2bd2cf68d10cf460921d54bd7))
* simplify SRCDIR resolution using node realpathSync ([ab5ec97](https://github.com/diplodoc-platform/lint/commit/ab5ec9780e87cab991c2fde5cfa35433f7297326))
* simplify workflow copying logic ([0d6cb67](https://github.com/diplodoc-platform/lint/commit/0d6cb67cfb22273ed84d23dc387e4510a5e9e39c))
* Skip useless css linting for node projects ([603d093](https://github.com/diplodoc-platform/lint/commit/603d09384f40e514acd795e708ca987845c52e5c))
* Unignore rc configs ([cf201c6](https://github.com/diplodoc-platform/lint/commit/cf201c694ee4de91d6c7a98326ec07ee52254fb8))
* Update @typescript-eslint/parser ([60cf215](https://github.com/diplodoc-platform/lint/commit/60cf215e7bea2fd50953ea1f8ce1fe234b5bc75a))
* Update ignore list ([7a68c87](https://github.com/diplodoc-platform/lint/commit/7a68c87ef9f0bd5950343e1d1ee22c235ffbb242))
* Update release script ([f2a5b13](https://github.com/diplodoc-platform/lint/commit/f2a5b13ec792bab090fb70b0dd6d5504ae4cb3f5))
* Update release script ([80d6a60](https://github.com/diplodoc-platform/lint/commit/80d6a6008b9375fe3aba8a3d4d5df126a89b3053))
* Update release script ([cb2cd4d](https://github.com/diplodoc-platform/lint/commit/cb2cd4d50f7699659e9fc79cbadc59498d2a0302))
* update release-please action and add scaffolding support ([e10a1eb](https://github.com/diplodoc-platform/lint/commit/e10a1ebc3489963e0d0bdb63229db362e2f57124))
* update release.yml to publish only on release events ([024dc38](https://github.com/diplodoc-platform/lint/commit/024dc38cfcd2a7338fabcb5d43d88edfca00b15e))
* update scaffolding/.lintstagedrc.js with test execution and ESLint fixes ([b065de0](https://github.com/diplodoc-platform/lint/commit/b065de0b39daa27fc1aa7bd8e2396571e887310e))
* update version actions, node 22 ([1427e52](https://github.com/diplodoc-platform/lint/commit/1427e521eaaf762f506913bd7272233ef73225f9))
* update workflow and package-lock for standalone mode ([7fe3390](https://github.com/diplodoc-platform/lint/commit/7fe33909a55bc77ff0ba4abbae77bb936a4a2ca4))
* Use @typescript-eslint/parser ([d2ab743](https://github.com/diplodoc-platform/lint/commit/d2ab743ff63bfa8f5bbb38e6b61c632909254d16))
* use `project: true` for @typescript-eslint/parser ([7ff1cad](https://github.com/diplodoc-platform/lint/commit/7ff1cadb73841072cdc48acb5ca151db2b5af82d))
* use cross-platform file copying in bin/lint ([3cad582](https://github.com/diplodoc-platform/lint/commit/3cad582177f900fe8fcdb50cff9f825904dae7f3))
* use find + grep to filter files before ESLint to respect .eslintignore ([edc7d90](https://github.com/diplodoc-platform/lint/commit/edc7d9047f2f902b05e708af7d1fa474b6418c0d))
* use Node.js for cross-platform file copying ([44b282e](https://github.com/diplodoc-platform/lint/commit/44b282eead131564c5be25cb4504d956e2495eb2))
* use readlink for more reliable path resolution ([09def99](https://github.com/diplodoc-platform/lint/commit/09def99b70d0dbda62917e9d3eb6c792032d29f3))
* use sh-compatible syntax instead of bash-specific ([3200da0](https://github.com/diplodoc-platform/lint/commit/3200da05c6febd5d2dcbd8206ace73d11da6d37c))
* use token in checkout step for release-please workflow ([4398b00](https://github.com/diplodoc-platform/lint/commit/4398b0064d638ff02ac0a0b63ae394a5152d4a83))
* Use update instead of init on lint run ([ec23ed1](https://github.com/diplodoc-platform/lint/commit/ec23ed1392c5ccba58318f5a975e28baef6a3458))
* use YC_UI_BOT_GITHUB_TOKEN for release-please workflow ([04b4d8e](https://github.com/diplodoc-platform/lint/commit/04b4d8eefd78b3eea83a87df980fe794adc3747b))

## [1.7.2](https://github.com/diplodoc-platform/lint/compare/lint-v1.7.1...lint-v1.7.2) (2025-12-27)


### Bug Fixes

* remove package-name from release-please config ([69d9cef](https://github.com/diplodoc-platform/lint/commit/69d9cefc9309164bb1fed16e2d07bb42da6a5795))

## [1.7.1](https://github.com/diplodoc-platform/lint/compare/lint-v1.7.0...lint-v1.7.1) (2025-12-26)


### Bug Fixes

* configure prettier and gitattributes for cross-platform line endings ([e1dd209](https://github.com/diplodoc-platform/lint/commit/e1dd209d91f62aa8f7cabf7da02a13404bb67276))

## [1.7.0](https://github.com/diplodoc-platform/lint/compare/lint-v1.6.0...lint-v1.7.0) (2025-12-26)


### Features

* add .editorconfig to scaffolding ([876ac1d](https://github.com/diplodoc-platform/lint/commit/876ac1de0e48f99b607608c87a63a2dd25ff0f5e))
* add @typescript-eslint/consistent-type-imports rule ([797126d](https://github.com/diplodoc-platform/lint/commit/797126d02acfff1202cb413b4d4f5cf83cbd918a))
* add GitHub Actions workflows to scaffolding ([315614e](https://github.com/diplodoc-platform/lint/commit/315614eb288a448ffe45953b4294226b394bcfb3))
* add release-please configuration files ([22d84c7](https://github.com/diplodoc-platform/lint/commit/22d84c73fe12fe02213a47e390da881a2336fba5))
* add typecheck and build scripts to package.json ([be00b2f](https://github.com/diplodoc-platform/lint/commit/be00b2f6e003870e444fde48148bdb0b348fe7b0))
* add unit tests to pre-commit hook and fix ESLint config ([3b063db](https://github.com/diplodoc-platform/lint/commit/3b063dbfd6feb382fcab2990cd6cea04b9f0d113))
* Handle svgx extension ([56b3242](https://github.com/diplodoc-platform/lint/commit/56b3242d8fb93f2265dd2c63e8e993b21dd81cab))
* Parse import asserts ([8f314eb](https://github.com/diplodoc-platform/lint/commit/8f314ebec4ede6d48f77ea8258f2c3dfc16247a8))
* Split init and update phase ([b0e6a87](https://github.com/diplodoc-platform/lint/commit/b0e6a872624fe8c3af56ed815dee5224b7da5434))


### Bug Fixes

* add --no-warn-ignored flag to ESLint to suppress ignored file warnings ([06685b6](https://github.com/diplodoc-platform/lint/commit/06685b6d037d03607138836c110d7995b82a34f2))
* add error handling to copy-scaffolding script ([03be5a8](https://github.com/diplodoc-platform/lint/commit/03be5a8829d19675ca36cd0e93b61d94ecdffaf0))
* add eslint-env node comment to lint-staged config files ([c7516d9](https://github.com/diplodoc-platform/lint/commit/c7516d99f90b39b02ae7c788a4224da21a844fe6))
* add ignorePatterns to scaffolding/.eslintrc.js ([3a12425](https://github.com/diplodoc-platform/lint/commit/3a124252b3e41fcd4e1da337fe65305b2d252d19))
* add override for .mjs/.cjs files in ESLint config ([f494b66](https://github.com/diplodoc-platform/lint/commit/f494b661e377c0e21be86aab1f26c0d9e550fb6e))
* add releases write permission and force file overwrite on update ([c5b8684](https://github.com/diplodoc-platform/lint/commit/c5b868416e58031dded6515d06d685c3710886b0))
* Add special rules for eslintrc.json ([bb4b615](https://github.com/diplodoc-platform/lint/commit/bb4b615e75c5099f343871fb6fcbea4ab119d14a))
* add Windows .cmd wrapper for lint script ([130a79c](https://github.com/diplodoc-platform/lint/commit/130a79c468a39af31aa758a9a774a3668ed83d6a))
* always update workflows from scaffolding to ensure consistency ([ad82373](https://github.com/diplodoc-platform/lint/commit/ad823739d81624a8eb5c705650219e19960556e7))
* Change init staps sequence ([7f8aaa5](https://github.com/diplodoc-platform/lint/commit/7f8aaa54f758dbfe58adbbda6ec0a9e5cb556baa))
* correct path resolution in Windows .cmd wrapper ([04fb89d](https://github.com/diplodoc-platform/lint/commit/04fb89d911449d7c693c0a1b95bfd9504f98f01e))
* Do not rewrite husky npm script ([f0b1b85](https://github.com/diplodoc-platform/lint/commit/f0b1b85e2ba86cafc85d91f844ebb09c081c8ed2))
* explicitly set GITHUB_REPOSITORY env for release-please ([7aa30a5](https://github.com/diplodoc-platform/lint/commit/7aa30a597387bd000c0729862c2cf8e216843303))
* Extend lint-staged files lists ([b0229aa](https://github.com/diplodoc-platform/lint/commit/b0229aa0bb779d26a66717326c53a620e258d277))
* Fix bin resolution for metapackage structure ([ab75994](https://github.com/diplodoc-platform/lint/commit/ab759946f7aad0cba84458bcbf3404e09c239dec))
* Fix dummy error in packages init ([a2c34f4](https://github.com/diplodoc-platform/lint/commit/a2c34f475f9463ad0dc065a64825257aa72600ba))
* Fix install script ([9ea0d07](https://github.com/diplodoc-platform/lint/commit/9ea0d07cba75b0ef736477280ce92528726e2e5a))
* Fix packagelock ([149b4d9](https://github.com/diplodoc-platform/lint/commit/149b4d94b42c7c8c667f5c6e73236b3590a87e1e))
* Fix prettier errors ([cc2ce97](https://github.com/diplodoc-platform/lint/commit/cc2ce97f2c94fed02849f99f5f2d8b13b7655e76))
* Fix release actions ([926b7bf](https://github.com/diplodoc-platform/lint/commit/926b7bf0a0c36d657e0a990a6b1488994b2680a7))
* Fix shell script ([8743493](https://github.com/diplodoc-platform/lint/commit/8743493d09b067dd06d4d16e53288a9d2f1a7763))
* Fix windows specific ([c96a28c](https://github.com/diplodoc-platform/lint/commit/c96a28c10b393ff19000e4db37ce8d3ad7cdb11a))
* Fix Windows specific ([e4531c4](https://github.com/diplodoc-platform/lint/commit/e4531c46aaae4d3d27d4f1d2ecc4e8baab373730))
* Force update prepare script ([67ee6d2](https://github.com/diplodoc-platform/lint/commit/67ee6d26718085e124b9feba50f2a04e685f7d17))
* handle .lintstagedrc.js separately in lint-staged config ([fee8678](https://github.com/diplodoc-platform/lint/commit/fee8678ae67784c2372f21f470d4aeeaa195f7f4))
* Handle jest config ([8df332d](https://github.com/diplodoc-platform/lint/commit/8df332d2c4ec1f44b01ab9b7955df23ca784cad8))
* improve cross-platform compatibility for integration tests ([d00f796](https://github.com/diplodoc-platform/lint/commit/d00f7964d4f284f727aa9ca78c0acbb9138d2a63))
* improve scaffolding path resolution in copy-scaffolding ([993fa40](https://github.com/diplodoc-platform/lint/commit/993fa4049edd79eaf621a0d8ec5d45798667b7cd))
* improve SRCDIR path resolution in bin/lint ([08b9451](https://github.com/diplodoc-platform/lint/commit/08b945135f88693c30541483cb82c90048d2108e))
* improve Windows .cmd wrapper with sh fallback ([6187a52](https://github.com/diplodoc-platform/lint/commit/6187a52cfc4f797af21fab5fa4a481bbb264e765))
* improve workflow copying to avoid overwriting existing workflows ([2245114](https://github.com/diplodoc-platform/lint/commit/224511473f253283a29868fdd0669554f823146f))
* install @diplodoc/lint in test directory for npm script test ([d0bd5f1](https://github.com/diplodoc-platform/lint/commit/d0bd5f1e3c68a918b4d828309d2c14a0401592ef))
* make integration tests cross-platform compatible ([cc59464](https://github.com/diplodoc-platform/lint/commit/cc59464eb65e3cfc0589fff68a972df45cbd2305))
* Make internal bins force executable ([d69f85e](https://github.com/diplodoc-platform/lint/commit/d69f85e1e60e0cd6fb9f7c3b0648785191eb065d))
* prevent overwriting existing workflows during scaffolding copy ([777a7ad](https://github.com/diplodoc-platform/lint/commit/777a7ade09b8af8d43ef789cc213147c9ae9626e))
* Proxy all lint binary ([e9615cd](https://github.com/diplodoc-platform/lint/commit/e9615cdba5394b5433a3e523e2468754a04724a8))
* Proxy husky bin ([3ff236a](https://github.com/diplodoc-platform/lint/commit/3ff236a6561721e769b4b242f17ede10f115de61))
* remove incorrectly copied files with absolute paths ([e1ac063](https://github.com/diplodoc-platform/lint/commit/e1ac06358c54504632e0482ca21e69aafc349508))
* remove invalid --no-warn-ignored flag from ESLint command ([1fc9a67](https://github.com/diplodoc-platform/lint/commit/1fc9a670056054dbedce90613f8c52111a1350ea))
* remove invalid --no-warn-ignored flag from ESLint commands ([644e271](https://github.com/diplodoc-platform/lint/commit/644e27123985ea2c078ffd4f632b9e4252f1a24c))
* remove invalid releases permission from workflow ([243d68e](https://github.com/diplodoc-platform/lint/commit/243d68e05434da1b05bd0fdb307be933945378b6))
* Remove overrides for [@typescript-eslint](https://github.com/typescript-eslint) ([c1f017a](https://github.com/diplodoc-platform/lint/commit/c1f017a44a0fb82609b61b75eb50ef9154180d26))
* remove release.yml and add release-please.yml to scaffolding ([2fa48fd](https://github.com/diplodoc-platform/lint/commit/2fa48fd9e7a1facffac9af33360899c1ee2e7d4c))
* remove typecheck and build steps from lint tests workflow ([7e3a418](https://github.com/diplodoc-platform/lint/commit/7e3a418ee8a2a938119ed530630375b8ad8796ac))
* remove typecheck and build steps from lint tests workflow ([fc004b1](https://github.com/diplodoc-platform/lint/commit/fc004b1722bd845ae6e70f8d4e7347bcfbe23f95))
* Remove useless install command ([c9fce40](https://github.com/diplodoc-platform/lint/commit/c9fce40c67482ac04a145d0920c0bd1fc9edaf97))
* rename release.yml to publish.yml and update workflow ([9c29a35](https://github.com/diplodoc-platform/lint/commit/9c29a35f85dfb2b2bd2cf68d10cf460921d54bd7))
* simplify SRCDIR resolution using node realpathSync ([ab5ec97](https://github.com/diplodoc-platform/lint/commit/ab5ec9780e87cab991c2fde5cfa35433f7297326))
* simplify workflow copying logic ([0d6cb67](https://github.com/diplodoc-platform/lint/commit/0d6cb67cfb22273ed84d23dc387e4510a5e9e39c))
* Skip useless css linting for node projects ([603d093](https://github.com/diplodoc-platform/lint/commit/603d09384f40e514acd795e708ca987845c52e5c))
* Unignore rc configs ([cf201c6](https://github.com/diplodoc-platform/lint/commit/cf201c694ee4de91d6c7a98326ec07ee52254fb8))
* Update @typescript-eslint/parser ([60cf215](https://github.com/diplodoc-platform/lint/commit/60cf215e7bea2fd50953ea1f8ce1fe234b5bc75a))
* Update ignore list ([7a68c87](https://github.com/diplodoc-platform/lint/commit/7a68c87ef9f0bd5950343e1d1ee22c235ffbb242))
* Update release script ([f2a5b13](https://github.com/diplodoc-platform/lint/commit/f2a5b13ec792bab090fb70b0dd6d5504ae4cb3f5))
* Update release script ([80d6a60](https://github.com/diplodoc-platform/lint/commit/80d6a6008b9375fe3aba8a3d4d5df126a89b3053))
* Update release script ([cb2cd4d](https://github.com/diplodoc-platform/lint/commit/cb2cd4d50f7699659e9fc79cbadc59498d2a0302))
* update release-please action and add scaffolding support ([e10a1eb](https://github.com/diplodoc-platform/lint/commit/e10a1ebc3489963e0d0bdb63229db362e2f57124))
* update release.yml to publish only on release events ([024dc38](https://github.com/diplodoc-platform/lint/commit/024dc38cfcd2a7338fabcb5d43d88edfca00b15e))
* update scaffolding/.lintstagedrc.js with test execution and ESLint fixes ([b065de0](https://github.com/diplodoc-platform/lint/commit/b065de0b39daa27fc1aa7bd8e2396571e887310e))
* update version actions, node 22 ([1427e52](https://github.com/diplodoc-platform/lint/commit/1427e521eaaf762f506913bd7272233ef73225f9))
* update workflow and package-lock for standalone mode ([7fe3390](https://github.com/diplodoc-platform/lint/commit/7fe33909a55bc77ff0ba4abbae77bb936a4a2ca4))
* Use @typescript-eslint/parser ([d2ab743](https://github.com/diplodoc-platform/lint/commit/d2ab743ff63bfa8f5bbb38e6b61c632909254d16))
* use `project: true` for @typescript-eslint/parser ([7ff1cad](https://github.com/diplodoc-platform/lint/commit/7ff1cadb73841072cdc48acb5ca151db2b5af82d))
* use cross-platform file copying in bin/lint ([3cad582](https://github.com/diplodoc-platform/lint/commit/3cad582177f900fe8fcdb50cff9f825904dae7f3))
* use find + grep to filter files before ESLint to respect .eslintignore ([edc7d90](https://github.com/diplodoc-platform/lint/commit/edc7d9047f2f902b05e708af7d1fa474b6418c0d))
* use Node.js for cross-platform file copying ([44b282e](https://github.com/diplodoc-platform/lint/commit/44b282eead131564c5be25cb4504d956e2495eb2))
* use readlink for more reliable path resolution ([09def99](https://github.com/diplodoc-platform/lint/commit/09def99b70d0dbda62917e9d3eb6c792032d29f3))
* use sh-compatible syntax instead of bash-specific ([3200da0](https://github.com/diplodoc-platform/lint/commit/3200da05c6febd5d2dcbd8206ace73d11da6d37c))
* use token in checkout step for release-please workflow ([4398b00](https://github.com/diplodoc-platform/lint/commit/4398b0064d638ff02ac0a0b63ae394a5152d4a83))
* Use update instead of init on lint run ([ec23ed1](https://github.com/diplodoc-platform/lint/commit/ec23ed1392c5ccba58318f5a975e28baef6a3458))
* use YC_UI_BOT_GITHUB_TOKEN for release-please workflow ([04b4d8e](https://github.com/diplodoc-platform/lint/commit/04b4d8eefd78b3eea83a87df980fe794adc3747b))

## [1.5.1](https://github.com/diplodoc-platform/lint/compare/v1.5.0...v1.5.1) (2025-12-26)


### Bug Fixes

* always update workflows from scaffolding to ensure consistency ([ad82373](https://github.com/diplodoc-platform/lint/commit/ad823739d81624a8eb5c705650219e19960556e7))
* rename release.yml to publish.yml and update workflow ([9c29a35](https://github.com/diplodoc-platform/lint/commit/9c29a35f85dfb2b2bd2cf68d10cf460921d54bd7))

## [1.5.0](https://github.com/diplodoc-platform/lint/compare/v1.4.1...v1.5.0) (2025-12-26)


### Features

* add GitHub Actions workflows to scaffolding ([315614e](https://github.com/diplodoc-platform/lint/commit/315614eb288a448ffe45953b4294226b394bcfb3))


### Bug Fixes

* improve workflow copying to avoid overwriting existing workflows ([2245114](https://github.com/diplodoc-platform/lint/commit/224511473f253283a29868fdd0669554f823146f))
* prevent overwriting existing workflows during scaffolding copy ([777a7ad](https://github.com/diplodoc-platform/lint/commit/777a7ade09b8af8d43ef789cc213147c9ae9626e))
* simplify workflow copying logic ([0d6cb67](https://github.com/diplodoc-platform/lint/commit/0d6cb67cfb22273ed84d23dc387e4510a5e9e39c))
* update release.yml to publish only on release events ([024dc38](https://github.com/diplodoc-platform/lint/commit/024dc38cfcd2a7338fabcb5d43d88edfca00b15e))
* use cross-platform file copying in bin/lint ([3cad582](https://github.com/diplodoc-platform/lint/commit/3cad582177f900fe8fcdb50cff9f825904dae7f3))

## [1.4.1](https://github.com/diplodoc-platform/lint/compare/v1.4.0...v1.4.1) (2025-12-26)


### Bug Fixes

* remove invalid --no-warn-ignored flag from ESLint command ([1fc9a67](https://github.com/diplodoc-platform/lint/commit/1fc9a670056054dbedce90613f8c52111a1350ea))
* remove invalid --no-warn-ignored flag from ESLint commands ([644e271](https://github.com/diplodoc-platform/lint/commit/644e27123985ea2c078ffd4f632b9e4252f1a24c))

## [1.4.0](https://github.com/diplodoc-platform/lint/compare/v1.3.3...v1.4.0) (2025-12-26)


### Features

* add .editorconfig to scaffolding ([876ac1d](https://github.com/diplodoc-platform/lint/commit/876ac1de0e48f99b607608c87a63a2dd25ff0f5e))
* add unit tests to pre-commit hook and fix ESLint config ([3b063db](https://github.com/diplodoc-platform/lint/commit/3b063dbfd6feb382fcab2990cd6cea04b9f0d113))


### Bug Fixes

* add --no-warn-ignored flag to ESLint to suppress ignored file warnings ([06685b6](https://github.com/diplodoc-platform/lint/commit/06685b6d037d03607138836c110d7995b82a34f2))
* add eslint-env node comment to lint-staged config files ([c7516d9](https://github.com/diplodoc-platform/lint/commit/c7516d99f90b39b02ae7c788a4224da21a844fe6))
* add ignorePatterns to scaffolding/.eslintrc.js ([3a12425](https://github.com/diplodoc-platform/lint/commit/3a124252b3e41fcd4e1da337fe65305b2d252d19))
* add override for .mjs/.cjs files in ESLint config ([f494b66](https://github.com/diplodoc-platform/lint/commit/f494b661e377c0e21be86aab1f26c0d9e550fb6e))
* handle .lintstagedrc.js separately in lint-staged config ([fee8678](https://github.com/diplodoc-platform/lint/commit/fee8678ae67784c2372f21f470d4aeeaa195f7f4))
* improve cross-platform compatibility for integration tests ([d00f796](https://github.com/diplodoc-platform/lint/commit/d00f7964d4f284f727aa9ca78c0acbb9138d2a63))
* install @diplodoc/lint in test directory for npm script test ([d0bd5f1](https://github.com/diplodoc-platform/lint/commit/d0bd5f1e3c68a918b4d828309d2c14a0401592ef))
* make integration tests cross-platform compatible ([cc59464](https://github.com/diplodoc-platform/lint/commit/cc59464eb65e3cfc0589fff68a972df45cbd2305))
* update scaffolding/.lintstagedrc.js with test execution and ESLint fixes ([b065de0](https://github.com/diplodoc-platform/lint/commit/b065de0b39daa27fc1aa7bd8e2396571e887310e))
* update workflow and package-lock for standalone mode ([7fe3390](https://github.com/diplodoc-platform/lint/commit/7fe33909a55bc77ff0ba4abbae77bb936a4a2ca4))
* use find + grep to filter files before ESLint to respect .eslintignore ([edc7d90](https://github.com/diplodoc-platform/lint/commit/edc7d9047f2f902b05e708af7d1fa474b6418c0d))

## [1.3.3](https://github.com/diplodoc-platform/lint/compare/v1.3.2...v1.3.3) (2025-08-21)


### Bug Fixes

* Update @typescript-eslint/parser ([60cf215](https://github.com/diplodoc-platform/lint/commit/60cf215e7bea2fd50953ea1f8ce1fe234b5bc75a))

## [1.3.2](https://github.com/diplodoc-platform/lint/compare/v1.3.1...v1.3.2) (2025-08-20)


### Bug Fixes

* Update release script ([f2a5b13](https://github.com/diplodoc-platform/lint/commit/f2a5b13ec792bab090fb70b0dd6d5504ae4cb3f5))
* Update release script ([80d6a60](https://github.com/diplodoc-platform/lint/commit/80d6a6008b9375fe3aba8a3d4d5df126a89b3053))
* Update release script ([cb2cd4d](https://github.com/diplodoc-platform/lint/commit/cb2cd4d50f7699659e9fc79cbadc59498d2a0302))

## [1.3.1](https://github.com/diplodoc-platform/lint/compare/v1.3.0...v1.3.1) (2025-08-11)


### Bug Fixes

* update version actions, node 22 ([1427e52](https://github.com/diplodoc-platform/lint/commit/1427e521eaaf762f506913bd7272233ef73225f9))

## [1.3.0](https://github.com/diplodoc-platform/lint/compare/v1.2.1...v1.3.0) (2025-07-02)


### Features

* add @typescript-eslint/consistent-type-imports rule ([797126d](https://github.com/diplodoc-platform/lint/commit/797126d02acfff1202cb413b4d4f5cf83cbd918a))


### Bug Fixes

* Fix release actions ([926b7bf](https://github.com/diplodoc-platform/lint/commit/926b7bf0a0c36d657e0a990a6b1488994b2680a7))
* Update ignore list ([7a68c87](https://github.com/diplodoc-platform/lint/commit/7a68c87ef9f0bd5950343e1d1ee22c235ffbb242))

## [1.2.1](https://github.com/diplodoc-platform/lint/compare/v1.2.0...v1.2.1) (2025-01-29)


### Bug Fixes

* use `project: true` for @typescript-eslint/parser ([7ff1cad](https://github.com/diplodoc-platform/lint/commit/7ff1cadb73841072cdc48acb5ca151db2b5af82d))

## [1.2.0](https://github.com/diplodoc-platform/lint/compare/v1.1.3...v1.2.0) (2024-09-05)


### Features

* Parse import asserts ([8f314eb](https://github.com/diplodoc-platform/lint/commit/8f314ebec4ede6d48f77ea8258f2c3dfc16247a8))


### Bug Fixes

* Fix packagelock ([149b4d9](https://github.com/diplodoc-platform/lint/commit/149b4d94b42c7c8c667f5c6e73236b3590a87e1e))

## [1.1.3](https://github.com/diplodoc-platform/lint/compare/v1.1.2...v1.1.3) (2024-08-14)


### Bug Fixes

* Fix dummy error in packages init ([a2c34f4](https://github.com/diplodoc-platform/lint/commit/a2c34f475f9463ad0dc065a64825257aa72600ba))

## [1.1.2](https://github.com/diplodoc-platform/lint/compare/v1.1.1...v1.1.2) (2024-08-13)


### Bug Fixes

* Handle jest config ([8df332d](https://github.com/diplodoc-platform/lint/commit/8df332d2c4ec1f44b01ab9b7955df23ca784cad8))

## [1.1.1](https://github.com/diplodoc-platform/lint/compare/v1.1.0...v1.1.1) (2024-08-12)


### Bug Fixes

* Fix bin resolution for metapackage structure ([ab75994](https://github.com/diplodoc-platform/lint/commit/ab759946f7aad0cba84458bcbf3404e09c239dec))

## [1.1.0](https://github.com/diplodoc-platform/lint/compare/v1.0.3...v1.1.0) (2024-08-11)


### Features

* Handle svgx extension ([56b3242](https://github.com/diplodoc-platform/lint/commit/56b3242d8fb93f2265dd2c63e8e993b21dd81cab))


### Bug Fixes

* Fix prettier errors ([cc2ce97](https://github.com/diplodoc-platform/lint/commit/cc2ce97f2c94fed02849f99f5f2d8b13b7655e76))

## [1.0.3](https://github.com/diplodoc-platform/lint/compare/v1.0.2...v1.0.3) (2024-08-11)


### Bug Fixes

* Force update prepare script ([67ee6d2](https://github.com/diplodoc-platform/lint/commit/67ee6d26718085e124b9feba50f2a04e685f7d17))
* Remove overrides for [@typescript-eslint](https://github.com/typescript-eslint) ([c1f017a](https://github.com/diplodoc-platform/lint/commit/c1f017a44a0fb82609b61b75eb50ef9154180d26))

## [1.0.2](https://github.com/diplodoc-platform/lint/compare/v1.0.1...v1.0.2) (2024-08-11)


### Bug Fixes

* Change init staps sequence ([7f8aaa5](https://github.com/diplodoc-platform/lint/commit/7f8aaa54f758dbfe58adbbda6ec0a9e5cb556baa))
* Do not rewrite husky npm script ([f0b1b85](https://github.com/diplodoc-platform/lint/commit/f0b1b85e2ba86cafc85d91f844ebb09c081c8ed2))
* Make internal bins force executable ([d69f85e](https://github.com/diplodoc-platform/lint/commit/d69f85e1e60e0cd6fb9f7c3b0648785191eb065d))
* Unignore rc configs ([cf201c6](https://github.com/diplodoc-platform/lint/commit/cf201c694ee4de91d6c7a98326ec07ee52254fb8))

## [1.0.1](https://github.com/diplodoc-platform/lint/compare/v1.0.0...v1.0.1) (2024-08-11)


### Bug Fixes

* Add special rules for eslintrc.json ([bb4b615](https://github.com/diplodoc-platform/lint/commit/bb4b615e75c5099f343871fb6fcbea4ab119d14a))
* Extend lint-staged files lists ([b0229aa](https://github.com/diplodoc-platform/lint/commit/b0229aa0bb779d26a66717326c53a620e258d277))
* Fix install script ([9ea0d07](https://github.com/diplodoc-platform/lint/commit/9ea0d07cba75b0ef736477280ce92528726e2e5a))
* Fix shell script ([8743493](https://github.com/diplodoc-platform/lint/commit/8743493d09b067dd06d4d16e53288a9d2f1a7763))
* Fix windows specific ([c96a28c](https://github.com/diplodoc-platform/lint/commit/c96a28c10b393ff19000e4db37ce8d3ad7cdb11a))
* Fix Windows specific ([e4531c4](https://github.com/diplodoc-platform/lint/commit/e4531c46aaae4d3d27d4f1d2ecc4e8baab373730))
* Proxy all lint binary ([e9615cd](https://github.com/diplodoc-platform/lint/commit/e9615cdba5394b5433a3e523e2468754a04724a8))
* Proxy husky bin ([3ff236a](https://github.com/diplodoc-platform/lint/commit/3ff236a6561721e769b4b242f17ede10f115de61))
* Remove useless install command ([c9fce40](https://github.com/diplodoc-platform/lint/commit/c9fce40c67482ac04a145d0920c0bd1fc9edaf97))
* Skip useless css linting for node projects ([603d093](https://github.com/diplodoc-platform/lint/commit/603d09384f40e514acd795e708ca987845c52e5c))
* Use update instead of init on lint run ([ec23ed1](https://github.com/diplodoc-platform/lint/commit/ec23ed1392c5ccba58318f5a975e28baef6a3458))

## 1.0.0 (2024-08-10)


### Features

* Split init and update phase ([b0e6a87](https://github.com/diplodoc-platform/lint/commit/b0e6a872624fe8c3af56ed815dee5224b7da5434))
