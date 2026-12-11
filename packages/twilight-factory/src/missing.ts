// A read whose target doesn't exist. The loop answers it 404, and the command prints its message alone (#2241).
export class Missing extends Error {
  override name = 'Missing';
}

export const isNotFound = (error: unknown) => {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return status === 404 || code === 'ENOENT';
};

// Runs `read`, and turns GitHub's 404 or a missing file into a Missing that says `what` doesn't exist.
export const orMissing = <T>(what: string, read: () => Promise<T>) =>
  read().catch((error: unknown) => {
    throw isNotFound(error) ? new Missing(`no ${what}`) : error;
  });

export const printMissing = (error: unknown) => {
  if (!(error instanceof Missing)) {
    throw error;
  }
  process.stderr.write(`tf: ${error.message}\n`);
  process.exitCode = 1;
};

// A number the command takes as an issue's or a pull request's. Anything else names nothing on GitHub.
export const targetNumber = (what: string, target: string) => {
  if (!/^[1-9]\d*$/.test(target)) {
    throw new Missing(`no ${what} ${target}`);
  }
  return Number(target);
};
