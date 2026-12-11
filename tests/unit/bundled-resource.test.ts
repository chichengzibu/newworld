import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { resolveBundledResourcePath } from '../../electron/core/bundledResource'

describe('bundled resource paths', () => {
  it('reads runtime assets from the repository in development', () => {
    expect(
      resolveBundledResourcePath(
        {
          isPackaged: false,
          appPath: 'D:/repo',
          resourcesPath: 'D:/ignored',
        },
        'splash.html',
      ),
    ).toBe(path.join('D:/repo', 'resources', 'splash.html'))
  })

  it('reads extraResources under process.resourcesPath after packaging', () => {
    expect(
      resolveBundledResourcePath(
        {
          isPackaged: true,
          appPath: 'D:/install/resources/app.asar',
          resourcesPath: 'D:/install/resources',
        },
        'icon.png',
      ),
    ).toBe(path.join('D:/install/resources', 'resources', 'icon.png'))
  })
})
