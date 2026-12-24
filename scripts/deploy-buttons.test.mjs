import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BUTTONS,
  PRODUCTION_BUTTONS,
  TEMPLATE_BUCKET,
  awsLaunchStackUrl,
  awsProductionUrl,
  azureDeployUrl,
  cloudShellUrl,
} from "./deploy-buttons.mjs";

const repo = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => readFileSync(repo(path), "utf8");

test("Launch Stack opens the quick-create page with the template from S3", () => {
  const url = new URL(awsLaunchStackUrl());
  assert.equal(url.origin, "https://console.aws.amazon.com");
  const [route, query] = url.hash.slice(1).split("?");
  assert.equal(route, "/stacks/quickcreate");
  const params = new URLSearchParams(query);
  assert.equal(params.get("stackName"), "ratel");
  assert.equal(params.get("templateURL"), `https://${TEMPLATE_BUCKET}.s3.amazonaws.com/cloudformation/ratel.yaml`);
});

test("Deploy to Azure opens the portal with the template's raw GitHub URL", () => {
  const prefix = "https://portal.azure.com/#create/Microsoft.Template/uri/";
  const url = azureDeployUrl();
  assert.ok(url.startsWith(prefix));
  assert.equal(
    decodeURIComponent(url.slice(prefix.length)),
    "https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy/azure/azuredeploy.json",
  );
});

test("Open in Cloud Shell clones the repo and opens the tutorial, which exists", () => {
  const params = new URL(cloudShellUrl()).searchParams;
  assert.equal(params.get("cloudshell_git_repo"), "https://github.com/ratel-ai/ratel");
  assert.equal(params.get("cloudshell_git_branch"), "main");
  assert.ok(existsSync(repo(params.get("cloudshell_tutorial"))));
  assert.match(read(params.get("cloudshell_tutorial")), /\.\/deploy\.sh up --cloud gcp/);
});

test("each one-click deploy is a plain link with its cloud's logo, a file in the repository", () => {
  for (const { logo, label, markdown } of BUTTONS) {
    assert.match(logo, /^docs\/assets\/readme\/logo-[a-z]+\.svg$/, logo);
    assert.ok(existsSync(repo(logo)), `${logo} exists`);
    assert.match(markdown, /^<img src="[^"]+" height="16" alt="" align="absmiddle"> \[[^\]]+\]\(https:\/\/[^)]+\)$/, label);
  }
});

test("the README shows each button with its generated link", () => {
  const readme = read("README.md");
  for (const { markdown } of BUTTONS) assert.ok(readme.includes(markdown), markdown);
});

