// The floor's environment replaces whatever the runtime passed, so the programs guards run
// (git above all) resolve from the system PATH and no inherited variable reaches them.
export function pinEnvironment(
  env: NodeJS.ProcessEnv,
  pinned: Readonly<Record<string, string>>,
): void {
  for (const name of Object.keys(env)) {
    if (!(name in pinned)) delete env[name];
  }
  for (const [name, value] of Object.entries(pinned)) {
    env[name] = value;
  }
}
