/**
 * IPC 域：内置 Demo 场景（d1/d2-prime/d3/d5/a5，6 个）
 *
 * 【承载】d1-demo / d2-prime-demo / d3-demo / d5-demo / a5-demo 的 run，
 * 以及 d5:run（正式的录屏转技能入口）。
 *
 * 【为什么单独成文件】这 6 个是产品内置的演示场景，不是用户功能。
 * 放在主文件里会让人误以为它们是核心能力；单独一处便于识别"这些可以删"。
 *
 * 【d5:run 与 d5-demo:run 的区别】前者是正式入口（runD5），
 * 后者是演示壳子，内部也调 runD5 但入参被演示对话写死。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 demoChannels(inc-129),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { runD5 } from '../skill/builtin/D5RecordingToSkill'
import { runD3 } from '../skill/builtin/D3RemoteCommand'
import { runA5 } from '../skill/builtin/A5ComputerUse'
import { runD2Prime } from '../skill/builtin/D2PrimeScaffold'
import { d1SkillDefinition } from '../skill/builtin/D1ScreenshotQA'
import { ScreenVision } from '../computeruse/ScreenVision'
import { SkillContext } from '../runtime/skill/Context'
import { demoChannels } from './channelRegistry'
import type { IpcContext } from './types'

function operationResponse(result: { ok?: boolean; error?: string }) {
  if (result.ok === false) {
    return { success: false, error: result.error ?? '操作未完成', data: result }
  }
  return { success: true, data: result }
}

export function registerDemoIpc(ctx: IpcContext): void {
    // ============ W7.0.2: D5 录屏转技能 IPC ============
    // M1 P0-4: runD5 改顶部静态 import (避免 esbuild bundle 后 require 路径失效)
    ipcMain.handle(demoChannels.d5Run, async (_: any, input: { triggerPhrase: string; description?: string }) => {
      try {
        const result = await runD5(input)
        return operationResponse(result)
      } catch (error) {
        ctx.log.error('d5:run 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // ============ W13.A: 5 demo IPC ============
    ipcMain.handle(demoChannels.d1DemoRun, async (_: any, args: { question: string; imageBase64?: string }) => {
      try {
        let imageDataUrl = args.imageBase64
        if (!imageDataUrl) {
          const vision = ScreenVision.getInstance()
          // 【v4.12】改用 captureOnce —— 原先 startRecording(1) + 立刻 captureFrame()
          // 有竞态：setInterval 首帧要等 1000ms 才采，紧接着调 captureFrame 往往拿不到。
          const frame = await vision.captureOnce()
          if (!frame) {
            return {
              success: false,
              error: '截屏失败：没有可用的屏幕源，或系统未授予屏幕录制权限',
            }
          }
          imageDataUrl = frame.dataUrl
        }
        const result = await d1SkillDefinition.handler(
          { question: args.question, imageDataUrl },
          new SkillContext({}),
        )
        return operationResponse(result as { ok?: boolean; error?: string })
      } catch (error) {
        ctx.log.error('d1-demo:run 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(demoChannels.d2PrimeDemoRun, async (_: any, args: { prompt: string; useWebContainer?: boolean }) => {
      try {
        const result = await runD2Prime(args)
        return operationResponse(result)
      } catch (error) {
        ctx.log.error('d2-prime-demo:run 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(demoChannels.d3DemoRun, async (_: any, args: { userMessage: string; userId: string; channelId: string }) => {
      try {
        const result = await runD3(args)
        return operationResponse(result)
      } catch (error) {
        ctx.log.error('d3-demo:run 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(demoChannels.d5DemoRun, async (_: any, args: { triggerPhrase: string; description?: string }) => {
      try {
        // M1 P0-4: 同上, 顶部静态 import 替换 require
        const result = await runD5(args)
        return operationResponse(result)
      } catch (error) {
        ctx.log.error('d5-demo:run 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(demoChannels.a5DemoRun, async (_: any, args: { instruction: string; maxSteps?: number; autoExecute?: boolean }) => {
      try {
        const result = await runA5(args)
        return operationResponse(result)
      } catch (error) {
        ctx.log.error('a5-demo:run 失败', error)
        return { success: false, error: String(error) }
      }
    })
}
