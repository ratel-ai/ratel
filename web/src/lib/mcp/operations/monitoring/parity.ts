/**
 * Web and MCP parity: each console action of these modules, and the MCP operation that does the
 * same. `parity.test.ts` finds the actions in the source and fails for one that is not here, so a
 * new console action needs an operation (or a reason why a browser must do it).
 */

/** An operation's id, or why there is none. */
export type Covered = string | { none: string };

/** Where the modules' actions are: every exported function of these files is one. */
export const ACTION_FILES = {
  scorers: ["lib/views/scorers/*actions.ts", "lib/views/scorers/preview.ts"],
  alerts: ["lib/views/alerts/*actions.ts", "lib/views/alerts/preview.ts"],
  // The incident page's reads (RTL-2426): no console action changes an incident.
  incidents: ["lib/views/incidents/page.ts"],
  dashboards: [
    "lib/views/dashboards/*actions.ts",
    "lib/views/dashboards/data.ts",
    "lib/views/dashboards/document.ts",
    "lib/views/dashboards/templates/index.ts",
    "lib/views/dashboards/templates/data.ts",
    "lib/views/dashboards/templates/browse.ts",
  ],
  slack: ["lib/views/slack/*actions.ts", "lib/views/slack/install.ts"],
  locations: ["lib/ingest/geo/actions.ts"],
  // The Ratel Cloud section of the organization settings reads this; it changes nothing.
  ratelCloud: ["lib/views/sandboxes/ratel-cloud-status.ts"],
  agents: [
    "lib/agents/threads/actions.ts",
    "lib/agents/threads/approval-actions.ts",
    "lib/agents/page/actions.ts",
    "lib/agents/usage/actions.ts",
    "lib/agents/cards/actions.ts",
    "lib/agents/routines/actions.ts",
    "lib/agents/memory/actions.ts",
    "lib/agents/slack/actions.ts",
    "lib/agents/user-agent/actions.ts",
    "lib/agents/overview/actions.ts",
    "lib/agents/fix-requests/actions.ts",
    "lib/agents/fix-requests/prompt-edit-actions.ts",
  ],
  properties: ["lib/ingest/properties/actions.ts"],
  // The open-source edition's Members (ADR-0027).
  members: ["lib/views/members/actions.ts"],
  attributeMappings: ["lib/ingest/attribute-mappings/actions.ts"],
  privacy: ["lib/ingest/pii/actions.ts"],
  // The Datasets and Evals pages call session routes, and `/api/v1/evals` the key routes; these
  // are their handlers.
  evals: [
    "lib/views/evals/console-api.ts",
    "lib/views/evals/baseline-api.ts",
    "lib/views/evals/cases-api.ts",
    "lib/views/evals/runs-api.ts",
    "lib/views/evals/experiments-api.ts",
    // The page of an MCP server.
    "lib/views/mcp-evals/console-api.ts",
  ],
  // The Sandboxes page and the CLI's routes (runs, secrets, `ratel push`).
  sandboxes: [
    "lib/views/sandboxes/runs-api.ts",
    "lib/views/sandboxes/sandbox-runs-api.ts",
    "lib/views/sandboxes/secrets-api.ts",
    "lib/views/sandboxes/push-api.ts",
  ],
  // The Prompts and Models pages call session routes; these are their handlers.
  agentConfig: ["lib/views/agent-config/console-api.ts"],
  // /onboarding: the project, and the steps a person skips.
  onboarding: ["app/onboarding/actions.ts"],
  // `ratel connect`: minting a connect code and deciding a device are a person's consent to give a
  // machine a key, so neither has an operation.
  connect: [
    "app/(console)/project/[projectId]/settings/api-keys/connect-actions.ts",
    "app/(console)/(connect-gate)/connect/actions.ts",
  ],
  console: [
    "app/(console)/project/[projectId]/scorers/*actions.ts",
    "app/(console)/project/[projectId]/alerts/*actions.ts",
    "app/(console)/project/[projectId]/dashboards/*actions.ts",
    "app/(console)/project/[projectId]/overview-actions.ts",
    "app/(console)/project/[projectId]/agent/*actions.ts",
    "app/(console)/project/[projectId]/improvement/fixes/request-actions.ts",
    "app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions.ts",
    "app/(console)/project/[projectId]/improvement/harness/actions.ts",
    "app/(console)/project/[projectId]/settings/geo-actions.ts",
    "app/(console)/project/[projectId]/settings/property-actions.ts",
    "app/(console)/project/[projectId]/settings/privacy/*actions.ts",
    "app/(console)/project/[projectId]/settings/notifications/*actions.ts",
    "app/(console)/org/[orgSlug]/settings/slack/*actions.ts",
    "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts",
    // The open-source login and its Members (ADR-0027).
    "app/login/actions.ts",
    "app/join/actions.ts",
    "app/demo/actions.ts",
    "app/(console)/org/[orgSlug]/team/actions.ts",
  ],
} as const;

