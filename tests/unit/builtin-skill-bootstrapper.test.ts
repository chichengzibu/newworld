import { describe, expect, it, vi } from 'vitest';
import { bootstrapBuiltinSkills } from '../../electron/skill/BuiltinSkillBootstrapper';

describe('builtin skill bootstrapper', () => {
  it('continues registering D5 when D1 registration throws', async () => {
    const registerD5 = vi.fn();
    const results = await bootstrapBuiltinSkills({
      registerD1Shortcut: vi.fn(),
      registerD1Skill: () => {
        throw new Error('D1 registration failed');
      },
      registerD5Skill: registerD5,
    });

    expect(results[0]).toMatchObject({
      name: 'd1-screenshot',
      status: 'rejected',
      error: { message: 'D1 registration failed' },
    });
    expect(results[1]).toMatchObject({
      name: 'd5-recording-to-skill',
      status: 'fulfilled',
    });
    expect(registerD5).toHaveBeenCalledOnce();
  });

  it('keeps the remaining built-in skill available when D5 fails', async () => {
    const registerD1Shortcut = vi.fn();
    const registerD1Skill = vi.fn();
    const results = await bootstrapBuiltinSkills({
      registerD1Shortcut,
      registerD1Skill,
      registerD5Skill: () => {
        throw new Error('D5 registration failed');
      },
    });

    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({
      name: 'd5-recording-to-skill',
      status: 'rejected',
    });
    expect(registerD1Shortcut).toHaveBeenCalledOnce();
    expect(registerD1Skill).toHaveBeenCalledOnce();
  });
});
