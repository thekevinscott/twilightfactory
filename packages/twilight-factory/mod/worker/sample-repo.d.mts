export function onSampleRepo(command: string, cwd: string, git: (args: string[]) => Promise<string | undefined>): Promise<boolean>;