const CHECK: Covered = { none: "the access check the actions share; dispatch does it here" };
const CLIENT_SECRET: Covered = {
  none: "it takes the Slack app's client secret, which a person types in the browser",
};
const PAGE_CHANNEL: Covered = {
  none: "the open page's UI command channel: only the member's browser runs the agent's page commands. an interactive ask through MCP sends no page on purpose (an MCP client has none), so its run gets no page tool",
};
const CONSENT: Covered = {
  none: "Slack's consent needs a browser; list_slack_channels returns the link",
};
const ROUTE_HELPER: Covered = {
  none: "a helper the routes share (reading the body, a not-found reply), not an action",
};
const SECRET_VALUE: Covered = {
  none: "a person types the value in the Secrets section of the sandbox page (or in Project secrets, below the table of the Sandboxes page); an agent names the variable and never holds its value",
};
const SERVER_SECRET: Covered = {
  none: "a person types the value on the page of the MCP server; an agent names the secret in the eval profile and never holds its value",
};
const PUSH: Covered = {
  none: "the developer runs `ratel push` in the agent's folder: the CLI builds the image and uploads it from their machine",
};

const CONNECT_CONSENT: Covered = {
  none: "approving or denying a device hands a machine a project key: only a person signed in to the console may consent",
};

const PRIVACY: Covered = {
  none: "what a project redacts decides what personal data is stored: a project admin changes it on the Privacy page, signed in, and no API key does (ADR-0024)",
};

