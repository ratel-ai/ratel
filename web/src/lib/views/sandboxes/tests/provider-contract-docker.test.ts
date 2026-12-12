import { randomUUID } from "node:crypto";
import { createLocalDockerProvider } from "../adapters/local-docker-provider";
import { contract } from "./provider-contract";
import { DOCKER_SKIP, dockerAnswers } from "./support";

// The local Docker daemon, when it answers. The first run builds the VM image.
const docker = dockerAnswers();
const deploymentId = `contract-${randomUUID().slice(0, 8)}`;
contract("local docker", deploymentId, () => createLocalDockerProvider({ deploymentId }), {
  skip: docker ? false : `${DOCKER_SKIP}: local-docker contract skipped`,
  timeout: 600_000,
});
