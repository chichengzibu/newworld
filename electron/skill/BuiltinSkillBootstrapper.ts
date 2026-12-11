import {
  runIsolatedStartupSteps,
  type IsolatedStartupResult,
} from '../core/isolatedStartup';

export interface BuiltinSkillBootstrapDeps {
  registerD1Shortcut: () => void;
  registerD1Skill: () => void;
  registerD5Skill: () => void;
}

export type BuiltinSkillBootstrapResult = IsolatedStartupResult<unknown>;

/**
 * Registers built-in skills independently. A broken built-in must not prevent
 * the remaining skills from loading or take down the rest of the boot chain.
 */
export async function bootstrapBuiltinSkills(
  deps: BuiltinSkillBootstrapDeps,
): Promise<BuiltinSkillBootstrapResult[]> {
  return runIsolatedStartupSteps(
    [
      {
        name: 'd1-screenshot',
        run: () => {
          deps.registerD1Shortcut();
          deps.registerD1Skill();
        },
      },
      {
        name: 'd5-recording-to-skill',
        run: () => deps.registerD5Skill(),
      },
    ],
    { concurrency: 1 },
  );
}