export const PARITY: Readonly<Record<string, Covered>> = {
  "lib/views/members/actions.ts#listMembers": "list_members",
  "lib/views/members/actions.ts#createMemberInvite": {
    none: "the invite link is a secret, shown once to the admin who made it, and an operation never returns a secret; an admin makes it on the Members page",
  },
  "lib/views/members/actions.ts#revokeMemberInvite": "revoke_member_invite",
  "lib/views/members/actions.ts#changeMemberRole": "change_member_role",
  "lib/views/members/actions.ts#removeMember": "remove_member",
  "app/(console)/org/[orgSlug]/team/actions.ts#createMemberInviteAction": {
    none: "the invite link is a secret, shown once to the admin who made it, and an operation never returns a secret; an admin makes it on the Members page",
  },
  "app/(console)/org/[orgSlug]/team/actions.ts#revokeMemberInviteAction": "revoke_member_invite",
  "app/(console)/org/[orgSlug]/team/actions.ts#changeMemberRoleAction": "change_member_role",
  "app/(console)/org/[orgSlug]/team/actions.ts#removeMemberAction": "remove_member",
  "app/join/actions.ts#joinAction": {
    none: "a new person opens their invite link in a browser and chooses a password; they have no credential before it",
  },
  "app/demo/actions.ts#launchDemoAction": {
    none: "a person opens the one-time demo link in a browser, which gets a session cookie; an MCP client sends a project API key instead",
  },
  "app/login/actions.ts#signInAction": {
    none: "a person signs in to the console in a browser; an MCP client sends a project API key instead",
  },
  "app/login/actions.ts#setupAction": {
    none: "the first admin is made in a browser with the token from the log, or by RATEL_ADMIN_EMAIL and RATEL_ADMIN_PASSWORD; no MCP client is signed in before it",
  },
  "app/onboarding/actions.ts#createProjectAction": "create_project",
  "app/onboarding/actions.ts#skipOnboardingStepAction": "onboarding_skip_step",
  "app/onboarding/actions.ts#sandboxStepFactAction": "sandbox_list",
  "app/onboarding/actions.ts#trackOnboardingStepAction": {
    none: "a product event that a person saw a step of the flow in the browser; an agent's steps are counted by its own tool calls",
  },

  "app/(console)/project/[projectId]/settings/api-keys/connect-actions.ts#createConnectCodeAction":
    { none: "the code is a credential, shown only to a person in the console" },
  "app/(console)/(connect-gate)/connect/actions.ts#approveDeviceAction": CONNECT_CONSENT,
  "app/(console)/(connect-gate)/connect/actions.ts#denyDeviceAction": CONNECT_CONSENT,
  // The project half is `create_project`; the approval in the same click is the consent above.
  "app/(console)/(connect-gate)/connect/actions.ts#createProjectAndApproveDeviceAction":
    CONNECT_CONSENT,
  "lib/ingest/pii/actions.ts#changePiiSettings": PRIVACY,
  "app/(console)/project/[projectId]/settings/privacy/actions.ts#savePiiSettingsAction": PRIVACY,
  "lib/views/sandboxes/ratel-cloud-status.ts#ratelCloudStatus": "get_ratel_cloud_status",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#linkRepositoryAction":
    "repository_link",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#unlinkRepositoryAction":
    "repository_unlink",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#connectInstallationAction":
    {
      none: "The installations come from the person's own GitHub authorization in a browser (OAuth), which an MCP client cannot give.",
    },
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#disconnectInstallationAction":
    "repository_disconnect_installation",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#updateCodeAgentAction":
    "code_agent_update",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#redetectCodeAgentsAction":
    "code_agent_redetect",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#setMcpServerLinkAction":
    "code_mcp_server_update",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#buildAgainAction":
    "sandbox_build_start",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#setBuildNotifyAction":
    "sandbox_build_set_notify",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#setRatelCloudSimulatedAction":
    "set_ratel_cloud_simulated",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#setSandboxPathAction":
    "repository_set_sandbox_path",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#createSimulatedAgentAction":
    "repository_set_sandbox_path",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#setImageSourceAction":
    "repository_set_image_source",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#startSourceBuildAction":
    "repository_start_source_build",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#provisionCiKeyAction":
    "repository_provision_ci_key",
  "app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions.ts#openSetupPullRequestAction":
    "repository_open_setup_pr",
  "lib/views/agent-config/console-api.ts#handleListPrompts": "list_prompts",
  "lib/views/agent-config/console-api.ts#handleGetPrompt": "get_prompt",
  "lib/views/agent-config/console-api.ts#handleCreatePrompt": "create_prompt",
  "lib/views/agent-config/console-api.ts#handleEditPrompt": "edit_prompt",
  "lib/views/agent-config/console-api.ts#handlePublishPrompt": "publish_prompt",
  "lib/views/agent-config/console-api.ts#handleArchivePrompt": "archive_prompt",
  "lib/views/agent-config/console-api.ts#handleListModels": "list_models",
  "lib/views/agent-config/console-api.ts#handleGetModel": "get_model",
  "lib/views/agent-config/console-api.ts#handleCreateModel": "create_model",
  "lib/views/agent-config/console-api.ts#handleEditModel": "edit_model",
  "lib/views/agent-config/console-api.ts#handlePublishModel": "publish_model",
  "lib/views/agent-config/console-api.ts#handleArchiveModel": "archive_model",
  "lib/views/evals/console-api.ts#handleCreateDatasetByMember": "evals_create_dataset",
  "lib/views/evals/console-api.ts#handleAddDatasetRowsByMember": "evals_add_dataset_row",
  "lib/views/evals/console-api.ts#handleRemoveDatasetRowByMember": "evals_remove_dataset_row",
  "lib/views/evals/console-api.ts#handlePreviewDatasetByMember": "evals_preview_dataset",
  "lib/views/evals/console-api.ts#handleRecentTurnsByMember": "list_traces",
  "lib/views/evals/console-api.ts#handleCreateEvalByMember": "evals_create",
  "lib/views/evals/console-api.ts#handleEditEvalByMember": "evals_edit",
  "lib/views/evals/console-api.ts#handleStartRunByMember": "evals_start_run",
  "lib/views/evals/baseline-api.ts#handlePinByKey": "evals_pin_baseline",
  "lib/views/evals/baseline-api.ts#handleUnpinByKey": "evals_unpin_baseline",
  "lib/views/evals/baseline-api.ts#handleGetBaselineByKey": "evals_list_runs",
  "lib/views/evals/baseline-api.ts#handleCompareByKey": "evals_compare",
  "lib/views/evals/baseline-api.ts#handlePinByMember": "evals_pin_baseline",
  "lib/views/evals/baseline-api.ts#handleUnpinByMember": "evals_unpin_baseline",
  "lib/views/evals/baseline-api.ts#handleCompareByMember": "evals_compare",
  "lib/views/evals/cases-api.ts#handleCreateCase": "evals_create_case",
  "lib/views/evals/cases-api.ts#handleEditCase": {
    none: "not on MCP yet: a person edits a case's input and expected output on its eval page",
  },
  "lib/views/evals/cases-api.ts#handleSaveOptions": {
    none: "it fills the console's Save as eval case dialog; over MCP, saving a case picks the eval of each task of the turn itself",
  },
  "lib/views/evals/runs-api.ts#handleEvalsOverviewByKey": "evals_list",
  "lib/views/evals/runs-api.ts#handleEvalByKey": "evals_get",
  "lib/views/evals/runs-api.ts#handleCreateEvalByKey": "evals_create",
  "lib/views/evals/runs-api.ts#handleStartEvalRunByKey": "evals_start_run",
  "lib/views/evals/runs-api.ts#handleStartEachByKey": "evals_start_run",
  "lib/views/evals/runs-api.ts#handleDatasetsByKey": "evals_list_datasets",
  "lib/views/evals/runs-api.ts#handleDatasetByKey": "evals_get_dataset",
  "lib/views/evals/runs-api.ts#handleCreateDatasetByKey": "evals_create_dataset",
  "lib/views/evals/runs-api.ts#handleAddRowsByKey": "evals_add_dataset_row",
  "lib/views/evals/runs-api.ts#handleSetupGuideByKey": "evals_setup_guide",
  "lib/views/mcp-evals/console-api.ts#handleSaveServerProfile": "evals_server_set_profile",
  "lib/views/mcp-evals/console-api.ts#handleReadServerHosts": "evals_server_get",
  "lib/views/mcp-evals/console-api.ts#handlePermitServerHost": "evals_server_permit_host",
  "lib/views/mcp-evals/console-api.ts#handleBuildServer": "evals_server_build",
  "lib/views/mcp-evals/console-api.ts#handleCheckServer": "evals_server_check",
  "lib/views/mcp-evals/console-api.ts#handleSuggestCases": "evals_server_suggest_cases",
  "lib/views/mcp-evals/console-api.ts#handleCreateServerEval": "evals_server_create_eval",
  "lib/views/mcp-evals/console-api.ts#handleSetServerSecret": SERVER_SECRET,
  "lib/views/mcp-evals/console-api.ts#handleRemoveServerSecret": SERVER_SECRET,
  // An experiment is an eval run: the same record under its older name.
  "lib/views/evals/experiments-api.ts#handleStartByKey": "evals_start_run",
  "lib/views/evals/experiments-api.ts#handleGetByKey": "evals_get_run",
  "lib/views/evals/experiments-api.ts#handleListByKey": "evals_list_runs",
  "lib/views/evals/experiments-api.ts#handleStartByMember": "evals_start_run",
  "lib/views/evals/experiments-api.ts#handleTrialEvidence": "evals_get_trial",
  "lib/views/evals/experiments-api.ts#forKey": CHECK,
  "lib/views/evals/experiments-api.ts#mayCopyContent": {
    none: "the content:read check of a key, which dispatch does for each tool that copies captured text",
  },
  "lib/views/evals/experiments-api.ts#urlOf": {
    none: "it builds the console address of a run, which each run result already carries",
  },
  "lib/views/evals/experiments-api.ts#readJson": ROUTE_HELPER,
  "lib/views/evals/experiments-api.ts#notFound": ROUTE_HELPER,
  "lib/views/sandboxes/runs-api.ts#handleStartRun": "sandbox_run",
  "lib/views/sandboxes/runs-api.ts#handleGetRun": "sandbox_get_run",
  "lib/views/sandboxes/sandbox-runs-api.ts#handleStartSandboxRun": "sandbox_run",
  "lib/views/sandboxes/sandbox-runs-api.ts#handleGetSandboxRun": "sandbox_get_run",
  "lib/views/sandboxes/secrets-api.ts#handleListSecrets": {
    none: "the project's secret names are in Project secrets, below the table of the Sandboxes page; each sandbox version lists the names it declares and where each comes from",
  },
  "lib/views/sandboxes/secrets-api.ts#handleSetSecret": SECRET_VALUE,
  "lib/views/sandboxes/secrets-api.ts#handleRemoveSecret": SECRET_VALUE,
  "lib/views/sandboxes/secrets-api.ts#handleListSandboxSecrets": "sandbox_get_version",
  "lib/views/sandboxes/secrets-api.ts#handleSetSandboxSecret": SECRET_VALUE,
  "lib/views/sandboxes/secrets-api.ts#handleRemoveSandboxSecret": SECRET_VALUE,
  "lib/views/sandboxes/push-api.ts#handleCreateVersion": PUSH,
  "lib/views/sandboxes/push-api.ts#handleUploadBundle": PUSH,
  "lib/views/sandboxes/push-api.ts#handleFinalizeVersion": PUSH,
  "lib/views/sandboxes/push-api.ts#pushVersionInProcess": {
    none: "Ratel Cloud's builder pushes a version it built inside the server; a developer pushes with `ratel push`",
  },
  "lib/views/sandboxes/push-api.ts#handleGetVersion": "sandbox_get_version",
  "lib/views/sandboxes/push-api.ts#handleListVersions": "sandbox_list",
  "lib/views/sandboxes/push-api.ts#requestOrigin": {
    none: "it picks the origin a pushed version's key talks to, not an action",
  },
  "lib/views/scorers/actions.ts#changeScorer": "change_scorer",
  "lib/views/scorers/actions.ts#testScorer": "test_scorer",
  "lib/views/scorers/actions.ts#authorizeScorers": CHECK,
  "lib/views/scorers/preview.ts#previewScorer": "test_scorer",
  "lib/views/scorers/preview.ts#countLastWeek": "test_scorer",
  "lib/agents/threads/actions.ts#sendAgentMessage": "send_agent_message",
  "lib/agents/threads/actions.ts#askAgentInBackground": "ask_agent_in_background",
  "lib/agents/threads/actions.ts#askAgentInteractively": "ask_agent_interactively",
  "lib/agents/threads/actions.ts#visibleThread": CHECK,
  "lib/agents/threads/approval-actions.ts#approveAgentAction": "approve_agent_action",
  "lib/agents/threads/approval-actions.ts#denyAgentAction": "deny_agent_action",
  "lib/agents/page/actions.ts#listPageCommands": PAGE_CHANNEL,
  "lib/agents/page/actions.ts#finishPageCommand": PAGE_CHANNEL,
  // The User Agent has no console page (D13): MCP and Slack are its surfaces.
  "lib/agents/user-agent/actions.ts#sendUserAgentMessage": "send_user_agent_message",
  "lib/agents/user-agent/actions.ts#listUserAgentThreads": "list_user_agent_threads",
  "lib/agents/user-agent/actions.ts#readUserAgentThread": "get_user_agent_thread",
  "lib/agents/threads/actions.ts#listAgentThreads": "list_agent_threads",
  "lib/agents/threads/actions.ts#readAgentThread": "get_agent_thread",
  "lib/agents/threads/actions.ts#authorizeAgent": CHECK,
  "lib/agents/usage/actions.ts#readAgentUsage": "get_agent_usage",
  "lib/agents/cards/actions.ts#listAgentCards": "list_agent_cards",
  "lib/agents/cards/actions.ts#readAgentCard": "get_agent_card",
  "lib/agents/cards/actions.ts#actOnAgentCard": "resolve_agent_card",
  "lib/agents/cards/actions.ts#changeAgentCardSettings": "change_agent_card_settings",
  "lib/agents/fix-requests/actions.ts#decideFixRequestAsMember": "decide_fix_request",
  "app/(console)/project/[projectId]/improvement/fixes/request-actions.ts#decideFixRequestAction":
    "decide_fix_request",
  // RTL-2303: a proposed prompt edit's panel. Restore is `publish_prompt` with `version`; a
  // candidate is published by its request's "Approve & publish" (`decide_fix_request`).
  "lib/agents/fix-requests/prompt-edit-actions.ts#restorePromptEditAsMember": "publish_prompt",
  "lib/agents/fix-requests/prompt-edit-actions.ts#openPromptEditPullRequestAsMember":
    "open_prompt_edit_pull_request",
  "lib/agents/fix-requests/prompt-edit-actions.ts#redraftPromptEditAsMember":
    "propose_prompt_edits",
  "app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions.ts#restorePromptEditAction":
    "publish_prompt",
  "app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions.ts#openPromptEditPullRequestAction":
    "open_prompt_edit_pull_request",
  "app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions.ts#redraftPromptEditAction":
    "propose_prompt_edits",
  // RTL-2304: the Test button of a prompt edit's panel.
  "lib/agents/fix-requests/prompt-edit-actions.ts#testPromptEditAsMember": "test_fix",
  "app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions.ts#testPromptEditAction":
    "test_fix",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#startHarnessRunAction":
    "start_harness_run",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#measureHarnessPartsAction":
    "measure_harness_parts",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#changeHarnessSettingsAction":
    "change_harness_settings",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#shipHarnessCandidateAction":
    "approve_harness_candidate",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#withdrawHarnessPlaybookAction":
    "withdraw_harness_playbook",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#markHarnessLiveAction":
    "mark_harness_live",
  "app/(console)/project/[projectId]/improvement/harness/actions.ts#takeBackHarnessTextAction":
    "take_back_harness_text",
  "lib/agents/slack/actions.ts#readCardChannel": "get_agent_slack_channel",
  "lib/agents/slack/actions.ts#setCardChannel": "set_agent_slack_channel",
  "app/(console)/project/[projectId]/settings/notifications/card-channel-actions.ts#readCardChannelAction":
    "get_agent_slack_channel",
  "app/(console)/project/[projectId]/settings/notifications/card-channel-actions.ts#setCardChannelAction":
    "set_agent_slack_channel",
  "app/(console)/project/[projectId]/agent/card-actions.ts#listAgentCardsAction":
    "list_agent_cards",
  "app/(console)/project/[projectId]/agent/card-actions.ts#readAgentCardAction": "get_agent_card",
  "app/(console)/project/[projectId]/agent/card-actions.ts#actOnAgentCardAction":
    "resolve_agent_card",
  "app/(console)/project/[projectId]/agent/card-actions.ts#changeAgentCardSettingsAction":
    "change_agent_card_settings",
  "lib/agents/routines/actions.ts#listAgentRoutines": "list_agent_routines",
  "lib/agents/routines/actions.ts#createAgentRoutine": "create_agent_routine",
  "lib/agents/routines/actions.ts#writeNewRoutine": "create_agent_routine",
  "lib/agents/routines/actions.ts#changeAgentRoutine": "change_agent_routine",
  "lib/agents/routines/actions.ts#enableAgentRoutine": "enable_agent_routine",
  "lib/agents/routines/actions.ts#disableAgentRoutine": "disable_agent_routine",
  "lib/agents/routines/actions.ts#runAgentRoutine": "run_agent_routine",
  "lib/agents/routines/actions.ts#listAgentRoutineRuns": "list_agent_routine_runs",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#listAgentRoutinesAction":
    "list_agent_routines",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#createAgentRoutineAction":
    "create_agent_routine",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#changeAgentRoutineAction":
    "change_agent_routine",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#enableAgentRoutineAction":
    "enable_agent_routine",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#disableAgentRoutineAction":
    "disable_agent_routine",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#runAgentRoutineAction":
    "run_agent_routine",
  "app/(console)/project/[projectId]/agent/routine-actions.ts#listAgentRoutineRunsAction":
    "list_agent_routine_runs",
  "lib/agents/memory/actions.ts#listAgentMemory": "list_agent_memory",
  "lib/agents/memory/actions.ts#saveAgentMemory": "save_agent_memory",
  "lib/agents/memory/actions.ts#changeAgentMemory": "change_agent_memory",
  "lib/agents/memory/actions.ts#deleteAgentMemory": "delete_agent_memory",
  "app/(console)/project/[projectId]/agent/memory-actions.ts#listAgentMemoryAction":
    "list_agent_memory",
  "app/(console)/project/[projectId]/agent/memory-actions.ts#saveAgentMemoryAction":
    "save_agent_memory",
  "app/(console)/project/[projectId]/agent/memory-actions.ts#changeAgentMemoryAction":
    "change_agent_memory",
  "app/(console)/project/[projectId]/agent/memory-actions.ts#deleteAgentMemoryAction":
    "delete_agent_memory",
  "app/(console)/project/[projectId]/agent/actions.ts#sendAgentMessageAction": "send_agent_message",
  "app/(console)/project/[projectId]/agent/actions.ts#askAgentInBackgroundAction":
    "ask_agent_in_background",
  "lib/agents/overview/actions.ts#askOverview": "ask_overview",
  "app/(console)/project/[projectId]/agent/overview-actions.ts#askOverviewAction": "ask_overview",
  "app/(console)/project/[projectId]/agent/actions.ts#listAgentThreadsAction": "list_agent_threads",
  "app/(console)/project/[projectId]/agent/actions.ts#askAgentInteractivelyAction":
    "ask_agent_interactively",
  "app/(console)/project/[projectId]/agent/actions.ts#approveAgentActionAction":
    "approve_agent_action",
  "app/(console)/project/[projectId]/agent/actions.ts#denyAgentActionAction": "deny_agent_action",
  "app/(console)/project/[projectId]/agent/actions.ts#takePageCommandsAction": PAGE_CHANNEL,
  "app/(console)/project/[projectId]/agent/actions.ts#finishPageCommandAction": PAGE_CHANNEL,
  "app/(console)/project/[projectId]/agent/actions.ts#readAgentThreadAction": "get_agent_thread",
  "lib/views/alerts/actions.ts#changeAlert": "change_alert",
  "lib/views/alerts/actions.ts#authorizeAlerts": CHECK,
  "lib/views/alerts/destination-actions.ts#changeDestination": "change_alert_destination",
  "lib/views/alerts/preview.ts#loadAlertPreview": "query_monitoring",
  "lib/views/incidents/page.ts#readIncident": "get_incident",
  "lib/views/incidents/page.ts#loadIncidentChart": "query_monitoring",
  "lib/views/incidents/page.ts#loadIncidentMatches": "run_rql",
  "lib/views/alerts/draft-actions.ts#draftAlert": "draft_alert",
  "lib/views/scorers/draft-actions.ts#draftScorer": "draft_scorer",
  "lib/views/dashboards/actions.ts#changeDashboard": "change_dashboard",
  "lib/views/dashboards/data.ts#loadEachWidget": "get_dashboard",
  "lib/views/dashboards/data.ts#loadWidget": "query_monitoring",
  "lib/views/dashboards/data.ts#loadWidgets": "get_dashboard",
  "lib/views/dashboards/data.ts#runGroupedQuery": "query_monitoring",
  "lib/views/dashboards/document.ts#exportDashboard": "get_dashboard",
  "lib/views/dashboards/document.ts#importDashboard": "import_dashboard",
  "lib/views/dashboards/templates/index.ts#getTemplate": "list_dashboard_templates",
  "lib/views/dashboards/templates/index.ts#templateDashboard": "import_dashboard",
  "lib/views/dashboards/templates/data.ts#templateData": "list_dashboard_templates",
  "lib/views/dashboards/templates/data.ts#templateCards": "list_dashboard_templates",
  "lib/views/dashboards/templates/data.ts#loadTemplateFacts": "list_dashboard_templates",
  "lib/views/dashboards/templates/data.ts#loadDataProbes": "list_dashboard_templates",
  "lib/views/dashboards/templates/browse.ts#browseTemplates": "list_dashboard_templates",
  "lib/views/dashboards/templates/browse.ts#parseBrowseQuery": {
    none: "it reads the URL of the templates page; an agent passes search and category as params",
  },
  "lib/views/dashboards/templates/browse.ts#browseSearchParams": {
    none: "it writes the URL of the templates page, which an agent has no use for",
  },
  "lib/views/dashboards/templates/browse.ts#searchedUrlQuery": {
    none: "it writes the URL of the templates page after typing, which an agent has no use for",
  },
  "lib/views/slack/connection-actions.ts#readChannels": "list_slack_channels",
  "lib/views/slack/connection-actions.ts#disconnectSlack": "change_alert_destination",
  "lib/views/slack/app-actions.ts#changeSlackApp": CLIENT_SECRET,
  "lib/views/slack/app-actions.ts#slackAppAdmin": CHECK,
  "lib/views/slack/install.ts#startInstall": CONSENT,
  "lib/views/slack/install.ts#finishInstall": CONSENT,
  "lib/views/slack/install.ts#installLanding": {
    none: "it writes the page the Slack consent screen comes back to, which an agent has no use for",
  },

  "lib/ingest/geo/actions.ts#changeGeoAttributes": "change_location_attributes",
  "lib/ingest/properties/actions.ts#changeTraceProperty": "change_trace_property",
  "lib/ingest/attribute-mappings/actions.ts#changeAttributeMapping": "change_attribute_mapping",

  "app/(console)/project/[projectId]/settings/geo-actions.ts#saveGeoAttributesAction":
    "change_location_attributes",
  "app/(console)/project/[projectId]/settings/property-actions.ts#changeTracePropertyAction":
    "change_trace_property",
  "app/(console)/project/[projectId]/scorers/actions.ts#changeScorerAction": "change_scorer",
  "app/(console)/project/[projectId]/scorers/actions.ts#testScorerAction": "test_scorer",
  "app/(console)/project/[projectId]/scorers/actions.ts#countScorerTracesAction": "test_scorer",
  "app/(console)/project/[projectId]/scorers/actions.ts#scorerFormAction": "get_scorer",
  "app/(console)/project/[projectId]/alerts/actions.ts#changeAlertAction": "change_alert",
  "app/(console)/project/[projectId]/alerts/actions.ts#changeDestinationAction":
    "change_alert_destination",
  "app/(console)/project/[projectId]/alerts/actions.ts#previewAlertAction": "query_monitoring",
  "app/(console)/project/[projectId]/alerts/draft-actions.ts#draftAlertAction": "draft_alert",
  "app/(console)/project/[projectId]/scorers/draft-actions.ts#draftScorerAction": "draft_scorer",
  "app/(console)/project/[projectId]/dashboards/actions.ts#changeDashboardAction":
    "change_dashboard",
  "app/(console)/project/[projectId]/dashboards/actions.ts#exportDashboardAction": "get_dashboard",
  "app/(console)/project/[projectId]/dashboards/actions.ts#previewWidgetAction": "query_monitoring",
  "app/(console)/project/[projectId]/dashboards/attribute-key-actions.ts#listAttributeKeysAction":
    "list_attribute_keys",
  "app/(console)/project/[projectId]/dashboards/ask-actions.ts#draftWidgetsAction": "draft_widgets",
  "app/(console)/project/[projectId]/dashboards/ask-actions.ts#askSuggestionsAction":
    "suggest_prompts",
  "app/(console)/project/[projectId]/dashboards/ask-actions.ts#buildDashboardAction": {
    none: "an agent drafts the widgets and imports the dashboard in two calls, which it can check between",
  },
  "app/(console)/project/[projectId]/dashboards/ask-actions.ts#setAskOutcomeAction": {
    none: "the outcome is what a person did with a draft in a dialog of the console",
  },
  "app/(console)/project/[projectId]/settings/notifications/actions.ts#slackChannelsAction":
    "list_slack_channels",
  "app/(console)/project/[projectId]/settings/notifications/actions.ts#disconnectSlackAction":
    "change_alert_destination",
  "app/(console)/project/[projectId]/overview-actions.ts#saveOverviewLayout":
    "change_overview_layout",
  "app/(console)/project/[projectId]/overview-actions.ts#addDashboardWidgetToOverview":
    "change_overview_layout",
  "app/(console)/project/[projectId]/overview-actions.ts#loadOverviewDashboardWidgets":
    "get_dashboard",
  "app/(console)/project/[projectId]/overview-actions.ts#undoOverviewLayout":
    "undo_overview_change",
  "app/(console)/project/[projectId]/overview-actions.ts#restoreOverviewLayoutEntry":
    "restore_overview_layout",
  "app/(console)/project/[projectId]/overview-actions.ts#loadOverviewHistory":
    "list_overview_changes",
  "app/(console)/org/[orgSlug]/settings/slack/actions.ts#changeSlackAppAction": CLIENT_SECRET,
};

