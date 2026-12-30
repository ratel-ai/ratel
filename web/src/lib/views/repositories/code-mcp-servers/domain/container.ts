import type { DockerfileFacts } from "./dockerfile";
import type { Endpoint } from "./endpoint";

/** What the code shows of the container of a server: what an eval needs to build and reach it. */
export type ServerContainerFacts = {
  /** The Dockerfiles of the repository, the nearest to the server first. */
  dockerfiles: DockerfileFacts[];
  /** Null for a server whose path the code does not show. */
  endpoint: Endpoint | null;
};

/** The most Dockerfiles that a server keeps. */
export const MAX_DOCKERFILES = 30;
