import { fileURLToPath } from "node:url";

/**
 * Geist Regular and SemiBold as files, for a renderer on the server that has no system fonts (the
 * Slack chart of an alert). Each `new URL(…, import.meta.url)` is an asset: the app's bundler
 * copies the file into its server output.
 */
export const SERVER_FONT_FILES = [
  fileURLToPath(new URL("./assets/fonts/Geist-Regular.ttf", import.meta.url)),
  fileURLToPath(new URL("./assets/fonts/Geist-SemiBold.ttf", import.meta.url)),
];