/**
 * Operations that no console action has yet, and why. `parity.test.ts` checks that each one is an
 * operation. When the console gets the page, its actions go in `ACTION_FILES` and `PARITY`, and the
 * entry here goes.
 */
export const MCP_ONLY: Readonly<Record<string, string>> = {
  describe_rql_schema: "the console has no RQL page yet",
  get_attribute_mapping: "an attribute mapping is for agents only: the console has no page for it",
  get_clickhouse_sync_status:
    "an operator's view of the telemetry store; the console has no page for it",
  github_commit_get:
    "the console shows no commit page; the Project Agent reads a change through it",
  show: "a card in an MCP host's chat, drawn by its view; the console's pages already show what its blocks read",
};

/** Each change a module's action takes (its `action: "…"`), and the operation's own `action`, or the operation it is alone. */
export const CHANGES: Readonly<
  Record<
    string,
    { operation: string; actions: Readonly<Record<string, string | { operation: string }>> }
  >
> = {
  "lib/views/scorers/actions.ts": {
    operation: "change_scorer",
    actions: {
      create: "create",
      update: "update",
      set_enabled: "enable",
      delete: "delete",
      attach: "attach",
      detach: "detach",
    },
  },
  "lib/ingest/properties/actions.ts": {
    operation: "change_trace_property",
    actions: { index: "index", stop: "stop", erase: "erase" },
  },
  "lib/ingest/attribute-mappings/actions.ts": {
    operation: "change_attribute_mapping",
    actions: { set: "set", remove: "remove" },
  },
  "lib/views/alerts/actions.ts": {
    operation: "change_alert",
    actions: { create: "create", update: "update", set_enabled: "pause", delete: "delete" },
  },
  "lib/views/alerts/destination-actions.ts": {
    operation: "change_alert_destination",
    actions: {
      add: "add_webhook",
      add_channel: "add_channel",
      test: "send_test",
      remove: "delete",
    },
  },
  "lib/views/dashboards/actions.ts": {
    operation: "change_dashboard",
    actions: {
      create: "create",
      "create-starter": "create_starter",
      import: { operation: "import_dashboard" },
      "create-template": { operation: "import_dashboard" },
      rename: "rename",
      delete: "delete",
      "save-defaults": "set_filters",
      "add-widget": "add_widget",
      "edit-widget": "change_widget",
      "save-layout": "move_widgets",
      "remove-widget": "remove_widget",
    },
  },
};

