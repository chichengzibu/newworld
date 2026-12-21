/**
 * New World - 多模态输入处理 composable
 *
 * 自 Chat.vue 机械抽出(代码结构整理):拖拽/粘贴文件处理、格式与大小校验、
 * 图片 base64 读取、附件列表增删、全局截图接入(消费 screenshotStore 的
 * 截图进入附件区,截图唯一旧截图替换,含 pending watcher)。screenshotStore 经
 * useScreenshotStore() 在 composable 内获取(与 Chat.vue 同一单例);
 * 文案走语言包键(inc-427 收口);模板绑定名保持原样。
 *
 * inc-164(决策队列 #2 D1 缺陷收口):文档附件内容接线——旧版 readFileAsData 对非图片
 * resolve {},AttachedFile.content 从未赋值,Chat.vue 发送路径
 * `file.type==='document' && file.content` 恒假:附件能进列表但内容被静默丢弃。
 * 现文本类扩展名经 File.text() 读取内容并拼入提示词(每附件上限 50,000 字符,
 * 超限截断带标记);office/pdf/.ico 等当前无法解析内容的格式在校验期显式拒绝
 * (不再产生进不了模型上下文的假附件)。
 *
 * inc-165(D1 后半):.xlsx/.docx 内容提取接线——渲染端经 base64 IPC 送字节,主进程
 * exceljs/jszip 解析并施加 zip 预算防线(electron/utils/officeContent.ts,通道
 * file:extract-office);初版渲染端打包方案被 CSP 回归防护拦下(exceljs/jszip 浏览器
 * 构建内联含 new Function 的 setImmediate polyfill),重解析依赖不进渲染端。
 * .pdf/.xls/.doc/.ico 维持显式拒绝(无解析库/遗留二进制格式)。
 */
import { nextTick, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useScreenshotStore } from '@/stores/screenshot';
import i18n from '@/locales';

interface AttachedFile {
  id: string;
  name: string;
  size: number;
  type: 'image' | 'document';
  mimeType: string;
  url?: string;
  base64?: string;
  path?: string;
  content?: string;
  source?: 'file' | 'screenshot';
}

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
// inc-164: 受理范围与「内容能进模型上下文」对齐;inc-165: .xlsx/.docx 接入内容提取,
// pdf/.xls/.doc/.ico 维持 CONTENT_PENDING_EXTENSIONS 显式拒绝(无解析库/遗留二进制)。
const ALLOWED_EXTENSIONS = new Set([
  '.txt', '.md', '.json', '.js', '.ts', '.py', '.java', '.c', '.cpp', '.h',
  '.html', '.css', '.scss', '.vue', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg',
  '.log', '.csv', '.sql',
  // inc-165: office 内容提取接线(.xlsx/.docx → 主进程 officeContent.ts)。
  '.xlsx', '.docx',
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp',
]);
// 图片理解路径仅支持 PNG/JPEG/WebP(Chat.vue 发送时校验口径);gif/bmp 可进
// 附件列表但发送时会被显式拦截——既有行为,本批不变。
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'];
// 已知但当前无法解析内容(.pdf 无解析库/.xls .doc 遗留二进制/.ico 二进制图标):校验期显式拒绝。
// inc-165:.xlsx/.docx 移入 OFFICE_EXTENSIONS 接线内容提取。
const CONTENT_PENDING_EXTENSIONS = new Set(['.pdf', '.xls', '.doc', '.ico']);
// inc-165: office 附件内容提取由主进程承载(electron/utils/officeContent.ts,通道 file:extract-office),
// 渲染端经 base64 IPC 送字节;初版渲染端打包方案被 CSP 回归防护拦下
// (exceljs/jszip 浏览器构建内联含 new Function 的 setImmediate polyfill),重解析依赖不进渲染端。
const OFFICE_EXTENSIONS = new Set(['.xlsx', '.docx']);
// 压缩尺寸上限:渲染端预检 + 主进程复核双保险,与主侧 MAX_OFFICE_CONTENT_BYTES 口径一致。
const MAX_OFFICE_EXTRACT_BYTES = 20 * 1024 * 1024;
// 每附件注入上限:文本与 office 提取内容拼入提示词(Chat.vue 发送路径),超限截断带标记。
// 50,000 字符为本地模型 8192 上下文窗口与云端大上下文的折中,后续批按产品口径可调。
const MAX_INJECTED_CONTENT_CHARS = 50_000;

