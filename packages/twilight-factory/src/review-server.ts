import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const MARK = "x-tf-review";
const FIRST_PORT = 41_000;
const PORTS = 1000;

// The port comes from the checkout, so every session of one checkout finds the server another started.
export const reviewPort = (checkout: string) => FIRST_PORT + (createHash("sha256").update(checkout).digest().readUInt32BE(0) % PORTS);

const serving = async (url: string) => {
  const answer = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
  return answer?.headers.get(MARK) === "1";
};

// Prints the review site's URL: at once when a server for this checkout already answers, else once it has
// started one, which then runs until this process ends.
export const reviewServer = async (checkout: string) => {
  const url = `http://localhost:${reviewPort(checkout)}/`;
  if (!(await serving(url))) {
    const server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../review-site", import.meta.url)),
      logLevel: "silent",
      clearScreen: false,
      // "localhost" can bind ::1 alone, while clients that resolve localhost to 127.0.0.1 get refused (#1216).
      server: { host: "127.0.0.1", port: reviewPort(checkout), strictPort: true, headers: { [MARK]: "1" } },
    });
    await server.listen();
  }
  process.stdout.write(`${url}\n`);
};