/**
 * What a person does in Explore, which stores nothing, and the operation that does the same with
 * the same query object. `change` is the operation's own `action`; `as` its own `as`.
 */
export const EXPLORE: Readonly<
  Record<string, { operation: string; change?: string; as?: string }>
> = {
  "run a panel": { operation: "query_monitoring" },
  "run an RQL query in the SQL mode": { operation: "query_monitoring" },
  "turn a metric panel into its RQL text (Edit as SQL)": {
    operation: "query_monitoring",
    as: "sql",
  },
  "show two to four panels": { operation: "query_monitoring" },
  "share the page (the result's href)": { operation: "query_monitoring" },
  "open a widget or a trace filter in Explore": { operation: "query_monitoring" },
  "save a panel to a new dashboard": { operation: "change_dashboard", change: "create" },
  "save a panel to a dashboard": { operation: "change_dashboard", change: "add_widget" },
  "create an alert from a panel": { operation: "change_alert", change: "create" },
  "view the traces of a panel": { operation: "list_traces" },
};

/** Where the page makes its changes and its reads. */
export const EXPLORE_FILES = [
  "components/console/explore/ExploreView.tsx",
  "components/console/explore/ExplorePanel.tsx",
  "components/console/explore/SaveToDashboard.tsx",
  "components/console/explore/use-explore-panels.ts",
  "components/console/dashboards/use-widget-preview.ts",
  "components/console/dashboards/SqlFields.tsx",
] as const;

