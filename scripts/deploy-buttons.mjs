// The README's one-click deploy buttons. Each one starts install.sh on a new VM in the user's
// cloud: AWS through deploy/cloudformation, Azure through deploy/azure, Google Cloud through
// deploy.sh in Cloud Shell. Each is a plain link with its cloud's logo, in the cloud's own color
// (docs/assets/readme/build.py draws them). `node scripts/deploy-buttons.mjs` prints the README markdown.

const REPO = "https://github.com/ratel-ai/ratel";
const RAW = "https://raw.githubusercontent.com/ratel-ai/ratel/main";

// The public bucket that .github/workflows/deploy-templates.yml uploads the template to.
// CloudFormation takes a template URL only from S3.
export const TEMPLATE_BUCKET = "ratel-public-templates";

export const BUTTONS = [
  {
    cloud: "AWS",
    url: awsLaunchStackUrl(),
    logo: "docs/assets/readme/logo-aws.svg",
    label: "Deploy on AWS",
  },
  { cloud: "Azure", url: azureDeployUrl(), logo: "docs/assets/readme/logo-azure.svg", label: "Deploy on Azure" },
  {
    cloud: "Google Cloud",
    url: cloudShellUrl(),
    logo: "docs/assets/readme/logo-gcp.svg",
    label: "Deploy on Google Cloud",
  },
].map((b) => ({ ...b, markdown: `<img src="${b.logo}" height="16" alt="" align="absmiddle"> [${b.label}](${b.url})` }));

// The two production launches on AWS, shown in docs/self-hosting/aws-production.md.
export const PRODUCTION_BUTTONS = [
  { tier: "Production", url: awsProductionUrl(), label: "Launch production on AWS" },
  { tier: "Production with Kafka", url: awsProductionUrl({ kafka: true }), label: "Launch production with Kafka on AWS" },
].map((b) => ({ ...b, markdown: `[${b.label}](${b.url})` }));

export function awsLaunchStackUrl() {
  return quickCreateUrl("ratel.yaml", { stackName: "ratel" });
}

// The production template (docs/self-hosting/aws-production.md). `kafka` presets its Kafka
// parameter: the same template, with Amazon MSK as the ingest queue.
export function awsProductionUrl({ kafka = false } = {}) {
  return quickCreateUrl("ratel-production.yaml", {
    stackName: kafka ? "ratel-kafka" : "ratel-production",
    ...(kafka ? { param_Kafka: "true" } : {}),
  });
}

function quickCreateUrl(file, params) {
  const template = `https://${TEMPLATE_BUCKET}.s3.amazonaws.com/cloudformation/${file}`;
  const query = new URLSearchParams({ templateURL: template, ...params });
  return `https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?${query}`;
}

export function azureDeployUrl() {
  return `https://portal.azure.com/#create/Microsoft.Template/uri/${encodeURIComponent(`${RAW}/deploy/azure/azuredeploy.json`)}`;
}

export function cloudShellUrl() {
  const query = new URLSearchParams({
    cloudshell_git_repo: REPO,
    cloudshell_git_branch: "main",
    cloudshell_tutorial: "deploy/cloudshell/tutorial.md",
    show: "terminal",
  });
  return `https://shell.cloud.google.com/cloudshell/editor?${query}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const b of BUTTONS) console.log(`${b.cloud}: ${b.markdown}`);
  for (const b of PRODUCTION_BUTTONS) console.log(`${b.tier}: ${b.markdown}`);
}
