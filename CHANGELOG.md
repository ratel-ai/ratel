# Changelog

## [0.24.0](https://github.com/ratel-ai/ratel/compare/v0.23.0...v0.24.0) (2027-01-01)


### Features

* **agents:** evals of the project agent on a real database ([#768](https://github.com/ratel-ai/ratel/issues/768)) ([3732278](https://github.com/ratel-ai/ratel/commit/3732278298429ec837d1b871398e698e0ca462c2))
* **agents:** give the project agent the RQL schema, and name the correct form in errors ([#1013](https://github.com/ratel-ai/ratel/issues/1013)) ([6ba5c43](https://github.com/ratel-ai/ratel/commit/6ba5c43cf2da822e2276d023d1d8594cfa56ff14))
* **decisions:** SAGE_BASE_URL sets Sage's address ([#975](https://github.com/ratel-ai/ratel/issues/975)) ([5e825a4](https://github.com/ratel-ai/ratel/commit/5e825a4c3a761d8c389ba8bf72799be12e106ae1))
* **evals:** cache the prompt of the reference agent ([#979](https://github.com/ratel-ai/ratel/issues/979)) ([3942780](https://github.com/ratel-ai/ratel/commit/39427808618f727d282d39abee4294378b1abf5b))
* **evals:** exact check against the expected answer ([#932](https://github.com/ratel-ai/ratel/issues/932)) ([74975d0](https://github.com/ratel-ai/ratel/commit/74975d07bd081c91f2c6166e66f233d858cc1012))
* **evals:** resolve host aliases before a run ([#987](https://github.com/ratel-ai/ratel/issues/987)) ([556ce04](https://github.com/ratel-ai/ratel/commit/556ce047f0cb038eca647b5f73f6e65c39448903))
* **evals:** show why the image build of an MCP server stopped ([#972](https://github.com/ratel-ai/ratel/issues/972)) ([34ec3af](https://github.com/ratel-ai/ratel/commit/34ec3afc0edf7ab72adeec82f5b10bdc6cbcfd14))
* **evals:** tell the reference agent the date ([#997](https://github.com/ratel-ai/ratel/issues/997)) ([07a3a39](https://github.com/ratel-ai/ratel/commit/07a3a39200f49f779684033cdf221d82cea35e85))
* **health:** task completion catches silent failures; successful tasks and their cost ([#856](https://github.com/ratel-ai/ratel/issues/856)) ([fd620b4](https://github.com/ratel-ai/ratel/commit/fd620b4ebdcf0ef88819cea24d715a54bedf2706))
* **mcp:** declare the content access of each tool ([#1024](https://github.com/ratel-ai/ratel/issues/1024)) ([1d26b43](https://github.com/ratel-ai/ratel/commit/1d26b431049c902f94874774efa71ddea54e3c49))
* **pricing:** built-in prices for the Levanto Sage models ([#1038](https://github.com/ratel-ai/ratel/issues/1038)) ([642e839](https://github.com/ratel-ai/ratel/commit/642e8393a6a75f9323bae90ef9f9d7159b6cf963))
* **sandboxes:** list MCP servers before agents ([#978](https://github.com/ratel-ai/ratel/issues/978)) ([3f908bf](https://github.com/ratel-ai/ratel/commit/3f908bf39723e9dc40c1203023b96e9f80850924))
* **telemetry:** let an edition keep text out of the self-telemetry export ([#976](https://github.com/ratel-ai/ratel/issues/976)) ([5ea85bf](https://github.com/ratel-ai/ratel/commit/5ea85bf7989ba506f45ef9952ddcd31fc9af95aa))


### Bug Fixes

* **agents:** count Bedrock calls at the regional price ([#969](https://github.com/ratel-ai/ratel/issues/969)) ([f1f9096](https://github.com/ratel-ai/ratel/commit/f1f909653037bafe166fca7573ff2a1b6522b8c3))
* **agents:** keep card details per flag values ([#1032](https://github.com/ratel-ai/ratel/issues/1032)) ([ea16aeb](https://github.com/ratel-ai/ratel/commit/ea16aebcb64ab5dcb485d678807b78581f1843a3))
* **costs:** run backfill:costs on a large database, with no false alert ([#993](https://github.com/ratel-ai/ratel/issues/993)) ([7bcd59b](https://github.com/ratel-ai/ratel/commit/7bcd59bac8a5819b8382f3f45ef9fb7fbfb9b530))
* **decisions:** closed questions follow the organization's decision vendor ([#983](https://github.com/ratel-ai/ratel/issues/983)) ([c05c8b8](https://github.com/ratel-ai/ratel/commit/c05c8b8c1b8e98695cdc756a0ee0e2574bf7f91e))
* **docker:** give outbound connections 2 s per address ([#1030](https://github.com/ratel-ai/ratel/issues/1030)) ([1bc4c7a](https://github.com/ratel-ai/ratel/commit/1bc4c7a052c5a356463bfdc7b8ebee8267aaaabc))
* **evals:** build the eval image with less memory on a larger build VM ([#971](https://github.com/ratel-ai/ratel/issues/971)) ([cb7477a](https://github.com/ratel-ai/ratel/commit/cb7477ab81cd1894ea34957f679c215a0bec221c))
* **evals:** first eval with a scorer that works on traces ([#941](https://github.com/ratel-ai/ratel/issues/941)) ([8c56d63](https://github.com/ratel-ai/ratel/commit/8c56d6351b2f68c219b64bec94764806ab12e2b9))
* **evals:** show why a host stops the run of an MCP server ([#998](https://github.com/ratel-ai/ratel/issues/998)) ([66732ea](https://github.com/ratel-ai/ratel/commit/66732ea33d0fb40f84de62b67354978cd19abacc))
* **evals:** start the eval image on the clock of its data ([#989](https://github.com/ratel-ai/ratel/issues/989)) ([211328b](https://github.com/ratel-ai/ratel/commit/211328bea78d5899ed1efbe221d14c1e11ec64bd))
* **examples:** bump ws to 8.23.4 in mastra lockfile ([b2180d5](https://github.com/ratel-ai/ratel/commit/b2180d583ade149499300345d645208000d639d9))
* **examples:** update ws to 8.23.4 in the Mastra example ([#1027](https://github.com/ratel-ai/ratel/issues/1027)) ([b2180d5](https://github.com/ratel-ai/ratel/commit/b2180d583ade149499300345d645208000d639d9))
* **health:** read the hallucination coverage from the newest calls ([#1002](https://github.com/ratel-ai/ratel/issues/1002)) ([8866ec5](https://github.com/ratel-ai/ratel/commit/8866ec5ca2cf75394c5e2904c3f91a49ce956f68))
* **health:** read the hallucination coverage from the newest calls, and time the health cards ([8866ec5](https://github.com/ratel-ai/ratel/commit/8866ec5ca2cf75394c5e2904c3f91a49ce956f68))
* **ingest:** do not count a call that returns a failed record as failed ([#1014](https://github.com/ratel-ai/ratel/issues/1014)) ([e1df82e](https://github.com/ratel-ai/ratel/commit/e1df82ea6216325d127057f02732d217b4c13bbe))
* **ingest:** Gemini and Bedrock prices, no price for built-in names ([#970](https://github.com/ratel-ai/ratel/issues/970)) ([5eb1953](https://github.com/ratel-ai/ratel/commit/5eb1953e024b42822bf5131b60155b95a12698b9))
* **ingest:** price Gemini 3.5 Flash ([#948](https://github.com/ratel-ai/ratel/issues/948)) ([86e8b55](https://github.com/ratel-ai/ratel/commit/86e8b557161a0e767b6f36bf379a0b86ede511f4))
* **ingest:** record failed Claude Code tool calls as errors ([#850](https://github.com/ratel-ai/ratel/issues/850)) ([869a116](https://github.com/ratel-ai/ratel/commit/869a1169c20db98364003e4279bc90e2be9a2d47))
* **ingest:** record failed Claude Code tool calls as errors ([#982](https://github.com/ratel-ai/ratel/issues/982)) ([869a116](https://github.com/ratel-ai/ratel/commit/869a1169c20db98364003e4279bc90e2be9a2d47))
* **ingest:** redact alphanumeric CNPJ numbers ([#939](https://github.com/ratel-ai/ratel/issues/939)) ([d940b87](https://github.com/ratel-ai/ratel/commit/d940b879d104d40465025dca15b24112f70cda14))
* **mcp:** name the correct values in query errors ([#988](https://github.com/ratel-ai/ratel/issues/988)) ([4c0aecd](https://github.com/ratel-ai/ratel/commit/4c0aecde08ef938353bb076db007039990555889))
* **readings:** find where the newest run-step spans start, then read from there ([#1001](https://github.com/ratel-ai/ratel/issues/1001)) ([d51c328](https://github.com/ratel-ai/ratel/commit/d51c328fba66e6840467e90c60d773406cdb0077))
* **repositories:** run a PR check on one sandbox, and start it when a late image comes ([#990](https://github.com/ratel-ai/ratel/issues/990)) ([90b2eef](https://github.com/ratel-ai/ratel/commit/90b2eef0232ecc80ffa269f53819c6c6a64272a9))
* **repositories:** skip the detection's model call when its input is unchanged ([#1018](https://github.com/ratel-ai/ratel/issues/1018)) ([49b4431](https://github.com/ratel-ai/ratel/commit/49b44318cd0b3fb2284c987846ad8c6ed7c44f54))
* **repositories:** the build view takes its clock, so its test does not expire ([#1004](https://github.com/ratel-ai/ratel/issues/1004)) ([93184c4](https://github.com/ratel-ai/ratel/commit/93184c4aa7d1f0a33c82235120d6a928165e34c8))
* **rql:** follow the content access of the caller ([#1017](https://github.com/ratel-ai/ratel/issues/1017)) ([c0c210b](https://github.com/ratel-ai/ratel/commit/c0c210bd686e54dee066173ddc579d49821d2d2b))
* **rql:** return true or false for a computed boolean ([#1005](https://github.com/ratel-ai/ratel/issues/1005)) ([f561670](https://github.com/ratel-ai/ratel/commit/f56167085b83b4e54296e068721d4feeab490fba))
* **sandboxes:** a run by name uses only the default branch ([#995](https://github.com/ratel-ai/ratel/issues/995)) ([8548442](https://github.com/ratel-ai/ratel/commit/85484427549f2a3027bd98835d3b6f00a10941d1))
* **settings:** keep model pricing table inside its panel ([#1039](https://github.com/ratel-ai/ratel/issues/1039)) ([eaccbd4](https://github.com/ratel-ai/ratel/commit/eaccbd4be6266cd501bb8cfc8f256f798ce780ab))
* **traces:** keep span error status message and exception events ([#835](https://github.com/ratel-ai/ratel/issues/835)) ([180a9a3](https://github.com/ratel-ai/ratel/commit/180a9a36d3ceb7b10681a7a251c2d5a5f55dbd22))
* **web:** keep context warnings off unreported cache use and tiny samples ([#954](https://github.com/ratel-ai/ratel/issues/954)) ([df16f9b](https://github.com/ratel-ai/ratel/commit/df16f9b8816d62ea9b592b0de5b96338dc3f2929))

## [0.23.0](https://github.com/ratel-ai/ratel/compare/v0.22.1...v0.23.0) (2026-12-29)


### Features

* **evals:** guided setup of an MCP server from its code ([#920](https://github.com/ratel-ai/ratel/issues/920)) ([4d64817](https://github.com/ratel-ai/ratel/commit/4d64817fddc77b4263b0692e2c1ed4b85ca1f426))
* **evals:** image of the Ratel MCP server for its evals ([#921](https://github.com/ratel-ai/ratel/issues/921)) ([6bbbc99](https://github.com/ratel-ai/ratel/commit/6bbbc99d1a139276a47c47c4d94605f0bde17dd3))
* **evals:** one list of agents and MCP servers to test ([#918](https://github.com/ratel-ai/ratel/issues/918)) ([25cbaed](https://github.com/ratel-ai/ratel/commit/25cbaed616d136a60dc470dd87c2374d0591d2f1))
* **hallucinations:** ground the rules in what the tools returned, and suggest fixes ([#843](https://github.com/ratel-ai/ratel/issues/843)) ([c47f614](https://github.com/ratel-ai/ratel/commit/c47f61425dc2080cf247e1f64bae5e1b2070e60e))


### Bug Fixes

* **decisions:** call and log the vendor that serves the organization ([#966](https://github.com/ratel-ai/ratel/issues/966)) ([a63c94f](https://github.com/ratel-ai/ratel/commit/a63c94f88dcbfd2d6d4dfd95ef4a494e5498590b))
* **evals:** judge sees each tool call and says what it did not see ([#965](https://github.com/ratel-ai/ratel/issues/965)) ([2dd6730](https://github.com/ratel-ai/ratel/commit/2dd67305229fa95e327da749894d3aeaf65dc165))
* **evals:** keep an eval run alive in a VM outage, and limit its scorings ([#949](https://github.com/ratel-ai/ratel/issues/949)) ([30b548d](https://github.com/ratel-ai/ratel/commit/30b548dca302b2fc80ad5d95ac525bfbf1d0d3ac))
* **evals:** step open eval runs every few seconds ([#931](https://github.com/ratel-ai/ratel/issues/931)) ([68ba381](https://github.com/ratel-ai/ratel/commit/68ba381311c786b2a023cb0fbbc660965fd025b7))
* **ingest:** current prices of GPT-5.6 Sol, GPT-5.5 Pro and Gemini 4 Argon ([#928](https://github.com/ratel-ai/ratel/issues/928)) ([63e0d35](https://github.com/ratel-ai/ratel/commit/63e0d3570047d24b1b9ca71d824166d66efdcc7f))
* **ingest:** price Amazon Bedrock model names ([#962](https://github.com/ratel-ai/ratel/issues/962)) ([c1254b6](https://github.com/ratel-ai/ratel/commit/c1254b62414bc93ba6ad8f4aedc06bb972bfbc7a))
* **ingest:** price Claude Opus 5.6, Sonnet 5.6 and new OpenAI models ([#926](https://github.com/ratel-ai/ratel/issues/926)) ([5c9f053](https://github.com/ratel-ai/ratel/commit/5c9f05326fe0af7ed60b4d40bc82ffe09d73baed))
* **ingest:** price each call at the price of its own day ([#929](https://github.com/ratel-ai/ratel/issues/929)) ([1467aaa](https://github.com/ratel-ai/ratel/commit/1467aaa763af40418a27321e50cb0b69c4300dea))
* **sandboxes:** local Docker file write no longer waits for the end of stdin ([#968](https://github.com/ratel-ai/ratel/issues/968)) ([e0f3565](https://github.com/ratel-ai/ratel/commit/e0f35659662007883bf6946e07876549fb4ac3f1))
* **telemetry:** do not record Next.js prerender signals as span errors ([#967](https://github.com/ratel-ai/ratel/issues/967)) ([4d18ab7](https://github.com/ratel-ai/ratel/commit/4d18ab7555ebd21a03d2448230332e5d90e1391e))

## [0.22.1](https://github.com/ratel-ai/ratel/compare/v0.22.0...v0.22.1) (2026-12-28)


### Bug Fixes

* **decisions:** hold Sage 2.1 to its measured threshold ([#925](https://github.com/ratel-ai/ratel/issues/925)) ([593b1e2](https://github.com/ratel-ai/ratel/commit/593b1e2c0daba4df60315c1cd58784d966720906))
* **decisions:** pin Levanto Sage 2.1 ([#919](https://github.com/ratel-ai/ratel/issues/919)) ([80c0ca5](https://github.com/ratel-ai/ratel/commit/80c0ca5dfa9a451930c2159899ee6dac00a366a4))
* **design-system:** keep a loading button from crashing a translated page ([#914](https://github.com/ratel-ai/ratel/issues/914)) ([1acf02e](https://github.com/ratel-ai/ratel/commit/1acf02e2fb839bfed792c9099f9d2c9adab78534))
* **pii:** mask less by mistake, find more addresses, and tell masked values apart ([#944](https://github.com/ratel-ai/ratel/issues/944)) ([74eee8c](https://github.com/ratel-ai/ratel/commit/74eee8cee5e0d8d29b845926b15fcf5434e9c3de))
* **repositories:** read a line of slashes once in the MCP server scan ([#917](https://github.com/ratel-ai/ratel/issues/917)) ([c6d611a](https://github.com/ratel-ai/ratel/commit/c6d611a8ae7b9c96e08b2dced3db45082241df22))
* **repositories:** retry GitHub reads after a 5xx or a broken connection ([#936](https://github.com/ratel-ai/ratel/issues/936)) ([9c7fd60](https://github.com/ratel-ai/ratel/commit/9c7fd60ddf6c69a711b6f0c7a7185f71ac74ce2a))
* **web:** agents, catalogs and dashboards pages draw their header outside the skeleton ([#877](https://github.com/ratel-ai/ratel/issues/877)) ([9340f1b](https://github.com/ratel-ai/ratel/commit/9340f1beb11f4336ffe8e9c1fb026a23048355b8))
* **web:** health and improvement pages draw their header first, health cards load on their own ([#873](https://github.com/ratel-ai/ratel/issues/873)) ([83d0273](https://github.com/ratel-ai/ratel/commit/83d0273c82cfede27b7cde17e61ed0e3deb232e7))
* **web:** ignore a keydown with no key in the agent widget shortcuts ([#937](https://github.com/ratel-ai/ratel/issues/937)) ([9c392fd](https://github.com/ratel-ai/ratel/commit/9c392fde8132c73fb514c30b40740ea3286dd596))
* **web:** org, evals and sandbox pages draw their header outside the skeleton ([#878](https://github.com/ratel-ai/ratel/issues/878)) ([a4f6995](https://github.com/ratel-ai/ratel/commit/a4f69955d7c3d6a0c17c897716ef7deb13acac86))
* **web:** take the project from the scope check in each page's read ([#946](https://github.com/ratel-ai/ratel/issues/946)) ([39597e2](https://github.com/ratel-ai/ratel/commit/39597e2dcf689d8928ff8ea1357b9ad31be4d742))
* **web:** the page or its layout draws the console header, the shell draws the crumbs ([#871](https://github.com/ratel-ai/ratel/issues/871)) ([4cb6e9c](https://github.com/ratel-ai/ratel/commit/4cb6e9c3f9a2606bf3341ced21647e1858b62750))
* **web:** traces pages draw their header outside the skeleton ([#875](https://github.com/ratel-ai/ratel/issues/875)) ([bf57800](https://github.com/ratel-ai/ratel/commit/bf57800e64ce8e1e326e643a170471c8bf45c882))

## [0.22.0](https://github.com/ratel-ai/ratel/compare/v0.21.0...v0.22.0) (2026-12-24)


### Features

* **mcp-evals:** agent tasks on an MCP server ([#910](https://github.com/ratel-ai/ratel/issues/910)) ([b161ad8](https://github.com/ratel-ai/ratel/commit/b161ad8abd674e70b4703957cacd1d9707ce6979))
* **mcp-evals:** cases from traces and the eval result on the map ([#911](https://github.com/ratel-ai/ratel/issues/911)) ([9bb2db6](https://github.com/ratel-ai/ratel/commit/9bb2db6c16d546027ac096af6bb803588e0a873c))
* **mcp-evals:** direct calls on an MCP server ([#908](https://github.com/ratel-ai/ratel/issues/908)) ([a719785](https://github.com/ratel-ai/ratel/commit/a719785c1a774f7d11d47d6c0ccb0a8faac7862d))
* **overview:** calmer isometric map with a continuous 2D view ([#906](https://github.com/ratel-ai/ratel/issues/906)) ([1fb852b](https://github.com/ratel-ai/ratel/commit/1fb852be319c9613de135122e29d80061635d039))

## [0.21.0](https://github.com/ratel-ai/ratel/compare/v0.20.1...v0.21.0) (2026-12-23)


### Features

* **providers:** per-organization provider routing, Claude on Bedrock EU and US ([#842](https://github.com/ratel-ai/ratel/issues/842)) ([870d645](https://github.com/ratel-ai/ratel/commit/870d645cb464ce0d1f2f7686b48f7004544355a7))
* **repositories:** detect and link MCP servers ([#894](https://github.com/ratel-ai/ratel/issues/894)) ([91d04ae](https://github.com/ratel-ai/ratel/commit/91d04ae523046b576762481bb39ef57d8e380e97))


### Bug Fixes

* **agents:** keep a run going when the output cap cuts off its tool calls ([#905](https://github.com/ratel-ai/ratel/issues/905)) ([01c1bdc](https://github.com/ratel-ai/ratel/commit/01c1bdcffe4eaabff9263f4246dc0a6e219d1c74))
* **console:** background reads survive a lost network ([#893](https://github.com/ratel-ai/ratel/issues/893)) ([1f0ef18](https://github.com/ratel-ai/ratel/commit/1f0ef186444f5267b5043a6ad2e5bbfe39850a6d))
* **fixes:** keep the topics read inside its project and off nested loops ([#900](https://github.com/ratel-ai/ratel/issues/900)) ([909e061](https://github.com/ratel-ai/ratel/commit/909e0610309753e81ab6f43cd0375e6700dbc4a9))
* **fixes:** read the tools of each topic from an index of tool calls ([#901](https://github.com/ratel-ai/ratel/issues/901)) ([2f6fff3](https://github.com/ratel-ai/ratel/commit/2f6fff3f0d6f8363afb46af05c255bf1bc8fb99a))
* **fixes:** say how to check the tool call index, and test its plan as the page reads it ([2f6fff3](https://github.com/ratel-ai/ratel/commit/2f6fff3f0d6f8363afb46af05c255bf1bc8fb99a))
* **health:** no stored score for a reading with no turns ([#879](https://github.com/ratel-ai/ratel/issues/879)) ([8f12a31](https://github.com/ratel-ai/ratel/commit/8f12a317e1ab9c74767e3305b82084d1c13369e1))
* **ingest:** let the stored-span check use the id index under FINAL ([#898](https://github.com/ratel-ai/ratel/issues/898)) ([b70f303](https://github.com/ratel-ai/ratel/commit/b70f3032b0a1e1f8a56e1977d552367375c85dc1))
* **ingest:** log trace batch timing and keep idle pool connections for 60 s ([#887](https://github.com/ratel-ai/ratel/issues/887)) ([c36cda7](https://github.com/ratel-ai/ratel/commit/c36cda77f040c32270141ea8f1ed344a078ab84f))
* **ingest:** run independent ClickHouse calls of a trace batch at the same time ([#888](https://github.com/ratel-ai/ratel/issues/888)) ([3ab779b](https://github.com/ratel-ai/ratel/commit/3ab779b39e6569d3210c1349baecc1faa9ef8776))
* **readings:** pause the intent clustering job so it does not freeze the worker ([#891](https://github.com/ratel-ai/ratel/issues/891)) ([fc1aff4](https://github.com/ratel-ai/ratel/commit/fc1aff4a585e66c61c3e706e96bc0ffa20ddbc7e))
* **readings:** pause the intent graph fold so it does not freeze the worker ([#892](https://github.com/ratel-ai/ratel/issues/892)) ([ab3dcaf](https://github.com/ratel-ai/ratel/commit/ab3dcafa38252048107241f63596af9bc82dc01e))

## [0.20.1](https://github.com/ratel-ai/ratel/compare/v0.20.0...v0.20.1) (2026-12-21)


### Bug Fixes

* drop placeholder Anthropic key from .env.example ([#883](https://github.com/ratel-ai/ratel/issues/883)) ([e61f684](https://github.com/ratel-ai/ratel/commit/e61f68492773a3aa201c44e0dd9a17811461a0f4))

## [0.20.0](https://github.com/ratel-ai/ratel/compare/v0.19.0...v0.20.0) (2026-12-21)


### Features

* **agent:** ask to connect GitHub with a card ([#853](https://github.com/ratel-ai/ratel/issues/853)) ([d4d7961](https://github.com/ratel-ai/ratel/commit/d4d7961ec33782ef3ff23c4d848420c49bfddb7f))
* **agents:** investigate fired alerts behind a flag ([#864](https://github.com/ratel-ai/ratel/issues/864)) ([38f08c4](https://github.com/ratel-ai/ratel/commit/38f08c4487ede6472c051b0aa914047e63536e20))
* **alerts:** chart of the metric in the Slack alert ([#862](https://github.com/ratel-ai/ratel/issues/862)) ([d2820c4](https://github.com/ratel-ai/ratel/commit/d2820c49668e2f8f83d06c4f7efdcde58c1643d2))
* **alerts:** incident page, linked from alerts, Explore and Slack ([#863](https://github.com/ratel-ai/ratel/issues/863)) ([e8a988e](https://github.com/ratel-ai/ratel/commit/e8a988ea80eab4f7e5a5df0334456ec1a8e8d170))
* **alerts:** link Slack alerts to their traces ([#859](https://github.com/ratel-ai/ratel/issues/859)) ([98cf0e6](https://github.com/ratel-ai/ratel/commit/98cf0e6645f89b6636c14879a966530f38097ecd))
* **alerts:** open an incident when an alert fires ([#860](https://github.com/ratel-ai/ratel/issues/860)) ([43e10f5](https://github.com/ratel-ai/ratel/commit/43e10f5db275a7aba12da16a01bfab36f37511b7))
* **alerts:** show the traces that failed a rule's check ([#861](https://github.com/ratel-ai/ratel/issues/861)) ([9b1d8ab](https://github.com/ratel-ai/ratel/commit/9b1d8abcba5b812d3dcc2258c4f694bb85aaf86c))


### Bug Fixes

* **health:** no score in the show card while the page shows no reading ([#876](https://github.com/ratel-ai/ratel/issues/876)) ([b49ffed](https://github.com/ratel-ai/ratel/commit/b49ffed154db1a34d940f18f2b9d1c3ec8057403))

## [0.19.0](https://github.com/ratel-ai/ratel/compare/v0.18.0...v0.19.0) (2026-12-18)


### Features

* **console:** give each rail icon a looping scene on hover ([#854](https://github.com/ratel-ai/ratel/issues/854)) ([d8dfddd](https://github.com/ratel-ai/ratel/commit/d8dfdddf1d6db6965c6e5d7491a53d2f003f7525))
* **explore:** show RQL rows as the Traces tables, with links ([#849](https://github.com/ratel-ai/ratel/issues/849)) ([f38af1c](https://github.com/ratel-ai/ratel/commit/f38af1cb7e6fbeac94f303cc552f07ef7d4d8f8a))
* **fixes:** approve and publish tested prompt edits in one step ([#844](https://github.com/ratel-ai/ratel/issues/844)) ([fc5df12](https://github.com/ratel-ai/ratel/commit/fc5df127bffaa62381dd79bb11fece73bdfc2c94))
* **fixes:** request human input on an existing improvement ([#828](https://github.com/ratel-ai/ratel/issues/828)) ([5ec548b](https://github.com/ratel-ai/ratel/commit/5ec548bd13863ccd3347035eaf6cfc1a6afadada))
* **fixes:** test proposed fixes before review ([#833](https://github.com/ratel-ai/ratel/issues/833)) ([e72c6b2](https://github.com/ratel-ai/ratel/commit/e72c6b2266961818526a4bae62fedec686bb6d7b))
* **fixes:** visual cards and example-first fix panel ([#834](https://github.com/ratel-ai/ratel/issues/834)) ([6b088a3](https://github.com/ratel-ai/ratel/commit/6b088a3cde29b38c1854b24276aa085df79ef808))
* **health:** Fix first only for an issue with a fix of its own, Prioritize for the rest ([#821](https://github.com/ratel-ai/ratel/issues/821)) ([9bbce6f](https://github.com/ratel-ai/ratel/commit/9bbce6f3c55444905f7a089bee856272fc6e4a70))
* **ingest:** Kafka producer and consumer on @confluentinc/kafka-javascript behind INGEST_KAFKA_CLIENT ([#848](https://github.com/ratel-ai/ratel/issues/848)) ([7b80b82](https://github.com/ratel-ai/ratel/commit/7b80b8278b5421141b4727975f789d70dc646a6b))
* **mcp:** show, a card of blocks that can be pinned, as the only MCP App view ([#840](https://github.com/ratel-ai/ratel/issues/840)) ([f68dbd0](https://github.com/ratel-ai/ratel/commit/f68dbd08df435d0facdf244a7a52be27701571c5))
* **onboarding:** continuous step motion and badger above card (RTL-36, RTL-37) ([#808](https://github.com/ratel-ai/ratel/issues/808)) ([1bb873f](https://github.com/ratel-ai/ratel/commit/1bb873faac29a6528526e95ee0c75938712ccae1))
* **onboarding:** finding-first first run, on for everyone ([#820](https://github.com/ratel-ai/ratel/issues/820)) ([84fd385](https://github.com/ratel-ai/ratel/commit/84fd385c3a71161d93813e7243079ce1ac516e9a))
* **overview:** drop the 7 / 30 days switch, always show 30 days ([#806](https://github.com/ratel-ai/ratel/issues/806)) ([d50d4ad](https://github.com/ratel-ai/ratel/commit/d50d4ad646fbbbf90608de762165c730cbf15460))
* **overview:** isometric agent flow map with plates and badge cards ([#812](https://github.com/ratel-ai/ratel/issues/812)) ([d90c44e](https://github.com/ratel-ai/ratel/commit/d90c44e20e48908a082d7786c58cf1b7c4b4892a))
* **prompts:** propose versioned prompt edits from failed runs ([#830](https://github.com/ratel-ai/ratel/issues/830)) ([fdc1d37](https://github.com/ratel-ai/ratel/commit/fdc1d372d6a3303c7bc3f28d15d23cf803005a52))
* **sandboxes:** GitHub icons in version names, commit hash secondary ([#839](https://github.com/ratel-ai/ratel/issues/839)) ([8166e7f](https://github.com/ratel-ai/ratel/commit/8166e7f8a2831a26644d34a017626ea6e3a21db3))
* **sandboxes:** one VM per sandbox version for evals and PR checks ([#827](https://github.com/ratel-ai/ratel/issues/827)) ([01c2801](https://github.com/ratel-ai/ratel/commit/01c28019bf021369fc43892ca2be6905553fdf04))
* **sandboxes:** show the source of each version in the Playground ([#829](https://github.com/ratel-ai/ratel/issues/829)) ([fc3d8cb](https://github.com/ratel-ai/ratel/commit/fc3d8cbceff4903a1363760a3cf4b0814c928d0c))
* **web:** ClickHouse is the only store of trace data; the Postgres side is removed ([#814](https://github.com/ratel-ai/ratel/issues/814)) ([d375273](https://github.com/ratel-ai/ratel/commit/d3752732aa14ab11fbed8e5a83dd3e6131c94dc1))


### Bug Fixes

* **clickhouse:** send long lists in the request body ([#824](https://github.com/ratel-ai/ratel/issues/824)) ([1903b52](https://github.com/ratel-ai/ratel/commit/1903b52c2678264ec0d08d642ec1f6029ad67986))
* **db:** drop the two foreign keys to trace_events ([#817](https://github.com/ratel-ai/ratel/issues/817)) ([d9e846f](https://github.com/ratel-ai/ratel/commit/d9e846fdf77229427aefe7f10e327613b14c4d79))
* **health:** cache the window reading and remove healthFixedWindow ([#846](https://github.com/ratel-ai/ratel/issues/846)) ([50892e6](https://github.com/ratel-ai/ratel/commit/50892e6b8bca0decc9a865f9bed9c3958ba29a45))
* **ingest:** gen_ai log join timeouts and Agent health TimeBudgetError reports ([#851](https://github.com/ratel-ai/ratel/issues/851)) ([69ed635](https://github.com/ratel-ai/ratel/commit/69ed635a03f93e629101ce2402557bfa2aeb1840))
* **ingest:** read the stall check's offsets from librdkafka statistics ([#855](https://github.com/ratel-ai/ratel/issues/855)) ([054d431](https://github.com/ratel-ai/ratel/commit/054d431da1c4cc10a94b3b8db5ea922a5eec717b))
* **jobs:** a job's transactions take the project row first, so a project delete never deadlocks with it ([#826](https://github.com/ratel-ai/ratel/issues/826)) ([c915c2c](https://github.com/ratel-ai/ratel/commit/c915c2c2b7c94576db9d8da70c00dfdc6d0dddda))
* **sandboxes:** name the missing key action on a provider 403 and log refusals ([#804](https://github.com/ratel-ai/ratel/issues/804)) ([28f8cf7](https://github.com/ratel-ai/ratel/commit/28f8cf7e61fe95bafc6d2c4c7aaf1e1157d1ff8b))
* **scorers:** sweep only the scorers that have a trace to read ([#823](https://github.com/ratel-ai/ratel/issues/823)) ([fc018ad](https://github.com/ratel-ai/ratel/commit/fc018ad2d5dd3040f95ec860ec8e49427b94e0cc))
* **session-issues:** open a session from an issue read across sessions ([#822](https://github.com/ratel-ai/ratel/issues/822)) ([3ef0f42](https://github.com/ratel-ai/ratel/commit/3ef0f42ce1da145c6c3d7e15a7e92e2909a8bad5))
* **telemetry:** name the driver error in reported failed queries ([#857](https://github.com/ratel-ai/ratel/issues/857)) ([abac5e8](https://github.com/ratel-ai/ratel/commit/abac5e89e88e5656221ed3060458da52cae1f155))
* **web:** redirect to the public origin, not the container host ([#825](https://github.com/ratel-ai/ratel/issues/825)) ([c543e24](https://github.com/ratel-ai/ratel/commit/c543e24c2b7049985e7dbead0a8de72af902f18b))
* **web:** the invite test no longer depends on a fixed date ([#816](https://github.com/ratel-ai/ratel/issues/816)) ([00a56fb](https://github.com/ratel-ai/ratel/commit/00a56fb49e69b7519e09f2f0f84a326d21a98bd9))


### Performance Improvements

* **tests:** make the slow integration test files faster ([#841](https://github.com/ratel-ai/ratel/issues/841)) ([9bdfe59](https://github.com/ratel-ai/ratel/commit/9bdfe59aeb5206bc609ce259b35d1ce316f7661d))

## [0.18.0](https://github.com/ratel-ai/ratel/compare/v0.17.0...v0.18.0) (2026-12-15)


### Features

* **dashboards:** shared time picker on dashboards (RTL-35) ([#803](https://github.com/ratel-ai/ratel/issues/803)) ([13dee83](https://github.com/ratel-ai/ratel/commit/13dee835688a2152600cfa24714aa95723da6671))
* **fixes:** group fixes by test status on the Improvements page ([#791](https://github.com/ratel-ai/ratel/issues/791)) ([edb7e3e](https://github.com/ratel-ai/ratel/commit/edb7e3ed61b1d859c1269a25398904a655c7b998))
* **onboarding:** agent-guided, describe-first setup steps (RTL-28..34) ([#796](https://github.com/ratel-ai/ratel/issues/796)) ([12179ab](https://github.com/ratel-ai/ratel/commit/12179ab8ab3233008e321f33494b0a1da20bba7f))
* **traces:** one layout for Sessions, Turns, Spans and Logs ([#792](https://github.com/ratel-ai/ratel/issues/792)) ([5a20703](https://github.com/ratel-ai/ratel/commit/5a207039943f318bfaa49e3c26aca03db3ebd378))


### Performance Improvements

* **settings:** stream model pricing section and cache seen models ([#800](https://github.com/ratel-ai/ratel/issues/800)) ([d55151c](https://github.com/ratel-ai/ratel/commit/d55151cb445c8080a64fc973806450f5c7dddf21))

## [0.17.0](https://github.com/ratel-ai/ratel/compare/v0.16.0...v0.17.0) (2026-12-14)


### Features

* **demo:** open the local demo without a login ([#794](https://github.com/ratel-ai/ratel/issues/794)) ([ba11ad3](https://github.com/ratel-ai/ratel/commit/ba11ad3cd0fd4872bdc5c25e599c57f8613a52f0))
* **web:** read Codex CLI model and tool calls from its trace events ([#797](https://github.com/ratel-ai/ratel/issues/797)) ([8fae136](https://github.com/ratel-ai/ratel/commit/8fae1360f525465702a455c7d462de3aed897b27)), closes [#793](https://github.com/ratel-ai/ratel/issues/793)
* **web:** trace data in ClickHouse, with ClickHouse as the only store when a deployment says so ([#790](https://github.com/ratel-ai/ratel/issues/790)) ([ed0d4d6](https://github.com/ratel-ai/ratel/commit/ed0d4d68b685ef82a43d991b3cc57328ab5793cb))


### Bug Fixes

* **agent:** keep the HUD hide badge on the pill's corner ([#788](https://github.com/ratel-ai/ratel/issues/788)) ([9e062cc](https://github.com/ratel-ai/ratel/commit/9e062ccc45349ff3d28d7cdbd4f616e86c08ec1e))
* **health:** align partial score card ([#789](https://github.com/ratel-ai/ratel/issues/789)) ([1652761](https://github.com/ratel-ai/ratel/commit/16527613413bfc52178447a86e2279f47cf4af4b))

## [0.16.0](https://github.com/ratel-ai/ratel/compare/v0.15.0...v0.16.0) (2026-12-14)


### Features

* **demo:** project agent demo data, tour steps and —demo installer alias ([#787](https://github.com/ratel-ai/ratel/issues/787)) ([b62b7e1](https://github.com/ratel-ai/ratel/commit/b62b7e1774cb71115b899fb8730b2e72b22086bf))
* **deploy:** AWS production templates, and a playground stack that waits for the install ([#782](https://github.com/ratel-ai/ratel/issues/782)) ([6f4c4df](https://github.com/ratel-ai/ratel/commit/6f4c4df6f78750e0c055273953e7ab64f836792a))
* **repositories:** shorter PR comment that says a merge is not a deploy ([#783](https://github.com/ratel-ai/ratel/issues/783)) ([3e3b72a](https://github.com/ratel-ai/ratel/commit/3e3b72a1f5798fe35060edc5de4eacddd95c3c11))

## [0.15.0](https://github.com/ratel-ai/ratel/compare/v0.14.0...v0.15.0) (2026-12-14)


### ⚠ BREAKING CHANGES

* **web:** eval gate for every project, remove the evalGate switch ([#747](https://github.com/ratel-ai/ratel/issues/747))

### Features

* **agent:** hide the floating agent to a bottom edge ([#739](https://github.com/ratel-ai/ratel/issues/739)) ([b644ffa](https://github.com/ratel-ai/ratel/commit/b644ffadd535060abcd5401178a3d643c11aada0))
* **agents:** card prompt for Claude Code, short card id ([ba88abf](https://github.com/ratel-ai/ratel/commit/ba88abf6b1f47c0d7c2c25ffa4b5de9ceb62be18))
* **agents:** copy a Claude Code prompt from each agent card ([#650](https://github.com/ratel-ai/ratel/issues/650)) ([ba88abf](https://github.com/ratel-ai/ratel/commit/ba88abf6b1f47c0d7c2c25ffa4b5de9ceb62be18))
* **agents:** lend the card service and a card preview to an edition ([#755](https://github.com/ratel-ai/ratel/issues/755)) ([1ab76cf](https://github.com/ratel-ai/ratel/commit/1ab76cfdfaa5f647ceb2418c37991526ef3122fb))
* **console:** dim what a load replaces, keep controls interruptible ([#714](https://github.com/ratel-ai/ratel/issues/714)) ([98c8e19](https://github.com/ratel-ai/ratel/commit/98c8e199ea9105248944610bb5fcf94b694b78ce))
* **console:** reorganize project navigation by purpose ([#771](https://github.com/ratel-ai/ratel/issues/771)) ([3272e60](https://github.com/ratel-ai/ratel/commit/3272e602b1ec0f9c36985788e8d3b65082837cd3))
* **design:** refresh console themes (Gian revamp) ([b093983](https://github.com/ratel-ai/ratel/commit/b0939831c991657c36dbf743a9835de097cde6fb))
* **FCI-78:** guard MCP tool spans against the self-telemetry loop ([#757](https://github.com/ratel-ai/ratel/issues/757)) ([7ccf978](https://github.com/ratel-ai/ratel/commit/7ccf97877c49338e5963b491efd7b295d736b04a))
* **FCI-82:** Health, Tasks and Intents by source ([#758](https://github.com/ratel-ai/ratel/issues/758)) ([1b9010d](https://github.com/ratel-ai/ratel/commit/1b9010d06bc955af6e4a2726962ad931003250de))
* **health:** read runs with no tool calls ([#673](https://github.com/ratel-ai/ratel/issues/673)) ([9619428](https://github.com/ratel-ai/ratel/commit/96194286c12814602edad9726efa48e5841ccb5c))
* **ingest:** App writes accepted telemetry to Kafka when INGEST_KAFKA_WRITE is on ([#640](https://github.com/ratel-ai/ratel/issues/640)) ([6e6a7c3](https://github.com/ratel-ai/ratel/commit/6e6a7c3115a786778e308b81f2954418bf3ff0f2))
* **ingest:** reanalyze stored ingested-only traces through a core port ([#762](https://github.com/ratel-ai/ratel/issues/762)) ([7baf164](https://github.com/ratel-ai/ratel/commit/7baf16446ff25b9b5a23fee37519557c24cda88e))
* **ingest:** refuse over-allowance traces and bound span rate at the door ([#781](https://github.com/ratel-ai/ratel/issues/781)) ([3ebc791](https://github.com/ratel-ai/ratel/commit/3ebc791953c05156d19c066606d7d3b757623726))
* **mcp:** choose the session id attribute of a project ([#666](https://github.com/ratel-ai/ratel/issues/666)) ([e69e876](https://github.com/ratel-ai/ratel/commit/e69e876069720f2fe01eb2d7c80406ce4a9831e8))
* **onboarding:** new "is ready" step behind onboardingFlow ([25334a7](https://github.com/ratel-ai/ratel/commit/25334a71e1055a9471b978ee26cbcae86f0f1da8))
* **oss:** self-hosting: safe first run, login, settings reference and release smoke test ([#641](https://github.com/ratel-ai/ratel/issues/641)) ([9a2d6c1](https://github.com/ratel-ai/ratel/commit/9a2d6c1aac54f2096d94777a2bc5f535c81dbc40))
* **repositories:** connect GitHub installations to the organization ([#765](https://github.com/ratel-ai/ratel/issues/765)) ([0bd6944](https://github.com/ratel-ai/ratel/commit/0bd6944ad3299cd329da583127b911335dafaea6))
* **session-issues:** issues from traces, their causes and proven fixes, in Agent health ([#601](https://github.com/ratel-ai/ratel/issues/601)) ([2f627a9](https://github.com/ratel-ai/ratel/commit/2f627a9c6cebb5385cf27d26fda9cadfaa05085c))
* **traces:** span attribute backfill records detected trace property keys ([#635](https://github.com/ratel-ai/ratel/issues/635)) ([32f399b](https://github.com/ratel-ai/ratel/commit/32f399bdb4942b26d44b7bb30601984046a7f110))
* **web:** Agents and MCP servers pages for every project, remove agentsPages switch ([52875c4](https://github.com/ratel-ai/ratel/commit/52875c46f59a988125f440cb01afb8221c7b4cf7))
* **web:** Agents and MCP servers pages for every project, remove the agentsPages switch ([#746](https://github.com/ratel-ai/ratel/issues/746)) ([52875c4](https://github.com/ratel-ai/ratel/commit/52875c46f59a988125f440cb01afb8221c7b4cf7))
* **web:** backfill agent runs stored before toolRunInsights ([#706](https://github.com/ratel-ai/ratel/issues/706)) ([2a64f22](https://github.com/ratel-ai/ratel/commit/2a64f2216b4e34c1ae8ae8521c2c9db4a325820a))
* **web:** Before · During · After switch on the Traces Release filter (RAT-2231) ([cf954a2](https://github.com/ratel-ai/ratel/commit/cf954a21eb88679c6c8676155fee5b4ddef454ea))
* **web:** before, during and after switch on the traces release filter ([#774](https://github.com/ratel-ai/ratel/issues/774)) ([cf954a2](https://github.com/ratel-ai/ratel/commit/cf954a21eb88679c6c8676155fee5b4ddef454ea))
* **web:** Beluga's release commits, a lean checklist with a fix prompt, release and commit filters ([#728](https://github.com/ratel-ai/ratel/issues/728)) ([8cfbb4c](https://github.com/ratel-ai/ratel/commit/8cfbb4cb88a89892fd3c75f89cabe60ab3359676))
* **web:** compact borderless agent cards, working area, reply via agent text box ([#643](https://github.com/ratel-ai/ratel/issues/643)) ([0723a55](https://github.com/ratel-ai/ratel/commit/0723a559031815ab6affa296f131073771e1abd2))
* **web:** decision step in session replay ([#689](https://github.com/ratel-ai/ratel/issues/689)) ([edff1bc](https://github.com/ratel-ai/ratel/commit/edff1bc0cfee59a044ae81b2683aaaa64c4ccd3e))
* **web:** eval gate for every project, remove the evalGate switch ([cf2f0f7](https://github.com/ratel-ai/ratel/commit/cf2f0f749a41e4af65f64b02ed31f2867fe02c74))
* **web:** eval gate for every project, remove the evalGate switch ([#747](https://github.com/ratel-ai/ratel/issues/747)) ([cf2f0f7](https://github.com/ratel-ai/ratel/commit/cf2f0f749a41e4af65f64b02ed31f2867fe02c74))
* **web:** GitHub integration works by itself: agents, commits, releases, checklist, fewer PR comments (RAT-2201) ([#727](https://github.com/ratel-ai/ratel/issues/727)) ([0236fdc](https://github.com/ratel-ai/ratel/commit/0236fdce47d16b838ea68d5bc8a1c0fae97106ca))
* **web:** indexed trace properties limit is a deployment setting ([#674](https://github.com/ratel-ai/ratel/issues/674)) ([50b96bc](https://github.com/ratel-ai/ratel/commit/50b96bc5241dfb895cca77fd19d2738d64ecd6d7))
* **web:** linked GitHub repositories for every project, remove the githubRepositories switch ([#759](https://github.com/ratel-ai/ratel/issues/759)) ([47a7837](https://github.com/ratel-ai/ratel/commit/47a7837435adb267349b7f01dbe3f104cd84b616))
* **web:** onboarding flow behind onboardingFlow, ratel connect behind agentConnect ([#730](https://github.com/ratel-ai/ratel/issues/730)) ([25334a7](https://github.com/ratel-ai/ratel/commit/25334a71e1055a9471b978ee26cbcae86f0f1da8))
* **web:** one flows switch for the whole fix; remove the project kind ([#629](https://github.com/ratel-ai/ratel/issues/629)) ([9df9424](https://github.com/ratel-ai/ratel/commit/9df94241f0620a69feec98de7b2fab05f752b210))
* **web:** overview agent without chat, behind overviewSetup ([#654](https://github.com/ratel-ai/ratel/issues/654)) ([8d4b5f9](https://github.com/ratel-ai/ratel/commit/8d4b5f9d9c7cacc268148127fbb2571ebd8f52b8))
* **web:** PII Redaction before storage, with a Privacy settings page ([#620](https://github.com/ratel-ai/ratel/issues/620)) ([a712803](https://github.com/ratel-ai/ratel/commit/a712803a64b63d0069d4ec394bf4132a7b2f8b08))
* **web:** read the edition folder from RATEL_EDITION_DIR ([#651](https://github.com/ratel-ai/ratel/issues/651)) ([750b328](https://github.com/ratel-ai/ratel/commit/750b328c7d49dcf022e8bbd787a67196455b3111))
* **web:** remove the runSteps switch, Run steps on for every project ([#659](https://github.com/ratel-ai/ratel/issues/659)) ([342ead3](https://github.com/ratel-ai/ratel/commit/342ead33f84893570c3854c5205f222900bad763))
* **web:** remove the toollessRunHealth switch, runs with no tool call on Agent health for every project ([#748](https://github.com/ratel-ai/ratel/issues/748)) ([0c93d91](https://github.com/ratel-ai/ratel/commit/0c93d91bc9dfade5d0680ca47db8e4ef7f91379a))
* **web:** remove toollessRunHealth switch, Agent health reads runs with no tool call for every project ([0c93d91](https://github.com/ratel-ai/ratel/commit/0c93d91bc9dfade5d0680ca47db8e4ef7f91379a))
* **web:** runSteps, one switch that reads every project by its steps; steps view moves into Tasks ([#634](https://github.com/ratel-ai/ratel/issues/634)) ([b588869](https://github.com/ratel-ai/ratel/commit/b588869bc3689e657fec0dd7d675d4f4fabc5eeb))
* **web:** runSteps, one switch that reads every project by its steps; the steps view moves into Tasks ([b588869](https://github.com/ratel-ai/ratel/commit/b588869bc3689e657fec0dd7d675d4f4fabc5eeb))
* **web:** set Ratel up from a coding agent with one prompt ([#756](https://github.com/ratel-ai/ratel/issues/756)) ([bee439b](https://github.com/ratel-ai/ratel/commit/bee439b7eb4332f5d4778129c88097710fc7d4c5))
* **web:** telemetry in ClickHouse, with RQL on ClickHouse behind a switch ([#680](https://github.com/ratel-ai/ratel/issues/680)) ([6588810](https://github.com/ratel-ai/ratel/commit/6588810c0f053b95f5cbbf2095d5623fa584313d))
* **web:** tool-run insights for every project, remove the toolRunInsights switch ([#709](https://github.com/ratel-ai/ratel/issues/709)) ([74e6eb0](https://github.com/ratel-ai/ratel/commit/74e6eb0c5716dd27e69d3d259ec4fc5382cd43f4))


### Bug Fixes

* **ci:** keep exit code of a test file in report preload ([f21210d](https://github.com/ratel-ai/ratel/commit/f21210d6e63d5694e4cfe937825f8e568c5c77e3))
* **ci:** keep the exit code of a test file in the report preload ([#744](https://github.com/ratel-ai/ratel/issues/744)) ([f21210d](https://github.com/ratel-ai/ratel/commit/f21210d6e63d5694e4cfe937825f8e568c5c77e3))
* **clickhouse:** count the reconcile one day at a time on a covering index ([#749](https://github.com/ratel-ai/ratel/issues/749)) ([2e6bfe8](https://github.com/ratel-ai/ratel/commit/2e6bfe879efc9101300ab0a8275add113b139dfa))
* **clickhouse:** reconcile counts Postgres a day at a time on covering index ([2e6bfe8](https://github.com/ratel-ai/ratel/commit/2e6bfe879efc9101300ab0a8275add113b139dfa))
* **docs:** settings reference for the agents ClickHouse switches ([#754](https://github.com/ratel-ai/ratel/issues/754)) ([231539a](https://github.com/ratel-ai/ratel/commit/231539ae93e4b6420a8bf8fa59d02d5196d917d0))
* drop the placeholder Anthropic key from .env.example and ignore unreachable README links ([#738](https://github.com/ratel-ai/ratel/issues/738)) ([b8b0d40](https://github.com/ratel-ai/ratel/commit/b8b0d40bccc6a275df6b66a1167aae5c78e0b520))
* drop the placeholder Anthropic key from .env.example, ignore unreachable README links ([b8b0d40](https://github.com/ratel-ai/ratel/commit/b8b0d40bccc6a275df6b66a1167aae5c78e0b520))
* **ingest:** cut text on a character boundary and keep the ledger rows of an export ([#740](https://github.com/ratel-ai/ratel/issues/740)) ([5c33188](https://github.com/ratel-ai/ratel/commit/5c331888cab258559c45b0ee372ddfc58150d5b4))
* **ingest:** cut text on a character boundary, clean ledger rows before insert ([5c33188](https://github.com/ratel-ai/ratel/commit/5c331888cab258559c45b0ee372ddfc58150d5b4))
* **ingest:** Kafka rebalances as warnings, cron step failures reported once ([611dbdc](https://github.com/ratel-ai/ratel/commit/611dbdcab70459caec6158082f09dc85faab3784))
* **ingest:** log Kafka rebalances as warnings and report cron failures once ([#752](https://github.com/ratel-ai/ratel/issues/752)) ([611dbdc](https://github.com/ratel-ai/ratel/commit/611dbdcab70459caec6158082f09dc85faab3784))
* **ingest:** span insert takes out text that Postgres refuses ([#664](https://github.com/ratel-ai/ratel/issues/664)) ([be0be23](https://github.com/ratel-ai/ratel/commit/be0be23b4f7198aac251ab10fa209fd6d24493e4))
* **ledger:** turn build skips no batch that commits late ([#742](https://github.com/ratel-ai/ratel/issues/742)) ([6dae9eb](https://github.com/ratel-ai/ratel/commit/6dae9ebb87e1f737d770e63e717b00333157be56))
* **oss:** first-run fixes and public text for the open-source launch ([#665](https://github.com/ratel-ai/ratel/issues/665)) ([8156d25](https://github.com/ratel-ai/ratel/commit/8156d25fd182f13bc1678b2dc6c68cdf99f758d0))
* **repositories:** claim a sandbox build before its replay runs start ([#684](https://github.com/ratel-ai/ratel/issues/684)) ([78ab9e7](https://github.com/ratel-ai/ratel/commit/78ab9e7632d10bcbfd3b8a821ed998ba481ef60f))
* **repositories:** claim sandbox build before replay runs start ([78ab9e7](https://github.com/ratel-ai/ratel/commit/78ab9e7632d10bcbfd3b8a821ed998ba481ef60f))
* **repositories:** find and link each pipeline agent of an app ([#766](https://github.com/ratel-ai/ratel/issues/766)) ([d390078](https://github.com/ratel-ai/ratel/commit/d390078cb8a3a250fba5b7cac1924f2959006ace))
* restore [#686](https://github.com/ratel-ai/ratel/issues/686) and [#687](https://github.com/ratel-ai/ratel/issues/687), dropped by [#689](https://github.com/ratel-ai/ratel/issues/689) ([#690](https://github.com/ratel-ai/ratel/issues/690)) ([42e75de](https://github.com/ratel-ai/ratel/commit/42e75dec755e5b91bc8289afd28cbf2e6209be4e))
* **verify:** make first admin on /setup and sign in before browser step ([93f2118](https://github.com/ratel-ai/ratel/commit/93f21184bc18f660fc4ff841c6a4e257abd7ef90))
* **verify:** sign in through the first-run setup before the browser step ([#741](https://github.com/ratel-ai/ratel/issues/741)) ([93f2118](https://github.com/ratel-ai/ratel/commit/93f21184bc18f660fc4ff841c6a4e257abd7ef90))
* **web:** a ClickHouse error text of RQL never holds the project-key secret ([#724](https://github.com/ratel-ai/ratel/issues/724)) ([c5ee771](https://github.com/ratel-ai/ratel/commit/c5ee7719599e572b6cf5c30d5a76f0600c49a05a))
* **web:** a session is Failed only when its last run failed ([#658](https://github.com/ratel-ai/ratel/issues/658)) ([7ef820b](https://github.com/ratel-ai/ratel/commit/7ef820b6fbdef1da5f924e0a704b57db0d0589c1))
* **web:** agents page layout and handoff map names ([#699](https://github.com/ratel-ai/ratel/issues/699)) ([a785540](https://github.com/ratel-ai/ratel/commit/a7855406b554bd31619ccb0c9c753f9382ac4991))
* **web:** align 2 stale tests with flag removals ([#751](https://github.com/ratel-ai/ratel/issues/751)) ([250c696](https://github.com/ratel-ai/ratel/commit/250c696d1f46812d3120ab8e0a68ffc9496fea34))
* **web:** backfill follows tool-run insights for every project ([#750](https://github.com/ratel-ai/ratel/issues/750)) ([a5176d5](https://github.com/ratel-ai/ratel/commit/a5176d5dcd8cc655e4153f3fd5db751fc6fb6218))
* **web:** ClickHouse cannot stop a deploy, and the backfill runs to its end ([#704](https://github.com/ratel-ai/ratel/issues/704)) ([b0ea7cb](https://github.com/ratel-ai/ratel/commit/b0ea7cb291a79c7196d8ad6a6496f745a8d1f93d))
* **web:** ClickHouse cleanup of moved rows reads by an id index, reconcile ignores rows in flight ([#734](https://github.com/ratel-ai/ratel/issues/734)) ([1f2f2df](https://github.com/ratel-ai/ratel/commit/1f2f2df5830248bf8ffc26dbda41ad8c16233cbd))
* **web:** count trace-signals tool naming on partial indexes ([976230c](https://github.com/ratel-ai/ratel/commit/976230c928b3a428d35985d08001909531246e69))
* **web:** default security headers on every response ([#683](https://github.com/ratel-ai/ratel/issues/683)) ([b500daa](https://github.com/ratel-ai/ratel/commit/b500daa2a9e7d39e57459175dc205d7ca4fb9dfd))
* **web:** fix titles, token outliers and agent error labels found dogfooding on Beluga ([#637](https://github.com/ratel-ai/ratel/issues/637)) ([53983cb](https://github.com/ratel-ai/ratel/commit/53983cb91583fa946435d25c81bef7b23f04a8f9))
* **web:** GitHub repositories: link step, deep agent detection, detection status, org Manage link ([#682](https://github.com/ratel-ai/ratel/issues/682)) ([5b7b1f3](https://github.com/ratel-ai/ratel/commit/5b7b1f354656f41ffbff6b4cbfecc7cc2e68baf6))
* **web:** keep Agent health current on a busy project and say what it covers ([#707](https://github.com/ratel-ai/ratel/issues/707)) ([ab459d1](https://github.com/ratel-ai/ratel/commit/ab459d13047797bd83f3c341c5315bf1ec097223))
* **web:** keep long trace pages short: fold crowded steps, window turns, cap events ([#652](https://github.com/ratel-ai/ratel/issues/652)) ([806b9dd](https://github.com/ratel-ai/ratel/commit/806b9dd9c8d6572f8bc8ce38ed4d86a338d1077d))
* **web:** keep the agent box above the iOS keyboard, no zoom on focus ([#703](https://github.com/ratel-ai/ratel/issues/703)) ([3add597](https://github.com/ratel-ai/ratel/commit/3add59717242643dd6c997ed1cb74d40d0facff2))
* **web:** move release version helpers to contracts so synthesis no longer imports views ([#736](https://github.com/ratel-ai/ratel/issues/736)) ([06790df](https://github.com/ratel-ai/ratel/commit/06790dff036e2cb62cf601357df94b5b75470a8b))
* **web:** one pile for the HUD's cards and toasts, smoother HUD motion ([#715](https://github.com/ratel-ai/ratel/issues/715)) ([911df72](https://github.com/ratel-ai/ratel/commit/911df72689a4e1c5ac2fe3cf42b932d00685b768))
* **web:** Overview skeleton cards stay in their cells ([#661](https://github.com/ratel-ai/ratel/issues/661)) ([ed9d5f9](https://github.com/ratel-ai/ratel/commit/ed9d5f9e60234c9bea15f019d618f4d80b96c904))
* **web:** readable names in the Overview map, counts off the arrows ([#711](https://github.com/ratel-ai/ratel/issues/711)) ([57d8b2d](https://github.com/ratel-ai/ratel/commit/57d8b2da88aad5c903dbcaba17fcfaff7f54e038))
* **web:** readable names in the Overview map, counts off the arrows (RTL-12) ([57d8b2d](https://github.com/ratel-ai/ratel/commit/57d8b2da88aad5c903dbcaba17fcfaff7f54e038))
* **web:** send default security headers ([b500daa](https://github.com/ratel-ai/ratel/commit/b500daa2a9e7d39e57459175dc205d7ca4fb9dfd))
* **web:** sessions for workflow runs and for a session id on any span ([#663](https://github.com/ratel-ai/ratel/issues/663)) ([38c50bc](https://github.com/ratel-ai/ratel/commit/38c50bc51e04b86655106e95b75991c66dbba891))
* **web:** stop trace-signals tool naming read from timing out ([#773](https://github.com/ratel-ai/ratel/issues/773)) ([976230c](https://github.com/ratel-ai/ratel/commit/976230c928b3a428d35985d08001909531246e69))
* **web:** the reconcile counts a model call on the day ClickHouse stores it ([#719](https://github.com/ratel-ai/ratel/issues/719)) ([804e492](https://github.com/ratel-ai/ratel/commit/804e492597f5bf6d51817a9b1ba9a0b3fad199f8))
* **web:** wide Overview, readable agent map, open a tool's failed calls ([#653](https://github.com/ratel-ai/ratel/issues/653)) ([0b96abe](https://github.com/ratel-ai/ratel/commit/0b96abe6f657ba9cadd85a0250e71d242314e757))


### Performance Improvements

* **agents:** read the agent activity from a run rollup in ClickHouse ([#764](https://github.com/ratel-ai/ratel/issues/764)) ([f6932b8](https://github.com/ratel-ai/ratel/commit/f6932b82de3fd4ddc25b8eb522e9cf2aa5ef6ddc))
* **web:** console shell at once, streamed pages, less JavaScript ([#646](https://github.com/ratel-ai/ratel/issues/646)) ([4cd0648](https://github.com/ratel-ai/ratel/commit/4cd0648b31b033b1cb555d8bc4463e9cbe1554d7))
* **web:** index turn events with agent runs ([#708](https://github.com/ratel-ai/ratel/issues/708)) ([a74c426](https://github.com/ratel-ai/ratel/commit/a74c4260918c32aea883e9e077edd3d3c0046a81))
* **web:** keep the Sessions and Turns lists fast on old statistics ([#743](https://github.com/ratel-ai/ratel/issues/743)) ([8f8e316](https://github.com/ratel-ai/ratel/commit/8f8e3168c81be8de184223d109f42847c63f47ea))
* **web:** load the Overview, the Agents page and the Sessions summary fast on projects with many runs ([#701](https://github.com/ratel-ai/ratel/issues/701)) ([cd0f7e0](https://github.com/ratel-ai/ratel/commit/cd0f7e0937bbb0bf334134202244de46feb6e4c3))
* **web:** Overview map, Agents page and list_agents read ClickHouse behind a switch, with shadow mode (RTL-17, RTL-18) ([#753](https://github.com/ratel-ai/ratel/issues/753)) ([63d2333](https://github.com/ratel-ai/ratel/commit/63d2333ee682a72d3464fa93aa4368aab9d1c888))
* **web:** prefilter the MCP map reads of ClickHouse by trace ([#779](https://github.com/ratel-ai/ratel/issues/779)) ([6cf7caf](https://github.com/ratel-ai/ratel/commit/6cf7caf46bb50eed6039650134f55e0ed9139c27))
* **web:** stream each Overview widget on its own read ([#677](https://github.com/ratel-ai/ratel/issues/677)) ([3ba1637](https://github.com/ratel-ai/ratel/commit/3ba16379172812cc58deddb7e617ceae1457855d))
* **web:** stream the console sidebar, skeleton that matches it ([#662](https://github.com/ratel-ai/ratel/issues/662)) ([621c79d](https://github.com/ratel-ai/ratel/commit/621c79dceee8032d4c596369c105c2b0fa5e9039))


### Reverts

* **web:** stop trace-signals tool naming read from timing out ([#773](https://github.com/ratel-ai/ratel/issues/773)) ([#776](https://github.com/ratel-ai/ratel/issues/776)) ([ff59bbd](https://github.com/ratel-ai/ratel/commit/ff59bbda765cc98c29192a4051055f2c91086671))

## [0.14.0](https://github.com/ratel-ai/ratel/compare/v0.13.0...v0.14.0) (2026-12-07)


### Features

* **catalog:** prompts and models in the Catalog, served to the SDK ([#626](https://github.com/ratel-ai/ratel/issues/626)) ([01e0ea0](https://github.com/ratel-ai/ratel/commit/01e0ea09f4ce4aeec913529f1c80c15bce69e489))
* **oss:** open-source launch: data in, integrations and public text for self-hosters (RAT-1046) ([#627](https://github.com/ratel-ai/ratel/issues/627)) ([1edc976](https://github.com/ratel-ai/ratel/commit/1edc976cdb611608120f517744dce48eca0b6e0c))
* **rql:** suggest property and attribute keys in the RQL field, name keys to index ([#618](https://github.com/ratel-ai/ratel/issues/618)) ([2a7f6a2](https://github.com/ratel-ai/ratel/commit/2a7f6a2612e1515c8db4f2d14295089d97897a38))
* **rql:** suggest property/attribute keys in RQL field, note keys to index ([2a7f6a2](https://github.com/ratel-ai/ratel/commit/2a7f6a2612e1515c8db4f2d14295089d97897a38))
* **traces:** fill custom span attributes of spans stored before RTL-1775 ([#616](https://github.com/ratel-ai/ratel/issues/616)) ([81bd319](https://github.com/ratel-ai/ratel/commit/81bd3194ab50b41ee7a0f2504b53bb785d680d8c))
* **traces:** fill custom span attrs of spans stored before RTL-1775 from raw store ([81bd319](https://github.com/ratel-ai/ratel/commit/81bd3194ab50b41ee7a0f2504b53bb785d680d8c))
* **web:** a flow run is a turn, linked by its conversation; steps show their own time ([f86497d](https://github.com/ratel-ai/ratel/commit/f86497d71204ff14c645dcba887fefa46586462d))
* **web:** with flows, ask for content only on step types the traces show ([b638e94](https://github.com/ratel-ai/ratel/commit/b638e94963d3dba3c3e6395c963a5150a5073a65))


### Bug Fixes

* **rql:** parser never fails on worker start; Explore error boundary and logs ([#623](https://github.com/ratel-ai/ratel/issues/623)) ([6d56ed1](https://github.com/ratel-ai/ratel/commit/6d56ed1282041450fc766593f4fa619558225802))
* **web:** reload once when a tab from an older deploy loses a chunk or a server action ([#624](https://github.com/ratel-ai/ratel/issues/624)) ([4727686](https://github.com/ratel-ai/ratel/commit/4727686f2443e7b9ee455b930be5e55100dc8d4d))
* **web:** reload once when a tab from an older deploy loses a chunk or action ([4727686](https://github.com/ratel-ai/ratel/commit/4727686f2443e7b9ee455b930be5e55100dc8d4d))
* **web:** RQL parity and alert-turn tests pass on a busy CI runner ([#621](https://github.com/ratel-ai/ratel/issues/621)) ([8bbe964](https://github.com/ratel-ai/ratel/commit/8bbe964d55f206307a4eb8d09d2e5fcb55bbb597))

## [0.13.0](https://github.com/ratel-ai/ratel/compare/v0.12.0...v0.13.0) (2026-12-06)


### Features

* Hallucination detection ([#440](https://github.com/ratel-ai/ratel/issues/440)) ([57802e0](https://github.com/ratel-ai/ratel/commit/57802e00a49cc568f9b97ce708ba3eaac0642faf))
* **platform:** a feature check per vendor, one command and one table ([#592](https://github.com/ratel-ai/ratel/issues/592)) ([e404738](https://github.com/ratel-ai/ratel/commit/e40473815a8b3b2f15ca88348fade48af18b14db))
* **platform:** choose the vendor of each kind of model ([#442](https://github.com/ratel-ai/ratel/issues/442)) ([a36a4cb](https://github.com/ratel-ai/ratel/commit/a36a4cbd28f4bc43e1fd51c8db5068af37bf8968))
* **platform:** OpenRouter and Vercel AI Gateway as model vendors ([#572](https://github.com/ratel-ai/ratel/issues/572)) ([a6b97f4](https://github.com/ratel-ai/ratel/commit/a6b97f4cbfdf6fc7fabdb2db3078979ab829fde2))
* **repositories:** show the branch Ratel builds and follow GitHub default-branch changes ([#605](https://github.com/ratel-ai/ratel/issues/605)) ([ec2304b](https://github.com/ratel-ai/ratel/commit/ec2304beaaf2848ef298c7da82ead86d1daddef4))
* **rql:** per-run queries: subquery, lead/lag, first/last/arg_max, tool_calls table ([#612](https://github.com/ratel-ai/ratel/issues/612)) ([5b43386](https://github.com/ratel-ai/ratel/commit/5b433860423a2bc889c7356febca5a984c2d43b9))
* **sandboxes:** Playground as a chat with lanes to compare ([#599](https://github.com/ratel-ai/ratel/issues/599)) ([b28c013](https://github.com/ratel-ai/ratel/commit/b28c0136e26ece7400060945ff7f86b9fbf8251f))
* Sentiment analysis, task completion and root causes ([#439](https://github.com/ratel-ai/ratel/issues/439)) ([8bf7f83](https://github.com/ratel-ai/ratel/commit/8bf7f83db646b0b5b8a87ec6860067affd61d71f))
* **traces:** keep custom span attributes readable; filters and group-bys need the index ([#597](https://github.com/ratel-ai/ratel/issues/597)) ([f009fb0](https://github.com/ratel-ai/ratel/commit/f009fb0d4ce8f3394e9e008e5d165cb7562f2910))
* **traces:** per-run trace columns, Idle split, tool call stats, TTFT ([#611](https://github.com/ratel-ai/ratel/issues/611)) ([96c78b3](https://github.com/ratel-ai/ratel/commit/96c78b36a565ca2465bb29cbb336f1410e685f94))
* **web:** agent answers as Markdown, cards that lead with the decision ([#593](https://github.com/ratel-ai/ratel/issues/593)) ([6b71d4f](https://github.com/ratel-ai/ratel/commit/6b71d4f7fbd8d8ad7427a43457a344fc93ffc2a6))


### Bug Fixes

* **cost:** accurate cost figures in get_cost_by_day and get_cost_by_tool ([#608](https://github.com/ratel-ai/ratel/issues/608)) ([692b467](https://github.com/ratel-ai/ratel/commit/692b4671e4988dfc3e8c6b2c62435f971e0ced32))
* **health:** Agent health reads the shown window behind healthFixedWindow ([#610](https://github.com/ratel-ai/ratel/issues/610)) ([eadb8a4](https://github.com/ratel-ai/ratel/commit/eadb8a43e9154476db25ab8a3c00aad16ef54638))
* **mcp-apps:** keep list view within its size budget ([#594](https://github.com/ratel-ai/ratel/issues/594)) ([d1de9fc](https://github.com/ratel-ai/ratel/commit/d1de9fc2e766c18cb4ebc4db40698f61cc5ba49d))
* **sandboxes:** let the run container flush its traces before removal ([#604](https://github.com/ratel-ai/ratel/issues/604)) ([5845b74](https://github.com/ratel-ai/ratel/commit/5845b748f903865a40a8b1b08e8e68ccf494a1ad))
* **sandboxes:** stop run container before removal so its traces flush ([5845b74](https://github.com/ratel-ai/ratel/commit/5845b748f903865a40a8b1b08e8e68ccf494a1ad))
* **traces:** one failed-run rule behind unifiedRunStatus ([#609](https://github.com/ratel-ai/ratel/issues/609)) ([f8c5f5e](https://github.com/ratel-ai/ratel/commit/f8c5f5e6aaabccf7962f406542a5e5d53383e946))
* **web:** give rql console review test its PGlite property names ([#614](https://github.com/ratel-ai/ratel/issues/614)) ([58bf26e](https://github.com/ratel-ai/ratel/commit/58bf26e4d34cc8ac10cdb832f29a83ff6daa2d89))
* **web:** record trace property keys on kafka ingest ([#596](https://github.com/ratel-ai/ratel/issues/596)) ([821b23a](https://github.com/ratel-ai/ratel/commit/821b23a30c99eb0d8456653dae596a194a6f2840))

## [0.12.0](https://github.com/ratel-ai/ratel/compare/v0.11.0...v0.12.0) (2026-12-03)


### Features

* **repositories:** Build on Ratel, and one New sandbox entry ([#583](https://github.com/ratel-ai/ratel/issues/583)) ([0a0ee20](https://github.com/ratel-ai/ratel/commit/0a0ee2051134726e99c0197f75166032bdfcabcd))
* **web:** light theme for the console ([#563](https://github.com/ratel-ai/ratel/issues/563)) ([ca0d20a](https://github.com/ratel-ai/ratel/commit/ca0d20a372b841fa98bedf32cbf8ecc3406b19a4))
* **web:** read every project for what it is: agent hosts, tool servers and content-off chats ([#571](https://github.com/ratel-ai/ratel/issues/571)) ([d2f0d25](https://github.com/ratel-ai/ratel/commit/d2f0d25c9108e2acf92235ff2da305b432dab0ab))


### Bug Fixes

* **web:** agent health false positives, round 2 ([#589](https://github.com/ratel-ai/ratel/issues/589)) ([4f9784a](https://github.com/ratel-ai/ratel/commit/4f9784aedb9bd692b381f24ffd93fe75ae558f24))
* **web:** break the import cycle between agents and repositories ([#586](https://github.com/ratel-ai/ratel/issues/586)) ([93b554c](https://github.com/ratel-ai/ratel/commit/93b554c4ac6baf35afffde5a528eb5d0d5ac22c5))

## [0.11.0](https://github.com/ratel-ai/ratel/compare/v0.10.0...v0.11.0) (2026-12-02)


### Features

* **platform:** record the Ratel client version of API requests; ADR 0014 on editions ([#573](https://github.com/ratel-ai/ratel/issues/573)) ([7b1d8ea](https://github.com/ratel-ai/ratel/commit/7b1d8ea03e86109c8441fa03cbd243e381a2f8c9))
* **sandboxes:** run and build self-hosted sandboxes on Ratel Cloud ([#577](https://github.com/ratel-ai/ratel/issues/577)) ([a19d136](https://github.com/ratel-ai/ratel/commit/a19d13610db20c8dd59c0f8ba6953d9d82042270))
* **web:** agents backbone (project agent, user agent, cards, routines, Slack, MCP) ([#557](https://github.com/ratel-ai/ratel/issues/557)) ([4eb3bd5](https://github.com/ratel-ai/ratel/commit/4eb3bd5f3b45b93003e44cd77af7f7f795184e2e))

## [0.10.0](https://github.com/ratel-ai/ratel/compare/v0.9.0...v0.10.0) (2026-12-02)


### Features

* **repositories:** GitHub connection, code agents, simulated sandboxes and PR before/after ([#559](https://github.com/ratel-ai/ratel/issues/559)) ([27b2878](https://github.com/ratel-ai/ratel/commit/27b2878e02888e1927ea9d8930b6a0c8eff18fb9))
* **RP-1118:** list span attribute keys over MCP ([#569](https://github.com/ratel-ai/ratel/issues/569)) ([4a167e0](https://github.com/ratel-ai/ratel/commit/4a167e05bfaf7136f39af615071684aea406725a))


### Bug Fixes

* **db:** refuse migration when journal drifts from applied rows ([#576](https://github.com/ratel-ai/ratel/issues/576)) ([5a13282](https://github.com/ratel-ai/ratel/commit/5a13282f17efe5a80808910bbfea8ff6ee9ae262))
* **evals:** match expected tools by their exact names ([#546](https://github.com/ratel-ai/ratel/issues/546)) ([0d09a16](https://github.com/ratel-ai/ratel/commit/0d09a16dd5d14537379ecbfca2d2b88790046797))
* **health:** count cut-off runs as aborted, not completed ([24d8812](https://github.com/ratel-ai/ratel/commit/24d88123736919d4dc4dcaebf844a14160724396))
* **RP-1115:** count executed tool calls in get_cost_by_tool ([#568](https://github.com/ratel-ai/ratel/issues/568)) ([52699dc](https://github.com/ratel-ai/ratel/commit/52699dcf0c945d57cdf39f8b5b0382a321888f06))
* **RP-1116:** exact count of matching rows in RQL, add count_if ([#567](https://github.com/ratel-ai/ratel/issues/567)) ([792a8d6](https://github.com/ratel-ai/ratel/commit/792a8d6f21b59cf6bb34bda2d1a15381f7b182f3))
* **RP-1117:** count cut-off runs as Aborted in Agent health ([#570](https://github.com/ratel-ai/ratel/issues/570)) ([24d8812](https://github.com/ratel-ai/ratel/commit/24d88123736919d4dc4dcaebf844a14160724396))
* **rql:** exact count of matching rows, add count_if ([792a8d6](https://github.com/ratel-ai/ratel/commit/792a8d6f21b59cf6bb34bda2d1a15381f7b182f3))

## [0.9.0](https://github.com/ratel-ai/ratel/compare/v0.8.0...v0.9.0) (2026-11-29)


### Features

* **web:** templates page with search, categories and pages ([#539](https://github.com/ratel-ai/ratel/issues/539)) ([d2dccd6](https://github.com/ratel-ai/ratel/commit/d2dccd62900baea3d2cfc7992fe9d2c51d514b89))


### Bug Fixes

* **web:** bound the parse time of RQL text ([#540](https://github.com/ratel-ai/ratel/issues/540)) ([edced7e](https://github.com/ratel-ai/ratel/commit/edced7e180257dcfc551622906825dbfddf4e455))
* **web:** compile RQL without holding the server thread ([#544](https://github.com/ratel-ai/ratel/issues/544)) ([8539d17](https://github.com/ratel-ai/ratel/commit/8539d17e7fcb4cc56df2ab7d5a71ed9d03ebff12))
* **web:** fairer RQL limits per organization and stricter input checks ([#541](https://github.com/ratel-ai/ratel/issues/541)) ([68f7509](https://github.com/ratel-ai/ratel/commit/68f75091b888b716c693d485c7830ec21c3ec366))

## [0.8.0](https://github.com/ratel-ai/ratel/compare/v0.7.0...v0.8.0) (2026-11-29)


### Features

* **evals:** Datasets and Evals pages with score charts, runs inside each eval ([#521](https://github.com/ratel-ai/ratel/issues/521)) ([23e15a2](https://github.com/ratel-ai/ratel/commit/23e15a281ce65870454ae208e6b581e5188e2da5))
* **evals:** datasets first-class, runs per eval, score history (RP-448, RP-449, RP-450) ([#519](https://github.com/ratel-ai/ratel/issues/519)) ([b4162ff](https://github.com/ratel-ai/ratel/commit/b4162ff88f9271ccd3a44c86977a3e682db007f9))
* **evals:** eval definitions with datasets, suite runs and one suite table ([#509](https://github.com/ratel-ai/ratel/issues/509)) ([6ce2287](https://github.com/ratel-ai/ratel/commit/6ce228742a9193e5f0f7f4686ea6bb62c7670871))
* **mcp:** sandbox and eval tools for Claude Code ([#491](https://github.com/ratel-ai/ratel/issues/491)) ([658a875](https://github.com/ratel-ai/ratel/commit/658a87522918582cbb6325f2c39b6eed96ce2359))
* **sandboxes:** run pushed agent images on Ratel sandbox VMs ([#487](https://github.com/ratel-ai/ratel/issues/487)) ([61b561b](https://github.com/ratel-ai/ratel/commit/61b561b2bce2b44a95e0aad0016ecaead8f61444))
* **web:** compare evals with a pinned baseline ([#464](https://github.com/ratel-ai/ratel/issues/464)) ([1f631e6](https://github.com/ratel-ai/ratel/commit/1f631e6c09d5572eb9ec2f605ca47e4c419c18fd))
* **web:** run agents on Ratel sandboxes ([#462](https://github.com/ratel-ai/ratel/issues/462)) ([da135ea](https://github.com/ratel-ai/ratel/commit/da135ea1bebe664c09cf9b7636070a14e2fe067a))
* **web:** run evals on Ratel sandboxes ([#463](https://github.com/ratel-ai/ratel/issues/463)) ([828021d](https://github.com/ratel-ai/ratel/commit/828021d6eade09a29d75999f9cef778b2beab289))
* **web:** show inputs and outputs first on the sandbox and evals pages ([#492](https://github.com/ratel-ai/ratel/issues/492)) ([0cdbfff](https://github.com/ratel-ai/ratel/commit/0cdbfff8112ba47bb66e286da40ea1147813f9e3))


### Bug Fixes

* **evals:** adversarial review findings of the eval core stack ([#524](https://github.com/ratel-ai/ratel/issues/524)) ([5bffaaa](https://github.com/ratel-ai/ratel/commit/5bffaaafd5bf55ad2298bf66e720184ff002079c))
* **web:** fix adversarial review findings of sandboxes and evals ([#465](https://github.com/ratel-ai/ratel/issues/465)) ([2bd1a27](https://github.com/ratel-ai/ratel/commit/2bd1a276764c005d6d34dd5582415f309fcf7074))

## [0.7.0](https://github.com/ratel-ai/ratel/compare/v0.6.0...v0.7.0) (2026-11-28)


### Features

* **ingest:** Kafka queue path on top of the Postgres ingest queue ([#523](https://github.com/ratel-ai/ratel/issues/523)) ([450192a](https://github.com/ratel-ai/ratel/commit/450192a51b78f085dcd6b874bf1ff6c86d61795c))
* **web:** API-key CTAs view the existing key instead of asking for a new one ([#489](https://github.com/ratel-ai/ratel/issues/489)) ([0dff57c](https://github.com/ratel-ai/ratel/commit/0dff57ce4a8fe6ad9fdef2df4bac6dd1acfbff18))
* **web:** build a dashboard from words in Create dashboard ([#532](https://github.com/ratel-ai/ratel/issues/532)) ([7dd59bf](https://github.com/ratel-ai/ratel/commit/7dd59bf1fe43e6c89e04399d84fcf9435ffa6ea6))
* **web:** dashboard templates and default dashboards per project ([#534](https://github.com/ratel-ai/ratel/issues/534)) ([01b544f](https://github.com/ratel-ai/ratel/commit/01b544fee3f5b9f99469ffa45665e4edd603042d))
* **web:** detect and index custom trace properties ([#511](https://github.com/ratel-ai/ratel/issues/511)) ([6dd993f](https://github.com/ratel-ai/ratel/commit/6dd993f42f4d3da9f3780df066c4fa93f9f1e6d6))
* **web:** draft RQL widgets from words, checked by the compiler ([#529](https://github.com/ratel-ai/ratel/issues/529)) ([04aab06](https://github.com/ratel-ai/ratel/commit/04aab0696d9f8195f911c1d637bc121e92948506))
* **web:** expand a dashboard widget in place and edit it there ([#507](https://github.com/ratel-ai/ratel/issues/507)) ([5a52618](https://github.com/ratel-ai/ratel/commit/5a526184d334807b7d1d5223be39aa52e1ad7f08))
* **web:** filter and group metrics by trace properties, group by task ([#512](https://github.com/ratel-ai/ratel/issues/512)) ([ea476d9](https://github.com/ratel-ai/ratel/commit/ea476d97d09e90a45ef5f439df4212ad973ab825))
* **web:** group flow, step flow, funnel and map by property, task, user or session as small multiples ([#514](https://github.com/ratel-ai/ratel/issues/514)) ([34e04c3](https://github.com/ratel-ai/ratel/commit/34e04c37092f3585060ad33975f7e1bf1881a903))
* **web:** make a new widget in a dialog with an ask field ([#531](https://github.com/ratel-ai/ratel/issues/531)) ([6acdd07](https://github.com/ratel-ai/ratel/commit/6acdd07aa3a05036dda513a004b5a8f246c289f8))
* **web:** one alert rule kind that runs RQL ([#506](https://github.com/ratel-ai/ratel/issues/506)) ([00272c0](https://github.com/ratel-ai/ratel/commit/00272c09d6ecd90a060799e26bb10c0d1936783d))
* **web:** one metric widget that runs RQL ([#505](https://github.com/ratel-ai/ratel/issues/505)) ([cb82bca](https://github.com/ratel-ai/ratel/commit/cb82bca4df6e318eb9965af53ae45910e89429a0))
* **web:** one unlock rule for Agent health and the Overview's Needs attention ([#494](https://github.com/ratel-ai/ratel/issues/494)) ([d611c7b](https://github.com/ratel-ai/ratel/commit/d611c7b7124c065e0ad87d80410d59e62f40b9bb))
* **web:** open RQL completion by itself and rank it by project usage ([#528](https://github.com/ratel-ai/ratel/issues/528)) ([7de1313](https://github.com/ratel-ai/ratel/commit/7de13132e6228497fe49d485c313bf85558857be))
* **web:** property, user, session and task filters on flow, step flow, funnel and map ([#513](https://github.com/ratel-ai/ratel/issues/513)) ([ce3d1d0](https://github.com/ratel-ai/ratel/commit/ce3d1d08ff3379e82ca71481b83c7c03e7b74c94))
* **web:** RQL expresses every metric of the form ([#504](https://github.com/ratel-ai/ratel/issues/504)) ([c2bc04c](https://github.com/ratel-ai/ratel/commit/c2bc04cd1e92472697781c5531418f13d34d5d50))
* **web:** RQL field with highlighting and completion from the catalog ([#508](https://github.com/ratel-ai/ratel/issues/508)) ([b9f4ba1](https://github.com/ratel-ai/ratel/commit/b9f4ba11248f32b8307c352f1bbe21a94c7ae91b))
* **web:** suggest ask prompts from the project's context ([#530](https://github.com/ratel-ai/ratel/issues/530)) ([6e42f41](https://github.com/ratel-ai/ratel/commit/6e42f41a2db77ef014ac9c5a825e7aa7041f31e8))
* **web:** template gallery in Create dashboard ([#535](https://github.com/ratel-ai/ratel/issues/535)) ([6d9a7de](https://github.com/ratel-ai/ratel/commit/6d9a7de6a54c932e179a90ad71cf32c914c5fdb6))


### Bug Fixes

* **tasks:** self-corrections per 100 turns everywhere; tile shows the page's number ([#497](https://github.com/ratel-ai/ratel/issues/497)) ([e9cf3de](https://github.com/ratel-ai/ratel/commit/e9cf3de9fefe29aab4d25de129a410a75f0b3b3d))
* **web:** ask in words: keep the range of the words, one measure per chart, true truncated mark, scrolling preview, ask usage ([#533](https://github.com/ratel-ai/ratel/issues/533)) ([caf9871](https://github.com/ratel-ai/ratel/commit/caf9871ea6156fad09b8b71d966530f398b3911c))
* **web:** bound the cost of one RQL query ([#499](https://github.com/ratel-ai/ratel/issues/499)) ([8427061](https://github.com/ratel-ai/ratel/commit/842706131c98a2ee1fa787d9e53afd3e426e8975))
* **web:** complete RQL by cursor position: fields after select and where ([#527](https://github.com/ratel-ai/ratel/issues/527)) ([830f4d0](https://github.com/ratel-ai/ratel/commit/830f4d00dfe265843c85e811e28cd5cf8116cd73))
* **web:** keep the session replay responsive while scrubbing fast ([#496](https://github.com/ratel-ai/ratel/issues/496)) ([e1a0f5c](https://github.com/ratel-ai/ratel/commit/e1a0f5c66a470087350f7cb49742ddc616d12056))
* **web:** RQL in the console: alert starvation, refused widgets, long ranges, silent truncation ([#501](https://github.com/ratel-ai/ratel/issues/501)) ([96b6ca5](https://github.com/ratel-ai/ratel/commit/96b6ca525c9e655fe778b0bb35e2b57abfd3dbdc))
* **web:** scorer model review findings: shared presets, judge spend, open runs, picker count ([#500](https://github.com/ratel-ai/ratel/issues/500)) ([415846b](https://github.com/ratel-ai/ratel/commit/415846b6eb971cfca29639c36e2bd6fc969f23d9))


### Performance Improvements

* **web:** load 4 metric widgets at a time per project ([#516](https://github.com/ratel-ai/ratel/issues/516)) ([221f8f4](https://github.com/ratel-ai/ratel/commit/221f8f49ee8d7fdd90b5c86e63a1074f92781619))

## [0.6.0](https://github.com/ratel-ai/ratel/compare/v0.5.0...v0.6.0) (2026-11-27)


### Features

* **web:** Dashboards, Explore, Scorers and Alerts as top-level items ([#476](https://github.com/ratel-ai/ratel/issues/476)) ([29a8c70](https://github.com/ratel-ai/ratel/commit/29a8c70c9b31baa050ef45929d5c634646679662))
* **web:** Dashboards, Explore, Scorers, Alerts as top-level Monitor items ([29a8c70](https://github.com/ratel-ai/ratel/commit/29a8c70c9b31baa050ef45929d5c634646679662))
* **web:** designed empty states for the Overview widgets ([#477](https://github.com/ratel-ai/ratel/issues/477)) ([87a3f39](https://github.com/ratel-ai/ratel/commit/87a3f39ed473a590d274382eafcbe04f46ccd4bd))
* **web:** MCP item in the project rail opens the MCP setup guide ([#480](https://github.com/ratel-ai/ratel/issues/480)) ([602fa89](https://github.com/ratel-ai/ratel/commit/602fa89b561e099bd9922cf27f5c356c7940c01e))
* **web:** one scorer model, task kinds as preset scorers ([#481](https://github.com/ratel-ai/ratel/issues/481)) ([7fe53e5](https://github.com/ratel-ai/ratel/commit/7fe53e57f4b0d63f7eb2c5adf512b334d21ea3a7))
* **web:** RQL core with MCP tools describe_rql_schema and run_rql ([#482](https://github.com/ratel-ai/ratel/issues/482)) ([a936aee](https://github.com/ratel-ai/ratel/commit/a936aee5768e457d4982e89a86bc23a641b0a867))
* **web:** RQL in Explore, dashboards and alerts ([#483](https://github.com/ratel-ai/ratel/issues/483)) ([7567bb4](https://github.com/ratel-ai/ratel/commit/7567bb4010d58eabfcff6c07e161cdc403a69597))


### Bug Fixes

* **health:** check each problem's evidence before showing it ([#486](https://github.com/ratel-ai/ratel/issues/486)) ([08eeb6c](https://github.com/ratel-ai/ratel/commit/08eeb6c609b3c1f0c40b732521446e9318dd47d7))
* persist ingested events and metrics atomically ([#443](https://github.com/ratel-ai/ratel/issues/443)) ([e859ae6](https://github.com/ratel-ai/ratel/commit/e859ae64103b300d0c5f2a6ddfeca4e1badf80b0))
* prevent late workers from overwriting reaped jobs ([#413](https://github.com/ratel-ai/ratel/issues/413)) ([1c1dcbc](https://github.com/ratel-ai/ratel/commit/1c1dcbce9d0919246533bbcab387c3632dc5e6fc))
* **web:** held card follows the pointer in the arrange grid ([f4f0799](https://github.com/ratel-ai/ratel/commit/f4f0799a3ab3702190992b7892a1a0096eb75870))
* **web:** held widget follows the pointer while dragged ([#475](https://github.com/ratel-ai/ratel/issues/475)) ([f4f0799](https://github.com/ratel-ai/ratel/commit/f4f0799a3ab3702190992b7892a1a0096eb75870))
* **web:** monitoring review follow-ups (RTL-293) ([#479](https://github.com/ratel-ai/ratel/issues/479)) ([0a46b71](https://github.com/ratel-ai/ratel/commit/0a46b71bf0b2b4dc9080f172c95d5cdddfa0840a))

## [0.5.0](https://github.com/ratel-ai/ratel/compare/v0.4.0...v0.5.0) (2026-11-25)


### Features

* **ingest:** queue accepted batches, persist them from a fair per-project queue ([#469](https://github.com/ratel-ai/ratel/issues/469)) ([b0f1cd5](https://github.com/ratel-ai/ratel/commit/b0f1cd5ea9723a956d2e8ada2025159562a17886))
* **web:** custom scorers and dashboards behind customMonitoring ([#445](https://github.com/ratel-ai/ratel/issues/445)) ([e640c78](https://github.com/ratel-ai/ratel/commit/e640c78f961d8ab097d90380873af147cb97196c))
* **web:** MCP operations and MCP App views for custom monitoring ([#452](https://github.com/ratel-ai/ratel/issues/452)) ([0637b44](https://github.com/ratel-ai/ratel/commit/0637b44d29c48cde881753b66c12d4901ca2c672))
* **web:** metric alerts behind customMonitoring ([#446](https://github.com/ratel-ai/ratel/issues/446)) ([8c707d1](https://github.com/ratel-ai/ratel/commit/8c707d1f96c948a281e578ae61faa0dc5fee4bd4))
* **web:** Slack delivery for metric alerts ([#447](https://github.com/ratel-ai/ratel/issues/447)) ([c507564](https://github.com/ratel-ai/ratel/commit/c507564ee9bd1c00953f515bfa59ca5d3cc4fe5c))

## [0.4.0](https://github.com/ratel-ai/ratel/compare/v0.3.1...v0.4.0) (2026-11-25)


### Features

* **overview:** draw one widget or the whole page in MCP Apps ([#455](https://github.com/ratel-ai/ratel/issues/455)) ([1d320b9](https://github.com/ratel-ai/ratel/commit/1d320b9e9e80824844afe3bc03fd7063235a8924))
* **overview:** keep a history of layout changes with Undo and Restore ([#456](https://github.com/ratel-ai/ratel/issues/456)) ([1cc3dec](https://github.com/ratel-ai/ratel/commit/1cc3decc94266b5bd19ee24b94da195473905e2b))
* **web:** a quiet Overview of widgets, with an edit mode ([#450](https://github.com/ratel-ai/ratel/issues/450)) ([e67982c](https://github.com/ratel-ai/ratel/commit/e67982c26bc2fed06129719b1a5d22541a93746c))
* **web:** focus Agent health, Self-corrections and Overview behind focusedConsole ([#433](https://github.com/ratel-ai/ratel/issues/433)) ([c553674](https://github.com/ratel-ai/ratel/commit/c553674541c3442008bc1e66765e417a6c1b2ec6))

## [0.3.1](https://github.com/ratel-ai/ratel/compare/v0.3.0...v0.3.1) (2026-11-23)


### Bug Fixes

* **release:** build X.Y.Z images with a valid Next deployment id ([#430](https://github.com/ratel-ai/ratel/issues/430)) ([45f934b](https://github.com/ratel-ai/ratel/commit/45f934b37c0ea7f773a2004062de43a8aa14f03e))
* **release:** valid Next deployment id for X.Y.Z images, drop release-as ([45f934b](https://github.com/ratel-ai/ratel/commit/45f934b37c0ea7f773a2004062de43a8aa14f03e))

## 0.3.0 (2026-11-23)


### Features

* **deploy:** run the published image on every deploy path ([#428](https://github.com/ratel-ai/ratel/issues/428)) ([3da62da](https://github.com/ratel-ai/ratel/commit/3da62da9f851e183ae59fed5cf6eca10b577bfd6))