/** The functions a source file exports. */
export function exportedFunctions(source: string): string[] {
  const declared = source.matchAll(/^export (?:async )?function (\w+)/gm);
  const assigned = source.matchAll(/^export const (\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?\(/gm);
  return [...declared, ...assigned].map(([, name]) => name);
}

/** The changes a source file's action takes. */
export function takenChanges(source: string): string[] {
  return [...new Set([...source.matchAll(/\{\s*action: "([\w-]+)"/g)].map(([, name]) => name))];
}

/** The server actions a source file imports. */
export function importedActions(source: string): string[] {
  return [...source.matchAll(/import \{([^}]*)\} from "@\/app\/[^"]*actions"/g)].flatMap(
    ([, names]) => [...names.matchAll(/(\w+Action)\b/g)].map(([, name]) => name),
  );
}

/** What is wrong: an action without an entry, or an entry whose operation does not exist. */
export function parityProblems(
  actions: readonly string[],
  operationIds: ReadonlySet<string>,
  parity: Readonly<Record<string, Covered>> = PARITY,
): string[] {
  const missing = actions
    .filter((action) => parity[action] === undefined)
    .map((action) => `${action} has no MCP operation`);
  const stale = Object.keys(parity)
    .filter((action) => !actions.includes(action))
    .map((action) => `${action} does not exist any more`);
  const unknown = Object.entries(parity).flatMap(([action, covered]) =>
    typeof covered === "string" && !operationIds.has(covered)
      ? [`${action} names ${covered}, which is no operation`]
      : [],
  );
  return [...missing, ...stale, ...unknown];
}
