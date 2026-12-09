import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_BUILD_OUTPUT = path.join('.tmp-build-logs', 'build-output.json')

export function readBuildOutput(root, buildOutputPath = DEFAULT_BUILD_OUTPUT) {
  const pointerFile = path.isAbsolute(buildOutputPath)
    ? buildOutputPath
    : path.join(root, buildOutputPath)
  if (!existsSync(pointerFile)) return null

  let parsed
  try {
    parsed = JSON.parse(readFileSync(pointerFile, 'utf8'))
  } catch (error) {
    throw new Error(
      `Build output pointer is not valid JSON: ${pointerFile}: `
      + `${error instanceof Error ? error.message : String(error)}`,
    )
  }

  if (typeof parsed?.outputDir !== 'string' || !parsed.outputDir.trim()) {
    throw new Error(`Build output pointer has no outputDir: ${pointerFile}`)
  }

  return {
    pointerFile,
    outputDir: path.isAbsolute(parsed.outputDir)
      ? path.resolve(parsed.outputDir)
      : path.resolve(root, parsed.outputDir),
    data: parsed,
  }
}

export function resolveBuildArtifact(root, relativePath, options = {}) {
  const explicitPath = String(options.explicitPath ?? '').trim()
  if (explicitPath) {
    const artifactPath = path.resolve(root, explicitPath)
    return {
      path: artifactPath,
      source: 'explicit',
      exists: existsSync(artifactPath),
      buildOutput: null,
    }
  }

  const buildOutput = readBuildOutput(root, options.buildOutputPath)
  if (!buildOutput) {
    return {
      path: null,
      source: 'none',
      exists: false,
      buildOutput: null,
    }
  }

  const artifactPath = path.join(buildOutput.outputDir, relativePath)
  return {
    path: artifactPath,
    source: 'build-output',
    exists: existsSync(artifactPath),
    buildOutput,
  }
}