test("the CloudFormation template runs install.sh with both access modes and hides the password", () => {
  const cfn = read("deploy/cloudformation/ratel.yaml");
  assert.match(cfn, /ratel-ai\/ratel\/\$branch\/install\.sh" \| sh -s -- --yes \$args/);
  assert.match(cfn, /args="--version '\$\{Version\}'|args="--version \$\{Version\}"/);
  assert.match(cfn, /AllowedValues: \[public, private\]/);
  assert.match(cfn, /LoginPassword:\n\s+Type: String\n\s+NoEcho: true/);
  assert.match(cfn, /--auth-hash \$hash/);
  assert.doesNotMatch(cfn, /--auth-hash[^\n]*LoginPassword/, "only the hash reaches install.sh");
});

test("the ARM template runs install.sh with both access modes and takes the password as a secure string", () => {
  const arm = JSON.parse(read("deploy/azure/azuredeploy.json"));
  assert.match(arm.$schema, /deploymentTemplate\.json#$/);
  assert.equal(arm.parameters.loginPassword.type, "secureString");
  assert.deepEqual(arm.parameters.accessMode.allowedValues, ["public", "private"]);
  assert.equal(arm.parameters.accessMode.defaultValue, "public");
  assert.match(arm.variables.bootstrap, /ratel\/\$branch\/install\.sh" \| sh -s -- --yes/);
  assert.match(arm.variables.bootstrap, /needs a password of 12 characters or more/, "no public console with an empty password");
  for (const p of ["version", "ref", "domain", "loginPassword", "accessMode"]) {
    assert.ok(arm.variables.bootstrap.includes(`base64(`) && arm.variables.bootstrap.match(new RegExp(`base64\\((concat\\()?parameters\\('${p}'\\)`)), `${p} reaches the script base64-encoded`);
  }
  const vm = arm.resources.find((r) => r.type === "Microsoft.Compute/virtualMachines");
  assert.equal(vm.properties.osProfile.customData, "[base64(variables('bootstrap'))]");
  assert.equal(vm.properties.osProfile.linuxConfiguration.disablePasswordAuthentication, true);
});

test("the CloudFormation stack waits for the install and fails with it", () => {
  const cfn = read("deploy/cloudformation/ratel.yaml");
  const instance = cfn.slice(cfn.indexOf("\n  Instance:\n"), cfn.indexOf("\n  Address:\n"));
  assert.match(instance, /CreationPolicy:\n\s+ResourceSignal: \{ Timeout: PT\d+M \}/);
  // The signal carries the exit code of the whole script, also when a step before install.sh fails.
  assert.match(instance, /code=\$\?\n\s+\/opt\/cfn\/bin\/cfn-signal -e "\$code" --stack '\$\{AWS::StackName\}' --resource Instance/);
  assert.match(instance, /trap signal EXIT/);
  assert.ok(instance.indexOf("trap signal EXIT") < instance.indexOf('install.sh" | sh'), "the trap is set before the install");
});

test("a replaced CloudFormation VM is kept, since all data is on its disk", () => {
  const cfn = read("deploy/cloudformation/ratel.yaml");
  const instance = cfn.slice(cfn.indexOf("\n  Instance:\n"), cfn.indexOf("\n  Address:\n"));
  assert.match(instance, /UpdateReplacePolicy: Retain/);
});

test("the production launches open the production template, the second one with Kafka on", () => {
  const plain = new URLSearchParams(new URL(awsProductionUrl()).hash.split("?")[1]);
  assert.equal(plain.get("templateURL"), `https://${TEMPLATE_BUCKET}.s3.amazonaws.com/cloudformation/ratel-production.yaml`);
  assert.equal(plain.get("param_Kafka"), null);
  const kafka = new URLSearchParams(new URL(awsProductionUrl({ kafka: true })).hash.split("?")[1]);
  assert.equal(kafka.get("templateURL"), plain.get("templateURL"));
  assert.equal(kafka.get("param_Kafka"), "true");
  assert.notEqual(kafka.get("stackName"), plain.get("stackName"));
  assert.ok(existsSync(repo("deploy/cloudformation/ratel-production.yaml")));
  assert.match(read("deploy/cloudformation/ratel-production.yaml"), /\n  Kafka:\n\s+Type: String\n\s+Default: "false"\n\s+AllowedValues: \["true", "false"\]/);
});

test("the production guide shows each launch with its generated link", () => {
  const guide = read("docs/self-hosting/aws-production.md");
  for (const { markdown } of PRODUCTION_BUTTONS) assert.ok(guide.includes(markdown), markdown);
});

test("the upload workflow publishes every template a launch link names", () => {
  const workflow = read(".github/workflows/deploy-templates.yml");
  for (const url of [awsLaunchStackUrl(), awsProductionUrl()]) {
    const file = new URLSearchParams(new URL(url).hash.split("?")[1]).get("templateURL").split("/").pop();
    assert.match(workflow, new RegExp(`\\b${file.replace(".", "\\.")}\\b`), file);
  }
});

test("the production template refuses a release without a console sign-in", () => {
  const cfn = read("deploy/cloudformation/ratel-production.yaml");
  const block = cfn.slice(cfn.indexOf("\n  Version:\n"));
  const pattern = new RegExp(JSON.parse(block.match(/AllowedPattern: (".*")/)[1]));
  const fallback = block.match(/Default: (\S+)/)[1];
  assert.ok(pattern.test(fallback), `the default ${fallback} passes its own pattern`);
  for (const ok of ["edge", "0.15.0", "0.15.2-rc.1", "0.20.0", "1.0.0", "12.3.4"]) assert.ok(pattern.test(ok), ok);
  // 0.14 and older have no sign-in, and `latest` may still be one of them.
  for (const bad of ["0.14.0", "0.9.9", "0.4.0", "latest", "", "main", "0.15", "0.15.0;id", "$(id)"]) assert.ok(!pattern.test(bad), bad);
});

test("the production template keeps every secret out of its parameters and its task settings", () => {
  const cfn = read("deploy/cloudformation/ratel-production.yaml");
  const tasks = cfn.slice(cfn.indexOf("\n  WebTask:\n"), cfn.indexOf("\n  WebService:\n"));
  for (const name of ["DATABASE_URL", "TRACE_SIGNALS_HASH_SALT", "RATEL_SECRET_KEY", "CLICKHOUSE_PASSWORD", "CLICKHOUSE_RQL_PASSWORD"]) {
    assert.equal(tasks.match(new RegExp(`Name: ${name}, ValueFrom: `, "g"))?.length, 2, `${name} comes from Secrets Manager in web and worker`);
    assert.doesNotMatch(tasks, new RegExp(`Name: ${name}, Value: `), name);
  }
  assert.equal(tasks.match(/Name: RATEL_ADMIN_PASSWORD, ValueFrom: /g)?.length, 1, "only web makes the first admin");
  const parameters = cfn.slice(cfn.indexOf("\nParameters:\n"), cfn.indexOf("\nRules:\n"));
  // The stack makes every secret. The one a person may type is the optional first API key, hidden.
  const typed = [...parameters.matchAll(/\n  (\w*(?:Password|Secret|Key)\w*):\n/g)].map((m) => m[1]);
  assert.deepEqual(typed, ["BootstrapApiKey"]);
  assert.match(parameters, /\n  BootstrapApiKey:\n\s+Type: String\n\s+NoEcho: true\n\s+Default: ""/);
  assert.equal(parameters.match(/NoEcho/g).length, 1);
  assert.match(tasks, /- !If \[HasBootstrapKey, \{ Name: RATEL_BOOTSTRAP_API_KEY, ValueFrom: !Ref BootstrapKey \}, !Ref AWS::NoValue\]/);
  assert.doesNotMatch(tasks, /Value: !Ref BootstrapApiKey/, "the key reaches the task as a secret, not as plain text");
});

test("in the production template only web migrates, and RQL has its ClickHouse password", () => {
  const cfn = read("deploy/cloudformation/ratel-production.yaml");
  const web = cfn.slice(cfn.indexOf("\n  WebTask:\n"), cfn.indexOf("\n  WorkerTask:\n"));
  const worker = cfn.slice(cfn.indexOf("\n  WorkerTask:\n"), cfn.indexOf("\n  WebService:\n"));
  assert.match(web, /Name: DATABASE_MIGRATE_ON_BOOT, Value: "1"/);
  assert.doesNotMatch(worker, /DATABASE_MIGRATE_ON_BOOT/);
  assert.match(worker, /Name: NEXT_MANUAL_SIG_HANDLE, Value: "true"/);
  for (const task of [web, worker]) {
    assert.match(task, /Name: CLICKHOUSE_RQL_PASSWORD, ValueFrom: !Ref ClickHouseRqlPassword/);
    assert.doesNotMatch(task, /FF_RQL_CLICKHOUSE/);
    assert.match(task, /Name: CLICKHOUSE_URL, Value: !Sub "http:\/\/\$\{ClickHouse\.PrivateIp\}:8123"/);
    assert.match(task, /Name: RATEL_INSECURE_DEFAULTS, Value: "0"/);
  }
});

test("the production template sets every Kafka setting only with Kafka on", () => {
  const cfn = read("deploy/cloudformation/ratel-production.yaml");
  const web = cfn.slice(cfn.indexOf("\n        - Name: web\n"), cfn.indexOf("\n  WorkerTask:\n"));
  const worker = cfn.slice(cfn.indexOf("\n  WorkerTask:\n"), cfn.indexOf("\n  WebService:\n"));
  const settings = ["INGEST_KAFKA_WRITE", "INGEST_KAFKA_WRITE_TOPIC", "INGEST_QUEUE", "INGEST_KAFKA_BROKERS", "INGEST_KAFKA_SECURITY", "INGEST_KAFKA_REGION", "INGEST_KAFKA_TOPICS", "INGEST_KAFKA_GROUP_ID", "INGEST_KAFKA_DEAD_LETTER_TOPIC"];
  for (const task of [web, worker]) {
    for (const name of settings) assert.match(task, new RegExp(`- !If \\[WithKafka, \\{ Name: ${name}, Value: [^\\n]+\\}, !Ref AWS::NoValue\\]`), name);
    assert.equal(task.match(/Name: INGEST_/g).length, settings.length, "no Kafka setting outside the condition");
  }
  for (const resource of ["KafkaGroup", "KafkaSettings", "KafkaCluster", "KafkaBrokers", "KafkaAccess"]) {
    assert.match(cfn, new RegExp(`\\n  ${resource}:\\n    Type: [^\\n]+\\n    Condition: WithKafka`), resource);
  }
});

test("the CloudFormation Ref pattern rejects a ref with ..", () => {
  const cfn = read("deploy/cloudformation/ratel.yaml");
  const block = cfn.slice(cfn.indexOf("\n  Ref:\n"));
  const pattern = new RegExp(JSON.parse(block.match(/AllowedPattern: (".*")/)[1]));
  assert.ok(pattern.test("v1.2.3") && pattern.test("feat/x"));
  for (const ref of ["main/../../evil", "..", "a..b"]) assert.ok(!pattern.test(ref), ref);
});

test("the CloudFormation Version pattern takes a release, latest or edge, and nothing else", () => {
  const cfn = read("deploy/cloudformation/ratel.yaml");
  const block = cfn.slice(cfn.indexOf("\n  Version:\n"));
  assert.match(block, /Default: latest/);
  const pattern = new RegExp(JSON.parse(block.match(/AllowedPattern: (".*")/)[1]));
  for (const ok of ["latest", "edge", "0.4.0", "0.4.0-rc.1"]) assert.ok(pattern.test(ok), ok);
  for (const bad of ["", "main", "v0.4", "0.4.0;id", "$(id)"]) assert.ok(!pattern.test(bad), bad);
});

const armRun = (input) => {
  const arm = JSON.parse(read("deploy/azure/azuredeploy.json"));
  const b64 = (v) => Buffer.from(v).toString("base64");
  const values = { accessMode: "private", version: "latest", ref: "", domain: "", loginPassword: "", ...input };
  // Render the concat(): each string literal as is, each base64(...parameters('x')...) with the value.
  const tokens = arm.variables.bootstrap
    .slice("[concat(".length, -")]".length)
    .match(/'(?:[^']|'')*'|base64\((?:concat\()?parameters\('\w+'\)(?:, '')?\)\)?|variables\('tls'\)/g);
  const script = tokens
    .map((t) => {
      if (t.startsWith("'")) return t.slice(1, -1).replaceAll("''", "'");
      if (t.startsWith("variables")) return "acme";
      return b64(values[t.match(/parameters\('(\w+)'\)/)[1]]);
    })
    .join("");
  assert.match(script, /^#!\/bin\/sh\n/);
  // curl is a fake that prints an install.sh printing its arguments, so nothing is downloaded.
  const bin = mkdtempSync(join(tmpdir(), "ratel-arm-"));
  writeFileSync(join(bin, "curl"), `#!/bin/sh\necho 'echo "$@"'\n`, { mode: 0o755 });
  return spawnSync("sh", ["-c", script], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` } });
};

test("the ARM bootstrap stops on a bad ref or version before it installs anything", () => {
  for (const [input, message] of [
    [{ ref: "main/../../evil" }, /bad ref/],
    [{ version: "0.4.0;id" }, /bad version/],
    [{ version: "" }, /bad version/],
  ]) {
    const run = armRun(input);
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, message);
  }
});

test("the ARM bootstrap passes the version, or the ref when one is set", () => {
  assert.match(armRun({}).stdout, /--version latest --dir \/opt\/ratel/);
  assert.match(armRun({ version: "0.4.0" }).stdout, /--version 0\.4\.0 --dir/);
  assert.match(armRun({ ref: "feat/x" }).stdout, /--ref feat\/x --dir/);
});