export function useChatAttachments() {
  const screenshotStore = useScreenshotStore();
  const attachedFiles = ref<AttachedFile[]>([]);
  function handleDragOver(e: DragEvent): void {
    e.dataTransfer!.dropEffect = 'copy';
  }

  async function handleDrop(e: DragEvent): Promise<void> {
    const files = Array.from(e.dataTransfer?.files || []);
    await processFiles(files);
  }

  async function handlePaste(e: ClipboardEvent): Promise<void> {
    const items = e.clipboardData?.items;
    if (!items) return;

    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          await processFiles([file]);
        }
      }
    }
  }

  async function processFiles(files: File[]): Promise<void> {
    for (const file of files) {
      const ext = '.' + file.name.split('.').pop()?.toLowerCase() || '';

      // 校验格式(inc-164:已知但无法解析内容的格式给出明确原因,而非笼统「不支持」)
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        if (CONTENT_PENDING_EXTENSIONS.has(ext)) {
          ElMessage.warning(i18n.global.t('chatAttachments.parseUnsupported', { name: file.name, ext }));
        } else {
          ElMessage.warning(i18n.global.t('chatAttachments.unsupportedFormat', { ext }));
        }
        continue;
      }

      // 校验大小
      if (file.size > MAX_FILE_SIZE) {
        ElMessage.warning(i18n.global.t('chatAttachments.sizeExceeded', { maxMB: MAX_FILE_SIZE / 1024 / 1024 }));
        continue;
      }

      const isImage = IMAGE_EXTENSIONS.includes(ext);

      // 读取文件内容(inc-164:文本经 File.text() 接线内容,图片走 base64;
      // inc-165:.xlsx/.docx 经 base64 送主进程提取(file:extract-office);
      // 失败显式警告且不进列表,不再静默丢内容)
      let fileData: { url?: string; base64?: string; content?: string };
      if (isImage) {
        fileData = await readImageData(file);
      } else if (OFFICE_EXTENSIONS.has(ext)) {
        if (file.size > MAX_OFFICE_EXTRACT_BYTES) {
          ElMessage.warning(i18n.global.t('chatAttachments.extractSizeExceeded', { name: file.name, maxMB: MAX_OFFICE_EXTRACT_BYTES / 1024 / 1024 }));
          continue;
        }
        try {
          const base64 = await readFileBase64(file);
          const extract = window.electronAPI?.file?.extractOffice;
          if (!extract) {
            ElMessage.warning(i18n.global.t('chatAttachments.extractUnavailable', { name: file.name }));
            continue;
          }
          const res = await extract({ ext, base64 });
          const text = res?.success ? res.data?.text : undefined;
          if (typeof text !== 'string') {
            ElMessage.warning(i18n.global.t('chatAttachments.extractFailed', { name: file.name, error: res?.error || i18n.global.t('chatAttachments.noExtractableContent') }));
            continue;
          }
          fileData = { content: applyContentCap(text) };
        } catch {
          ElMessage.warning(i18n.global.t('chatAttachments.extractFailedDamaged', { name: file.name }));
          continue;
        }
      } else {
        try {
          fileData = { content: await readDocumentContent(file) };
        } catch {
          ElMessage.warning(i18n.global.t('chatAttachments.readFailed', { name: file.name }));
          continue;
        }
      }

      attachedFiles.value.push({
        id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
        name: file.name,
        size: file.size,
        type: isImage ? 'image' : 'document',
        mimeType: file.type,
        ...fileData
      });
    }
  }

  function readImageData(file: File): Promise<{ url?: string; base64?: string }> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        const base64 = result.split(',')[1];
        resolve({ base64, url: result });
      };
      reader.readAsDataURL(file);
    });
  }

  /**
   * 读取文件内容为 base64(office 提取 IPC wire 格式,inc-165)。
   * FileReader.onerror 显式 reject——readImageData 的错误不结算潜态属既有问题,
   * 本函数不复制该缺陷。
   */
  function readFileBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result ?? '');
        resolve(result.split(',')[1] ?? '');
      };
      reader.onerror = () => reject(new Error(i18n.global.t('chatAttachments.readError')));
      reader.readAsDataURL(file);
    });
  }

  /**
   * 每附件注入上限:超限截断带标记(文本与 office 提取内容共用)。
   */
  function applyContentCap(text: string): string {
    if (text.length <= MAX_INJECTED_CONTENT_CHARS) return text;
    return text.slice(0, MAX_INJECTED_CONTENT_CHARS) +
      '\n\n' +
      i18n.global.t('chatAttachments.contentTruncated', { chars: text.length, maxChars: MAX_INJECTED_CONTENT_CHARS });
  }

  /**
   * inc-164:文本类附件内容读取(决策队列 #2 D1 缺陷收口)。
   * 旧版对非图片 resolve {},content 恒空;现经 File.text() 读取全文,
   * 超每附件上限截断带标记(Chromium 实现 File.text,测试经 makeFile 确定性注入)。
   */
  async function readDocumentContent(file: File): Promise<string> {
    return applyContentCap(await file.text());
  }

  function removeAttachedFile(index: number): void {
    attachedFiles.value.splice(index, 1);
  }

  function clearAllAttachedFiles(): void {
    attachedFiles.value = [];
  }

  function applyPendingScreenshot(): void {
    const capture = screenshotStore.consume();
    if (!capture?.success || !capture.dataUrl) return;

    const base64 = capture.dataUrl.split(',')[1] || '';
    const capturedAt = new Date(capture.ts || Date.now());
    const stamp = capturedAt.toLocaleTimeString('zh-CN', { hour12: false });
    attachedFiles.value = attachedFiles.value.filter((file) => file.source !== 'screenshot');
    attachedFiles.value.push({
      id: `screenshot_${capture.ts || Date.now()}`,
      name: i18n.global.t('chatAttachments.screenshotFileName', { stamp }),
      size: capture.sizeBytes ?? Math.floor((base64.length * 3) / 4),
      type: 'image',
      mimeType: 'image/png',
      url: capture.dataUrl,
      base64,
      source: 'screenshot',
    });

    nextTick(() => {
      const el = document.querySelector('.input-area textarea') as HTMLTextAreaElement | null;
      el?.focus();
    });
  }

  watch(
    () => screenshotStore.pending,
    () => applyPendingScreenshot(),
    { flush: 'post' },
  );

  return {
    attachedFiles,
    handleDragOver,
    handleDrop,
    handlePaste,
    processFiles,
    removeAttachedFile,
    clearAllAttachedFiles,
    applyPendingScreenshot,
  };
}
